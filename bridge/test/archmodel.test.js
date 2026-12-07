const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TG_CITY_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tg-cache-"));

const { buildArchitectureModel, submitArchitectureClaims, clearArchitectureClaims, loadClaims, verifyEvidence, LIMITS } = require("../lib/archmodel");
const { Inventory } = require("../lib/inventory");
const { RepoViews } = require("../lib/views");

function makeTree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tg-model-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return root;
}

/** The model of a fixture repo, through a real Inventory (as the bridge does). */
function modelOf(files, opts) {
  const root = makeTree(files);
  const inv = new Inventory(root, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), "tg-c-")) });
  return { root, inv, model: buildArchitectureModel(root, inv.districts(), opts) };
}

const comp = (m, id) => m.components.find((c) => c.id === id);
const conn = (m, from, to) => m.connections.find((c) => c.from === from && c.to === to);
const lineAt = (root, e) => fs.readFileSync(path.join(root, ...e.file.split("/")), "utf8").split(/\r?\n/)[e.line - 1];

/** A bridge-like server, a Lens-like client and a coding agent's hooks file. */
const LIVE = {
  "server/package.json": JSON.stringify({ name: "feed-server", description: "Turns agent hooks into a live feed.", scripts: { start: "node main.js" } }, null, 2),
  "server/main.js": [
    "// Feed server: one HTTP + WebSocket port.",
    'const http = require("http");',
    'const { WebSocketServer } = require("ws");',
    "const PORT = Number(process.env.PORT || 8787);",
    "const server = http.createServer((req, res) => {",
    '  if (req.url === "/x") return;',
    '  if (new URL(req.url, "http://h").pathname === "/hook/agent") res.end("ok");',
    "});",
    "const wss = new WebSocketServer({ server });",
    "function emit(e) { for (const ws of wss.clients) ws.send(JSON.stringify(e)); }",
    'server.listen(PORT, "127.0.0.1");',
  ].join("\n"),
  "server/PROTOCOL.md": "# Feed session-event protocol\n\nEvents as JSON.\n",
  "server/hooks/agent-settings.json": JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "http", url: "http://127.0.0.1:8787/hook/agent" }] }] } }, null, 2),
  "viewer/src/feed.ts": [
    "// Live feed client.",
    "export class Feed {",
    '  address = "127.0.0.1:8787";',
    '  open() { const s = new WebSocket("ws://" + this.address + "/"); s.onmessage = (e) => this.on(e); }',
    "  on(e) {}",
    "}",
  ].join("\n"),
  "viewer/src/main.ts": 'import { Feed } from "./feed";\nnew Feed().open();\n',
  "server/test/main.test.js": 'require("../main.js");\n',
  "docs/guide.md": "# Guide\n\nHow it fits together.\n",
  "scripts/release.sh": "echo release\n",
  "README.md": "# Feed\n\nA live feed of an agent session.\n",
};

test("model: client/server repo becomes a few large parts plus quiet supporting groups", () => {
  const { model } = modelOf(LIVE);
  assert.equal(model.version, 2);
  const primary = model.components.filter((c) => c.tier === "primary").map((c) => c.id);
  assert.deepEqual(primary, ["c-server", "c-viewer"]);
  const supporting = model.components.filter((c) => c.tier === "supporting").map((c) => c.id);
  assert.deepEqual(supporting, ["s-docs", "s-tests", "s-tooling"]);
  assert.equal(comp(model, "c-server").role, "server");
  assert.equal(comp(model, "c-server").purpose, "Turns agent hooks into a live feed");
  assert.deepEqual(comp(model, "c-server").purposeFrom, { file: "server/package.json", line: 3, excerpt: '"description": "Turns agent hooks into a live feed.",' });
  assert.deepEqual(comp(model, "c-server").entryFiles[0], { path: "server/main.js", why: 'package.json "start": "node main.js"' });
  assert.equal(comp(model, "c-viewer").role, "client");
  // Tests inside a package still go to the quiet Tests group, and say what they check.
  assert.deepEqual(comp(model, "s-tests").folders, ["server/test"]);
  assert.equal(comp(model, "s-tests").purpose, "Checks Server");
  assert.equal(conn(model, "s-tests", "c-server").label, "tests");
});

