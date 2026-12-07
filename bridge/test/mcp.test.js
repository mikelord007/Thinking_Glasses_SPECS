const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");

process.env.TG_CITY_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tg-cache-"));

const { McpServer, TOOLS } = require("../lib/mcp");
const { RoomContexts } = require("../lib/rooms");
const { RepoViews } = require("../lib/views");
const { checkCapture } = require("../lib/capture");
const { Inventory } = require("../lib/inventory");

const tmp = (p = "tg-mcp-") => fs.mkdtempSync(path.join(os.tmpdir(), p));
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

/** A 1-byte-payload GLB with a correct header. */
function glb() {
  const b = Buffer.alloc(12);
  b.writeUInt32LE(0x46546c67, 0);
  b.writeUInt32LE(2, 4);
  b.writeUInt32LE(12, 8);
  return b;
}

/** RepoViews on a temp project, with the browser replaced by a fake capture. */
function setup({ root = tmp(), captureOk = true, background = "#123456" } = {}) {
  const events = [];
  const work = tmp("tg-views-");
  const views = new RepoViews({ emit: (e) => events.push(e), log: () => {}, dir: path.join(work, "preview"), modelDir: path.join(work, "model"), districts: () => [] });
  views.refreshViews = () => {};
  const p = views.preview;
  p._captureOnce = async () => {
    if (!captureOk) {
      Object.assign(p._state, { status: "failed", error: `Dev server is not answering at ${p._config.url}` });
      return p.state();
    }
    const version = p._state.version + 1;
    const file = path.join(p.dir, `preview-${version}.png`);
    fs.writeFileSync(file, PNG);
    p._files.set(version, file);
    Object.assign(p._state, { status: "ok", version, capturedAt: Date.now(), error: "", background });
    return p.state();
  };
  if (root) views.attach(root);
  const rooms = new RoomContexts();
  const mcp = new McpServer({ views, rooms, log: () => {} });
  const call = async (name, args = {}) => (await mcp.dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).result;
  return { views, rooms, mcp, events, root, call, close: () => views.close() };
}
const text = (r) => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");

// ---- protocol ---------------------------------------------------------------

