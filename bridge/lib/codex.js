// Codex adapter. The bridge owns a `codex app-server` on a local WebSocket and
// joins as a second client; the user's own terminal UI attaches with
//   codex --remote ws://127.0.0.1:<port> -C <repo>
// (or the bridge drives one prompt itself with --codex-prompt, for unattended
// verification). Threads are the identities: the root thread is the parent,
// every thread with a parentThreadId is a worker.
//
// Written against the protocol schema of codex-cli 0.171.0
// (`codex app-server generate-ts --experimental`).
const { spawn, execFile } = require("child_process");
const http = require("http");
const WebSocket = require("ws");
const { Inventory, relativeToRepo } = require("./inventory");
const { agentFile, agentFileDone } = require("./files");
const { gitOpOf } = require("./ops");
const { storeImages, describeContext, pictureWords, sourcePhrase, deliveredWhat } = require("./capture");

const PARENT = "parent";
const MAX_LENS_OPTIONS = 4; // the card shows up to four

class CodexAdapter {
  /** `mcpUrl`: the bridge's MCP server, registered with the app-server it starts (so every thread can use it). */
  constructor(city, log, { lensConnected, port = 4500, prompt = null, cwd = null, planMode = false, onInstruction = null, mcpUrl = null }) {
    this.onInstruction = onInstruction || (() => {}); // (id, state, text, detail)
    this.mcpUrl = mcpUrl;
    this.turnActive = false; // the parent thread is in a turn
    this.activeTurns = new Map(); // threadId -> id of the turn running on it (workers too)
    this.finished = new Set(); // worker threads that completed
    this.queued = []; // instructions waiting for that turn to end: [{id, text, room}]
    this.city = city;
    this.log = log;
    this.lensConnected = lensConnected;
    this.port = port;
    this.prompt = prompt;
    this.cwd = cwd;
    this.planMode = planMode;
    this.url = `ws://127.0.0.1:${port}`;
    this.nextId = 1;
    this.waiting = new Map(); // rpc id -> {resolve, reject}
    this.threads = new Map(); // threadId -> {agentId, cwd}
    this.rootId = null;
    this.root = null;
    this.inventory = null;
    this.requests = new Map(); // rpc request id -> {requestId, answeredByLens}
    this.awaitingResume = null;
    this.labelCounts = new Map();
    this.server = null;
  }

  async start() {
    this.server = spawn("codex", appServerArgs(this.url, this.mcpUrl), { shell: true, stdio: ["ignore", "pipe", "pipe"] });
    this.server.stderr.on("data", (d) => this.log("codex app-server:", d.toString().trim().slice(0, 300)));
    this.server.on("exit", (code) => this.log("codex app-server exited", String(code)));
    await this._waitReady();
    await this._connect();
    this.log(`codex adapter ready. Attach your terminal with: codex --remote ${this.url} -C <repo>`);
    if (this.mcpUrl) this.log(`codex threads on this app-server have the Thinking Glasses MCP server (${this.mcpUrl})`);
    if (this.prompt) await this._drive();
    else this._discoverLoop();
  }

  stop() {
    if (this.ws) this.ws.close();
    if (this.server && this.server.pid) execFile("taskkill", ["/pid", String(this.server.pid), "/T", "/F"], () => {});
  }

