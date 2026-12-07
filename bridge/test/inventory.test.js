const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const CACHE = fs.mkdtempSync(path.join(os.tmpdir(), "tg-cache-"));
process.env.TG_CITY_CACHE_DIR = CACHE;

const { Inventory, tierFor, sideFor } = require("../lib/inventory");
const { City } = require("../lib/city");
const { ClaudeAdapter } = require("../lib/claude");
const { agentFile, diskChange } = require("../lib/files");

function write(root, rel, content) {
  const abs = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}
function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tg-repo-"));
  for (const [rel, content] of Object.entries(files)) write(root, rel, content);
  return root;
}
const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n"); // exactly n lines
const tracked = (inv) => inv.districts().flatMap((d) => d.files.map((f) => f.path)).sort();
const plotsOf = (inv) => Object.fromEntries(inv.districts().flatMap((d) => d.files.map((f) => [f.path, `${d.id}#${f.plot}`])));
const lotsOf = (inv) => Object.fromEntries(inv.districts().map((d) => [d.id, d.lot]));

test("only source-like text files are buildings", () => {
  const root = makeRepo({
    "src/app.ts": "x",
    "src/util.py": "x",
    "README.md": "# hi",
    "config.yaml": "a: 1",
    "node_modules/lib/index.js": "x",
    ".github/workflows/ci.yml": "x",
    ".hidden/secret.js": "x",
    "dist/out.js": "x",
    "Cache/gen.ts": "x",
    "Packages/Thing/index.ts": "x",
    "package-lock.json": "{}",
    "yarn.lock": "x",
    "pnpm-lock.yaml": "x",
    "Cargo.lock": "x",
    "skills-lock.json": "{}",
    "assets/logo.png": "x",
    "assets/model.glb": "x",
    "src/app.ts.meta": "x",
    "src/vendor.min.js": "x",
    "src/app.js.map": "x",
    "src/big.js": "x".repeat(512 * 1024 + 1),
    "agent/notes.md": "x",
    ".thinking-glasses.json": JSON.stringify({ exclude: ["agent"], buildings: [{ name: "Old", path: "src" }] }),
  });
  const inv = new Inventory(root);
  assert.deepEqual(tracked(inv), ["README.md", "config.yaml", "src/app.ts", "src/util.py"]);
  assert.equal(inv.districtFor("node_modules/lib/index.js"), "square");
  assert.equal(inv.districtFor("src/app.ts"), inv.districtFor("src/util.py"));
  assert.equal(inv.touch("assets/logo.png"), null);
  assert.equal(inv.touch("agent/notes.md"), null);
});

test("generated-folder names are matched exactly: a lower-case `packages/` monorepo folder is kept", () => {
  const inv = new Inventory(makeRepo({ "packages/core/index.ts": "x" }));
  assert.deepEqual(tracked(inv), ["packages/core/index.ts"]);
});