test("mcp: initialize, ping, tools/list, notifications and unknown methods", async () => {
  const { mcp, close } = setup({ root: null });
  const init = await mcp.dispatch({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false }, experimental: { "claude/channel": {} } });
  assert.match(init.result.instructions, /show_web/);
  assert.ok(init.result.instructions.length < 4096);
  assert.equal(init.result.serverInfo.name, "thinking-glasses");
  const odd = await mcp.dispatch({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
  assert.equal(odd.result.protocolVersion, "2025-06-18");
  assert.deepEqual((await mcp.dispatch({ jsonrpc: "2.0", id: 3, method: "ping" })).result, {});
  const list = await mcp.dispatch({ jsonrpc: "2.0", id: 4, method: "tools/list" });
  assert.deepEqual(list.result.tools.map((t) => t.name), ["show_web", "show_model", "clear_output", "get_room_context", "describe_architecture", "list_room_contexts"]);
  assert.ok(list.result.tools.every((t) => t.inputSchema.type === "object"));
  assert.equal(await mcp.dispatch({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.equal((await mcp.dispatch({ jsonrpc: "2.0", id: 5, method: "resources/list" })).error.code, -32601);
  assert.equal((await mcp.dispatch({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "nope" } })).error.code, -32602);
  assert.equal((await mcp.dispatch({ id: 7, method: "ping" })).error.code, -32600);
  await close();
});

test("mcp: over HTTP: JSON answers, 202 for notifications, 405 for GET, 403 for a foreign Origin, 400 for bad JSON", async () => {
  const { mcp, close } = setup({ root: null });
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    await mcp.handleHttp(req, res, body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  const post = (body, headers = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body });
  try {
    const r1 = await post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    assert.equal(r1.status, 200);
    assert.match(r1.headers.get("content-type"), /application\/json/);
    assert.equal((await r1.json()).result.tools.length, TOOLS.length);
    assert.equal((await post(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))).status, 202);
    assert.equal((await fetch(url)).status, 405);
    assert.equal((await post("{}", { origin: "http://evil.example" })).status, 403);
    assert.equal((await post(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }), { origin: "http://localhost:3000" })).status, 200);
    const bad = await post("{nope");
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error.code, -32700);
    const batch = await (await post(JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", method: "notifications/x" }]))).json();
    assert.deepEqual(batch, [{ jsonrpc: "2.0", id: 1, result: {} }]);
  } finally {
    server.close();
    await close();
  }
});

// ---- show_web ---------------------------------------------------------------

test("show_web: only http(s) pages on this computer", async () => {
  const { call, events, close } = setup();
  for (const url of ["https://example.com/", "file:///C:/x.html", "ftp://localhost/", "http://user:pw@localhost/", 42]) {
    const r = await call("show_web", { url });
    assert.equal(r.isError, true, String(url));
  }
  assert.equal(events.filter((e) => e.type === "preview_update" && e.declaredBy === "agent").length, 0);
  await close();
});

test("show_web: captures, tells the Lens, and returns colour and screenshot", async () => {
  const { call, events, views, close } = setup();
  const r = await call("show_web", { url: "http://localhost:5173/", width: 800, height: 600, selector: "main" });
  assert.equal(r.isError, undefined);
  assert.match(text(r), /now show http:\/\/localhost:5173\/ \(800x600\)/);
  assert.match(text(r), /background colour of `main`: #123456/);
  assert.deepEqual(r.content[1], { type: "image", data: PNG.toString("base64"), mimeType: "image/png" });
  const last = events.filter((e) => e.type === "preview_update").at(-1);
  assert.equal(last.status, "ok");
  assert.equal(last.declaredBy, "agent");
  assert.equal(last.pageUrl, "http://localhost:5173/");
  assert.equal(views.preview.isConfigured(), true, "later edits capture it again");
  await close();
});

test("show_web: a failed capture is an error the agent can read", async () => {
  const { call, close } = setup({ captureOk: false });
  const r = await call("show_web", { url: "http://127.0.0.1:9/" });
  assert.equal(r.isError, true);
  assert.match(text(r), /screenshot failed: Dev server is not answering/);
  await close();
});

// ---- show_model -------------------------------------------------------------

test("show_model: needs an attached project and a file inside it", async () => {
  const none = setup({ root: null });
  assert.match(text(await none.call("show_model", { path: "a.glb" })), /No project is attached/);
  await none.close();
  const { call, close, events } = setup();
  assert.match(text(await call("show_model", { path: "../x.glb" })), /inside the project/);
  assert.match(text(await call("show_model", { path: path.join(os.tmpdir(), "elsewhere.glb") })), /must be inside the project/);
  assert.match(text(await call("show_model", { path: "thing.obj" })), /Only \.glb and \.gltf/);
  assert.equal(events.filter((e) => e.type === "model_update" && e.declaredBy === "agent").length, 0, "a refused path changes nothing");
  await close();
});

test("show_model: a valid GLB becomes a version on the pedestal; a broken one is a plain error", async () => {
  const { call, events, root, close } = setup();
  fs.mkdirSync(path.join(root, "out"));
  fs.writeFileSync(path.join(root, "out", "thing.glb"), glb());
  const r = await call("show_model", { path: path.join(root, "out", "thing.glb") });
  assert.equal(r.isError, undefined, text(r));
  assert.match(text(r), /now show out\/thing\.glb .* \(version 1, 1 KB\)/);
  const ev = events.filter((e) => e.type === "model_update").at(-1);
  assert.deepEqual([ev.state, ev.version, ev.declaredBy, ev.path], ["ok", 1, "agent", "out/thing.glb"]);
  fs.writeFileSync(path.join(root, "bad.glb"), Buffer.from("not a glb at all"));
  const bad = await call("show_model", { path: "bad.glb" });
  assert.equal(bad.isError, true);
  assert.match(text(bad), /Not a GLB file .* keeps showing version 1/);
  assert.match(text(await call("show_model", { path: "missing.glb" })), /No file at missing\.glb yet/);
  await close();
});

// ---- clear_output -----------------------------------------------------------

test("clear_output: back to the config file's choice, or empty", async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, ".thinking-glasses.json"), JSON.stringify({ preview: { url: "http://127.0.0.1:4000/" } }));
  fs.writeFileSync(path.join(root, "m.glb"), glb());
  const { call, events, close } = setup({ root });
  await new Promise((r) => setTimeout(r, 10));
  await call("show_web", { url: "http://localhost:5173/" });
  const web = await call("clear_output", { kind: "web" });
  assert.match(text(web), /Cleared the web page set with show_web\. The board is back to the page .* \(http:\/\/127\.0\.0\.1:4000\/\)/);
  const ev = events.filter((e) => e.type === "preview_update").at(-1);
  assert.deepEqual([ev.pageUrl, ev.declaredBy], ["http://127.0.0.1:4000/", "config"]);
  await call("show_model", { path: "m.glb" });
  assert.match(text(await call("clear_output", { kind: "model" })), /Cleared the model .* The pedestal is now empty\./);
  const m = events.filter((e) => e.type === "model_update").at(-1);
  assert.deepEqual([m.configured, m.declaredBy], [false, ""]);
  assert.match(text(await call("clear_output", { kind: "model" })), /No model had been set/);
  assert.equal((await call("clear_output", { kind: "sound" })).isError, true);
  await close();
});

test("outputs: the config-file route is unchanged and labelled as such", async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, ".thinking-glasses.json"), JSON.stringify({ model: "m.glb" }));
  fs.writeFileSync(path.join(root, "m.glb"), glb());
  const { events, close } = setup({ root });
  const m = events.filter((e) => e.type === "model_update").at(-1);
  assert.deepEqual([m.state, m.path, m.declaredBy], ["ok", "m.glb", "config"]);
  await close();
});

