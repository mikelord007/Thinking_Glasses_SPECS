const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { ModelArtifact, readModelConfig, checkModelBytes } = require("../lib/artifact");
const { RepoViews } = require("../lib/views");

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A minimal valid GLB: header + one JSON chunk. `tag` changes the bytes. */
function glb(tag = "a") {
  let json = JSON.stringify({ asset: { version: "2.0", generator: tag } });
  while (json.length % 4) json += " ";
  const body = Buffer.from(json, "utf8");
  const buf = Buffer.alloc(12 + 8 + body.length);
  buf.writeUInt32LE(0x46546c67, 0);
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(buf.length, 8);
  buf.writeUInt32LE(body.length, 12);
  buf.writeUInt32LE(0x4e4f534a, 16);
  body.copy(buf, 20);
  return buf;
}

function repoWith(config) {
  const root = tmp("tg-model-repo-");
  if (config !== undefined) fs.writeFileSync(path.join(root, ".thinking-glasses.json"), JSON.stringify(config));
  return root;
}

function write(root, rel, data) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, data);
  // Make every write a distinct mtime even on coarse file systems.
  const t = new Date(Date.now() + Math.floor(Math.random() * 100000));
  fs.utimesSync(abs, t, t);
}

test("readModelConfig: string or object form, defaults and limits", () => {
  const a = readModelConfig(repoWith({ model: "out/thing.glb" }));
  assert.equal(a.rel, "out/thing.glb");
  assert.equal(a.ext, "glb");
  assert.equal(a.maxBytes, 25 * 1024 * 1024);
  const b = readModelConfig(repoWith({ model: { path: "./model/scene.gltf", maxMB: 500 } }));
  assert.equal(b.rel, "model/scene.gltf");
  assert.equal(b.maxBytes, 100 * 1024 * 1024, "maxMB is capped");
  assert.equal(readModelConfig(repoWith({ preview: { url: "http://localhost/" } })), null, "no model key");
  assert.equal(readModelConfig(repoWith()), null, "no config file");
});

test("readModelConfig refuses paths outside the project and other formats", () => {
  assert.match(readModelConfig(repoWith({ model: "../secret.glb" })).error, /inside the project/);
  assert.match(readModelConfig(repoWith({ model: "out/../../x.glb" })).error, /inside the project/);
  assert.match(readModelConfig(repoWith({ model: "C:/Windows/x.glb" })).error, /relative/);
  assert.match(readModelConfig(repoWith({ model: "/etc/x.glb" })).error, /relative/);
  assert.match(readModelConfig(repoWith({ model: "out/thing.fbx" })).error, /Only \.glb and \.gltf/);
  assert.match(readModelConfig(repoWith({ model: 42 })).error, /should be a path/);
});

test("checkModelBytes: GLB header and length, self-contained glTF only", () => {
  assert.equal(checkModelBytes(glb(), "glb"), "");
  assert.match(checkModelBytes(Buffer.from("hello world!"), "glb"), /Not a GLB/);
  assert.match(checkModelBytes(glb().subarray(0, 20), "glb"), /Incomplete GLB/);
  const inline = { asset: { version: "2.0" }, buffers: [{ uri: "data:application/octet-stream;base64,AAAA", byteLength: 3 }] };
  assert.equal(checkModelBytes(Buffer.from(JSON.stringify(inline)), "gltf"), "");
  const ext = { asset: { version: "2.0" }, buffers: [{ uri: "scene.bin", byteLength: 3 }] };
  assert.match(checkModelBytes(Buffer.from(JSON.stringify(ext)), "gltf"), /self-contained.*scene\.bin/);
  const img = { asset: { version: "2.0" }, images: [{ uri: "tex.png" }] };
  assert.match(checkModelBytes(Buffer.from(JSON.stringify(img)), "gltf"), /tex\.png/);
  assert.match(checkModelBytes(Buffer.from("{nope"), "gltf"), /invalid JSON/);
});

