// How a Lens instruction reaches Claude Code: the wake-up hook, the MCP channel,
// the next prompt, and a message for a subagent.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { City } = require("../lib/city");
const { ClaudeAdapter, channelInstructionId } = require("../lib/claude");
const { McpServer } = require("../lib/mcp");

function setup(options = {}) {
  const statuses = [];
  const pushed = [];
  const city = new City(() => {}, () => {});
  const adapter = new ClaudeAdapter(city, () => {}, {
    lensConnected: () => true,
    onInstruction: (id, state, text, detail) => statuses.push({ id, state, text, detail }),
    ...options,
  });
  const base = { session_id: "s", cwd: __dirname };
  const hook = (name, extra = {}) => adapter.handleHook({ ...base, hook_event_name: name, ...extra });
  const wait = (extra = {}) => {
    const gone = [];
    const out = adapter.wait({ ...base, hook_event_name: "Stop", ...extra }, (fn) => gone.push(fn));
    return { out, hangUp: () => gone.forEach((fn) => fn()) };
  };
  return { statuses, pushed, adapter, hook, wait };
}
const tick = () => new Promise((r) => setImmediate(r));

// ---- the wake-up hook ------------------------------------------------------------

test("wake-up hook: an idle session is woken with the instruction, and the next one waits for that turn", async () => {
  const { statuses, adapter, hook, wait } = setup();
  await hook("SessionStart");
  await hook("UserPromptSubmit", { prompt: "first" });
  await hook("Stop");
  const w = wait();
  assert.equal(adapter.instruct("i1", "Make it green"), "sent");
  const answer = await w.out;
  assert.match(answer.deliver, /Their instruction: "Make it green"/);
  assert.deepEqual(statuses.at(-1), { id: "i1", state: "sent", text: "Make it green", detail: "Claude is starting on it." });
  // The woken turn is running: the next instruction goes at its Stop.
  assert.equal(adapter.instruct("i2", "And blue"), "queued");
  const out = await hook("Stop");
  assert.match(out.reason, /And blue/);
});

test("wake-up hook: a newer hook takes over; one that hangs up wakes nothing", async () => {
  const { adapter, hook, wait } = setup();
  await hook("SessionStart");
  const first = wait();
  const second = wait();
  assert.equal((await first.out).stop, true);
  second.hangUp();
  assert.equal(await second.out, undefined);
  assert.equal(adapter.instruct("i1", "Hello"), "waiting");
});

test("wake-up hook: something saved while nothing could wake Claude goes as soon as a hook waits", async () => {
  const { statuses, adapter, hook, wait } = setup();
  await hook("SessionStart");
  assert.equal(adapter.instruct("i1", "Saved one"), "waiting");
  const w = wait();
  assert.match((await w.out).deliver, /Saved one/);
  assert.deepEqual(statuses.map((s) => s.state), ["waiting", "sent"]);
});

test("wake-up hook: after a bridge restart the waiting hook attaches its session again", async () => {
  const { statuses, adapter, wait } = setup();
  const w = wait({ session_id: "s9" });
  await tick();
  assert.equal(adapter.sessionId, "s9");
  assert.equal(adapter.instruct("i1", "Hi again"), "sent");
  assert.match((await w.out).deliver, /Hi again/);
  assert.equal(statuses.at(-1).state, "sent");
});

test("wake-up hook: a hook from another session is told to stop; a long poll is told to ask again", async () => {
  const { hook, wait } = setup({ waitPollMs: 20 });
  await hook("SessionStart");
  assert.equal((await wait({ session_id: "other" }).out).stop, true);
  assert.deepEqual(await wait().out, { again: true });
});

test("wake-up hook: the session ending stops the hook and hands back anything saved", async () => {
  const { statuses, adapter, hook, wait } = setup({ channel: () => 0 });
  await hook("SessionStart");
  const w = wait();
  w.hangUp();
  adapter.instruct("i1", "Later");
  await hook("SessionEnd");
  assert.equal(statuses.at(-1).state, "handoff");
  assert.match(statuses.at(-1).detail, /session ended/);
});

// ---- the MCP channel -----------------------------------------------------------------

