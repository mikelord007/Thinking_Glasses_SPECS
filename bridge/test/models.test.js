// Which model each Claude agent runs on: the transcript reader and the fallback order.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TG_CITY_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tg-cache-"));

const { City } = require("../lib/city");
const { ClaudeAdapter, workerModel } = require("../lib/claude");
const { TranscriptModels, newestModel, subagentTranscriptPath } = require("../lib/transcript");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tg-transcript-"));
const user = (text) => JSON.stringify({ type: "user", message: { role: "user", content: text } });
const reply = (model, extra = {}) => JSON.stringify({ type: "assistant", message: { role: "assistant", model, content: [{ type: "text", text: "ok" }] }, ...extra });
const jsonl = (...lines) => lines.join("\n") + "\n";

// ---- transcript reader ----------------------------------------------------------

test("transcript: the newest assistant reply names the model", () => {
  assert.equal(newestModel([user("hi"), reply("claude-a"), user("more"), reply("claude-b"), user("x")]), "claude-b");
  assert.equal(newestModel([user("hi")]), "");
});

test("transcript: synthetic replies, bad lines and sidechain entries are skipped as asked", () => {
  const lines = [reply("claude-a"), reply("claude-side", { isSidechain: true }), reply("<synthetic>"), "{not json", '{"type":"assistant"'];
  assert.equal(newestModel(lines, false), "claude-a");
  assert.equal(newestModel(lines, null), "claude-side");
});

test("transcript: a missing or unreadable file gives no model and never throws", () => {
  const t = new TranscriptModels();
  assert.equal(t.latest(path.join(tmp(), "nope.jsonl")), "");
  assert.equal(t.latest(""), "");
  assert.equal(t.latest(undefined), "");
  assert.equal(t.latest(tmp()), ""); // a directory
});

test("transcript: a half-written last line waits for the next read", () => {
  const f = path.join(tmp(), "s.jsonl");
  const t = new TranscriptModels();
  const whole = reply("claude-b");
  fs.writeFileSync(f, jsonl(user("hi"), reply("claude-a")) + whole.slice(0, 20));
  assert.equal(t.latest(f), "claude-a");
  fs.appendFileSync(f, whole.slice(20) + "\n");
  assert.equal(t.latest(f), "claude-b");
});

test("transcript: a model switch mid-session is picked up from what was appended", () => {
  const f = path.join(tmp(), "s.jsonl");
  const t = new TranscriptModels();
  fs.writeFileSync(f, jsonl(user("hi"), reply("claude-a")));
  assert.equal(t.latest(f), "claude-a");
  fs.appendFileSync(f, jsonl(user("tool result")));
  assert.equal(t.latest(f), "claude-a"); // nothing new from a model: keep the last one
  fs.appendFileSync(f, jsonl(reply("claude-b")));
  assert.equal(t.latest(f), "claude-b");
});

test("transcript: only the tail of a large file is read, starting mid-line safely", () => {
  const f = path.join(tmp(), "big.jsonl");
  const filler = user("x".repeat(4000));
  const lines = [reply("claude-old")];
  for (let i = 0; i < 400; i++) lines.push(filler); // ~1.6 MB, more than the first window
  lines.push(reply("claude-new"));
  for (let i = 0; i < 10; i++) lines.push(filler);
  fs.writeFileSync(f, jsonl(...lines));
  assert.equal(new TranscriptModels().latest(f), "claude-new");
});

test("transcript: a transcript rewritten shorter is read again from the start", () => {
  const f = path.join(tmp(), "s.jsonl");
  const t = new TranscriptModels();
  fs.writeFileSync(f, jsonl(user("a long first prompt ".repeat(20)), reply("claude-a")));
  assert.equal(t.latest(f), "claude-a");
  fs.writeFileSync(f, jsonl(reply("claude-c")));
  assert.equal(t.latest(f), "claude-c");
});

test("transcript: a subagent's own transcript sits next to the session's", () => {
  const p = subagentTranscriptPath(path.join("/x", "proj", "abc.jsonl"), "a123");
  assert.equal(p, path.join("/x", "proj", "abc", "subagents", "agent-a123.jsonl"));
  assert.equal(subagentTranscriptPath(path.join("/x", "abc.jsonl"), "../evil"), "");
  assert.equal(subagentTranscriptPath("", "a1"), "");
});

// ---- fallback order -------------------------------------------------------------

test("worker model: Agent call first, then its own transcript, then the session default, else nothing", () => {
  assert.deepEqual(workerModel("opus", "claude-x", "claude-s"), { model: "opus", modelScope: "agent" });
  assert.deepEqual(workerModel("", "claude-x", "claude-s"), { model: "claude-x", modelScope: "agent" });
  assert.deepEqual(workerModel("", "", "claude-s"), { model: "claude-s", modelScope: "session" });
  assert.deepEqual(workerModel("", "", ""), { model: "", modelScope: "" });
});

function session() {
  const dir = tmp();
  const transcript = path.join(dir, "sess.jsonl");
  const events = [];
  const city = new City((e) => events.push(e), () => {});
  const adapter = new ClaudeAdapter(city, () => {}, { lensConnected: () => true });
  const base = { session_id: "s", cwd: dir, transcript_path: transcript };
  const models = (id) => events.filter((e) => e.agentId === id && e.model).map((e) => [e.type, e.model, e.modelScope]);
  return { dir, transcript, events, adapter, base, models };
}