test("model: labels stronger than imports carry evidence that is really in the files", () => {
  const { root, model } = modelOf(LIVE);
  const feed = conn(model, "c-server", "c-viewer");
  assert.equal(feed.label, "sends session events"); // named by the server's own protocol doc
  assert.equal(feed.kind, "websocket");
  assert.ok(feed.prominent);
  const files = feed.evidence.map((e) => e.file);
  assert.ok(files.includes("viewer/src/feed.ts"));
  assert.ok(files.includes("server/main.js"));
  assert.ok(files.includes("server/PROTOCOL.md"));
  for (const k of model.connections) {
    for (const e of k.evidence) assert.equal(lineAt(root, e).replace(/\s+/g, " ").trim().slice(0, 100), e.excerpt.slice(0, 100), `${k.id} ${e.file}:${e.line}`);
  }
  // The hooks file makes an external coding session that posts to the server's route.
  const session = comp(model, "x-coding-session");
  assert.equal(session.tier, "external");
  const hook = conn(model, "x-coding-session", "c-server");
  assert.equal(hook.label, "posts hook events");
  assert.deepEqual(hook.evidence.map((e) => e.file), ["server/hooks/agent-settings.json", "server/main.js"]);
  assert.match(hook.evidence[1].excerpt, /\/hook\/agent/);
  assert.match(model.headline, /Server sends session events → Viewer/);
});

test("model: without a protocol doc the WebSocket label stays plain", () => {
  const files = { ...LIVE };
  delete files["server/PROTOCOL.md"];
  const { model } = modelOf(files);
  assert.equal(conn(model, "c-server", "c-viewer").label, "sends events over WebSocket");
});

test("model: only imports known -> the label is 'imports'; mentions in comments or strings prove nothing", () => {
  const { model } = modelOf({
    "app/main.js": [
      'const util = require("../core/util");',
      "// new WebSocket(\"ws://127.0.0.1:9000\") would be nice one day",
      'const help = "call fetch(\\"http://127.0.0.1:9000\\") yourself";',
    ].join("\n"),
    "app/view.js": 'require("./main");\n',
    "core/util.js": "module.exports = 1;\n",
    "core/more.js": 'require("./util");\n',
    "core/server-notes.js": "// http.createServer and WebSocketServer are not used here\nconst re = /createServer|listen\\(/;\n",
  });
  const k = conn(model, "c-app", "c-core");
  assert.equal(k.label, "imports");
  assert.equal(k.basis, "import");
  assert.deepEqual(k.evidence[0], { file: "app/main.js", line: 1, excerpt: 'const util = require("../core/util");' });
  assert.equal(model.connections.filter((c) => c.kind !== "imports" && c.kind !== "tests").length, 0);
  assert.notEqual(comp(model, "c-core").role, "server");
  assert.ok(!model.components.some((c) => c.tier === "external"));
});

test("model: a helper folder used by one part belongs to it; a server that names a folder serves it", () => {
  const { model } = modelOf({
    "package.json": JSON.stringify({ name: "booking", description: "A small booking page.", scripts: { dev: "node server.js" } }),
    "server.js": 'const http = require("http");\nconst path = require("path");\nconst { serveStatic } = require("./lib/static");\nconst PORT = 5173;\nhttp.createServer(serveStatic(path.join(__dirname, "web"))).listen(PORT);\n',
    "lib/static.js": "// Serve files from one folder.\nmodule.exports = { serveStatic() {} };\n",
    "web/index.html": '<html><head><title>Book a table</title></head><body><script src="src/app.js"></script></body></html>\n',
    "web/src/app.js": "// The booking form.\n",
    "README.md": "# Booking\n\n`npm run dev` serves `web/` on port 5173.\n",
  });
  assert.deepEqual(model.components.filter((c) => c.tier === "primary").map((c) => [c.id, c.name, c.role]), [["c-root", "Server", "server"], ["c-web", "Web page", "web"]]);
  assert.ok(comp(model, "c-root").folders.includes("lib"));
  assert.equal(model.summary, "A small booking page");
  const k = conn(model, "c-root", "c-web");
  assert.equal(k.label, "serves its files");
  assert.deepEqual(k.evidence.map((e) => e.file), ["server.js", "README.md"]);
  assert.equal(comp(model, "c-web").purpose, 'Browser page "Book a table"');
  assert.equal(comp(model, "c-web").modules.find((m) => m.path === "web/src/app.js").purpose, "The booking form");
});