test("ModelArtifact: none -> missing -> ok, versions only on new bytes, keeps the last good one", () => {
  const dir = tmp("tg-model-out-");
  const m = new ModelArtifact({ dir });
  m.configure(null);
  assert.equal(m.state().state, "none");
  assert.equal(m.state().configured, false);

  const root = repoWith({ model: { path: "out/thing.glb", maxMB: 0.001 } });
  m.configure(root);
  let s = m.state();
  assert.equal(s.state, "missing");
  assert.equal(s.version, 0);
  assert.equal(s.file, "thing.glb");
  assert.equal(s.repo, path.basename(root));

  write(root, "out/thing.glb", glb("one"));
  assert.equal(m.check(), true);
  s = m.state();
  assert.equal(s.state, "ok");
  assert.equal(s.version, 1);
  assert.ok(s.changedAt > 0);
  assert.ok(fs.readFileSync(m.filePath(1, "glb").file).equals(glb("one")), "serves a copy of exactly those bytes");
  assert.equal(m.check(), false, "nothing changed");

  write(root, "out/thing.glb", glb("one")); // touched, same bytes
  m.check();
  assert.equal(m.state().version, 1, "same bytes keep their version");

  write(root, "out/thing.glb", Buffer.from("garbage bytes here"));
  assert.equal(m.check(), true);
  s = m.state();
  assert.equal(s.state, "error");
  assert.match(s.error, /Not a GLB/);
  assert.equal(s.version, 1, "the last good version is still named");
  assert.ok(m.filePath(1, "glb"), "and still served");

  write(root, "out/thing.glb", Buffer.alloc(2000, 1));
  m.check();
  assert.equal(m.state().state, "too_large");
  assert.equal(m.state().version, 1);

  write(root, "out/thing.glb", glb("two"));
  m.check();
  assert.equal(m.state().state, "ok");
  assert.equal(m.state().version, 2);

  fs.rmSync(path.join(root, "out/thing.glb"));
  m.check();
  assert.equal(m.state().state, "missing");
  assert.equal(m.state().version, 2);
});

test("ModelArtifact.filePath only answers versions it issued, with their extension", () => {
  const m = new ModelArtifact({ dir: tmp("tg-model-out-") });
  const root = repoWith({ model: "a.glb" });
  write(root, "a.glb", glb());
  m.configure(root);
  assert.ok(m.filePath(1, "glb"));
  assert.equal(m.filePath(1, "gltf"), null);
  assert.equal(m.filePath("../x"), null);
  assert.equal(m.filePath(0), null);
  assert.equal(m.filePath(2), null);
  assert.equal(m.filePath(1.5), null);
});

test("ModelArtifact keeps only the newest 3 copies", () => {
  const dir = tmp("tg-model-out-");
  const m = new ModelArtifact({ dir });
  const root = repoWith({ model: "a.glb" });
  m.configure(root);
  for (let i = 0; i < 5; i++) {
    write(root, "a.glb", glb("v" + i));
    m.check();
  }
  assert.equal(m.state().version, 5);
  assert.equal(m.filePath(2), null);
  assert.ok(m.filePath(3));
  return sleep(50).then(() => assert.equal(fs.readdirSync(dir).length, 3));
});

test("RepoViews: model_update on attach, after an edit lands, in the snapshot", async (t) => {
  const events = [];
  const base = tmp("tg-views-");
  const views = new RepoViews({ emit: (e) => events.push(e), log: () => {}, dir: path.join(base, "preview"), modelDir: path.join(base, "model"), districts: () => [] });
  t.after(() => views.close());

  views.attach(null);
  let e = events.filter((x) => x.type === "model_update").pop();
  assert.equal(e.configured, false);
  assert.equal(e.state, "none");

  const root = repoWith({ model: "out/bike.glb" });
  views.attach(root);
  e = events.filter((x) => x.type === "model_update").pop();
  assert.equal(e.configured, true);
  assert.equal(e.state, "missing");
  assert.equal(e.url, "");
  assert.equal(e.file, "bike.glb");

  events.length = 0;
  write(root, "out/bike.glb", glb("x"));
  views.edited(); // an agent's write landed
  await sleep(700);
  e = events.filter((x) => x.type === "model_update").pop();
  assert.ok(e, "announced after the edit");
  assert.equal(e.state, "ok");
  assert.equal(e.version, 1);
  assert.match(e.url, /^\/model\/1\.glb\?t=\d+$/);
  assert.equal(e.size, glb("x").length);
  assert.ok(views.modelPath(1, "glb"));

  events.length = 0;
  views.edited(); // an unrelated edit: the model did not change, nothing is re-sent
  await sleep(700);
  assert.equal(events.filter((x) => x.type === "model_update").length, 0);

  const snap = views.snapshot().filter((x) => x.type === "model_update");
  assert.equal(snap.length, 1);
  assert.equal(snap[0].version, 1);
});

test("RepoViews notices a model written on disk with no agent edit (stat poll)", async (t) => {
  const events = [];
  const base = tmp("tg-views-");
  const views = new RepoViews({ emit: (e) => events.push(e), log: () => {}, dir: path.join(base, "preview"), modelDir: path.join(base, "model"), districts: () => [] });
  t.after(() => views.close());
  const root = repoWith({ model: "thing.glb" });
  views.attach(root);
  events.length = 0;
  write(root, "thing.glb", glb("disk"));
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !events.some((x) => x.type === "model_update" && x.state === "ok")) await sleep(100);
  const e = events.filter((x) => x.type === "model_update").pop();
  assert.ok(e && e.state === "ok", "the watcher announced the new file");
  assert.equal(e.version, 1);
});
