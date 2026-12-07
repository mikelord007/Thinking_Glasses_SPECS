// Repository operations, agent facts and Lens instructions: what the adapters
// report to the city beyond plain activity.
const test = require("node:test");
const assert = require("node:assert/strict");
const { City } = require("../lib/city");
const { ClaudeAdapter } = require("../lib/claude");
const { gitOpOf } = require("../lib/ops");

function setup(options = {}) {
  const events = [];
  const statuses = [];
  const city = new City((e) => events.push(e), () => {});
  const adapter = new ClaudeAdapter(city, () => {}, {
    lensConnected: () => true,
    onInstruction: (id, state, text, detail) => statuses.push({ id, state, text, detail }),
    ...options,
  });
  const base = { session_id: "s", cwd: __dirname };
  const hook = (name, extra = {}) => adapter.handleHook({ ...base, hook_event_name: name, ...extra });
  return { events, statuses, city, adapter, hook };
}

test("gitOpOf: recognises push, pull, clone and commit, and the remote", () => {
  assert.deepEqual(gitOpOf("git push"), { op: "push", remote: "origin" });
  assert.deepEqual(gitOpOf("git push -u upstream main"), { op: "push", remote: "upstream" });
  assert.deepEqual(gitOpOf("git -C web pull --rebase"), { op: "pull", remote: "origin" });
  assert.deepEqual(gitOpOf("git clone https://example.com/a/b.git dest"), { op: "clone", remote: "example.com" });
  assert.deepEqual(gitOpOf('git add . && git commit -m "x"'), { op: "commit", remote: "" });
  assert.deepEqual(gitOpOf('git add . && git commit -m "x" && git push'), { op: "push", remote: "origin" });
});

test("gitOpOf: other commands, dry runs and look-alikes are not operations", () => {
  assert.equal(gitOpOf("npm test"), null);
  assert.equal(gitOpOf("git status"), null);
  assert.equal(gitOpOf("git push --dry-run"), null);
  assert.equal(gitOpOf("echo github push"), null);
  assert.equal(gitOpOf(""), null);
  assert.equal(gitOpOf(undefined), null);
});

test("claude: a commit alone is a commit, never a push; a push reports its result", async () => {
  const { events, hook } = setup();
  await hook("SessionStart");
  await hook("PostToolUse", { tool_name: "Bash", tool_input: { command: 'git commit -m "x"' } });
  await hook("PostToolUse", { tool_name: "Bash", tool_input: { command: "git push origin main" } });
  await hook("PostToolUseFailure", { tool_name: "Bash", tool_input: { command: "git pull" }, error: "Exit code 1" });
  const ops = events.filter((e) => e.type === "repo_op");
  assert.deepEqual(ops.map((e) => [e.op, e.ok, e.remote]), [["commit", true, ""], ["push", true, "origin"], ["pull", false, "origin"]]);
});

test("city: repository operations are not replayed to a reconnecting Lens", async () => {
  const { city, hook } = setup();
  await hook("SessionStart");
  await hook("PostToolUse", { tool_name: "Bash", tool_input: { command: "git push" } });
  assert.equal(city.snapshot().filter((e) => e.type === "repo_op").length, 0);
});

test("claude: the session model is labelled as the session's; an Agent call's own model as the agent's", async () => {
  const { events, city, hook } = setup();
  await hook("SessionStart", { model: "claude-test-1" });
  const parent = city.snapshot().find((e) => e.type === "agent_spawn" && e.role === "parent");
  assert.equal(parent.model, "claude-test-1");
  assert.equal(parent.modelScope, "session");

  await hook("PreToolUse", { tool_name: "Agent", tool_input: { description: "Build the waitlist form", prompt: "…" } });
  await hook("SubagentStart", { agent_id: "a1", agent_type: "general-purpose" });
  await hook("PreToolUse", { tool_name: "Agent", tool_input: { description: "Write the tests", model: "haiku", prompt: "…" } });
  await hook("SubagentStart", { agent_id: "a2", agent_type: "general-purpose" });
  const spawns = events.filter((e) => e.type === "agent_spawn" && e.role === "worker");
  assert.deepEqual(spawns.map((e) => [e.task, e.model, e.modelScope]), [
    ["Build the waitlist form", "claude-test-1", "session"],
    ["Write the tests", "haiku", "agent"],
  ]);
});