  _waitReady() {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const probe = () => {
        http.get(`http://127.0.0.1:${this.port}/readyz`, (res) => {
          res.resume();
          if (res.statusCode === 200) resolve();
          else retry();
        }).on("error", retry);
      };
      const retry = () => (Date.now() - started > 20000 ? reject(new Error("codex app-server did not become ready")) : setTimeout(probe, 300));
      probe();
    });
  }

  _connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.on("error", (e) => { this.log("codex socket error", String(e)); reject(e); });
      this.ws.on("close", () => this.log("codex socket closed"));
      this.ws.on("message", (data) => this._onMessage(JSON.parse(data.toString())));
      this.ws.on("open", async () => {
        try {
          const init = await this.rpc("initialize", {
            clientInfo: { name: "thinking_glasses_bridge", title: null, version: "0.1.0" },
            capabilities: {
              experimentalApi: true,
              requestAttestation: false,
              optOutNotificationMethods: ["item/agentMessage/delta", "item/reasoning/textDelta", "item/reasoning/summaryTextDelta", "item/commandExecution/outputDelta"],
            },
          });
          this.log("codex initialized", init.userAgent || "");
          this._send({ method: "initialized" });
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  _send(msg) {
    this.ws.send(JSON.stringify(msg));
  }

  rpc(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this._send({ id, method, params });
    });
  }

  _onMessage(msg) {
    if (msg.id !== undefined && msg.method === undefined) {
      const w = this.waiting.get(msg.id);
      if (!w) return;
      this.waiting.delete(msg.id);
      if (msg.error) w.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else w.resolve(msg.result);
      return;
    }
    if (msg.id !== undefined) return this._onServerRequest(msg);
    this._onNotification(msg.method, msg.params || {});
  }

  // ---- session discovery -------------------------------------------------
  async _discoverLoop() {
    while (!this.rootId && this.ws.readyState === WebSocket.OPEN) {
      try {
        const loaded = await this.rpc("thread/loaded/list", {});
        const ids = loaded.data || loaded.threadIds || [];
        for (const id of ids) {
          if (this.rootId) break;
          await this._tryAdopt(id);
        }
      } catch (e) {
        this.log("codex discover error", String(e.message));
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  async _tryAdopt(threadId) {
    try {
      const res = await this.rpc("thread/resume", { threadId, excludeTurns: true });
      const thread = res.thread || { id: threadId };
      if (thread.parentThreadId) return; // a child; its root will pull it in
      this._bindRoot({ ...thread, model: res.model || thread.model });
    } catch (e) {
      // "no rollout found" until the first turn has been written; try again next round.
    }
  }

  _bindRoot(thread) {
    if (this.rootId) return;
    this.rootId = thread.id;
    this.root = thread.cwd || this.cwd || process.cwd();
    this.inventory = Inventory.for(this.root).scan();
    this.threads.set(thread.id, { agentId: PARENT });
    const districts = this.inventory.districts();
    this.log("bound to codex thread", thread.id, "repo", this.root, "districts", districts.map((d) => `${d.id}:${d.files.length}`));
    this.city.reset({
      provider: "codex",
      sessionId: thread.id,
      task: this.prompt ? clip(this.prompt) : "",
      repo: this.inventory.repoName,
      districts,
      root: this.inventory.root,
    });
    this.city.spawn(PARENT, "parent", "Parent", { task: this.prompt ? clip(this.prompt, 60) : "", model: thread.model || "", modelScope: "session" });
  }

  // ---- instructions from the Lens -------------------------------------------
  // The app-server starts a turn on a thread on request, so an instruction is a
  // new turn: at once when the parent is idle, after its current turn otherwise.

  /**
   * -> "sent" | "queued" | "handoff" | "failed"
   * `capture`: {images: [{kind, data, width, height}], context} from lib/capture's checkCapture, or null.
   * `agentId`: who the wearer addressed. A worker thread takes it itself (turn/steer while it
   * works, turn/start when idle); a finished or unknown worker's message goes to the parent.
   */
  instruct(id, text, capture = null, agentId = PARENT) {
    const extra = capture && (capture.images.length || capture.context) ? capture : null;
    if (!this.rootId) {
      return this._status(id, "handoff", text, "No Codex session is attached. Type it in the terminal." + (extra ? " The pictures and measurements were not passed on." : ""));
    }
    let room = null;
    if (extra) {
      try {
        room = { images: storeImages(this.root, id, extra.images), context: extra.context };
      } catch (e) {
        return this._status(id, "failed", text, "The pictures could not be saved in the project: " + String(e && e.message ? e.message : e));
      }
    }
    const worker = agentId && agentId !== PARENT ? this.threads.get(agentId) : null;
    if (worker && !this.finished.has(agentId)) return this._toWorker(agentId, worker.label || "the worker", id, text, room);
    const note = !agentId || agentId === PARENT ? null : worker ? "finished" : "unknown";
    const label = worker ? worker.label || "the worker" : "";
    if (note) room = { images: [], context: null, ...(room || {}), note, label };
    if (this.turnActive) {
      this.queued.push({ id, text, room });
      const what = room ? deliveredWhat(room.images, room.context) : "";
      return this._status(id, "queued", text, notePrefix(room) + (what ? `Codex gets it, ${what}, when its current turn ends.` : "Codex gets it when its current turn ends."));
    }
    this._startTurn(id, text, room);
    return "sent";
  }

  /** A running worker thread takes the message itself: steered into its turn, or a new turn of its own. */
  _toWorker(threadId, label, id, text, room) {
    const what = room ? deliveredWhat(room.images, room.context) : "";
    const input = turnInput(text, room);
    const turnId = this.activeTurns.get(threadId);
    const call = turnId ? this.rpc("turn/steer", { threadId, input, expectedTurnId: turnId }) : this.rpc("turn/start", { threadId, input });
    call
      .then(() =>
        this._status(id, "sent", text, turnId ? `Given to ${label} directly, in the work it is doing now${what ? `, ${what}` : ""}.` : `${label} is starting on it${what ? `, ${what}` : ""}.`)
      )
      .catch((e) => this._status(id, "failed", text, `${label} did not take it: ${String(e && e.message ? e.message : e)}`));
    return "sent";
  }

  _status(id, state, text, detail) {
    this.log("instruction", id, state, text);
    this.onInstruction(id, state, text, detail);
    return state;
  }

  _startTurn(id, text, room = null) {
    this.turnActive = true;
    const what = room ? deliveredWhat(room.images, room.context) : "";
    this.rpc("turn/start", { threadId: this.rootId, input: turnInput(text, room) })
      .then(() => this._status(id, "sent", text, notePrefix(room) + (what ? `Codex is starting on it, ${what}.` : "Codex is starting on it.")))
      .catch((e) => {
        this.turnActive = false;
        this._status(id, "failed", text, "Codex did not take it: " + String(e && e.message ? e.message : e));
      });
  }

  /** Unattended run: the bridge starts the thread and sends one prompt. */
  async _drive() {
    const started = await this.rpc("thread/start", { cwd: this.cwd, approvalPolicy: "never", sandbox: "workspace-write" });
    this._bindRoot({ ...started.thread, model: started.model || (started.thread && started.thread.model) });
    const params = { threadId: this.rootId, input: [{ type: "text", text: this.prompt, text_elements: [] }] };
    if (this.planMode) {
      params.collaborationMode = { mode: "plan", settings: { model: started.model, reasoning_effort: started.reasoningEffort || null, developer_instructions: null } };
    }
    await this.rpc("turn/start", params);
    this.log("codex turn started on", this.rootId);
  }

  /**
   * `thread.model`: the child's own model when the server named it (the thread's
   * `model`, a sub-agent item's resolved model, or the model its spawn requested).
   */
  async _adoptChild(thread, subscribe = true) {
    if (!thread || !thread.id) return;
    if (this.threads.has(thread.id)) return void this._childModel(thread.id, thread.model);
    const base = thread.agentNickname || thread.agentRole || "Worker";
    const n = (this.labelCounts.get(base) || 0) + 1;
    this.labelCounts.set(base, n);
    const label = n > 1 ? `${base} ${n}` : base;
    this.threads.set(thread.id, { agentId: thread.id, label });
    const model = thread.model ? String(thread.model) : "";
    this.city.spawn(thread.id, "worker", label, { model, modelScope: "agent" });
    if (!subscribe) return;
    try {
      const res = await this.rpc("thread/resume", { threadId: thread.id, excludeTurns: true });
      this._childModel(thread.id, (res && (res.model || (res.thread && res.thread.model))) || "");
    } catch (e) {
      this.log("codex could not subscribe to child", thread.id, String(e.message));
    }
  }

  /** A worker thread's own model became known (never the parent's, never guessed). */
  _childModel(threadId, model) {
    const agentId = this._agentFor(threadId);
    if (model && agentId && agentId !== PARENT) this.city.info(agentId, { model: String(model), modelScope: "agent" });
  }

  _agentFor(threadId) {
    const t = this.threads.get(threadId);
    return t ? t.agentId : null;
  }

  // ---- notifications -----------------------------------------------------
  _onNotification(method, p) {
    if (method === "thread/started") {
      const thread = p.thread || {};
      if (process.env.TG_CODEX_DEBUG) this.log("codex raw thread/started", JSON.stringify({ ...thread, turns: undefined }).slice(0, 700));
      if (!this.rootId && !thread.parentThreadId) return void this._tryAdopt(thread.id);
      if (this.rootId && thread.parentThreadId && this.threads.has(thread.parentThreadId)) return void this._adoptChild(thread);
      return;
    }
    if (method === "serverRequest/resolved") return this._requestResolved(p.requestId);
    const agentId = p.threadId ? this._agentFor(p.threadId) : null;
    if (!agentId) {
      if (process.env.TG_CODEX_DEBUG && p.threadId) this.log("codex event from unknown thread", method, p.threadId, (p.item && p.item.type) || "");
      return;
    }

    if (this.awaitingResume && /^(item|turn)\//.test(method)) {
      this.city.resume(this.awaitingResume);
      this.awaitingResume = null;
    }

    if (method === "turn/started") {
      if (agentId === PARENT) this.turnActive = true;
      if (p.turn && p.turn.id) this.activeTurns.set(p.threadId, p.turn.id);
      if (agentId !== PARENT) this.finished.delete(p.threadId);
      return this.city.activity(agentId, { building: agentId === PARENT ? "square" : null, action: "think" });
    }
    if (method === "turn/completed") {
      const status = String((p.turn && p.turn.status) || "");
      this.activeTurns.delete(p.threadId);
      if (agentId === PARENT) {
        this.turnActive = false;
        this.city.activity(PARENT, { building: "square", action: "idle" });
        const next = this.queued.shift();
        if (next) this._startTurn(next.id, next.text, next.room);
      } else {
        this.finished.add(p.threadId);
        this.city.done(agentId, /fail|error/i.test(status) ? "failed" : /interrupt|cancel/i.test(status) ? "cancelled" : "success");
      }
      return;
    }
    if (method === "item/started" || method === "item/completed") {
      const item = p.item || {};
      this.log("codex item", method, item.type || "", agentId);
      if (process.env.TG_CODEX_DEBUG && /collab|subAgent|fileChange/.test(item.type || "")) this.log("codex raw item", JSON.stringify(item).slice(0, 900));
      if (item.type === "fileChange") {
        const rels = (item.changes || []).map((c) => relativeToRepo(this.root, c && c.path));
        if (method === "item/started") {
          for (const rel of rels.slice(1)) if (rel) this.inventory.noteAgentEdit(rel);
          agentFile(this.city, this.inventory, agentId, agentId === PARENT, rels[0] || null, "edit");
        } else {
          for (const rel of rels) agentFileDone(this.city, this.inventory, agentId, rel);
        }
      } else if (item.type === "commandExecution" && method === "item/started") {
        const failed = false;
        this.city.activity(agentId, { action: "run", detail: clip(item.command), failed });
      } else if (item.type === "commandExecution" && method === "item/completed") {
        const op = gitOpOf(item.command);
        if (op) this.city.repoOp(op.op, !item.exitCode, { remote: op.remote });
        // A failing command is activity, never a request for a decision.
        if (item.exitCode) this.city.activity(agentId, { action: "run", detail: "failed: " + clip(item.command) });
      } else if (item.type === "subAgentActivity" && item.agentThreadId) {
        // Observed on codex-cli 0.171.0: this item on the parent thread is how a
        // child is announced; the child's own events then arrive unasked.
        if (item.kind === "started") {
          const name = String(item.agentPath || "").split("/").filter(Boolean).pop() || "worker";
          void this._adoptChild({ id: item.agentThreadId, agentNickname: name.charAt(0).toUpperCase() + name.slice(1), model: item.model || null }, false);
        } else if (item.kind === "completed" || item.kind === "interrupted") {
          const child = this._agentFor(item.agentThreadId);
          if (child) this.finished.add(item.agentThreadId);
          if (child) this.city.done(child, item.kind === "interrupted" ? "cancelled" : "success");
        }
      } else if (item.type === "collabAgentToolCall" && item.tool === "spawnAgent") {
        for (const id of item.receiverThreadIds || []) {
          const state = (item.agentsStates || {})[id] || {};
          void this._adoptChild({ id, agentNickname: state.nickname || null, agentRole: null, model: item.model || null });
        }
        if (method === "item/started") this.city.activity(agentId, { action: "think", detail: "delegating: " + clip(item.prompt) });
      }
    }
  }

  // ---- requests for a decision --------------------------------------------
  _onServerRequest(msg) {
    if (msg.method !== "item/tool/requestUserInput") {
      // Approvals and other prompts stay with the terminal UI.
      return this.log("codex server request left to the terminal", msg.method);
    }
    const p = msg.params || {};
    const agentId = this._agentFor(p.threadId) || PARENT;
    const questions = p.questions || [];
    const q = questions[0];
    if (!q) return;
    const requestId = `codex-${msg.id}`;
    const options = (q.options || []).map((o) => String(o.label));
    const lensCanAnswer = questions.length === 1 && !q.isSecret && options.length >= 1 && options.length <= MAX_LENS_OPTIONS && this.lensConnected();
    this.requests.set(String(msg.id), { requestId, answer: null });
    this.log("codex asks for input", requestId, q.question, "lensCanAnswer=" + lensCanAnswer);
    const pending = this.city.request(requestId, agentId, q.question, options, lensCanAnswer ? "lens" : "terminal");
    if (!lensCanAnswer) return;
    pending.then((answer) => {
      if (answer == null) return;
      const entry = this.requests.get(String(msg.id));
      if (!entry) return; // already resolved elsewhere (answered in the terminal)
      entry.answer = answer;
      this.log("returning lens answer to codex thread", p.threadId, requestId, answer);
      this._send({ id: msg.id, result: { answers: { [q.id]: { answers: [answer] } } } });
    });
  }

  /** The server confirms the request is settled (by us or by the terminal). */
  _requestResolved(rpcRequestId) {
    const entry = this.requests.get(String(rpcRequestId));
    if (!entry) return;
    this.requests.delete(String(rpcRequestId));
    this.log("codex request resolved", entry.requestId, "lensAnswer", entry.answer);
    if (entry.answer != null) this.city.ack(entry.requestId, entry.answer);
    this.awaitingResume = entry.requestId;
  }
}

/**
 * The `turn/start` input for an instruction. The pictures go in as `localImage`
 * items (a UserInput variant in codex-cli 0.174.0's app-server schema, generated
 * with `codex app-server generate-ts --experimental`), so the model sees them
 * directly; the text also names their paths and says what each one is.
 */
function turnInput(text, room = null) {
  if (!room) return [{ type: "text", text, text_elements: [] }];
  const parts = [`Instruction from the user, confirmed in Thinking Glasses (the AR companion app this session reports to): "${text}"`];
  if (room.note === "finished") parts.push(`It was addressed to your sub-agent "${room.label}", which has finished, so it comes to you: carry it out yourself.`);
  if (room.note === "unknown") parts.push("It was addressed to an agent this session does not know, so it comes to you: carry it out yourself.");
  if (!room.images.length && !room.context) return [{ type: "text", text: parts.join(" "), text_elements: [] }];
  if (room.images.length) {
    parts.push(
      `They asked this about something they are looking at. The attached ${room.images.length === 1 ? "image is" : "images are"} from ${sourcePhrase(room.context)}, ` +
        `also saved as ${pictureWords(room.images).join("; ")}. Look at ${room.images.length === 1 ? "it" : "them"} before you answer or change anything.`
    );
  } else {
    parts.push("They asked this about something they are looking at; no picture came with it, only what the Lens measured.");
  }
  parts.push(...describeContext(room.context));
  return [{ type: "text", text: parts.join(" "), text_elements: [] }, ...room.images.map((img) => ({ type: "localImage", path: img.path }))];
}

/** Why a message for a worker went to the parent, for instruction_status.detail. */
function notePrefix(room) {
  if (!room || !room.note) return "";
  return room.note === "finished" ? `${room.label} has finished, so it went to the parent instead. ` : "That agent is not in this Codex session, so it went to the parent. ";
}

/** `codex app-server` arguments; with the bridge's MCP server registered for every thread it hosts. */
function appServerArgs(url, mcpUrl) {
  const args = ["app-server", "--listen", url];
  // A TOML string; if the shell strips the quotes, Codex takes the raw text as the string.
  if (mcpUrl) args.push("-c", `mcp_servers.thinking-glasses.url="${mcpUrl}"`);
  return args;
}

function clip(s, n = 80) {
  if (!s) return "";
  // Codex wraps commands in a shell launcher on Windows; show the command itself.
  const t = String(s).replace(/^"?[^"]*(pwsh|powershell|bash|cmd)(\.exe)?"?\s+(-Command|-lc|-c|\/c)\s+/i, "").replace(/^['"]|['"]$/g, "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

module.exports = { CodexAdapter, turnInput, appServerArgs };
