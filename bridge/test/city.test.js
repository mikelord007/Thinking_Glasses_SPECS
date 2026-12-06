const test = require("node:test");
const assert = require("node:assert/strict");
const { City, MOVE_DWELL_MS } = require("../lib/city");
const { ClaudeAdapter } = require("../lib/claude");
const { buildingFor, relativeToRepo } = require("../lib/landmarks");

function makeCity() {
  const events = [];
  let now = 1_000_000;
  const city = new City((e) => events.push(e), () => {}, () => now);
  city.reset({ provider: "simulated", sessionId: "s1", task: "t", buildings: [{ id: "api", name: "API", files: ["a.js"] }, { id: "web", name: "Web", files: [] }] });
  return { city, events, advance: (ms) => (now += ms) };
}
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
  city.activity("c1", { building: "api", action: "edit", file: "api/a.js" });
  city.request("r1", "c1", "Q?", ["A", "B"], "lens");
  const snap = city.snapshot();
  assert.equal(snap.filter((e) => e.type === "agent_spawn").length, 2);
  assert.equal(snap.filter((e) => e.type === "input_request").length, 1);
  city.resume("r1");
  assert.equal(city.snapshot().filter((e) => e.type === "input_request").length, 0);
});

test("a worker does not dart between buildings", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { city, events, advance } = makeCity();
  city.spawn("c1", "worker", "w");
  city.activity("c1", { building: "api", action: "edit", file: "api/a.js" });
  city.activity("c1", { building: "web", action: "read", file: "web/x.js" });
  city.activity("c1", { building: "api", action: "read", file: "api/b.js" });
  city.activity("c1", { building: "web", action: "edit", file: "web/y.js" });
  const moves = () => events.filter((e) => e.type === "agent_activity").map((e) => e.building);
  // Work at the current building still shows; the hops to Web are held back.
  assert.deepEqual(moves(), ["api", "api"]);
  advance(MOVE_DWELL_MS);
  t.mock.timers.tick(MOVE_DWELL_MS);
  assert.deepEqual(moves(), ["api", "api", "web"]); // one move, to the latest destination
});

test("activity without an attributable place keeps the worker where it is", () => {
  const { city, events } = makeCity();
  city.spawn("c1", "worker", "w");
  city.activity("c1", { building: "api", action: "edit", file: "api/a.js" });
  city.activity("c1", { action: "run", detail: "npm test" });
  assert.equal(events.at(-1).building, "api");
});

test("paths map to the landmark that owns them, otherwise the square", () => {
  const landmarks = [{ id: "api", dir: "api" }, { id: "web", dir: "web" }];
  assert.equal(buildingFor(landmarks, "api/src/waitlist.js"), "api");
  assert.equal(buildingFor(landmarks, "README.md"), "square");
  assert.equal(buildingFor(landmarks, "apiary/x.js"), "square");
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
