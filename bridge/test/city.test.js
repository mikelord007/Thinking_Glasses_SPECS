const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TG_CITY_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tg-cache-"));

const { City, MOVE_DWELL_MS } = require("../lib/city");
const { ClaudeAdapter } = require("../lib/claude");
const { Inventory, relativeToRepo } = require("../lib/inventory");

const file = (p, plot) => ({ path: p, name: p.split("/").pop(), plot, tier: 1, lines: 10 });
const DISTRICTS = [
  { id: "api", name: "API", path: "api", lot: 0, side: 2, files: [file("api/a.js", 0), file("api/b.js", 1)] },
  { id: "web", name: "Web", path: "web", lot: 1, side: 2, files: [file("web/x.js", 0), file("web/y.js", 1)] },
];

function makeCity() {
  const events = [];
  let now = 1_000_000;
  const city = new City((e) => events.push(e), () => {}, () => now);
  city.reset({ provider: "simulated", sessionId: "s1", task: "t", repo: "repo", districts: DISTRICTS });
  return { city, events, advance: (ms) => (now += ms) };
}
const at = (d, p) => ({ building: d, file: p.split("/").pop(), path: p });
const types = (events) => events.map((e) => e.type);

test("a child keeps one figure however often it is announced", () => {
  const { city, events } = makeCity();
  city.spawn("c1", "worker", "API worker");
  city.spawn("c1", "worker", "API worker");
  assert.equal(events.filter((e) => e.type === "agent_spawn").length, 1);
});

test("zero children is a valid city", () => {
  const { city } = makeCity();
  assert.deepEqual(types(city.snapshot()), ["session_start"]);
});

test("an answer reaches its request exactly once", async () => {
  const { city, events } = makeCity();
  city.spawn("c1", "worker", "API worker");
  const pending = city.request("r1", "c1", "Q?", ["A", "B"], "lens");
  city.answer("r1", "A");
  city.answer("r1", "B"); // repeat click or reconnect resend
  city.answer("r1", "A");
  assert.equal(await pending, "A");
  // An accepted answer is not yet an acknowledgement.
  assert.equal(events.filter((e) => e.type === "input_ack").length, 0);
  city.ack("r1", "A");
  city.ack("r1", "A");
  assert.equal(events.filter((e) => e.type === "input_ack").length, 1);
});

test("an answer that is not one of the options is ignored", async () => {
  const { city } = makeCity();
  city.spawn("c1", "worker", "w");
  const pending = city.request("r1", "c1", "Q?", ["A", "B"], "lens");
  city.answer("r1", "C");
  city.answer("r1", "B");
  assert.equal(await pending, "B");
});

test("acknowledgement and resume are separate events, in that order", () => {
  const { city, events } = makeCity();
  city.spawn("c1", "worker", "w");
  city.request("r1", "c1", "Q?", ["A", "B"], "lens");
  city.answer("r1", "A");
  city.ack("r1", "A");
  city.resume("r1");
  city.resume("r1");
  assert.deepEqual(types(events).slice(-3), ["input_request", "input_ack", "resume"]);
});

test("terminal-only requests cannot be answered from the Lens", async () => {
  const { city } = makeCity();
  city.spawn("c1", "worker", "w");
  const pending = city.request("r1", "c1", "Q?", ["A", "B"], "terminal");
  city.answer("r1", "A");
  city.resume("r1");
  assert.equal(await pending, null);
});

test("a reconnecting Lens gets the pending request but no duplicate workers", () => {
  const { city } = makeCity();
  city.spawn("parent", "parent", "Parent");
  city.spawn("c1", "worker", "w");
  city.activity("c1", { ...at("api", "api/a.js"), action: "edit" });
  city.request("r1", "c1", "Q?", ["A", "B"], "lens");
  const snap = city.snapshot();
  assert.equal(snap.filter((e) => e.type === "agent_spawn").length, 2);
  assert.equal(snap.filter((e) => e.type === "input_request").length, 1);
  city.resume("r1");
  assert.equal(city.snapshot().filter((e) => e.type === "input_request").length, 0);
});

test("a worker does not dart between districts", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { city, events, advance } = makeCity();
  city.spawn("c1", "worker", "w");
  city.activity("c1", { ...at("api", "api/a.js"), action: "edit" });
  city.activity("c1", { ...at("web", "web/x.js"), action: "read" });
  city.activity("c1", { ...at("api", "api/b.js"), action: "read" });
  city.activity("c1", { ...at("web", "web/y.js"), action: "edit" });
  const moves = () => events.filter((e) => e.type === "agent_activity").map((e) => e.building);
  // Work in the current district still shows (another file is not a move); the hops to Web are held back.
  assert.deepEqual(moves(), ["api", "api"]);
  assert.equal(events.at(-1).path, "api/b.js");
  advance(MOVE_DWELL_MS);
  t.mock.timers.tick(MOVE_DWELL_MS);
  assert.deepEqual(moves(), ["api", "api", "web"]); // one move, to the latest destination
  assert.equal(events.at(-1).path, "web/y.js");
});

