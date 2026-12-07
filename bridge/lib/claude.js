// Claude Code adapter. Claude Code POSTs its hook payloads here (http hooks,
// see hooks/claude-settings.example.json). One session is observed at a time.
//
// Attribution: a hook payload carries `agent_id` when the tool call was made
// inside a subagent; without it the call belongs to the parent.
const { Inventory, relativeToRepo } = require("./inventory");
const { agentFile, agentFileDone } = require("./files");

const PARENT = "parent";
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const READ_TOOLS = new Set(["Read", "Grep", "Glob"]);
const SPAWN_TOOLS = new Set(["Agent", "Task"]);
const LENS_ANSWER_WAIT_MS = 9 * 60 * 1000; // stays under the 600 s hook timeout
const MAX_LENS_OPTIONS = 4; // AskUserQuestion offers 2-4 options; the card shows up to four

class ClaudeAdapter {
  constructor(city, log, { lensConnected }) {
    this.city = city;
    this.log = log;
    this.lensConnected = lensConnected;
    this.sessionId = null;
    this.root = null;
    this.inventory = null;
    this.pendingLabels = []; // descriptions from the parent's Agent tool calls, oldest first
    this.labelCounts = new Map();
    this.lensAnswers = new Map(); // requestId -> answer returned to the session from the Lens
    this.awaitingResume = null; // requestId whose answer is in, waiting for work to continue
  }

  async handleHook(p) {
    const event = p.hook_event_name;
    if (!p.session_id) return undefined;
    if (!this._bind(p, event)) return undefined;
    const agentId = p.agent_id || PARENT;
    this.log("claude hook", event, p.tool_name || "", agentId);

    // Any later event from the session is evidence that work moved on.
    if (this.awaitingResume && !(event === "PostToolUse" && p.tool_name === "AskUserQuestion")) {
      this.city.resume(this.awaitingResume);
      this.awaitingResume = null;
    }

    switch (event) {
      case "UserPromptSubmit":
        // Harness notices (e.g. a finished background subagent) also arrive as prompts.
        this.city.activity(PARENT, { building: "square", action: "think", detail: isHarnessNotice(p.prompt) ? "" : clip(p.prompt) });
        return undefined;
      case "SubagentStart":
        this.city.spawn(agentId, "worker", this._labelFor(p.agent_type));
        return undefined;
      case "SubagentStop":
        this.city.done(agentId);
        return undefined;
      case "PreToolUse":
        return this._preTool(p, agentId);
      case "PostToolUse":
        if (p.tool_name === "AskUserQuestion") this._questionAnswered(p);
        else if (EDIT_TOOLS.has(p.tool_name)) agentFileDone(this.city, this.inventory, agentId, this._rel(p.tool_input));
        return undefined;
      case "PostToolUseFailure":
        // A failed command is activity, never a request for a decision.
        this.city.activity(agentId, { action: "run", detail: "failed: " + clip(p.tool_input && p.tool_input.command) });
        return undefined;
      case "Stop":
        this.city.activity(PARENT, { building: "square", action: "idle" });
        return undefined;
      case "SessionEnd":
        this.city.end();
        this.sessionId = null;
        return undefined;
      default:
        return undefined;
    }
  }

  /** Follow the first session seen; ignore any other session until that one ends. */
  _bind(p, event) {
    if (this.sessionId === p.session_id) return true;
    if (this.sessionId) return false;
    this.sessionId = p.session_id;
    this.root = p.cwd || process.cwd();
    this.inventory = Inventory.for(this.root).scan();
    this.pendingLabels = [];
    this.labelCounts.clear();
    this.lensAnswers.clear();
    this.awaitingResume = null;
    const districts = this.inventory.districts();
    this.log("bound to claude session", p.session_id, "repo", this.root, "districts", districts.map((d) => `${d.id}:${d.files.length}`));
    this.city.reset({
      provider: "claude",
      sessionId: p.session_id,
      task: event === "UserPromptSubmit" ? clip(p.prompt) : "",
      repo: this.inventory.repoName,
      districts,
      root: this.inventory.root,
    });
    this.city.spawn(PARENT, "parent", "Parent");
    return true;
  }