// ---- room context -------------------------------------------------------------

test("get_room_context: nothing yet, then the newest capture with labelled measurements and its pictures", async () => {
  const { call, rooms, close } = setup({ root: null });
  assert.equal(text(await call("get_room_context")), "Nothing has been sent from the glasses yet.");
  assert.equal(text(await call("list_room_contexts")), "Nothing has been sent from the glasses yet.");
  const att = (kind) => ({ kind, mime: "image/jpeg", data: JPEG.toString("base64"), width: 320, height: 240 });
  rooms.add("r1", "Is the button colour like this?", checkCapture({ attachments: [att("frame"), att("crop")], context: { color: "#AA5500", widthCm: 4, source: "glasses", notes: ["size estimated from depth"] } }), 1000);
  rooms.status("r1", "handoff", "Claude is idle and cannot be started from here.");
  rooms.add("r2", "How big is this?", checkCapture({ context: { widthCm: 30, source: "preview" } }), 2000);
  rooms.add("r3", "plain words only", checkCapture({}), 3000); // nothing extra: not recorded
  const newest = await call("get_room_context");
  assert.match(text(newest), /Capture r2/);
  assert.match(text(newest), /From the Lens Studio simulator, not the user's real room \(a simulated room, so these are not real-world measurements\): it is about 30 cm wide/);
  assert.equal(newest.content.length, 1);
  const r1 = await call("get_room_context", { id: "r1" });
  assert.match(text(r1), /The wearer's words: "Is the button colour like this\?"/);
  assert.match(text(r1), /the camera of their glasses/);
  assert.match(text(r1), /Measured on the glasses in the user's real room: its average colour is #AA5500/);
  assert.match(text(r1), /Caveats from the Lens: size estimated from depth/);
  assert.match(text(r1), /As an instruction it was handoff/);
  assert.deepEqual(r1.content.slice(1).map((c) => [c.type, c.mimeType, c.data]), [["image", "image/jpeg", JPEG.toString("base64")], ["image", "image/jpeg", JPEG.toString("base64")]]);
  assert.match(text(await call("get_room_context", { id: "zz" })), /No capture with id "zz"/);
  assert.match(text(await call("list_room_contexts")), /^r2 .*"How big is this\?"  0 pictures, from preview\nr1 .*2 pictures, from glasses$/);
  await close();
});

test("rooms: only the newest few are kept", () => {
  const rooms = new RoomContexts({ keep: 2 });
  for (const id of ["a", "b", "c"]) rooms.add(id, id, { images: [], context: { source: "glasses", widthCm: 1 } });
  assert.deepEqual(rooms.list().map((r) => r.id), ["c", "b"]);
});

test("mcp: describe_architecture lists the parts, keeps verified items and rejects the rest with the reason", async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, "server"));
  fs.writeFileSync(path.join(root, "server", "index.js"), ["// Order API server", "const http = require('http');", "http.createServer(() => {}).listen(3000);", ""].join("\n"));
  fs.mkdirSync(path.join(root, "web"));
  fs.writeFileSync(path.join(root, "web", "index.html"), ["<title>Shop</title>", "<script>fetch('/api/orders')</script>", ""].join("\n"));
  const { views, call, close } = setup({ root });
  // The real architecture scan, on the project's real districts.
  const districts = Inventory.for(root).scan().districts();
  views.districts = () => districts;
  views.refreshViews = RepoViews.prototype.refreshViews.bind(views);
  try {
    const first = await call("describe_architecture", {});
    assert.equal(first.isError, undefined);
    assert.match(text(first), /The parts the glasses show now/);
    const id = (text(first).match(/^ {2}(c-[A-Za-z0-9_-]+)/m) || [])[1];
    assert.ok(id, text(first));
    const r = await call("describe_architecture", {
      components: [
        { id, name: "Order API", purpose: "Serves the shop's orders", evidence: [{ file: "server/index.js", line: 1, excerpt: "Order API server" }] },
        { id, name: "Made up", evidence: [{ file: "server/index.js", line: 2, excerpt: "nothing like this here" }] },
        { id: "c-nope", name: "Ghost", evidence: [{ file: "server/index.js", line: 1, excerpt: "Order API server" }] },
      ],
    });
    const t = text(r);
    assert.match(t, /Accepted 1: component /);
    assert.match(t, /Rejected 2:/);
    assert.match(t, /does not contain that excerpt/);
    assert.match(t, /no component with id "c-nope"/);
    assert.match(t, /"Order API".*yours/);
    const bad = await call("describe_architecture", { connections: [{ from: id, to: id, label: "x", evidence: [{ file: "../etc", line: 1, excerpt: "12345678" }] }] });
    assert.equal(bad.isError, true);
  } finally {
    await close();
  }
});

test("mcp: describe_architecture without a project says so", async () => {
  const { call, close } = setup({ root: null });
  const r = await call("describe_architecture", {});
  assert.equal(r.isError, true);
  assert.match(text(r), /No project is attached/);
  await close();
});
