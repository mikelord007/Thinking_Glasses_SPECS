// Provider-neutral session state. Adapters (Claude Code, Codex, simulation)
// call these methods; the City turns them into PROTOCOL.md events, keeps the
// last known state for reconnecting Lenses, throttles building moves and
// guarantees that an answer is delivered to its request at most once.
const MOVE_DWELL_MS = 4000;
const { MAX_FILES } = require("./landmarks");

class City {
  constructor(emit, log, now = () => Date.now()) {
    this.emit = emit;
    this.log = log;
    this.now = now;
    this.sessionId = null;
    this.session = null;
    this.agents = new Map(); // agentId -> {agentId, role, label, building, action, file, detail, done, lastMoveAt, pendingMove, timer}
    this.requests = new Map(); // requestId -> {requestId, agentId, question, options, replyChannel, state, answer, resolve}
    this.buildings = [];
  }

  reset({ provider, sessionId, task, buildings }) {
    for (const a of this.agents.values()) clearTimeout(a.timer);
    for (const r of this.requests.values()) if (r.resolve) r.resolve(null);
    this.agents.clear();
    this.requests.clear();
    this.sessionId = sessionId;
    this.buildings = (buildings || []).map((b) => ({ id: b.id, name: b.name, files: (b.files || []).slice(0, MAX_FILES) }));
    this.session = { type: "session_start", provider, sessionId, task: task || "", buildings: this.buildings };
    this.emit(this.session);
  }

  /** Events that rebuild the current state in a Lens that just (re)connected. */
  snapshot() {
    if (!this.session) return [];
    const out = [{ ...this.session, buildings: this.buildings }];
    for (const a of this.agents.values()) {
      out.push({ type: "agent_spawn", agentId: a.agentId, role: a.role, label: a.label });
      out.push(this._activityEvent(a));
      if (a.done) out.push({ type: "agent_done", agentId: a.agentId });
    }
    for (const r of this.requests.values()) {
      if (r.state === "resumed") continue;
      out.push(this._requestEvent(r));
      if (r.state === "acked") out.push({ type: "input_ack", requestId: r.requestId, answer: r.answer });
    }
    return out;
  }

  spawn(agentId, role, label) {
    if (this.agents.has(agentId)) return; // stable identity: never duplicate a figure
    const a = { agentId, role, label, building: "square", action: "think", file: null, detail: null, done: false, lastMoveAt: 0, pendingMove: null, timer: null };
    this.agents.set(agentId, a);
    this.emit({ type: "agent_spawn", agentId, role, label });
  }

  activity(agentId, { building, action, file, module, detail }) {
    const a = this.agents.get(agentId);
    if (!a) return;
    a.done = false;
    const target = building || a.building; // no attributable place: stay put
    const next = { building: target, action, file: file || null, module: module || null, detail: detail || null };
    if (target !== a.building) {
      const wait = a.lastMoveAt + MOVE_DWELL_MS - this.now();
      if (wait > 0) {
        // Too soon to move again: remember only the latest destination.
        a.pendingMove = next;
        if (!a.timer) a.timer = setTimeout(() => this._flushMove(a), wait);
        return;
      }
      a.lastMoveAt = this.now();
    }
    a.pendingMove = null;
    this._apply(a, next);
  }

  _flushMove(a) {
    a.timer = null;
    if (!a.pendingMove) return;
    const next = a.pendingMove;
    a.pendingMove = null;
    a.lastMoveAt = this.now();
    this._apply(a, next);
  }

  _apply(a, next) {
    Object.assign(a, next);
    if (next.file && next.action === "edit") this._touchFile(next.building, next.file);
    this.emit(this._activityEvent(a));
  }

  _activityEvent(a) {
    const e = { type: "agent_activity", agentId: a.agentId, building: a.building, action: a.action };
    if (a.file) e.file = a.file;
    if (a.module) e.module = a.module;
    if (a.detail) e.detail = a.detail;
    return e;
  }

  _touchFile(buildingId, file) {
    const b = this.buildings.find((x) => x.id === buildingId);
    if (!b) return;
    const name = file.split("/").pop();
    if (b.files[0] === name) return;
    b.files = [name, ...b.files.filter((f) => f !== name)].slice(0, MAX_FILES);
    this.emit({ type: "building_files", building: b.id, files: b.files });
  }

  /**
   * Raise a hand. Resolves with the answer the Lens chose, or null when the
   * request is cleared without a Lens answer.
   */
  request(requestId, agentId, question, options, replyChannel) {
    if (this.requests.has(requestId)) return Promise.resolve(null);
    const r = { requestId, agentId, question, options, replyChannel, state: "pending", answer: null, resolve: null };
    this.requests.set(requestId, r);
    const p = new Promise((resolve) => (r.resolve = resolve));
    this.emit(this._requestEvent(r));
    return p;
  }

  _requestEvent(r) {
    return { type: "input_request", requestId: r.requestId, agentId: r.agentId, question: r.question, options: r.options, replyChannel: r.replyChannel };
  }

  /** The provider can no longer take a Lens answer for this request. */
  fallBackToTerminal(requestId) {
    const r = this.requests.get(requestId);
    if (!r || r.state !== "pending") return;
    r.replyChannel = "terminal";
    if (r.resolve) r.resolve(null);
    r.resolve = null;
    this.emit(this._requestEvent(r));
  }

  /** From the Lens. First answer for a pending Lens-channel request wins; everything else is ignored. */
  answer(requestId, answer) {
    const r = this.requests.get(requestId);
    if (!r) return this.log("answer for unknown request ignored", requestId);
    if (r.state !== "pending" || r.replyChannel !== "lens") {
      return this.log("duplicate or late answer ignored", requestId, answer);
    }
    if (!r.options.includes(answer)) return this.log("answer is not one of the options, ignored", requestId, answer);
    r.state = "answered";
    r.answer = answer;
    this.log("answer accepted once", requestId, answer);
    if (r.resolve) r.resolve(answer);
    r.resolve = null;
  }

  /** The session itself confirmed it received this answer. */
  ack(requestId, answer) {
    const r = this.requests.get(requestId);
    if (!r || r.state === "acked" || r.state === "resumed") return;
    r.state = "acked";
    r.answer = answer;
    this.emit({ type: "input_ack", requestId, answer });
  }

  /** Work visibly resumed after a request. */
  resume(requestId) {
    const r = this.requests.get(requestId);
    if (!r || r.state === "resumed") return;
    if (r.resolve) r.resolve(null);
    r.resolve = null;
    r.state = "resumed";
    this.emit({ type: "resume", requestId, agentId: r.agentId });
  }

  done(agentId) {
    const a = this.agents.get(agentId);
    if (!a || a.done) return;
    a.done = true;
    this.emit({ type: "agent_done", agentId });
  }

  end() {
    if (!this.session) return;
    this.emit({ type: "session_end", sessionId: this.sessionId });
  }
}

module.exports = { City, MOVE_DWELL_MS };