test("activity without an attributable place keeps the worker where it is", () => {
  const { city, events } = makeCity();
  city.spawn("c1", "worker", "w");
  city.activity("c1", { ...at("api", "api/a.js"), action: "edit" });
  city.activity("c1", { action: "run", detail: "npm test" });
  assert.equal(events.at(-1).building, "api");
  assert.equal(events.at(-1).path, undefined);
});

test("v2 session_start carries repo and districts, buildings stays empty, no building_files", () => {
  const { city, events } = makeCity();
  assert.deepEqual(Object.keys(events[0]), ["type", "provider", "sessionId", "task", "repo", "districts", "buildings"]);
  assert.deepEqual(events[0].buildings, []);
  assert.deepEqual(events[0].districts, DISTRICTS);
  city.spawn("c1", "worker", "w");
  city.activity("c1", { ...at("api", "api/a.js"), action: "edit" });
  assert.equal(events.some((e) => e.type === "building_files"), false);
});

test("map events update the snapshot; a removed file is never referenced afterwards", () => {
  const { city, events } = makeCity();
  city.spawn("c1", "worker", "w");
  city.addDistrict({ id: "docs", name: "Docs", path: "docs", lot: 2, side: 2, files: [] });
  city.addFile("docs", file("docs/guide.md", 0), 2);
  city.touchFile("docs", "docs/guide.md", "edit", 3, 200);
  city.activity("c1", { ...at("docs", "docs/guide.md"), action: "read" });
  assert.deepEqual(events.slice(-4).map((e) => e.type), ["district_added", "file_added", "file_touch", "agent_activity"]);
  const docs = city.snapshot()[0].districts.find((d) => d.id === "docs");
  assert.deepEqual(docs.files, [{ ...file("docs/guide.md", 0), tier: 3, lines: 200 }]);
  city.removeFile("docs", "docs/guide.md");
  assert.deepEqual(events.at(-1), { type: "file_removed", district: "docs", path: "docs/guide.md" });
  const replay = city.snapshot().find((e) => e.type === "agent_activity" && e.agentId === "c1");
  assert.equal(replay.building, "docs");
  assert.equal(replay.path, undefined);
  assert.equal(replay.file, undefined);
});

test("legacy (v1) sessions still get building_files", () => {
  const events = [];
  const city = new City((e) => events.push(e), () => {});
  city.reset({ provider: "simulated", sessionId: "s", task: "", buildings: [{ id: "api", name: "API", files: ["a.js"] }] });
  city.spawn("c1", "worker", "w");
  city.activity("c1", { building: "api", action: "edit", file: "api/b.js" });
  assert.deepEqual(events.find((e) => e.type === "building_files").files, ["b.js", "a.js"]);
  assert.equal(events.at(-1).file, "api/b.js");
});

test("paths map to the district that owns them, otherwise the square", () => {
  const inv = new Inventory(path.join(__dirname, ".."));
  assert.equal(inv.districtFor("test/city.test.js"), "test");
  assert.equal(inv.districtFor("node_modules/ws/index.js"), "square");
  assert.equal(inv.districtFor("logs/bridge.log"), "square");
  assert.equal(relativeToRepo("C:\\repo", "C:\\elsewhere\\x.js"), null);
});

test("claude: a failed command or a stop never raises a hand", async () => {
  const events = [];
  const city = new City((e) => events.push(e), () => {});
  const adapter = new ClaudeAdapter(city, () => {}, { lensConnected: () => true });
  const base = { session_id: "s", cwd: __dirname };
  await adapter.handleHook({ ...base, hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "general-purpose" });
  await adapter.handleHook({ ...base, hook_event_name: "PostToolUseFailure", agent_id: "a1", tool_name: "Bash", tool_input: { command: "npm test" } });
  await adapter.handleHook({ ...base, hook_event_name: "SubagentStop", agent_id: "a1" });
  await adapter.handleHook({ ...base, hook_event_name: "Stop" });
  assert.equal(events.filter((e) => e.type === "input_request").length, 0);
});

