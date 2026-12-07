// Claude Code adapter. Claude Code POSTs its hook payloads here (http hooks,
// see hooks/claude-settings.example.json). One session is observed at a time.
//
// Attribution: a hook payload carries `agent_id` when the tool call was made
// inside a subagent; without it the call belongs to the parent.
const { Inventory, relativeToRepo } = require("./inventory");
const { agentFile, agentFileDone } = require("./files");
const { gitOpOf } = require("./ops");
const { TranscriptModels, subagentTranscriptPath } = require("./transcript");
const { storeImages, describeContext, pictureWords, sourcePhrase, deliveredWhat } = require("./capture");

const PARENT = "parent";
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const READ_TOOLS = new Set(["Read", "Grep", "Glob"]);
const SPAWN_TOOLS = new Set(["Agent", "Task"]);
const LENS_ANSWER_WAIT_MS = 9 * 60 * 1000; // stays under the 600 s hook timeout
const MAX_LENS_OPTIONS = 4; // AskUserQuestion offers 2-4 options; the card shows up to four
const MODEL_RECHECK_MS = 1500; // a reply reaches the transcript shortly after its hook

class ClaudeAdapter {
  /** `holdStopMs`: keep each finished turn open this long so a Lens instruction can start the next one. */
  constructor(city, log, { lensConnected, holdStopMs = 0, onInstruction = null }) {
    this.city = city;
    this.log = log;
    this.lensConnected = lensConnected;
    this.holdStopMs = holdStopMs;
    this.onInstruction = onInstruction || (() => {}); // (id, state, text, detail)
    this.model = ""; // the session's model, "" until known
    this.transcriptModel = ""; // the newest model the session transcript showed
    this.transcripts = new TranscriptModels();
    this.transcriptPath = ""; // the session's transcript, from the latest hook
    this.recheckTimer = null;
    this.workers = new Map(); // agentId -> {fromCall, own, sessionFilled, transcript}
    this.busy = false; // between a prompt and the Stop that ends its turn
    this.queued = []; // instructions waiting for the turn to end: [{id, text, room}]
    this.heldStop = null; // resolver of a Stop hook kept open for an instruction
    this.sessionId = null;
    this.root = null;
    this.inventory = null;
    this.pendingSpawns = []; // {description, model} from the parent's Agent tool calls, oldest first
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

    this._noteModels(p, event, agentId);

    switch (event) {
      case "UserPromptSubmit":
        this.busy = true;
        if (!isHarnessNotice(p.prompt)) this.city.info(PARENT, { task: clip(p.prompt, 60) });
        // Harness notices (e.g. a finished background subagent) also arrive as prompts.
        this.city.activity(PARENT, { building: "square", action: "think", detail: isHarnessNotice(p.prompt) ? "" : clip(p.prompt) });
        return undefined;
      case "SubagentStart": {
        const pending = this.pendingSpawns.shift() || {};
        const label = this._labelFor(pending.description || p.agent_type);
        const { model, modelScope } = workerModel(pending.model, this._subagentModel(p, agentId), this.model);
        this.workers.set(agentId, { fromCall: !!pending.model, own: !pending.model && modelScope === "agent", sessionFilled: modelScope === "session" });
        this.city.spawn(agentId, "worker", label, { task: pending.description || "", model, modelScope });
        return undefined;
      }
      case "SubagentStop":
        this.city.done(agentId);
        return undefined;
      case "PreToolUse":
        if (agentId === PARENT) this.busy = true; // also covers a session joined mid-turn
        return this._preTool(p, agentId);
      case "PostToolUse":
        if (p.tool_name === "AskUserQuestion") this._questionAnswered(p);
        else if (EDIT_TOOLS.has(p.tool_name)) agentFileDone(this.city, this.inventory, agentId, this._rel(p.tool_input));
        else if (p.tool_name === "Bash") this._gitOp(p, true);
        return undefined;
      case "PostToolUseFailure":
        if (p.tool_name && p.tool_name !== "Bash") return undefined;
        // A failed command is activity, never a request for a decision.
        this.city.activity(agentId, { action: "run", detail: "failed: " + clip(p.tool_input && p.tool_input.command) });
        this._gitOp(p, false);
        return undefined;
      case "Stop":
        return this._stop(p);
      case "SessionEnd":
        this._releaseStop(undefined);
        clearTimeout(this.recheckTimer);
        this.recheckTimer = null;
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
    this.pendingSpawns = [];
    this.labelCounts.clear();
    this.model = "";
    this.transcriptModel = "";
    this.transcripts = new TranscriptModels();
    this.transcriptPath = "";
    clearTimeout(this.recheckTimer);
    this.recheckTimer = null;
    this.workers.clear();
    this.busy = false;
    this.queued = [];
    this._releaseStop(undefined);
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

  // ---- which model each agent runs on ----------------------------------------
  //
  // Sources, most direct first: SessionStart's `model` (a command hook, see the
  // example settings), PostModelSwitch's `to_model`, and the newest assistant
  // entry of the transcript every hook payload names. A worker's model comes from
  // its Agent call, else from its own transcript, else it is the session's model
  // labelled as the session default. Nothing known: no model is sent.

  _noteModels(p, event, agentId) {
    if (p.transcript_path) this.transcriptPath = p.transcript_path;
    const reported = event === "SessionStart" ? p.model : event === "PostModelSwitch" ? p.to_model : "";
    if (reported) {
      this._setSessionModel(String(reported), event);
      // What the transcript shows now predates this report: only a later reply may change it.
      this.transcriptModel = this.transcripts.latest(p.transcript_path, { sidechain: false });
    } else {
      this._sessionFromTranscript();
    }
    if (agentId !== PARENT && event !== "SubagentStart") this._noteWorkerModel(p, agentId);
    this._recheckSoon();
  }

  _sessionFromTranscript() {
    const fromTranscript = this.transcripts.latest(this.transcriptPath, { sidechain: false });
    // The transcript only moves the model when its own newest reply changed model.
    if (fromTranscript && fromTranscript !== this.transcriptModel) {
      this.transcriptModel = fromTranscript;
      this._setSessionModel(fromTranscript, "transcript");
    }
  }

  /**
   * Claude Code writes a reply to the transcript a moment after the hook that
   * reports its tool call, so while a model is still unknown, look once more
   * shortly afterwards instead of waiting for the next hook.
   */
  _recheckSoon() {
    if (this.recheckTimer) return;
    const waiting = () => !this.model || [...this.workers.values()].some((w) => !w.fromCall && !w.own);
    if (!this.sessionId || !waiting()) return;
    const sessionId = this.sessionId;
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = null;
      if (this.sessionId !== sessionId) return;
      this._sessionFromTranscript();
      for (const id of this.workers.keys()) this._noteWorkerModel({ transcript_path: this.transcriptPath }, id);
    }, MODEL_RECHECK_MS);
    if (this.recheckTimer.unref) this.recheckTimer.unref();
  }

