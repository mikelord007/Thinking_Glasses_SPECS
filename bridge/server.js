#!/usr/bin/env node
// Thinking Glasses bridge: a thin local companion between one coding-agent
// session and the Lens. See PROTOCOL.md for the event shapes.
//
//   node server.js [--port 8787]                 Claude Code (hooks POST to /hook/claude)
//   node server.js --provider codex [--codex-port 4500]
//                  [--codex-cwd <repo> --codex-prompt "<task>" [--codex-plan]]
//   node server.js --simulate                    scripted scenario over the Live transport
//   node server.js --repo <path>                 show that repo's skyline with no agent attached,
//                                                and report file changes on disk (file_touch)
//   node server.js --print-inventory [<path>]    print the districts of a repo and exit
//   node server.js --print-architecture [<path>] print a repo's architecture model (JSON) and exit
//   --preview-url http://localhost:5173/          the project's own web page, shown on the board
//                                                (or "preview": {"url": ...} in <repo>/.thinking-glasses.json)
//   "model": "out/thing.glb" in <repo>/.thinking-glasses.json   the project's 3D output, on the pedestal
//   --claude-hold-stop <seconds>                  (optional) keep each finished Claude turn open that long;
//                                                the wake-up hook (setup.js) reaches an idle session without it
//   node setup.js <project>                       register the hooks and this MCP server in a project
//
// Lens transport:   ws://127.0.0.1:<port>/        (primary)
//                   GET /poll?since=<seq>, POST /answer   (HTTP fallback)
// Provider inputs:  POST /hook/claude             (Claude Code http hooks)
//                   POST /hook/claude/wait        (hooks/claude-wake.js: wakes an idle Claude session)
// Agent tools:      POST /mcp                     (MCP Streamable HTTP: show_web, show_model, clear_output,
//                                                 get_room_context, list_room_contexts; GET /mcp streams
//                                                 Claude Code channel messages)
// Debugging:        GET /health, GET /city        (current session_start snapshot)
const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");
const { City } = require("./lib/city");
const { ClaudeAdapter } = require("./lib/claude");
const { CodexAdapter } = require("./lib/codex");
const { runSimulation } = require("./lib/simulate");
const { Inventory } = require("./lib/inventory");
const { watchRepo } = require("./lib/files");
const { RepoViews } = require("./lib/views");
const { checkCapture } = require("./lib/capture");
const { RoomContexts } = require("./lib/rooms");
const { McpServer } = require("./lib/mcp");

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const PORT = Number(opt("--port", process.env.TG_BRIDGE_PORT || 8787));
const HOST = "127.0.0.1";

if (flag("--print-inventory")) {
  const i = args.indexOf("--print-inventory");
  const target = args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : opt("--repo", path.join(__dirname, ".."));
  const s = new Inventory(target).summary();
  console.log(`${s.repo}  (${s.root})  git=${s.git}  cache=${s.cache}`);
  for (const d of s.districts) {
    console.log(`  lot ${d.lot}  side ${String(d.side).padStart(2)}  files ${String(d.files).padStart(3)}  ${d.id.padEnd(28)} ${d.path || "(root)"}  "${d.name}"`);
  }
  console.log(`  total files: ${s.totalFiles} in ${s.districts.length} districts`);
  process.exit(0);
}

if (flag("--print-architecture")) {
  const i = args.indexOf("--print-architecture");
  const target = args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : opt("--repo", path.join(__dirname, ".."));
  const { buildArchitectureModel, loadClaims } = require("./lib/archmodel");
  const inv = new Inventory(target);
  console.log(JSON.stringify(buildArchitectureModel(inv.root, inv.districts(), { claims: loadClaims(inv.root) }), null, 2));
  process.exit(0);
}

const logDir = path.join(__dirname, "logs");
fs.mkdirSync(logDir, { recursive: true });
const logFile = path.join(logDir, "bridge.log");
function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ")}`;
  console.log(line);
  fs.appendFileSync(logFile, line + "\n");
}

// ---- outbound event log (also serves the HTTP polling fallback) -----------
let seq = 0;
const backlog = [];
const clients = new Set();
function emit(event) {
  const stamped = { ...event, seq: ++seq };
  backlog.push(stamped);
  if (backlog.length > 500) backlog.shift();
  const text = JSON.stringify(stamped);
  for (const ws of clients) if (ws.readyState === 1) ws.send(text);
  log("-> lens", text.length > 1500 ? text.slice(0, 1500) + `… (${text.length} chars)` : text);
  if (views) views.observe(stamped);
}