test("claude: two children with the same role get distinct identities", async () => {
  const events = [];
  const city = new City((e) => events.push(e), () => {});
  const adapter = new ClaudeAdapter(city, () => {}, { lensConnected: () => true });
  const base = { session_id: "s", cwd: __dirname };
  await adapter.handleHook({ ...base, hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "general-purpose" });
  await adapter.handleHook({ ...base, hook_event_name: "SubagentStart", agent_id: "a2", agent_type: "general-purpose" });
  const spawns = events.filter((e) => e.type === "agent_spawn" && e.role === "worker");
  assert.deepEqual(spawns.map((e) => e.agentId), ["a1", "a2"]);
  assert.notEqual(spawns[0].label, spawns[1].label);
});

test("claude: a Lens answer is returned to the session and acked only when the session echoes it", async () => {
  const events = [];
  const city = new City((e) => events.push(e), () => {});
  const adapter = new ClaudeAdapter(city, () => {}, { lensConnected: () => true });
  const base = { session_id: "s", cwd: __dirname };
  const questions = [{ question: "Q?", header: "H", multiSelect: false, options: [{ label: "A", description: "" }, { label: "B", description: "" }] }];
  const hook = adapter.handleHook({ ...base, hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_use_id: "t1", tool_input: { questions } });
  await Promise.resolve();
  assert.equal(events.at(-1).type, "input_request");
  assert.equal(events.at(-1).agentId, "parent");
  city.answer("t1", "A");
  const out = await hook;
  assert.deepEqual(out.hookSpecificOutput.updatedInput.answers, { "Q?": "A" });
  assert.equal(events.filter((e) => e.type === "input_ack").length, 0);
  await adapter.handleHook({ ...base, hook_event_name: "PostToolUse", tool_name: "AskUserQuestion", tool_use_id: "t1", tool_response: { answers: { "Q?": "A" } } });
  assert.equal(events.at(-1).type, "input_ack");
  await adapter.handleHook({ ...base, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } });
  assert.ok(events.some((e) => e.type === "resume" && e.requestId === "t1"));
});

test("claude: without a Lens the question stays in the terminal", async () => {
  const events = [];
  const city = new City((e) => events.push(e), () => {});
  const adapter = new ClaudeAdapter(city, () => {}, { lensConnected: () => false });
  const questions = [{ question: "Q?", multiSelect: false, options: [{ label: "A" }, { label: "B" }] }];
  const out = await adapter.handleHook({ session_id: "s", cwd: __dirname, hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_use_id: "t1", tool_input: { questions } });
  assert.equal(out, undefined);
  assert.equal(events.at(-1).replyChannel, "terminal");
});

test("a request that takes free text accepts the user's own words, tidied", async () => {
  const { city, events } = makeCity();
  city.spawn("c1", "worker", "w");
  const pending = city.request("r1", "c1", "Q?", ["A", "B"], "lens", { freeText: true });
  assert.equal(events.at(-1).freeText, true);
  city.answer("r1", "   ");
  city.answer("r1", "  use  both,\nplease ");
  assert.equal(await pending, "use both, please");
});

test("claude: a three-option question is answerable in the Lens, in the user's own words", async () => {
  const events = [];
  const city = new City((e) => events.push(e), () => {});
  const adapter = new ClaudeAdapter(city, () => {}, { lensConnected: () => true });
  const base = { session_id: "s", cwd: __dirname };
  const questions = [{ question: "Q?", multiSelect: false, options: [{ label: "A" }, { label: "B" }, { label: "C" }] }];
  const hook = adapter.handleHook({ ...base, hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_use_id: "t1", tool_input: { questions } });
  await Promise.resolve();
  const req = events.at(-1);
  assert.equal(req.replyChannel, "lens");
  assert.equal(req.freeText, true);
  assert.deepEqual(req.options, ["A", "B", "C"]);
  city.answer("t1", 'say "both" please');
  const out = await hook;
  assert.deepEqual(out.hookSpecificOutput.updatedInput.answers, { "Q?": 'say "both" please' });
  await adapter.handleHook({ ...base, hook_event_name: "PostToolUse", tool_name: "AskUserQuestion", tool_use_id: "t1", tool_response: { answers: { "Q?": 'say "both" please' } } });
  assert.equal(events.at(-1).type, "input_ack");
});

test("claude: several questions at once stay in the terminal", async () => {
  const events = [];
  const city = new City((e) => events.push(e), () => {});
  const adapter = new ClaudeAdapter(city, () => {}, { lensConnected: () => true });
  const q = { question: "Q?", multiSelect: false, options: [{ label: "A" }, { label: "B" }] };
  const out = await adapter.handleHook({ session_id: "s", cwd: __dirname, hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_use_id: "t1", tool_input: { questions: [q, { ...q, question: "R?" }] } });
  assert.equal(out, undefined);
  assert.equal(events.at(-1).replyChannel, "terminal");
  assert.equal(events.at(-1).freeText, undefined);
});
