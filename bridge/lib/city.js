// Provider-neutral session state. Adapters (Claude Code, Codex, simulation,
// repo watcher) call these methods; the City turns them into PROTOCOL.md
// events, keeps the last known state for reconnecting Lenses, throttles
// district moves and guarantees that an answer is delivered to its request at
// most once.
const MOVE_DWELL_MS = 4000;
const MAX_FREE_TEXT = 1000; // characters of a spoken or typed answer
const LEGACY_MAX_FILES = 4; // v1 `buildings`: files shown per building

const clone = (x) => JSON.parse(JSON.stringify(x));

class City {
  constructor(emit, log, now = () => Date.now()) {
    this.emit = emit;
    this.log = log;
    this.now = now;
    this.sessionId = null;
    this.session = null;
    this.root = null; // absolute repo root of the current session (not sent)
    this.agents = new Map(); // agentId -> {agentId, role, label, building, action, file, path, tier, lines, module, detail, done, lastMoveAt, pendingMove, timer}
    this.requests = new Map(); // requestId -> {requestId, agentId, question, options, replyChannel, state, answer, resolve}
    this.buildings = []; // v1 (legacy) sessions only
    this.districts = []; // v2 sessions: [{id, name, path, lot, side, files: [{path, name, plot, tier, lines}]}]
    this.v2 = false;
  }

  /**
   * v2: reset({provider, sessionId, task, repo, districts, root?})
   * v1 (legacy, used by --simulate): reset({provider, sessionId, task, buildings})
   */
  reset({ provider, sessionId, task, repo, districts, buildings, root }) {
    for (const a of this.agents.values()) clearTimeout(a.timer);
    for (const r of this.requests.values()) if (r.resolve) r.resolve(null);
    this.agents.clear();
    this.requests.clear();
    this.sessionId = sessionId;
    this.root = root || null;
    this.provider = provider;
    this.v2 = Array.isArray(districts);
    if (this.v2) {
      this.districts = clone(districts).map((d) => ({ ...d, files: d.files || [] }));
      this.buildings = [];
      this.session = { type: "session_start", provider, sessionId, task: task || "", repo: repo || "", districts: this.districts, buildings: [] };
    } else {
      this.districts = [];
      this.buildings = (buildings || []).map((b) => ({ id: b.id, name: b.name, files: (b.files || []).slice(0, LEGACY_MAX_FILES) }));
      this.session = { type: "session_start", provider, sessionId, task: task || "", buildings: this.buildings };
    }
    this.emit(this._sessionEvent());
    if (this.onReset) this.onReset({ root: this.root, provider, sessionId });
  }

  _sessionEvent() {
    return clone(this.session);
  }

  /** Events that rebuild the current state in a Lens that just (re)connected. */
  snapshot() {
    if (!this.session) return [];
    const out = [this._sessionEvent()];
    for (const a of this.agents.values()) {
      out.push(this._spawnEvent(a));
      out.push(this._activityEvent(a));
      if (a.done) out.push({ type: "agent_done", agentId: a.agentId, outcome: a.outcome || "success" });
    }
    for (const r of this.requests.values()) {
      if (r.state === "resumed") continue;
      out.push(this._requestEvent(r));
      if (r.state === "acked") out.push({ type: "input_ack", requestId: r.requestId, answer: r.answer });
    }
    return out;
  }

  // ---- the map (v2) --------------------------------------------------------
  _district(id) {
    return this.districts.find((d) => d.id === id) || null;
  }

  _hasFile(districtId, path) {
    const d = this._district(districtId);
    return !!(d && d.files.some((f) => f.path === path));
  }

  addDistrict(district) {
    if (!this.v2 || !district || this._district(district.id)) return;
    const d = { ...clone(district), files: clone(district.files || []) };
    this.districts.push(d);
    this.emit({ type: "district_added", district: clone(d) });
  }

  /** A new building. `side` is the district's grid size after placing it (it may have grown). */
  addFile(districtId, file, side) {
    const d = this._district(districtId);
    if (!this.v2 || !d || !file) return this.log("file_added for unknown district ignored", districtId, file && file.path);
    const entry = { path: file.path, name: file.name, plot: file.plot, tier: file.tier, lines: file.lines };
    const i = d.files.findIndex((f) => f.path === file.path);
    if (i >= 0) d.files[i] = entry;
    else d.files.push(entry);
    if (Number.isInteger(side) && side > d.side) d.side = side;
    this.emit({ type: "file_added", district: districtId, file: { ...entry }, side: d.side });
  }

  /** A file changed on disk with no agent attributed. */
  touchFile(districtId, path, kind, tier, lines) {
    const d = this._district(districtId);
    const f = d && d.files.find((x) => x.path === path);
    if (!f) return this.log("file_touch for unknown file ignored", districtId, path);
    f.tier = tier;
    f.lines = lines;
    this.emit({ type: "file_touch", district: districtId, path, kind, tier, lines });
  }

  removeFile(districtId, path) {
    const d = this._district(districtId);
    if (!d) return;
    const i = d.files.findIndex((f) => f.path === path);
    if (i < 0) return;
    d.files.splice(i, 1);
    this.emit({ type: "file_removed", district: districtId, path });
  }

  /** Keep the stored map in step with an agent's edit (tier/lines), without an extra event. */
  _syncFile(districtId, path, tier, lines) {
    const d = this._district(districtId);
    const f = d && d.files.find((x) => x.path === path);
    if (f && Number.isInteger(tier)) {
      f.tier = tier;
      f.lines = lines;
    }
  }