const rooms = new RoomContexts();
const instructionStatus = (id, state, text, detail) => {
  rooms.status(id, state, detail);
  emit({ type: "instruction_status", id, state, text, detail });
};
let views = null;
let codex = null;
const city = new City(emit, log);
let mcp = null;
const claude = new ClaudeAdapter(city, log, {
  lensConnected: () => lensConnected(),
  holdStopMs: Math.max(0, Number(opt("--claude-hold-stop", 0))) * 1000,
  onInstruction: instructionStatus,
  channel: (content, meta) => mcp.pushChannel(content, meta),
});
views = new RepoViews({ emit, log, dir: path.join(logDir, "preview"), modelDir: path.join(logDir, "model"), districts: () => city.districts });
city.onReset = ({ root }) => views.attach(root, { previewUrl: opt("--preview-url", null) });
city.onEdited = () => views.edited();
mcp = new McpServer({ views, rooms, log });
const MCP_URL = `http://${HOST}:${PORT}/mcp`;

/**
 * A fresh instruction confirmed in the Lens goes to whichever provider owns the session.
 * It may carry pictures and measurements from the room (see lib/capture.js); a bad
 * picture fails the whole instruction and nothing is delivered.
 */
function instruct(msg) {
  const id = String(msg.id || `i-${Date.now()}`);
  const text = String(msg.text || "").replace(/\s+/g, " ").trim().slice(0, 600);
  if (!text) return instructionStatus(id, "failed", "", "The instruction was empty.");
  const capture = checkCapture(msg);
  if (!capture.ok) return instructionStatus(id, "failed", text, capture.reason);
  const extra = capture.images.length || capture.context ? capture : null;
  rooms.add(id, text, extra); // also for get_room_context, whatever becomes of the instruction
  // Who the wearer addressed: "parent" (or nothing) or a worker's agentId from agent_spawn.
  const agentId = msg.agentId ? String(msg.agentId) : "parent";
  if (city.provider === "codex" && codex) return void codex.instruct(id, text, extra, agentId);
  if (city.provider === "claude") return void claude.instruct(id, text, extra, agentId);
  instructionStatus(id, "handoff", text, "No coding agent is attached. Type it in your agent's terminal." + (extra ? " The pictures and measurements are kept: once an agent is attached it can fetch them with the get_room_context tool." : ""));
}

let lastPollAt = 0;
function lensConnected() {
  for (const ws of clients) if (ws.readyState === 1) return true;
  return Date.now() - lastPollAt < 5000;
}

/** Every message a Lens sends, over either transport, lands here. */
function onLensMessage(msg, reply) {
  log("<- lens", forLog(msg));
  switch (msg.type) {
    case "hello":
      // A snapshot rebuilds state; `replayed` tells the Lens not to chime or animate for it.
      for (const e of city.snapshot()) reply(e.type === "session_start" ? e : { ...e, replayed: true });
      for (const e of views.snapshot()) reply({ ...e, replayed: true });
      break;
    case "instruction":
      instruct(msg);
      break;
    case "preview_refresh":
      views.refreshPreview("lens").catch((e) => log("preview refresh failed", String(e)));
      break;
    case "answer":
      city.answer(String(msg.requestId), String(msg.answer));
      break;
    default:
      log("ignored lens message type", String(msg.type));
  }
}