test("model: a single-app repo shows its main internal modules", () => {
  const { model } = modelOf({
    "package.json": JSON.stringify({ name: "notes" }),
    "src/index.js": 'require("./ui/list");\n',
    "src/ui/list.js": 'require("../store/db");\n',
    "src/ui/item.js": "",
    "src/store/db.js": "// Where notes are kept.\n",
    "src/store/sync.js": 'require("./db");\n',
  });
  const primary = model.components.filter((c) => c.tier === "primary").map((c) => c.id).sort();
  assert.ok(primary.includes("c-src-ui") && primary.includes("c-src-store"), primary.join());
  assert.equal(conn(model, "c-src-ui", "c-src-store").label, "imports");
});

test("model: caps fold small parts into 'Other parts' and say so", () => {
  const files = {};
  for (let i = 0; i < 10; i++) {
    files[`part${i}/a.js`] = i > 0 ? `require("../part0/a");\n` : "";
    files[`part${i}/b.js`] = "";
  }
  const { model } = modelOf(files);
  assert.ok(model.components.filter((c) => c.tier === "primary").length <= LIMITS.primary);
  assert.ok(comp(model, "s-other"));
  assert.ok(model.limits.components.foldedIntoOther > 0);
  assert.equal(model.limits.truncated, true);
  assert.ok(model.connections.length <= LIMITS.connections);
});

test("model: more connections than the cap are counted as collapsed per component", () => {
  // Seven parts that all import each other: 42 links, more than the cap.
  const files = {};
  for (let i = 0; i < 7; i++) {
    files[`p${i}/a.js`] = Array.from({ length: 7 }, (_, j) => (j !== i ? `require("../p${j}/a");` : "")).join("\n");
    files[`p${i}/b.js`] = "";
  }
  const { model } = modelOf(files);
  assert.equal(model.limits.connections.total, 42);
  assert.equal(model.connections.length, LIMITS.connections);
  assert.equal(model.limits.connections.shown, LIMITS.connections);
  assert.equal(model.limits.connections.collapsed, 42 - LIMITS.connections);
  assert.equal(model.limits.truncated, true);
  const collapsedEnds = model.components.reduce((n, c) => n + c.collapsedConnections, 0);
  assert.equal(collapsedEnds, 2 * (42 - LIMITS.connections)); // each hidden link counted at both ends
  for (const c of model.components) {
    for (const id of [...c.incoming, ...c.outgoing]) assert.ok(model.connections.some((k) => k.id === id));
  }
});

test("model: every building maps back to exactly its component (folders + files rule)", () => {
  const { inv, model } = modelOf(LIVE);
  const declared = [];
  for (const c of model.components) for (const f of c.folders) declared.push({ f, id: c.id });
  declared.sort((a, b) => b.f.length - a.f.length);
  const byDistrict = new Map(inv.districts().map((d) => [d.id, d]));
  for (const d of inv.districts()) {
    for (const file of d.files) {
      const listed = model.components.find((c) => c.files.includes(file.path));
      const owner = listed ? listed.id : (declared.find((x) => file.path === x.f || file.path.startsWith(x.f + "/")) || {}).id;
      assert.ok(owner, file.path);
      assert.ok(comp(model, owner).districts.includes(d.id), `${file.path} -> ${owner} lacks district ${d.id}`);
    }
  }
  assert.ok(byDistrict.size > 0);
});

test("model: stable for an unchanged repo, whatever order the districts come in", () => {
  const root = makeTree(LIVE);
  const inv = new Inventory(root, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), "tg-c-")) });
  const a = JSON.stringify(buildArchitectureModel(root, inv.districts()));
  const shuffled = inv.districts().reverse().map((d) => ({ ...d, files: [...d.files].reverse() }));
  const b = JSON.stringify(buildArchitectureModel(root, shuffled));
  assert.equal(a, b);
  assert.ok(Buffer.byteLength(a) < LIMITS.bytes);
});

test("model: secrets never leave in an excerpt; empty input never throws", () => {
  const { model } = modelOf({
    "cli/main.js": 'const r = require("../core/a");\n',
    "core/a.js": 'fetch("http://127.0.0.1:7000/x", { headers: { Authorization: "Bearer abcdefghijklmnop1234" } });\n',
  });
  assert.ok(!JSON.stringify(model).includes("abcdefghijklmnop1234"));
  const empty = buildArchitectureModel(makeTree({}), []);
  assert.deepEqual(empty.components, []);
  assert.deepEqual(empty.connections, []);
});

