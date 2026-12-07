const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { setupProject, mergeSettings, isOurs } = require("../lib/setup");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tg-setup-"));
const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

test("setup: a bare project gets the hooks, the wake-up hook and the MCP server", () => {
  const root = tmp();
  const r = setupProject(root, { port: 8799, bridgeDir: "/b" });
  const settings = read(path.join(root, ".claude", "settings.json"));
  const mcp = read(path.join(root, ".mcp.json"));
  assert.deepEqual(mcp, { mcpServers: { "thinking-glasses": { type: "http", url: "http://127.0.0.1:8799/mcp" } } });
  assert.deepEqual(settings.enabledMcpjsonServers, ["thinking-glasses"]);
  assert.deepEqual(settings.permissions, { allow: ["mcp__thinking-glasses"] });
  const stop = settings.hooks.Stop[0].hooks;
  assert.deepEqual(stop[0], { type: "http", url: "http://127.0.0.1:8799/hook/claude", timeout: 600 });
  assert.equal(stop[1].asyncRewake, true);
  assert.equal(stop[1].command, "node");
  assert.deepEqual(stop[1].args.slice(1), ["8799", "86000"]);
  assert.match(stop[1].args[0], /hooks\/claude-wake\.js$/);
  assert.ok(stop[1].timeout > 86000);
  assert.equal(settings.hooks.SessionStart[0].hooks[1].asyncRewake, true);
  assert.match(settings.hooks.SessionStart[0].hooks[0].command, /127\.0\.0\.1:8799\/hook\/claude/);
  assert.ok(r.files.every((f) => f.changed));
});

test("setup: unrelated settings, hooks and MCP servers are kept; running it twice changes nothing", () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, ".claude"));
  const mine = { type: "command", command: "npm run lint" };
  fs.writeFileSync(path.join(root, ".claude", "settings.json"), JSON.stringify({
    permissions: { allow: ["Bash(npm test)"] },
    enabledMcpjsonServers: ["db"],
    hooks: {
      Stop: [{ hooks: [mine, { type: "http", url: "http://127.0.0.1:8787/hook/claude", timeout: 600 }] }],
      PreToolUse: [{ matcher: "Bash", hooks: [mine] }],
    },
  }));
  fs.writeFileSync(path.join(root, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "db-mcp" }, "thinking-glasses": { type: "http", url: "http://127.0.0.1:1/mcp" } } }));
  setupProject(root, { port: 8787, bridgeDir: "/b" });
  const s = read(path.join(root, ".claude", "settings.json"));
  assert.deepEqual(s.permissions, { allow: ["Bash(npm test)", "mcp__thinking-glasses"] });
  assert.deepEqual(s.enabledMcpjsonServers, ["db", "thinking-glasses"]);
  assert.deepEqual(s.hooks.Stop[0], { hooks: [mine] }); // the old copy of ours is gone, theirs stays
  assert.equal(s.hooks.Stop.length, 2);
  assert.deepEqual(s.hooks.PreToolUse[0], { matcher: "Bash", hooks: [mine] });
  assert.equal(s.hooks.Stop.flatMap((g) => g.hooks).filter(isOurs).length, 2);
  const m = read(path.join(root, ".mcp.json"));
  assert.deepEqual(m.mcpServers.db, { command: "db-mcp" });
  assert.equal(m.mcpServers["thinking-glasses"].url, "http://127.0.0.1:8787/mcp");
  const again = setupProject(root, { port: 8787, bridgeDir: "/b" });
  assert.ok(again.files.every((f) => !f.changed));
  assert.deepEqual(read(path.join(root, ".claude", "settings.json")), s);
});

test("setup: a file that is not JSON stops setup before anything is written", () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, ".mcp.json"), "{oops");
  assert.throws(() => setupProject(root, { bridgeDir: "/b" }), /not valid JSON/);
  assert.equal(fs.existsSync(path.join(root, ".claude")), false);
});

test("setup: --dry-run writes nothing", () => {
  const root = tmp();
  const r = setupProject(root, { bridgeDir: "/b", dryRun: true });
  assert.equal(fs.existsSync(path.join(root, ".mcp.json")), false);
  assert.match(r.files[1].text, /thinking-glasses/);
});

test("setup: the example settings file is what setup writes for the default port", () => {
  const example = read(path.join(__dirname, "..", "hooks", "claude-settings.example.json"));
  const made = mergeSettings({}, { port: 8787, bridgeDir: "/path/to/Thinking_Glasses_SPECS/bridge" });
  assert.deepEqual(example, made);
});