test("channel: an idle session without a hook gets a channel message; the turn it starts confirms it", async () => {
  const sent = [];
  const { statuses, adapter, hook } = setup({ channel: (content, meta) => (sent.push({ content, meta }), 1) });
  await hook("SessionStart");
  assert.equal(adapter.instruct("i-1", "Paint it red"), "waiting");
  assert.match(statuses.at(-1).detail, /Sent through the Thinking Glasses channel; waiting for the session to start on it/);
  assert.deepEqual(sent[0].meta, { instruction_id: "i_1" });
  assert.match(sent[0].content, /"Paint it red"/);
  // Claude Code reports the channel message as the prompt of the turn it starts.
  const out = await hook("UserPromptSubmit", { prompt: `<channel source="thinking-glasses" instruction_id="i_1">\n${sent[0].content}\n</channel>` });
  assert.equal(out, undefined); // not given a second time
  assert.deepEqual(statuses.at(-1), { id: "i-1", state: "sent", text: "Paint it red", detail: "Claude is starting on it through the Thinking Glasses channel." });
  // Once the channel has worked, the next one is reported as sent straight away.
  await hook("Stop");
  assert.equal(adapter.instruct("i2", "Now blue"), "sent");
  assert.match(statuses.at(-1).detail, /Sent through the Thinking Glasses channel; Claude is starting on it/);
});

test("channel: a turn starting right after the message also confirms it", async () => {
  const { statuses, adapter, hook } = setup({ channel: () => 1 });
  await hook("SessionStart");
  adapter.instruct("i1", "Paint it red");
  await hook("PreToolUse", { tool_name: "Read", tool_input: { file_path: __filename } });
  assert.equal(statuses.at(-1).state, "sent");
});

test("channel: a message no turn picks up falls back to the next prompt, and says so", async () => {
  const { statuses, adapter, hook } = setup({ channel: () => 1, channelConfirmMs: 20 });
  await hook("SessionStart");
  adapter.instruct("i1", "Paint it red");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(statuses.at(-1).state, "waiting");
  assert.match(statuses.at(-1).detail, /did not start on the channel message/);
  assert.doesNotMatch(statuses.at(-1).detail, /get_room_context/); // no pictures came with this one
  const out = await hook("UserPromptSubmit", { prompt: "hello" });
  assert.match(out.hookSpecificOutput.additionalContext, /Paint it red/);
});

test("channel: the prompt of a channel turn is recognised by its source", () => {
  assert.equal(channelInstructionId('<channel source="thinking-glasses" instruction_id="i_7">x</channel>'), "i_7");
  assert.equal(channelInstructionId('<channel source="plugin:thinking-glasses" instruction_id="a">x</channel>'), "a");
  assert.equal(channelInstructionId('<channel source="other" instruction_id="a">x</channel>'), null);
  assert.equal(channelInstructionId("plain prompt"), null);
});

test("channel: the MCP server streams channel messages to Claude Code clients only", async () => {
  const mcp = new McpServer({ views: {}, rooms: { get() {}, list: () => [] }, log: () => {} });
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    await mcp.handleHttp(req, res, body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  try {
    const init = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", clientInfo: { name: "claude-code", version: "2" } } }) });
    const sid = init.headers.get("mcp-session-id");
    assert.ok(sid);
    assert.equal((await init.json()).result.capabilities.experimental["claude/channel"] !== undefined, true);
    const stream = await fetch(url, { headers: { accept: "text/event-stream", "mcp-session-id": sid } });
    assert.match(stream.headers.get("content-type"), /text\/event-stream/);
    const reader = stream.body.getReader();
    await reader.read(); // the opening comment
    assert.equal(mcp.channelStreams(), 1);
    assert.equal(mcp.pushChannel("do it", { instruction_id: "x1" }), 1);
    const { value } = await reader.read();
    const line = Buffer.from(value).toString().split("\n").find((l) => l.startsWith("data: "));
    assert.deepEqual(JSON.parse(line.slice(6)), { jsonrpc: "2.0", method: "notifications/claude/channel", params: { content: "do it", meta: { instruction_id: "x1" } } });
    await reader.cancel();
    // A client that is not Claude Code gets no channel message.
    const other = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "codex" } } }) });
    const s2 = await fetch(url, { headers: { accept: "text/event-stream", "mcp-session-id": other.headers.get("mcp-session-id") } });
    await s2.body.getReader().read();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mcp.pushChannel("x"), 0);
  } finally {
    mcp.close();
    server.closeAllConnections();
    server.close();
  }
});

// ---- talking to one agent ----------------------------------------------------------

async function withWorker(hook) {
  await hook("SessionStart");
  await hook("PreToolUse", { tool_name: "Agent", tool_input: { description: "Write the tests", prompt: "…" } });
  await hook("SubagentStart", { agent_id: "a1", agent_type: "general-purpose" });
}

test("to a worker: a running subagent's message goes to the parent to pass on with SendMessage", async () => {
  const { statuses, adapter, hook } = setup();
  await withWorker(hook);
  assert.equal(adapter.instruct("i1", "Use vitest", null, "a1"), "queued");
  assert.equal(statuses.at(-1).detail, "Given to the parent to pass on to Write the tests (only the parent can message a running subagent). Claude gets it when its current turn ends.");
  const out = await hook("Stop");
  assert.match(out.reason, /addressed to your subagent "Write the tests" \(agent id a1\), which is still running: pass it on to that subagent now with SendMessage \(to: "a1"\)/);
  assert.match(out.reason, /"Use vitest"/);
});

