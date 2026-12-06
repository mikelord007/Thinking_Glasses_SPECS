#!/usr/bin/env node
// Thinking Glasses bridge: a thin local companion between one coding-agent
// session and the Lens. See PROTOCOL.md for the event shapes.
//
//   node server.js [--port 8787]                 Claude Code (hooks POST to /hook/claude)
//   node server.js --provider codex [--codex-port 4500]
//                  [--codex-cwd <repo> --codex-prompt "<task>" [--codex-plan]]
//   node server.js --simulate                    scripted scenario over the Live transport
//
// Lens transport:   ws://127.0.0.1:<port>/        (primary)
//                   GET /poll?since=<seq>, POST /answer   (HTTP fallback)
// Provider inputs:  POST /hook/claude             (Claude Code http hooks)
const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");
const { City } = require("./lib/city");
const { ClaudeAdapter } = require("./lib/claude");
const { CodexAdapter } = require("./lib/codex");
const { runSimulation } = require("./lib/simulate");

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const PORT = Number(opt("--port", process.env.TG_BRIDGE_PORT || 8787));
const HOST = "127.0.0.1";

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
  log("-> lens", text);
}

const city = new City(emit, log);
const claude = new ClaudeAdapter(city, log, { lensConnected: () => lensConnected() });

let lastPollAt = 0;
function lensConnected() {
  for (const ws of clients) if (ws.readyState === 1) return true;
  return Date.now() - lastPollAt < 5000;
}

/** Every message a Lens sends, over either transport, lands here. */
function onLensMessage(msg, reply) {
  log("<- lens", msg);
  switch (msg.type) {
    case "hello":
      for (const e of city.snapshot()) reply(e);
      break;
    case "answer":
      city.answer(String(msg.requestId), String(msg.answer));
      break;
    case "net_test_click":
      // Networking self-test: acknowledge exactly what the Lens sent.
      reply({ type: "net_test_ack", value: msg.value, receivedAt: new Date().toISOString() });
      break;
    default:
      log("ignored lens message type", String(msg.type));
  }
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
    if (req.method === "POST" && url.pathname === "/hook/claude") {
      const payload = JSON.parse((await readBody(req)) || "{}");
      const out = await claude.handleHook(payload);
      return sendJson(res, 200, out);
    }
    // Admin: push one raw event to the Lens (used by the networking self-test).
    if (req.method === "POST" && url.pathname === "/admin/emit") {
      const event = JSON.parse((await readBody(req)) || "{}");
      emit(event);
      return sendJson(res, 200, { ok: true, seq });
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
    onLensMessage(msg, (e) => ws.send(JSON.stringify({ ...e, seq })));
  });
  ws.on("close", () => {
    clients.delete(ws);
    log("lens disconnected", "clients=" + clients.size);
  });
  ws.on("error", (e) => log("lens socket error", String(e)));
});

server.listen(PORT, HOST, () => {
  log(`bridge listening ws://${HOST}:${PORT}/  (http fallback: GET /poll, POST /answer)`);
  if (flag("--simulate")) runSimulation(city, log);
  if (opt("--provider", "claude") === "codex") {
    const codex = new CodexAdapter(city, log, {
      lensConnected,
      port: Number(opt("--codex-port", 4500)),
      prompt: opt("--codex-prompt", null),
      cwd: opt("--codex-cwd", null),
      planMode: flag("--codex-plan"),
    });
    codex.start().catch((e) => log("codex adapter failed to start:", String(e && e.message ? e.message : e)));
    const shutdown = () => { codex.stop(); setTimeout(() => process.exit(0), 300); };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  }
});