/** A Lens message for the log: pictures appear as their size, not their bytes. */
function forLog(msg) {
  if (!msg || !Array.isArray(msg.attachments)) return msg;
  return { ...msg, attachments: msg.attachments.map((a) => ({ ...(a || {}), data: a && typeof a.data === "string" ? `<${a.data.length} base64 chars>` : a && a.data })) };
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
  });
}
function sendJson(res, code, body) {
  const text = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*" });
  res.end(text);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  try {
    if (req.method === "GET" && url.pathname === "/health") {
      return sendJson(res, 200, { ok: true, seq, lensClients: clients.size, session: city.sessionId });
    }
    if (req.method === "GET" && url.pathname === "/city") {
      return sendJson(res, 200, city.snapshot()[0] || {});
    }
    const image = req.method === "GET" && url.pathname.match(/^\/preview\/(\d+)\.png$/);
    if (image) {
      const file = views.imagePath(Number(image[1]));
      if (!file) return sendJson(res, 404, { error: "no such preview" });
      res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store", "access-control-allow-origin": "*" });
      return fs.createReadStream(file).pipe(res);
    }
    if (req.method === "GET" && url.pathname === "/preview") {
      return sendJson(res, 200, views.snapshot()[0]);
    }
    // Only numbered copies the bridge made itself are served: nothing in the URL becomes a path.
    const model = req.method === "GET" && url.pathname.match(/^\/model\/(\d+)\.(glb|gltf)$/);
    if (model) {
      const f = views.modelPath(Number(model[1]), model[2]);
      if (!f) return sendJson(res, 404, { error: "no such model" });
      const type = f.ext === "glb" ? "model/gltf-binary" : "model/gltf+json";
      res.writeHead(200, { "content-type": type, "cache-control": "no-store", "access-control-allow-origin": "*" });
      return fs.createReadStream(f.file).pipe(res);
    }
    if (req.method === "GET" && url.pathname === "/model") {
      return sendJson(res, 200, views.snapshot()[1]);
    }
    if (req.method === "GET" && url.pathname === "/poll") {
      lastPollAt = Date.now();
      const since = Number(url.searchParams.get("since") || 0);
      return sendJson(res, 200, { seq, events: backlog.filter((e) => e.seq > since) });
    }
    if (req.method === "POST" && url.pathname === "/answer") {
      const msg = JSON.parse((await readBody(req)) || "{}");
      const replies = [];
      onLensMessage(msg, (e) => replies.push(e));
      return sendJson(res, 200, { ok: true, replies });
    }
    if (url.pathname === "/mcp") {
      return await mcp.handleHttp(req, res, req.method === "POST" ? await readBody(req) : "");
    }
    if (req.method === "POST" && url.pathname === "/hook/claude/wait") {
      // The wake-up hook's long poll: answered when an instruction should wake the idle session.
      const payload = JSON.parse((await readBody(req)) || "{}");
      const out = await claude.wait(payload, (gone) => res.on("close", () => !res.writableEnded && gone()));
      if (res.destroyed) return;
      return sendJson(res, 200, out || { stop: true });
    }
    if (req.method === "POST" && url.pathname === "/hook/claude") {
      const payload = JSON.parse((await readBody(req)) || "{}");
      // A held Stop whose caller hangs up (Claude exited) must not take an instruction.
      if (payload.hook_event_name === "Stop") res.on("close", () => !res.writableEnded && claude.stopHookGone());
      const out = await claude.handleHook(payload);
      return sendJson(res, 200, out);
    }
    sendJson(res, 404, { error: "not found" });
  } catch (err) {
    log("request error", url.pathname, String(err && err.stack ? err.stack : err));
    // A hook must never break the session it observes: answer 200 with no decision.
    sendJson(res, url.pathname.startsWith("/hook/") ? 200 : 500, url.pathname.startsWith("/hook/") ? undefined : { error: String(err) });
  }
});

const wss = new WebSocketServer({ server });
wss.on("connection", (ws, req) => {
  clients.add(ws);
  log("lens connected", req.socket.remoteAddress, "clients=" + clients.size);
  ws.on("message", (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return log("bad lens message", data.toString().slice(0, 200));
    }
    // A snapshot is a replay, not new events: only its session_start carries the
    // current seq (so the Lens knows where the stream stands). The rest go out
    // with seq 0, which the Lens never de-duplicates - with a shared seq it would
    // keep the session and drop every agent and question after it.
    onLensMessage(msg, (e) => ws.send(JSON.stringify({ ...e, seq: e.type === "session_start" ? seq : 0 })));
  });
  ws.on("close", () => {
    clients.delete(ws);
    log("lens disconnected", "clients=" + clients.size);
  });
  ws.on("error", (e) => log("lens socket error", String(e)));
});

server.listen(PORT, HOST, () => {
  log(`bridge listening ws://${HOST}:${PORT}/  (http fallback: GET /poll, POST /answer)`);
  log(`MCP server running at ${MCP_URL}  (show_web, show_model, clear_output, get_room_context, list_room_contexts, describe_architecture; Claude Code channel)`);
  log(`set up a project once with: node ${path.join(__dirname, "setup.js")} <project path>${PORT !== 8787 ? ` --port ${PORT}` : ""}`);
  if (flag("--simulate")) runSimulation(city, log);
  const repoArg = opt("--repo", null);
  if (repoArg) startRepoCity(path.resolve(repoArg));
  if (opt("--provider", "claude") === "codex") {
    codex = new CodexAdapter(city, log, {
      lensConnected,
      onInstruction: instructionStatus,
      port: Number(opt("--codex-port", 4500)),
      prompt: opt("--codex-prompt", null),
      cwd: opt("--codex-cwd", null),
      planMode: flag("--codex-plan"),
      mcpUrl: MCP_URL,
    });
    codex.start().catch((e) => log("codex adapter failed to start:", String(e && e.message ? e.message : e)));
  }
  // The preview keeps a browser open, which would keep this process alive.
  const shutdown = () => {
    if (codex) codex.stop();
    mcp.close();
    views.close().catch(() => {}).finally(() => setTimeout(() => process.exit(0), 300));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
});

/** `--repo`: the skyline with no coding agent attached, kept live by a file watcher. */
function startRepoCity(root) {
  const inventory = Inventory.for(root).scan();
  const districts = inventory.districts();
  log("repo city", root, "districts", districts.map((d) => `${d.id}:${d.files.length}`));
  city.reset({ provider: "repo", sessionId: `repo-${Date.now()}`, task: "", repo: inventory.repoName, districts, root: inventory.root });
  city.spawn("parent", "parent", "Parent");
  watchRepo(city, inventory, log);
}