  _setSessionModel(model, source) {
    if (!model || model === this.model) return;
    this.model = model;
    this.log("claude model", model, "from", source);
    // The parent is the session's main thread; labelled "session" like the Codex parent.
    this.city.info(PARENT, { model, modelScope: "session" });
    // Workers that started before any model was known get the session default.
    for (const [id, w] of this.workers) if (!w.fromCall && !w.own && !w.sessionFilled) {
      w.sessionFilled = true;
      this.city.info(id, { model, modelScope: "session" });
    }
  }

  /** A worker without a model from its Agent call: its own transcript, once it has replied. */
  _noteWorkerModel(p, agentId) {
    const w = this.workers.get(agentId);
    if (!w || w.fromCall) return;
    if (!p.agent_transcript_path && w.transcript) p = { ...p, agent_transcript_path: w.transcript };
    else if (p.agent_transcript_path) w.transcript = p.agent_transcript_path;
    const model = this._subagentModel(p, agentId);
    if (!model) return;
    w.own = true;
    this.city.info(agentId, { model, modelScope: "agent" });
  }

  _subagentModel(p, agentId) {
    const file = p.agent_transcript_path || subagentTranscriptPath(p.transcript_path, agentId);
    return file ? this.transcripts.latest(file) : "";
  }

  _labelFor(name) {
    const base = name || "Worker";
    const n = (this.labelCounts.get(base) || 0) + 1;
    this.labelCounts.set(base, n);
    return n > 1 ? `${base} ${n}` : base;
  }