test("tiers follow line counts", () => {
  assert.deepEqual([1, 40, 41, 120, 121, 250, 251, 450, 451, 5000].map(tierFor), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
  const root = makeRepo({ "a/small.js": lines(40), "a/mid.js": lines(41), "a/huge.js": lines(900), "a/empty.js": "" });
  const files = Object.fromEntries(new Inventory(root).districts()[0].files.map((f) => [f.name, f]));
  assert.equal(files["small.js"].lines, 40);
  assert.equal(files["small.js"].tier, 1);
  assert.equal(files["mid.js"].tier, 2);
  assert.equal(files["huge.js"].tier, 5);
  assert.equal(files["empty.js"].lines, 1);
});

test("districts: one per folder, root files in `root`, ids and names", () => {
  const root = makeRepo({ "index.js": "x", "bridge/lib/a.js": "x", "bridge/lib/b.js": "x", "api/x.ts": "x" });
  const ds = new Inventory(root).districts();
  const byId = Object.fromEntries(ds.map((d) => [d.id, d]));
  assert.deepEqual(Object.keys(byId).sort(), ["api", "bridge-lib", "root"]);
  assert.equal(byId["bridge-lib"].path, "bridge/lib");
  assert.equal(byId["bridge-lib"].name, "bridge/lib");
  assert.equal(byId.api.name, "API");
  assert.equal(byId.root.path, "");
  assert.equal(byId.root.name, path.basename(root));
  assert.equal(byId["bridge-lib"].lot, 0); // most files first
  for (const d of ds) assert.equal(d.side, 2);
});

test("more than ten folders merge into at most ten districts", () => {
  const files = { "top.md": "x" };
  for (let i = 0; i < 14; i++) for (let j = 0; j <= i; j++) files[`pkg${i}/f${j}.js`] = "x";
  files["pkg13/deep/er/x.js"] = "x";
  files["pkg13/deep/er/y.js"] = "x";
  files["pkg13/extra.js"] = "x"; // 17 files: strictly the largest after merging
  const inv = new Inventory(makeRepo(files));
  const ds = inv.districts();
  assert.ok(ds.length <= 10, `got ${ds.length}`);
  assert.deepEqual(ds.map((d) => d.lot).sort((a, b) => a - b), ds.map((_, i) => i));
  assert.equal(tracked(inv).length, Object.keys(files).length); // nobody is lost in a merge
  // The deep folder folds into its nearest ancestor, small top-level folders into root.
  assert.equal(inv.districtFor("pkg13/deep/er/x.js"), "pkg13");
  assert.equal(inv.districtFor("pkg0/f0.js"), "root");
  assert.equal(ds[0].id, "pkg13"); // the largest gets lot 0
  for (const d of ds) {
    const plots = d.files.map((f) => f.plot);
    assert.equal(new Set(plots).size, plots.length);
    assert.ok(d.side * d.side >= d.files.length + 2 || d.side === 10);
  }
});

test("adding files keeps every existing plot and lot; a deleted file frees its plot", () => {
  const root = makeRepo({ "web/a.ts": "x", "web/c.ts": "x", "api/z.ts": "x", "README.md": "x" });
  const inv = new Inventory(root);
  const plots = plotsOf(inv);
  const lots = lotsOf(inv);

  write(root, "web/b.ts", "x"); // sorts between existing files
  const r = inv.touch("web/b.ts");
  assert.equal(r.added.path, "web/b.ts");
  assert.equal(r.district, "web");
  assert.equal(r.added.plot, 2);
  write(root, "docs/guide.md", "x"); // a brand-new folder
  const r2 = inv.touch("docs/guide.md");
  assert.equal(r2.newDistrict.id, "docs");
  assert.equal(r2.newDistrict.lot, 3);
  assert.deepEqual(r2.newDistrict.files, []);

  for (const [p, v] of Object.entries(plots)) assert.equal(plotsOf(inv)[p], v, p);
  for (const [id, lot] of Object.entries(lots)) assert.equal(lotsOf(inv)[id], lot, id);

  fs.unlinkSync(path.join(root, "web", "a.ts"));
  assert.deepEqual(inv.remove("web/a.ts"), { district: "web", path: "web/a.ts" });
  write(root, "web/d.ts", "x");
  assert.equal(inv.touch("web/d.ts").added.plot, plots["web/a.ts"].split("#")[1] * 1);
  assert.equal(inv.touch("web/c.ts").added, null); // known file: re-stat only
});

test("lots and plots survive a fresh Inventory on the same root (cache)", () => {
  const root = makeRepo({ "web/a.ts": "x", "web/c.ts": "x", "api/z.ts": "x", "api/y.ts": "x", "api/x.ts": "x" });
  const first = new Inventory(root);
  const key = crypto.createHash("sha1").update(path.resolve(root)).digest("hex").slice(0, 12);
  assert.equal(first.cacheFile, path.join(CACHE, `city-${key}.json`));
  assert.ok(fs.existsSync(first.cacheFile));
  const plots = plotsOf(first);
  const lots = lotsOf(first);

  // Between restarts: new files appear, including one that would reorder by path,
  // and a folder that would now outnumber the others.
  write(root, "web/b.ts", "x");
  for (let i = 0; i < 5; i++) write(root, `web/n${i}.ts`, "x");
  write(root, "lib/new.js", "x");
  const second = new Inventory(root);
  for (const [p, v] of Object.entries(plots)) assert.equal(plotsOf(second)[p], v, p);
  for (const [id, lot] of Object.entries(lots)) assert.equal(lotsOf(second)[id], lot, id);
  assert.equal(second.districtFor("web/b.ts"), "web");
  assert.equal(lotsOf(second).lib, 2); // lowest free lot
  assert.deepEqual(tracked(second).length, 12);
});

test("a district starts with spare plots: two at least, a quarter more when large", () => {
  assert.equal(sideFor(1), 2);
  assert.equal(sideFor(2), 2);
  assert.equal(sideFor(7), 3);
  assert.equal(sideFor(12), 4); // 12 + 3 spare fit 16
  assert.equal(sideFor(13), 5); // 13 + 4 spare do not
  assert.equal(sideFor(20), 5);
  assert.equal(sideFor(500), 10);
});

test("side grows when plots run out, without moving existing plots", () => {
  const root = makeRepo({ "a/1.js": "x", "a/2.js": "x" });
  const inv = new Inventory(root);
  const d = () => inv.districts().find((x) => x.id === "a");
  assert.equal(d().side, 2);
  const before = plotsOf(inv);
  write(root, "a/3.js", "x");
  write(root, "a/4.js", "x");
  write(root, "a/5.js", "x");
  assert.equal(inv.touch("a/3.js").added.plot, 2);
  assert.equal(inv.touch("a/4.js").side, 2);
  const r = inv.touch("a/5.js");
  assert.equal(r.added.plot, 4);
  assert.equal(r.side, 3);
  assert.equal(d().side, 3);
  for (const [p, v] of Object.entries(before)) assert.equal(plotsOf(inv)[p], v);
  // Side never shrinks, also not across a restart.
  fs.unlinkSync(path.join(root, "a", "5.js"));
  inv.remove("a/5.js");
  assert.equal(new Inventory(root).districts().find((x) => x.id === "a").side, 3);
});

const hasGit = spawnSync("git", ["--version"]).status === 0;
test("git: ignored files stay out, a new unignored file comes in", { skip: !hasGit && "git not installed" }, () => {
  const root = makeRepo({ ".gitignore": "ignored/\nsecret.js\n", "src/a.js": "x", "ignored/b.js": "x", "secret.js": "x" });
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: root }).status, 0);
  const inv = new Inventory(root);
  assert.equal(inv.isGit, true);
  assert.deepEqual(tracked(inv), ["src/a.js"]);
  write(root, "src/new.js", "x"); // untracked, not ignored
  write(root, "ignored/c.js", "x");
  assert.equal(inv.touch("src/new.js").added.path, "src/new.js");
  assert.equal(inv.touch("ignored/c.js"), null);
  assert.equal(inv.touch("secret.js"), null);
  assert.deepEqual(tracked(new Inventory(root)), ["src/a.js", "src/new.js"]);
});

