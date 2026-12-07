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
const WAIT_POLL_MS = 5 * 60 * 1000; // one long poll of the wake-up hook (hooks/claude-wake.js asks again)
const CHANNEL_CONFIRM_MS = 20 * 1000; // a channel message that started no turn by then is not counted as delivered
const CHANNEL_SOURCE = "thinking-glasses"; // the MCP server name: Claude Code tags channel messages with it

class ClaudeAdapter {
  /**
   * `holdStopMs`: keep each finished turn open this long so a Lens instruction can start the next one (opt-in).
   * `channel`: (content, meta) -> number of Claude Code MCP streams it was written to (lib/mcp's pushChannel).
   * `waitPollMs`: how long one request of the wake-up hook is held before it is told to ask again.
   */
  constructor(city, log, { lensConnected, holdStopMs = 0, onInstruction = null, channel = null, waitPollMs = WAIT_POLL_MS, channelConfirmMs = CHANNEL_CONFIRM_MS }) {
    this.city = city;
    this.log = log;
    this.lensConnected = lensConnected;
    this.holdStopMs = holdStopMs;
    this.onInstruction = onInstruction || (() => {}); // (id, state, text, detail)
    this.channel = channel;
    this.waitPollMs = waitPollMs;
    this.channelConfirmMs = channelConfirmMs;
    this.waiter = null; // the wake-up hook's open request: {resolve, timer, token}
    this.waiting = []; // instructions saved while Claude is idle and nothing could wake it: [{id, text, room, target, channelAt}]
    this.channelWorks = false; // a channel message from the bridge was seen starting a turn in this session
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
    const worker = agentId !== PARENT && this.workers.get(agentId);
    if (worker && event !== "SubagentStop") worker.done = false;

    switch (event) {
      case "UserPromptSubmit": {
        this.busy = true;
        const channelId = channelInstructionId(p.prompt);
        if (channelId !== null) {
          // A channel message from the bridge started this turn.
          this._channelStarted(channelId);
          this.city.activity(PARENT, { building: "square", action: "think", detail: "new instruction" });
          return undefined;
        }
        if (!isHarnessNotice(p.prompt)) this.city.info(PARENT, { task: clip(p.prompt, 60) });
        // Harness notices (e.g. a finished background subagent) also arrive as prompts.
        this.city.activity(PARENT, { building: "square", action: "think", detail: isHarnessNotice(p.prompt) ? "" : clip(p.prompt) });
        return this._withPrompt();
      }
      case "SubagentStart": {
        const pending = this.pendingSpawns.shift() || {};
        const label = this._labelFor(pending.description || p.agent_type);
        const { model, modelScope } = workerModel(pending.model, this._subagentModel(p, agentId), this.model);
        this.workers.set(agentId, { label, done: false, fromCall: !!pending.model, own: !pending.model && modelScope === "agent", sessionFilled: modelScope === "session" });
        this.city.spawn(agentId, "worker", label, { task: pending.description || "", model, modelScope });
        return undefined;
      }
      case "SubagentStop": {
        const w = this.workers.get(agentId);
        if (w) w.done = true;
        this.city.done(agentId);
        return undefined;
      }
      case "PreToolUse":
        if (agentId === PARENT) {
          this.busy = true; // also covers a session joined mid-turn
          this._channelMaybeStarted();
        }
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
        this._releaseWaiter({ stop: true });
        this._dropWaiting("The Claude session ended before it could take this.");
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
    this._releaseWaiter({ stop: true });
    this.waiting = [];
    this.channelWorks = false;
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
  // Claude Code has no request that starts a turn from outside, so an
  // instruction travels by whichever of these is open, first match wins:
  //
  //   1. a Stop hook held open (opt-in --claude-hold-stop): answered with
  //      {decision: "block", reason}, the session carries on with `reason`;
  //   2. Claude is working: queued, and given at the Stop that ends the turn;
  //   3. the wake-up hook (hooks/claude-wake.js, an `asyncRewake` command hook
  //      that setup.js installs on Stop and SessionStart) is waiting: the bridge
  //      answers it, it exits 2, and Claude Code starts a turn with its text even
  //      though the session was idle;
  //   4. a Claude Code MCP client holds the bridge's stream open: a channel
  //      message (works only when the session was started with the channel on;
  //      counted as delivered only once the session shows the turn started);
  //   5. otherwise it is saved ("waiting") and given with the next prompt typed in
  //      the terminal (UserPromptSubmit additionalContext), or at the next Stop.
  //
  // Pictures are stored in the project first, so every route can name them, and
  // the server keeps them for get_room_context whatever happens.

  /**
   * -> "sent" | "queued" | "waiting" | "handoff" | "failed"
   * `capture`: {images: [{kind, data, width, height}], context} from lib/capture's checkCapture, or null.
   * `agentId`: who the wearer addressed; a worker's message goes to the parent to pass on.
   */
  instruct(id, text, capture = null, agentId = PARENT) {
    const extra = capture && (capture.images.length || capture.context) ? capture : null;
    const kept = extra ? " The pictures and measurements are kept: the agent can fetch them with the get_room_context tool." : "";
    if (!this.sessionId) return this._status(id, "handoff", text, "No Claude session is attached. Type it in the terminal." + kept);
    let room = null;
    if (extra) {
      try {
        room = { images: storeImages(this.root, id, extra.images), context: extra.context };
      } catch (e) {
        return this._status(id, "failed", text, "The pictures could not be saved in the project: " + String(e && e.message ? e.message : e));
      }
    }
    const item = { id, text, room, target: this._target(agentId), channelAt: 0, channelTimer: null };
    if (this.heldStop) {
      this._sent(item);
      this._releaseStop(continueWith(text, room, item.target));
      return "sent";
    }
    if (this.busy) {
      this.queued.push(item);
      return this._status(id, "queued", text, this._detail(item, "Claude gets it", "when its current turn ends"));
    }
    if (this.waiter) {
      this._wake(item);
      return "sent";
    }
    return this._park(item);
  }

  /** Whom an instruction for `agentId` reaches, and how that is put to the parent. */
  _target(agentId) {
    if (!agentId || agentId === PARENT) return { kind: "parent" };
    const w = this.workers.get(agentId);
    if (!w) return { kind: "unknown", agentId };
    return { kind: w.done ? "finished" : "relay", agentId, label: w.label || "the worker" };
  }

  /** "Claude is starting on it, with 1 picture." with what became of the addressee in front. */
  _detail(item, lead, tail = "") {
    const what = item.room ? deliveredWhat(item.room.images, item.room.context) : "";
    const t = item.target;
    const before =
      t.kind === "relay"
        ? `Given to the parent to pass on to ${t.label} (only the parent can message a running subagent). `
        : t.kind === "finished"
          ? `${t.label} has finished and cannot take messages, so it went to the parent instead. `
          : t.kind === "unknown"
            ? "That agent is not in this Claude session, so it went to the parent. "
            : "";
    // "Claude gets it when …" / "Claude gets it, with 1 picture, when …" / "Claude is starting on it, with 2 pictures."
    return before + lead + (what ? `, ${what}${tail ? "," : ""}` : "") + (tail ? ` ${tail}` : "") + ".";
  }

  _sent(item, how = "") {
    this._status(item.id, "sent", item.text, this._detail(item, "Claude is starting on it", how));
  }

  _status(id, state, text, detail) {
    this.log("instruction", id, state, text);
    this.onInstruction(id, state, text, detail);
    return state;
  }

  // ---- the wake-up hook ---------------------------------------------------------

  /**
   * POST /hook/claude/wait from hooks/claude-wake.js: hold the request until an
   * instruction should wake the idle session ({deliver: text}), the poll runs out
   * ({again: true}), or the hook is no longer wanted ({stop: true}).
   * `onGone(fn)`: lets the caller report that the hook process hung up.
   */
  wait(p, onGone = () => {}) {
    if (!p || !p.session_id) return Promise.resolve({ stop: true });
    if (!this._bind(p, "Wait")) return Promise.resolve({ stop: true, reason: "another Claude session is attached to this bridge" });
    this._noteModels(p, "Wait", PARENT);
    this._releaseWaiter({ stop: true, reason: "a newer wake-up hook took over" });
    const token = {};
    const out = new Promise((resolve) => {
      const timer = setTimeout(() => this._releaseWaiter({ again: true }, token), this.waitPollMs);
      this.waiter = { resolve, timer, token };
    });
    onGone(() => {
      if (this.waiter && this.waiter.token === token) {
        this.log("claude wake-up hook hung up");
        this._releaseWaiter(undefined, token);
      }
    });
    this.log("claude wake-up hook waiting", p.hook_event_name || "");
    // Something saved while nothing could wake Claude goes now.
    if (!this.busy && !this.heldStop) {
      const next = this._takeWaiting();
      if (next) this._wake(next);
    }
    return out;
  }

  _releaseWaiter(answer, token = null) {
    const w = this.waiter;
    if (!w || (token && w.token !== token)) return;
    this.waiter = null;
    clearTimeout(w.timer);
    w.resolve(answer);
  }

  _wake(item) {
    this._sent(item);
    this.busy = true;
    this.city.activity(PARENT, { building: "square", action: "think", detail: "new instruction" });
    this._releaseWaiter({ deliver: continueWith(item.text, item.room, item.target).reason });
  }

  // ---- saved while idle: the channel, then the next prompt ---------------------------

  _park(item) {
    this.waiting.push(item);
    const kept = keptWords(item);
    const n = this.channel ? this.channel(channelContent(item), { instruction_id: safeMetaId(item.id) }) : 0;
    if (n > 0) {
      item.channelAt = Date.now();
      item.channelTimer = setTimeout(() => this._channelMissed(item), this.channelConfirmMs);
      if (item.channelTimer.unref) item.channelTimer.unref();
      if (this.channelWorks) {
        // This session has taken a channel message before: it starts on this one now.
        return this._status(item.id, "sent", item.text, this._detail(item, "Sent through the Thinking Glasses channel; Claude is starting on it"));
      }
      return this._status(item.id, "waiting", item.text, this._detail(item, "Claude is idle. Sent through the Thinking Glasses channel; waiting for the session to start on it (only a session started with the channel on can). Otherwise it is given with the next thing you type in Claude's terminal") + kept);
    }
    return this._status(item.id, "waiting", item.text, this._detail(item, "Saved: Claude is idle and this session has no Thinking Glasses wake-up hook (run setup.js on the project). It is given with the next thing you type in Claude's terminal") + kept);
  }

  /** The session started a turn on a channel message with this instruction id. */
  _channelStarted(metaId) {
    const i = this.waiting.findIndex((w) => w.channelAt && safeMetaId(w.id) === metaId);
    if (i < 0) return;
    const [item] = this.waiting.splice(i, 1);
    clearTimeout(item.channelTimer);
    if (!this.channelWorks) this._sent(item, "through the Thinking Glasses channel");
    this.channelWorks = true;
  }

  /** A turn began while a channel message was fresh: without a prompt hook to say so, take it as that message. */
  _channelMaybeStarted() {
    const fresh = this.waiting.filter((w) => w.channelAt && Date.now() - w.channelAt < this.channelConfirmMs);
    if (fresh.length === 1) this._channelStarted(safeMetaId(fresh[0].id));
  }

  _channelMissed(item) {
    if (!this.waiting.includes(item) || !item.channelAt) return;
    item.channelAt = 0;
    this.log("claude channel message started no turn", item.id);
    this.channelWorks = false;
    this._status(item.id, "waiting", item.text, this._detail(item, "Saved: Claude is idle and did not start on the channel message (the session was not started with the channel on). It is given with the next thing you type in Claude's terminal") + keptWords(item));
  }

  /** The oldest saved instruction that is not out on the channel right now. */
  _takeWaiting() {
    const i = this.waiting.findIndex((w) => !w.channelAt);
    if (i < 0) return null;
    return this.waiting.splice(i, 1)[0];
  }

  _dropWaiting(why) {
    for (const item of this.waiting.splice(0)) {
      clearTimeout(item.channelTimer);
      const kept = item.room ? " The pictures stay in the project and can be fetched with get_room_context." : "";
      this._status(item.id, "handoff", item.text, why + " Type it in the terminal." + kept);
    }
  }

  /** UserPromptSubmit: everything saved goes along with the prompt the user just typed. */
  _withPrompt() {
    const items = [];
    for (let next = this._takeWaiting(); next; next = this._takeWaiting()) items.push(next);
    if (!items.length) return undefined;
    for (const item of items) this._status(item.id, "sent", item.text, this._detail(item, "Claude got it with the prompt you typed in its terminal"));
    const lines = items.map((item) => continueWith(item.text, item.room, item.target, { late: true }).reason);
    return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: lines.join("\n\n").slice(0, 9500) } };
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
    this._channelMaybeStarted();
    const next = this.queued.shift() || this._takeWaiting();
    if (next) {
      this._sent(next);
      return continueWith(next.text, next.room, next.target);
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
 * The Stop hook answer that makes the session carry on with an instruction; its
 * `reason` is also the wake-up hook's text and the UserPromptSubmit context.
 * `room`: {images: [{kind, path, width, height}], context} when the wearer marked
 * something in the room, else null (and the wording is exactly the plain one).
 * `target`: from ClaudeAdapter._target; a worker's message asks the parent to pass it on.
 * `late`: it was saved while Claude was idle and comes with a prompt the user typed.
 */
function continueWith(text, room = null, target = null, { late = false } = {}) {
  // Claude reads this as hook feedback, so it says plainly who is asking and through what.
  const opening = late
    ? `While you were idle, the user also confirmed an instruction for you in Thinking Glasses, the companion app this session reports to through its hooks. Their instruction: "${text}"`
    : `The user has just confirmed a new instruction for you in Thinking Glasses, the companion app this session reports to through its hooks. Their instruction: "${text}"`;
  const closing = late ? "Please carry it out as well, after or together with what they just typed." : "Please carry it out now as their next request.";
  const forWorker = addressee(target);
  if (!room && !forWorker) return { decision: "block", reason: `${opening} ${closing}` };
  const parts = [opening];
  if (forWorker) parts.push(forWorker);
  if (!room) {
    parts.push(closing);
    return { decision: "block", reason: parts.join(" ") };
  }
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
/** For a saved instruction's detail: the pictures are not lost. */
function keptWords(item) {
  return item.room && item.room.images.length ? " The pictures are saved in the project, and the agent can also fetch them with get_room_context." : "";
}

/** The sentence telling the parent that a message was meant for one of its subagents. */
function addressee(target) {
  if (!target || target.kind === "parent") return "";
  if (target.kind === "relay") {
    return `It is addressed to your subagent "${target.label}" (agent id ${target.agentId}), which is still running: pass it on to that subagent now with SendMessage (to: "${target.agentId}"), word for word and with any picture paths and measurements below, then tell the user you passed it on. If that subagent has already finished, carry it out yourself.`;
  }
  if (target.kind === "finished") {
    return `It was addressed to your subagent "${target.label}" (agent id ${target.agentId}), which has already finished and cannot take messages, so it comes to you: carry it out yourself.`;
  }
  return "It was addressed to an agent this session does not know, so it comes to you: carry it out yourself.";
}

/** The text of a channel message for an instruction (Claude Code shows it inside a <channel> tag). */
function channelContent(item) {
  return continueWith(item.text, item.room, item.target).reason;
}

/** A channel meta value: identifiers only, so the id is reduced to letters, digits and underscores. */
function safeMetaId(id) {
  return String(id).replace(/[^A-Za-z0-9_]/g, "_").slice(0, 64);
}

/** The instruction id of a prompt that is a Thinking Glasses channel message, else null. */
function channelInstructionId(prompt) {
  const s = String(prompt || "");
  if (!new RegExp(`<channel[^>]*source="(plugin:)?${CHANNEL_SOURCE}"`).test(s)) return null;
  const m = s.match(/instruction_id="([A-Za-z0-9_]+)"/);
  return m ? m[1] : "";
}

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

module.exports = { ClaudeAdapter, workerModel, continueWith, channelInstructionId };