  _preTool(p, agentId) {
    const tool = p.tool_name;
    const input = p.tool_input || {};
    if (tool === "AskUserQuestion") return this._question(p, agentId);
    if (SPAWN_TOOLS.has(tool)) {
      this.pendingSpawns.push({ description: input.description ? String(input.description) : "", model: input.model ? String(input.model) : "" });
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

  /** A finished shell command that was a git push / pull / clone / commit. */
  _gitOp(p, ok) {
    const op = gitOpOf(p.tool_input && p.tool_input.command);
    if (op) this.city.repoOp(op.op, ok, { remote: op.remote });
  }

  // ---- instructions from the Lens ---------------------------------------------
  //
  // Claude Code has no call that starts a turn in a terminal session from
  // outside. What it does have is the Stop hook: answering it with
  // {decision: "block", reason} makes the session carry on with `reason`.
  // So an instruction is delivered when a turn ends: at once if a Stop is being
  // held open (`holdStopMs`), at the next Stop if the session is working, and
  // otherwise it is handed back to be typed in the terminal.

  /**
   * -> "sent" | "queued" | "handoff" | "failed"
   * `capture`: {images: [{kind, data, width, height}], context} from lib/capture's checkCapture, or null.
   */
  instruct(id, text, capture = null) {
    const extra = capture && (capture.images.length || capture.context) ? capture : null;
    const notPassed = extra ? " The pictures and measurements were not passed on." : "";
    if (!this.sessionId) return this._status(id, "handoff", text, "No Claude session is attached. Type it in the terminal." + notPassed);
    if (!this.heldStop && !this.busy) {
      return this._status(id, "handoff", text, "Claude is idle and cannot be started from here. Type it in the terminal." + notPassed);
    }
    let room = null;
    if (extra) {
      try {
        room = { images: storeImages(this.root, id, extra.images), context: extra.context };
      } catch (e) {
        return this._status(id, "failed", text, "The pictures could not be saved in the project: " + String(e && e.message ? e.message : e));
      }
    }
    const what = room ? deliveredWhat(room.images, room.context) : "";
    if (this.heldStop) {
      this._status(id, "sent", text, what ? `Claude is starting on it, ${what}.` : "Claude is starting on it.");
      this._releaseStop(continueWith(text, room));
      return "sent";
    }
    this.queued.push({ id, text, room });
    return this._status(id, "queued", text, what ? `Claude gets it, ${what}, when its current turn ends.` : "Claude gets it when its current turn ends.");
  }

  _status(id, state, text, detail) {
    this.log("instruction", id, state, text);
    this.onInstruction(id, state, text, detail);
    return state;
  }

  /**
   * The held Stop hook's request went away unanswered (the Claude process exited or was
   * killed): nothing is listening, so later instructions must not be reported as sent.
   */
  stopHookGone() {
    if (!this.heldStop) return;
    this.log("claude held Stop dropped: the session's hook request closed");
    this._releaseStop(undefined);
  }

  _releaseStop(output) {
    const held = this.heldStop;
    this.heldStop = null;
    if (held) {
      clearTimeout(held.timer);
      held.resolve(output);
    }
  }

  async _stop(p) {
    const next = this.queued.shift();
    if (next) {
      const what = next.room ? deliveredWhat(next.room.images, next.room.context) : "";
      this._status(next.id, "sent", next.text, what ? `Claude is starting on it, ${what}.` : "Claude is starting on it.");
      return continueWith(next.text, next.room);
    }
    this.busy = false;
    this.city.activity(PARENT, { building: "square", action: "idle" });
    if (!(this.holdStopMs > 0) || !this.lensConnected()) return undefined;
    // Keep the turn's end open for a while: an instruction confirmed in the Lens starts the next turn.
    this._releaseStop(undefined);
    const output = await new Promise((resolve) => {
      const timer = setTimeout(() => this._releaseStop(undefined), this.holdStopMs);
      this.heldStop = { resolve, timer };
    });
    if (output) {
      this.busy = true;
      this.city.activity(PARENT, { building: "square", action: "think", detail: "new instruction" });
    }
    return output;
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

/**
 * The Stop hook answer that makes the session carry on with an instruction.
 * `room`: {images: [{kind, path, width, height}], context} when the wearer marked
 * something in the room, else null (and the wording is exactly the plain one).
 */
function continueWith(text, room = null) {
  // Claude reads this as hook feedback, so it says plainly who is asking and through what.
  const opening = `The user has just confirmed a new instruction for you in Thinking Glasses, the companion app this session reports to through its hooks. Their instruction: "${text}"`;
  const closing = "Please carry it out now as their next request.";
  if (!room) return { decision: "block", reason: `${opening} ${closing}` };
  const parts = [opening];
  if (room.images.length) {
    parts.push(
      `They asked this about something they are looking at, and sent ${room.images.length === 1 ? "a picture" : "pictures"} from ${sourcePhrase(room.context)}. ` +
        `Before you answer or change anything, open ${room.images.length === 1 ? "this image" : "each of these images"} with the Read tool and look at it: ${pictureWords(room.images).join("; ")}.`
    );
  } else {
    parts.push("They asked this about something they are looking at; no picture came with it, only what the Lens measured.");
  }
  parts.push(...describeContext(room.context));
  parts.push(closing);
  return { decision: "block", reason: parts.join(" ") };
}

/**
 * A worker's model and whose it is: the model its Agent call named, else the one
 * its own transcript shows, else the session's model labelled as the default.
 */
function workerModel(callModel, ownModel, sessionModel) {
  if (callModel) return { model: callModel, modelScope: "agent" };
  if (ownModel) return { model: ownModel, modelScope: "agent" };
  if (sessionModel) return { model: sessionModel, modelScope: "session" };
  return { model: "", modelScope: "" };
}

function isHarnessNotice(prompt) {
  return /^\s*<[a-z-]+>/.test(String(prompt || ""));
}

function clip(s, n = 80) {
  if (!s) return "";
  const t = String(s).replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

module.exports = { ClaudeAdapter, workerModel, continueWith };