  _labelFor(agentType) {
    const base = this.pendingLabels.shift() || agentType || "Worker";
    const n = (this.labelCounts.get(base) || 0) + 1;
    this.labelCounts.set(base, n);
    return n > 1 ? `${base} ${n}` : base;
  }

  _preTool(p, agentId) {
    const tool = p.tool_name;
    const input = p.tool_input || {};
    if (tool === "AskUserQuestion") return this._question(p, agentId);
    if (SPAWN_TOOLS.has(tool)) {
      if (input.description) this.pendingLabels.push(String(input.description));
      this.city.activity(agentId, { action: "think", detail: "delegating: " + clip(input.description) });
      return undefined;
    }
    if (EDIT_TOOLS.has(tool) || READ_TOOLS.has(tool)) {
      agentFile(this.city, this.inventory, agentId, agentId === PARENT, this._rel(input), EDIT_TOOLS.has(tool) ? "edit" : "read");
      return undefined;
    }
    if (tool === "Bash") {
      this.city.activity(agentId, { action: "run", detail: clip(input.command) });
      return undefined;
    }
    return undefined;
  }

  _rel(input) {
    input = input || {};
    return relativeToRepo(this.root, input.file_path || input.notebook_path || input.path);
  }

  async _question(p, agentId) {
    const questions = (p.tool_input && p.tool_input.questions) || [];
    const q = questions[0];
    if (!q) return undefined;
    const requestId = p.tool_use_id || `ask-${Date.now()}`;
    const options = (q.options || []).map((o) => String(o.label));
    const lensCanAnswer =
      questions.length === 1 && !q.multiSelect && options.length <= MAX_LENS_OPTIONS && this.lensConnected();

    if (!lensCanAnswer) {
      // Observation only: the normal terminal prompt appears.
      this.city.request(requestId, agentId, q.question, options, "terminal");
      return undefined;
    }

    // Like "Other" in the terminal, the session takes an answer in the user's own words.
    const pending = this.city.request(requestId, agentId, q.question, options, "lens", { freeText: true });
    let timer;
    const timeout = new Promise((resolve) => (timer = setTimeout(() => resolve(null), LENS_ANSWER_WAIT_MS)));
    const answer = await Promise.race([pending, timeout]);
    clearTimeout(timer);
    if (answer == null) {
      this.city.fallBackToTerminal(requestId);
      return undefined;
    }
    this.lensAnswers.set(requestId, answer);
    this.log("returning lens answer to claude session", this.sessionId, requestId, answer);
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        permissionDecisionReason: "Answered in Thinking Glasses",
        updatedInput: { questions, answers: { [q.question]: answer } },
      },
    };
  }

  /** PostToolUse for AskUserQuestion: the session now holds an answer. */
  _questionAnswered(p) {
    const requestId = p.tool_use_id;
    const sent = this.lensAnswers.get(requestId);
    if (sent !== undefined) {
      // Compare as JSON text, so quotes in a spoken or typed answer still match.
      const echoed = JSON.stringify(p.tool_response || "").includes(JSON.stringify(sent).slice(1, -1));
      this.log("claude session reports answer", requestId, "lensAnswer", sent, "echoedBySession", echoed);
      // "Sent" is only claimed when the session's own tool result carries the Lens answer.
      if (echoed) this.city.ack(requestId, sent);
    } else {
      this.log("claude session reports terminal answer", requestId);
    }
    this.awaitingResume = requestId;
  }
}

function isHarnessNotice(prompt) {
  return /^\s*<[a-z-]+>/.test(String(prompt || ""));
}

function clip(s, n = 80) {
  if (!s) return "";
  const t = String(s).replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

module.exports = { ClaudeAdapter };