  // ---- figures ---------------------------------------------------------------
  /** `info`: optional {task, model, modelScope} ("agent" = this agent's own model, "session" = the session default). */
  spawn(agentId, role, label, info = {}) {
    if (this.agents.has(agentId)) return; // stable identity: never duplicate a figure
    const a = { agentId, role, label, task: info.task || "", model: info.model || "", modelScope: info.model ? info.modelScope || "" : "", building: "square", action: "think", file: null, path: null, tier: null, lines: null, module: null, detail: null, done: false, outcome: "success", lastMoveAt: 0, pendingMove: null, timer: null };
    this.agents.set(agentId, a);
    this.emit(this._spawnEvent(a));
  }

  _spawnEvent(a) {
    const e = { type: "agent_spawn", agentId: a.agentId, role: a.role, label: a.label };
    if (a.task) e.task = a.task;
    if (a.model) {
      e.model = a.model;
      e.modelScope = a.modelScope;
    }
    return e;
  }

  /** A fact about an agent became known later (its task, its model). */
  info(agentId, { task, model, modelScope } = {}) {
    const a = this.agents.get(agentId);
    if (!a) return;
    const e = { type: "agent_info", agentId };
    if (task && task !== a.task) {
      a.task = task;
      e.task = task;
    }
    if (model && (model !== a.model || (modelScope || "") !== a.modelScope)) {
      a.model = model;
      a.modelScope = modelScope || "";
      e.model = model;
      e.modelScope = a.modelScope;
    }
    if (e.task || e.model) this.emit(e);
  }

  /**
   * `building` is a district id (v2), a building id (v1) or "square"; null/undefined keeps the
   * figure where it is. Moving between files of the same district is not a move.
   */
  activity(agentId, { building, action, file, path, tier, lines, module, detail }) {
    const a = this.agents.get(agentId);
    if (!a) return;
    a.done = false;
    const target = building || a.building; // no attributable place: stay put
    const next = {
      building: target, action, file: file || null, path: path || null,
      tier: Number.isInteger(tier) ? tier : null, lines: Number.isInteger(lines) ? lines : null,
      module: module || null, detail: detail || null,
    };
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
    if (this.v2) {
      if (a.path) this._syncFile(a.building, a.path, a.tier, a.lines);
    } else if (next.file && next.action === "edit") {
      this._legacyTouchFile(next.building, next.file);
    }
    this.emit(this._activityEvent(a));
  }

  _activityEvent(a) {
    const e = { type: "agent_activity", agentId: a.agentId, building: a.building, action: a.action };
    // v2: a path is only ever sent while its building exists (file_added came first).
    const pathOk = a.path && (!this.v2 || this._hasFile(a.building, a.path));
    if (a.file && (!a.path || pathOk)) e.file = a.file;
    if (pathOk) {
      e.path = a.path;
      if (Number.isInteger(a.tier)) e.tier = a.tier;
      if (Number.isInteger(a.lines)) e.lines = a.lines;
    }
    if (a.module) e.module = a.module;
    if (a.detail) e.detail = a.detail;
    return e;
  }

  /** v1 only: the building's file list, most recent edit first. */
  _legacyTouchFile(buildingId, file) {
    const b = this.buildings.find((x) => x.id === buildingId);
    if (!b) return;
    const name = file.split("/").pop();
    if (b.files[0] === name) return;
    b.files = [name, ...b.files.filter((f) => f !== name)].slice(0, LEGACY_MAX_FILES);
    this.emit({ type: "building_files", building: b.id, files: b.files });
  }

  // ---- requests --------------------------------------------------------------
  /**
   * Raise a hand. Resolves with the answer the Lens chose, or null when the
   * request is cleared without a Lens answer.
   */
  request(requestId, agentId, question, options, replyChannel, { freeText = false } = {}) {
    if (this.requests.has(requestId)) return Promise.resolve(null);
    const r = { requestId, agentId, question, options, replyChannel, freeText: !!freeText, state: "pending", answer: null, resolve: null };
    this.requests.set(requestId, r);
    const p = new Promise((resolve) => (r.resolve = resolve));
    this.emit(this._requestEvent(r));
    return p;
  }

  _requestEvent(r) {
    const e = { type: "input_request", requestId: r.requestId, agentId: r.agentId, question: r.question, options: r.options, replyChannel: r.replyChannel };
    // Only present when the session takes an answer in the user's own words.
    if (r.freeText && r.replyChannel === "lens") e.freeText = true;
    return e;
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
    if (!r.options.includes(answer)) {
      // The user's own words, spoken or typed in the Lens.
      answer = String(answer).replace(/\s+/g, " ").trim().slice(0, MAX_FREE_TEXT);
      if (!r.freeText || answer === "") return this.log("answer is not one of the options, ignored", requestId, answer);
    }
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

  /** `outcome`: "success" (default), "failed" or "cancelled". */
  done(agentId, outcome = "success") {
    const a = this.agents.get(agentId);
    if (!a || a.done) return;
    a.done = true;
    a.outcome = outcome;
    this.emit({ type: "agent_done", agentId, outcome });
  }

  /** An observed repository operation and its result. Not kept: a reconnecting Lens must not replay it. */
  repoOp(op, ok, { remote = "", district = "" } = {}) {
    this.emit({ type: "repo_op", op, ok: !!ok, remote, district });
  }

  end() {
    if (!this.session) return;
    this.emit({ type: "session_end", sessionId: this.sessionId });
  }
}

module.exports = { City, MOVE_DWELL_MS, MAX_FREE_TEXT };
