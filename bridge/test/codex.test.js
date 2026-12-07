const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const os = require("os");

process.env.TG_CITY_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tg-cache-"));

const { City } = require("../lib/city");
const { CodexAdapter } = require("../lib/codex");

// Payload shapes below were captured from codex-cli 0.171.0's app-server.
function makeAdapter(lensConnected = true) {
  const events = [];
  const sent = [];
  const city = new City((e) => events.push(e), () => {});
  const adapter = new CodexAdapter(city, () => {}, { lensConnected: () => lensConnected });
  adapter._send = (msg) => sent.push(msg);
  adapter._bindRoot({ id: "root", cwd: path.join(__dirname, "..") });
  return { adapter, events, sent };
}
const question = { id: 7, method: "item/tool/requestUserInput", params: { threadId: "root", questions: [{ id: "q1", question: "Q?", options: [{ label: "A" }, { label: "B" }] }] } };

test("codex: a sub-agent announced on the parent thread becomes one worker", () => {
  const { adapter, events } = makeAdapter();
  const item = { type: "subAgentActivity", kind: "started", agentThreadId: "child", agentPath: "/root/worker" };
  adapter._onNotification("item/started", { threadId: "root", item });
  adapter._onNotification("item/completed", { threadId: "root", item });
  const spawns = events.filter((e) => e.type === "agent_spawn" && e.role === "worker");
  assert.deepEqual(spawns.map((e) => [e.agentId, e.label]), [["child", "Worker"]]);
});

test("codex: a child's file change puts it in the district that owns the file", () => {
  const { adapter, events } = makeAdapter();
  adapter._onNotification("item/started", { threadId: "root", item: { type: "subAgentActivity", kind: "started", agentThreadId: "child", agentPath: "/root/worker" } });
  adapter._onNotification("item/started", { threadId: "child", item: { type: "fileChange", changes: [{ path: path.join(__dirname, "city.test.js") }] } });
  const edit = events.filter((e) => e.type === "agent_activity" && e.action === "edit").at(-1);
  assert.equal(edit.agentId, "child");
  assert.equal(edit.building, "test");
  assert.equal(edit.file, "city.test.js");
  assert.equal(edit.path, "test/city.test.js");
  const start = events.find((e) => e.type === "session_start");
  assert.equal(start.repo, "bridge");
  assert.ok(start.districts.find((d) => d.id === "test").files.some((f) => f.path === "test/city.test.js"));
});

test("codex: a failed command never raises a hand", () => {
  const { adapter, events } = makeAdapter();
  adapter._onNotification("item/completed", { threadId: "root", item: { type: "commandExecution", command: "npm test", exitCode: 1 } });
  assert.equal(events.filter((e) => e.type === "input_request").length, 0);
});

test("codex: a Lens answer is sent once and acked only when the server resolves the request", async () => {
  const { adapter, events, sent } = makeAdapter();
  adapter._onServerRequest(question);
  assert.equal(events.at(-1).type, "input_request");
  assert.equal(events.at(-1).replyChannel, "lens");
  adapter.city.answer("codex-7", "B");
  adapter.city.answer("codex-7", "A");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent, [{ id: 7, result: { answers: { q1: { answers: ["B"] } } } }]);
  assert.equal(events.filter((e) => e.type === "input_ack").length, 0);
  adapter._onNotification("serverRequest/resolved", { threadId: "root", requestId: 7 });
  assert.equal(events.at(-1).type, "input_ack");
  adapter._onNotification("item/started", { threadId: "root", item: { type: "agentMessage" } });
  assert.ok(events.some((e) => e.type === "resume" && e.requestId === "codex-7"));
});

test("codex: without a Lens the question stays in the terminal", () => {
  const { adapter, events, sent } = makeAdapter(false);
  adapter._onServerRequest(question);
  assert.equal(events.at(-1).replyChannel, "terminal");
  adapter.city.answer("codex-7", "A");
  assert.equal(sent.length, 0);
});

test("codex: a worker carries the model the server names for it, and none when it names none", async () => {
  const { adapter, events } = makeAdapter();
  // Field shapes from codex-cli 0.174.0's generated schema (subAgentActivity.model, thread/resume.model).
  adapter._onNotification("item/started", { threadId: "root", item: { type: "subAgentActivity", kind: "started", agentThreadId: "c1", agentPath: "/root/one", model: "gpt-test-mini" } });
  adapter._onNotification("item/started", { threadId: "root", item: { type: "subAgentActivity", kind: "started", agentThreadId: "c2", agentPath: "/root/two" } });
  adapter.rpc = async () => ({ model: "gpt-test-resumed", thread: { id: "c3" } });
  await adapter._adoptChild({ id: "c3", agentNickname: "Three" });
  const spawn = (id) => events.find((e) => e.type === "agent_spawn" && e.agentId === id);
  assert.deepEqual([spawn("c1").model, spawn("c1").modelScope], ["gpt-test-mini", "agent"]);
  assert.equal(spawn("c2").model, undefined);
  assert.equal(spawn("c3").model, undefined);
  const info = events.find((e) => e.type === "agent_info" && e.agentId === "c3");
  assert.deepEqual([info.model, info.modelScope], ["gpt-test-resumed", "agent"]);
  // Learned later for a known worker, e.g. from its thread/started.
  adapter._onNotification("thread/started", { thread: { id: "c2", parentThreadId: "root", model: "gpt-test-late" } });
  assert.equal(events.at(-1).type, "agent_info");
  assert.equal(events.at(-1).model, "gpt-test-late");
});