test("claude: a worker with no known model carries none", async () => {
  const { events, hook } = setup();
  await hook("SessionStart");
  await hook("SubagentStart", { agent_id: "a1", agent_type: "general-purpose" });
  const spawn = events.find((e) => e.type === "agent_spawn" && e.role === "worker");
  assert.equal(spawn.model, undefined);
  assert.equal(spawn.modelScope, undefined);
});

test("claude: an instruction sent while a turn runs is delivered when that turn ends", async () => {
  const { statuses, adapter, hook } = setup();
  await hook("SessionStart");
  await hook("UserPromptSubmit", { prompt: "build the page" });
  assert.equal(adapter.instruct("i1", "Change the background to #8C6851"), "queued");
  const out = await hook("Stop");
  assert.equal(out.decision, "block");
  assert.match(out.reason, /Change the background to #8C6851/);
  assert.deepEqual(statuses.map((s) => s.state), ["queued", "sent"]);
  // The next Stop has nothing queued: the turn really ends.
  assert.equal(await hook("Stop"), undefined);
});

test("claude: an idle session with nothing to wake it saves the instruction and gives it with the next prompt", async () => {
  const { statuses, adapter, hook } = setup();
  await hook("SessionStart");
  assert.equal(adapter.instruct("i1", "Change the background"), "waiting");
  assert.equal(statuses[0].state, "waiting");
  assert.equal(statuses[0].text, "Change the background");
  assert.match(statuses[0].detail, /next thing you type in Claude's terminal/);
  const out = await hook("UserPromptSubmit", { prompt: "also fix the typo" });
  assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(out.hookSpecificOutput.additionalContext, /While you were idle, the user also confirmed an instruction .*"Change the background"/);
  assert.deepEqual(statuses.map((s) => s.state), ["waiting", "sent"]);
  assert.match(statuses[1].detail, /with the prompt you typed/);
  // Given once only.
  assert.equal(await hook("UserPromptSubmit", { prompt: "next" }), undefined);
});

test("claude: no session attached is still a handoff", () => {
  const { statuses, adapter } = setup();
  assert.equal(adapter.instruct("i1", "Hello"), "handoff");
  assert.match(statuses[0].detail, /No Claude session is attached/);
});

test("claude: with a held Stop, an instruction starts the next turn at once", async () => {
  const { statuses, adapter, hook } = setup({ holdStopMs: 5000 });
  await hook("SessionStart");
  await hook("UserPromptSubmit", { prompt: "build the page" });
  const stop = hook("Stop");
  await new Promise((r) => setImmediate(r));
  assert.equal(adapter.instruct("i1", "Make it green"), "sent");
  const out = await stop;
  assert.equal(out.decision, "block");
  assert.match(out.reason, /Make it green/);
  assert.equal(statuses.at(-1).state, "sent");
});

test("claude: a held Stop whose session hung up takes no instruction", async () => {
  const { statuses, adapter, hook } = setup({ holdStopMs: 5000 });
  await hook("SessionStart");
  await hook("UserPromptSubmit", { prompt: "build the page" });
  const stop = hook("Stop");
  await new Promise((r) => setImmediate(r));
  adapter.stopHookGone(); // the Claude process exited while its Stop was held
  assert.equal(await stop, undefined);
  assert.equal(adapter.instruct("i1", "Make it green"), "waiting");
  assert.equal(statuses.at(-1).state, "waiting");
});

test("claude: a held Stop lets go when its time is up", async () => {
  const { hook } = setup({ holdStopMs: 30 });
  await hook("SessionStart");
  await hook("UserPromptSubmit", { prompt: "x" });
  assert.equal(await hook("Stop"), undefined);
});

test("city: a worker's outcome travels with agent_done and survives a snapshot", () => {
  const events = [];
  const city = new City((e) => events.push(e), () => {});
  city.reset({ provider: "claude", sessionId: "s", task: "", repo: "r", districts: [] });
  city.spawn("w1", "worker", "W");
  city.done("w1", "failed");
  assert.equal(events.at(-1).outcome, "failed");
  assert.equal(city.snapshot().find((e) => e.type === "agent_done").outcome, "failed");
});