// ---- inventory + city ------------------------------------------------------
function makeCity(root) {
  const events = [];
  const city = new City((e) => events.push(e), () => {});
  const inv = new Inventory(root);
  city.reset({ provider: "repo", sessionId: "s", task: "", repo: inv.repoName, districts: inv.districts(), root: inv.root });
  return { city, inv, events };
}

test("file_added (and district_added) precede the activity that references the file", () => {
  const root = makeRepo({ "web/a.ts": "x" });
  const { city, inv, events } = makeCity(root);
  city.spawn("w", "worker", "W");
  write(root, "web/b.ts", lines(130));
  write(root, "api/new.ts", "x");
  agentFile(city, inv, "w", false, "web/b.ts", "edit");
  const t = events.map((e) => e.type);
  const added = t.indexOf("file_added");
  assert.ok(added >= 0 && added < t.lastIndexOf("agent_activity"));
  assert.deepEqual(events.at(-1), { type: "agent_activity", agentId: "w", building: "web", action: "edit", file: "b.ts", path: "web/b.ts", tier: 3, lines: 130 });
  assert.deepEqual(events[added], { type: "file_added", district: "web", file: { path: "web/b.ts", name: "b.ts", plot: 1, tier: 3, lines: 130 }, side: 2 });

  events.length = 0;
  city.spawn("w2", "worker", "W2");
  agentFile(city, inv, "w2", false, "api/new.ts", "read");
  assert.deepEqual(events.map((e) => e.type), ["agent_spawn", "district_added", "file_added", "agent_activity"]);
  assert.equal(events[1].district.id, "api");
  assert.deepEqual(events[1].district.files, []);
});