test("to a worker: a finished subagent's message goes to the parent instead, and the detail says so", async () => {
  const { statuses, adapter, hook, wait } = setup();
  await withWorker(hook);
  await hook("SubagentStop", { agent_id: "a1" });
  await hook("Stop");
  const w = wait();
  assert.equal(adapter.instruct("i1", "Add one more test", null, "a1"), "sent");
  assert.equal(statuses.at(-1).detail, "Write the tests has finished and cannot take messages, so it went to the parent instead. Claude is starting on it.");
  assert.match((await w.out).deliver, /which has already finished and cannot take messages, so it comes to you/);
});

test("to a worker: an agent the session does not know goes to the parent", async () => {
  const { statuses, adapter, hook } = setup();
  await hook("SessionStart");
  await hook("UserPromptSubmit", { prompt: "x" });
  adapter.instruct("i1", "Hi", null, "nobody");
  assert.match(statuses.at(-1).detail, /^That agent is not in this Claude session, so it went to the parent\./);
});

test("to the parent: the wording is exactly as before", async () => {
  const { statuses, adapter, hook } = setup();
  await hook("SessionStart");
  await hook("UserPromptSubmit", { prompt: "x" });
  adapter.instruct("i1", "Hi", null, "parent");
  assert.equal(statuses.at(-1).detail, "Claude gets it when its current turn ends.");
});

// ---- Codex: a worker thread takes its own message ---------------------------------------

const { CodexAdapter, appServerArgs } = require("../lib/codex");

function codexSession() {
  const statuses = [];
  const calls = [];
  const city = new City(() => {}, () => {});
  const adapter = new CodexAdapter(city, () => {}, { lensConnected: () => true, onInstruction: (id, state, text, detail) => statuses.push({ id, state, text, detail }) });
  adapter.rpc = async (method, params) => (calls.push({ method, params }), {});
  adapter._bindRoot({ id: "root", cwd: __dirname });
  adapter._adoptChild({ id: "t-w", agentNickname: "Tester" }, false);
  return { adapter, statuses, calls };
}

test("codex: a working sub-agent is steered with the message, inside its current turn", async () => {
  const { adapter, statuses, calls } = codexSession();
  adapter._onNotification("turn/started", { threadId: "t-w", turn: { id: "turn-7" } });
  assert.equal(adapter.instruct("i1", "Use vitest", null, "t-w"), "sent");
  await tick();
  assert.deepEqual(calls.at(-1), { method: "turn/steer", params: { threadId: "t-w", input: [{ type: "text", text: "Use vitest", text_elements: [] }], expectedTurnId: "turn-7" } });
  assert.equal(statuses.at(-1).detail, "Given to Tester directly, in the work it is doing now.");
});

test("codex: an idle sub-agent gets a turn of its own; a finished one's message goes to the parent", async () => {
  const { adapter, statuses, calls } = codexSession();
  adapter.instruct("i1", "One more", null, "t-w");
  await tick();
  assert.equal(calls.at(-1).method, "turn/start");
  assert.equal(calls.at(-1).params.threadId, "t-w");
  assert.equal(statuses.at(-1).detail, "Tester is starting on it.");
  adapter._onNotification("turn/started", { threadId: "t-w", turn: { id: "t2" } });
  adapter._onNotification("turn/completed", { threadId: "t-w", turn: { id: "t2", status: "completed" } });
  adapter.instruct("i2", "And another", null, "t-w");
  await tick();
  assert.equal(calls.at(-1).params.threadId, "root");
  assert.match(calls.at(-1).params.input[0].text, /addressed to your sub-agent "Tester", which has finished, so it comes to you/);
  assert.equal(statuses.at(-1).detail, "Tester has finished, so it went to the parent instead. Codex is starting on it.");
});

test("codex: a message for the parent is exactly as before; the app-server gets the MCP server", async () => {
  const { adapter, calls } = codexSession();
  adapter.instruct("i1", "Make it blue", null, "parent");
  await tick();
  assert.deepEqual(calls.at(-1), { method: "turn/start", params: { threadId: "root", input: [{ type: "text", text: "Make it blue", text_elements: [] }] } });
  assert.deepEqual(appServerArgs("ws://127.0.0.1:4500", "http://127.0.0.1:8787/mcp"), ["app-server", "--listen", "ws://127.0.0.1:4500", "-c", 'mcp_servers.thinking-glasses.url="http://127.0.0.1:8787/mcp"']);
  assert.deepEqual(appServerArgs("ws://x", null), ["app-server", "--listen", "ws://x"]);
});
