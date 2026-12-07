#!/usr/bin/env node
// Thinking Glasses wake-up hook for Claude Code: an `asyncRewake` command hook
// (installed by setup.js on Stop and SessionStart). It runs in the background
// while the session is idle and asks the bridge, again and again, whether the
// wearer sent an instruction. When one comes it prints it on stderr and exits 2;
// Claude Code then starts a turn with that text even though nobody typed.
//
//   node claude-wake.js [port] [seconds]
//
// port:    the bridge's port (default 8787, or TG_BRIDGE_PORT)
// seconds: how long to keep waiting at most; keep it under the hook's `timeout`.
// Exits 0 (nothing to say) when the bridge says stop, when its time is up, or
// when stdin carries no session. A bridge that is not running is retried, so a
// restarted bridge still reaches a session that went idle before it.
const http = require("http");

const PORT = Number(process.argv[2] || process.env.TG_BRIDGE_PORT || 8787);
const SECONDS = Number(process.argv[3] || 86000);
const deadline = Date.now() + Math.max(10, SECONDS) * 1000;
const RETRY_MS = 3000;

let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  let payload;
  try {
    payload = JSON.parse(input || "{}");
  } catch {
    process.exit(0);
  }
  if (!payload.session_id) process.exit(0);
  loop(JSON.stringify(payload));
});

function loop(body) {
  if (Date.now() > deadline) process.exit(0);
  ask(body, (err, answer) => {
    if (err) return setTimeout(() => loop(body), RETRY_MS); // bridge down or restarting
    if (answer && typeof answer.deliver === "string" && answer.deliver) {
      process.stderr.write(answer.deliver + "\n", () => process.exit(2));
      return;
    }
    if (answer && answer.again) return loop(body);
    process.exit(0); // stop, or an answer this version does not know
  });
}

function ask(body, done) {
  const req = http.request(
    { host: "127.0.0.1", port: PORT, path: "/hook/claude/wait", method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
    (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        if (res.statusCode === 404) return done(null, { stop: true }); // a bridge without wake-up support
        if (res.statusCode !== 200) return done(new Error(`status ${res.statusCode}`));
        try {
          done(null, JSON.parse(text || "{}"));
        } catch (e) {
          done(e);
        }
      });
    }
  );
  req.on("error", (e) => done(e));
  req.end(body);
}