test("a worker moving between files of one district is not throttled", () => {
  const root = makeRepo({ "web/a.ts": "x", "web/b.ts": "x", "web/c.ts": "x" });
  const { city, inv, events } = makeCity(root);
  city.spawn("w", "worker", "W");
  for (const f of ["web/a.ts", "web/b.ts", "web/c.ts"]) agentFile(city, inv, "w", false, f, "read");
  assert.deepEqual(events.filter((e) => e.type === "agent_activity").map((e) => e.path), ["web/a.ts", "web/b.ts", "web/c.ts"]);
});

test("a reconnecting Lens gets files added after the session started", () => {
  const root = makeRepo({ "web/a.ts": "x" });
  const { city, inv } = makeCity(root);
  write(root, "web/new.ts", "x");
  write(root, "docs/x.md", "x");
  diskChange(city, inv, "web/new.ts");
  diskChange(city, inv, "docs/x.md");
  const start = city.snapshot()[0];
  assert.equal(start.type, "session_start");
  assert.deepEqual(start.buildings, []);
  assert.equal(start.repo, path.basename(root));
  const files = start.districts.flatMap((d) => d.files.map((f) => f.path)).sort();
  assert.deepEqual(files, ["docs/x.md", "web/a.ts", "web/new.ts"]);
  assert.deepEqual(start.districts.find((d) => d.id === "docs").lot, 1);
});

test("watcher: create, edit and delete become file_added/file_touch/file_removed", () => {
  const root = makeRepo({ "web/a.ts": "x" });
  const { city, inv, events } = makeCity(root);
  write(root, "web/b.ts", "x");
  diskChange(city, inv, "web/b.ts");
  assert.deepEqual(events.slice(-2).map((e) => [e.type, e.kind]), [["file_added", undefined], ["file_touch", "create"]]);
  write(root, "web/a.ts", lines(50));
  diskChange(city, inv, "web/a.ts");
  assert.deepEqual(events.at(-1), { type: "file_touch", district: "web", path: "web/a.ts", kind: "edit", tier: 2, lines: 50 });
  const n = events.length;
  diskChange(city, inv, "web/a.ts"); // nothing changed since
  assert.equal(events.length, n);
  fs.unlinkSync(path.join(root, "web", "b.ts"));
  diskChange(city, inv, "web/b.ts");
  assert.deepEqual(events.at(-1), { type: "file_removed", district: "web", path: "web/b.ts" });
  assert.ok(!city.snapshot()[0].districts[0].files.some((f) => f.path === "web/b.ts"));
  // An edit an agent announced is left to the adapter.
  inv.noteAgentEdit("web/a.ts");
  write(root, "web/a.ts", lines(5));
  diskChange(city, inv, "web/a.ts");
  assert.equal(events.at(-1).type, "file_removed");
});

test("claude: a Write that creates a file adds the building after the write, then shows the worker there", async () => {
  const root = makeRepo({ "src/a.js": "x" });
  const events = [];
  const city = new City((e) => events.push(e), () => {});
  const adapter = new ClaudeAdapter(city, () => {}, { lensConnected: () => true });
  const base = { session_id: "s-create", cwd: root };
  await adapter.handleHook({ ...base, hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "general-purpose" });
  const input = { file_path: path.join(root, "src", "b.js"), content: "x" };
  await adapter.handleHook({ ...base, hook_event_name: "PreToolUse", agent_id: "a1", tool_name: "Write", tool_input: input });
  assert.deepEqual(events.at(-1), { type: "agent_activity", agentId: "a1", building: "src", action: "edit" });
  write(root, "src/b.js", lines(60));
  await adapter.handleHook({ ...base, hook_event_name: "PostToolUse", agent_id: "a1", tool_name: "Write", tool_input: input });
  assert.deepEqual(events.slice(-2).map((e) => e.type), ["file_added", "agent_activity"]);
  assert.equal(events.at(-1).path, "src/b.js");
  assert.equal(events.at(-1).tier, 2);
  const start = events.find((e) => e.type === "session_start");
  assert.equal(start.provider, "claude");
  assert.deepEqual(start.districts.map((d) => d.id), ["src"]);
  assert.equal(events.some((e) => e.type === "building_files"), false);
});