test("claude: with no model anywhere, nothing is invented", async () => {
  const { events, adapter, base } = session();
  await adapter.handleHook({ ...base, hook_event_name: "UserPromptSubmit", prompt: "hi" });
  await adapter.handleHook({ ...base, hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "Explore" });
  assert.equal(events.filter((e) => e.model).length, 0);
});

test("claude: SessionStart's model reaches the parent", async () => {
  const { adapter, base, models } = session();
  await adapter.handleHook({ ...base, hook_event_name: "SessionStart", source: "startup", model: "claude-s" });
  assert.deepEqual(models("parent"), [["agent_info", "claude-s", "session"]]);
});

test("claude: a bridge attached mid-session reads the model from the transcript, and follows a switch", async () => {
  const { transcript, adapter, base, models, events } = session();
  fs.writeFileSync(transcript, jsonl(user("hi"), reply("claude-a")));
  await adapter.handleHook({ ...base, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } });
  fs.appendFileSync(transcript, jsonl(user("result"), reply("claude-b")));
  await adapter.handleHook({ ...base, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } });
  assert.deepEqual(models("parent"), [["agent_info", "claude-a", "session"], ["agent_info", "claude-b", "session"]]);
  // A reconnecting Lens gets the current model in the snapshot.
  const city = adapter.city;
  const spawn = city.snapshot().find((e) => e.type === "agent_spawn" && e.agentId === "parent");
  assert.equal(spawn.model, "claude-b");
  assert.equal(spawn.modelScope, "session");
  assert.ok(events.length > 0);
});

test("claude: a reported switch is not undone by an older transcript reply", async () => {
  const { transcript, adapter, base, models } = session();
  fs.writeFileSync(transcript, jsonl(reply("claude-a")));
  await adapter.handleHook({ ...base, hook_event_name: "UserPromptSubmit", prompt: "hi" });
  await adapter.handleHook({ ...base, hook_event_name: "PostModelSwitch", from_model: "claude-a", to_model: "claude-b" });
  await adapter.handleHook({ ...base, hook_event_name: "UserPromptSubmit", prompt: "next" });
  assert.deepEqual(models("parent").map((m) => m[1]), ["claude-a", "claude-b"]);
});

test("claude: a worker takes the model its Agent call named", async () => {
  const { transcript, adapter, base, models } = session();
  fs.writeFileSync(transcript, jsonl(reply("claude-s")));
  await adapter.handleHook({ ...base, hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { description: "Read", model: "haiku" } });
  await adapter.handleHook({ ...base, hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "general-purpose" });
  assert.deepEqual(models("a1"), [["agent_spawn", "haiku", "agent"]]);
});

test("claude: a worker without a named model shows the session default until its own transcript says more", async () => {
  const { transcript, adapter, base, models } = session();
  fs.writeFileSync(transcript, jsonl(reply("claude-s")));
  await adapter.handleHook({ ...base, hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { description: "Read" } });
  await adapter.handleHook({ ...base, hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "Explore" });
  const own = subagentTranscriptPath(transcript, "a1");
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, jsonl(user("task"), reply("claude-small", { isSidechain: true })));
  await adapter.handleHook({ ...base, hook_event_name: "PreToolUse", agent_id: "a1", agent_type: "Explore", tool_name: "Read", tool_input: {} });
  assert.deepEqual(models("a1"), [["agent_spawn", "claude-s", "session"], ["agent_info", "claude-small", "agent"]]);
});

test("claude: SubagentStop's own transcript path is used", async () => {
  const { dir, adapter, base, models } = session();
  await adapter.handleHook({ ...base, hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "Explore" });
  const own = path.join(dir, "elsewhere.jsonl");
  fs.writeFileSync(own, jsonl(reply("claude-small", { isSidechain: true })));
  await adapter.handleHook({ ...base, hook_event_name: "SubagentStop", agent_id: "a1", agent_type: "Explore", agent_transcript_path: own });
  assert.deepEqual(models("a1"), [["agent_info", "claude-small", "agent"]]);
});

test("claude: workers that started before the model was known get the session default later", async () => {
  const { transcript, adapter, base, models } = session();
  await adapter.handleHook({ ...base, hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "Explore" });
  fs.writeFileSync(transcript, jsonl(reply("claude-s")));
  await adapter.handleHook({ ...base, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } });
  assert.deepEqual(models("a1"), [["agent_info", "claude-s", "session"]]);
});

test("claude: a reply written to the transcript just after its hook is still picked up", async () => {
  const { transcript, adapter, base, models } = session();
  fs.writeFileSync(transcript, jsonl(user("hi")));
  await adapter.handleHook({ ...base, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } });
  assert.deepEqual(models("parent"), []);
  fs.appendFileSync(transcript, jsonl(reply("claude-late")));
  await new Promise((r) => setTimeout(r, 1700));
  assert.deepEqual(models("parent"), [["agent_info", "claude-late", "session"]]);
});