test("claims: evidence is verified against the files; the agent's label replaces 'imports'", () => {
  const files = {
    "app/main.js": 'const db = require("../store/db");\ndb.save("config.json"); // writes the settings file\n',
    "store/db.js": "module.exports = { save() {} };\n",
  };
  const { root, inv, model } = modelOf(files);
  assert.equal(conn(model, "c-app", "c-store").label, "imports");

  assert.equal(verifyEvidence(root, { file: "app/main.js", line: 2, excerpt: 'db.save("config.json")' }).ok, true);
  assert.equal(verifyEvidence(root, { file: "app/main.js", line: 4, excerpt: 'db.save("config.json")' }).line, 2); // within 5 lines
  assert.match(verifyEvidence(root, { file: "app/main.js", line: 1, excerpt: "this text is nowhere" }).reason, /does not contain/);
  assert.match(verifyEvidence(root, { file: "../outside.js", line: 1, excerpt: "whatever it is" }).reason, /outside/);
  assert.match(verifyEvidence(root, { file: ".env", line: 1, excerpt: "API_KEY=12345678" }).reason, /secrets/);
  assert.match(verifyEvidence(root, { file: "app/main.js", line: 1, excerpt: "db" }).reason, /8 characters/);

  const res = submitArchitectureClaims(root, {
    connections: [
      { from: "c-app", to: "c-store", label: "saves settings through", evidence: [{ file: "app/main.js", line: 2, excerpt: 'db.save("config.json")' }] },
      { from: "c-app", to: "c-store", label: "made up", evidence: [{ file: "app/main.js", line: 2, excerpt: "not on that line" }] },
      { from: "c-app", to: "c-nowhere", label: "x", evidence: [] },
    ],
    components: [{ id: "c-store", name: "Store", purpose: "Keeps the data", evidence: [{ file: "store/db.js", line: 1, excerpt: "module.exports = { save() {} };" }] }],
  }, model);
  assert.deepEqual(res.accepted.map((a) => a.kind).sort(), ["component", "connection"]);
  assert.equal(res.rejected.length, 2);

  const again = buildArchitectureModel(root, inv.districts(), { claims: loadClaims(root) });
  const k = conn(again, "c-app", "c-store");
  assert.equal(k.label, "saves settings through");
  assert.equal(k.labelBy, "agent");
  assert.deepEqual(k.evidence[0], { file: "app/main.js", line: 2, excerpt: 'db.save("config.json"); // writes the settings file' });
  assert.equal(k.also[0].label, "imports");
  assert.equal(comp(again, "c-store").purpose, "Keeps the data");
  assert.equal(again.limits.agentClaims.applied, 2);

  // The code changes: the claim no longer verifies and is dropped, the scanner's label returns.
  fs.writeFileSync(path.join(root, "app", "main.js"), 'const db = require("../store/db");\n');
  const later = buildArchitectureModel(root, inv.districts(), { claims: loadClaims(root) });
  assert.equal(conn(later, "c-app", "c-store").label, "imports");
  assert.equal(later.limits.agentClaims.dropped, 1);
  clearArchitectureClaims(root);
  assert.deepEqual(loadClaims(root), []);
});

test("views: the architecture event keeps legacy edges and carries the model", (t) => {
  const root = makeTree(LIVE);
  const inv = new Inventory(root, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), "tg-c-")) });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "tg-views-"));
  const events = [];
  const views = new RepoViews({ emit: (e) => events.push(e), log: () => {}, dir: path.join(work, "preview"), modelDir: path.join(work, "model"), districts: () => inv.districts() });
  t.after(() => views.close());
  views.root = root;
  views.refreshViews();
  const a = events.find((e) => e.type === "architecture");
  assert.ok(Array.isArray(a.edges));
  assert.equal(a.version, 2);
  assert.ok(a.components.length >= 3);
  assert.ok(a.connections.some((c) => c.label === "sends session events"));
  const refused = views.describeArchitecture({ components: [{ id: "c-server", purpose: "x", evidence: [{ file: "nope.js", line: 1, excerpt: "nothing here" }] }] });
  assert.equal(refused.accepted.length, 0);
  assert.match(refused.rejected[0].reason, /no such file/);
});
