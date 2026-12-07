// The architecture model: a few large components of the repository, what each
// is for, and labelled connections between them, each backed by lines of code,
// configuration or documentation a person can open. See PROTOCOL.md
// ("Architecture model") for the shape and README ("Architecture") for the rules.
//
// Everything here is deterministic text heuristics over the files the city
// already shows (plus a few manifests and hook configs). No model calls, no
// network. A label stronger than "imports" is only produced with evidence; the
// coding agent may refine names, purposes and labels through
// submitArchitectureClaims(), whose evidence is checked against the files.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { importRefs, readCapped } = require("./architecture");
const S = require("./archscan");

const LIMITS = {
  primary: 7, supporting: 4, external: 3, connections: 16, prominent: 6,
  modules: 10, evidence: 3, entryFiles: 4, files: 40, folders: 12, bytes: 48000,
  name: 28, purpose: 90, label: 40,
};
const MAX_BYTES = 512 * 1024;
const DEFAULT_CACHE_DIR = path.join(__dirname, "..", ".cache");

const TEST_DIRS = new Set(["test", "tests", "__tests__", "spec", "specs", "e2e", "testing", "__mocks__"]);
const DOC_DIRS = new Set(["docs", "doc", "documentation"]);
const TOOL_DIRS = new Set(["scripts", "tools", "tooling", "ci", "infra", ".github", ".circleci", "deploy"]);
const EXAMPLE_DIRS = new Set(["examples", "example", "samples", "sample", "demo", "demos"]);
const DOC_EXT = new Set(["md", "txt", "rst"]);
const CONFIG_EXT = new Set(["json", "yaml", "yml", "toml", "ini", "env"]);
const KNOWN_AGENTS = { claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI", aider: "Aider", "cursor-agent": "Cursor" };
const ACRONYMS = new Set(["api", "ui", "cli", "sdk", "db", "ci", "ar", "vr", "ml", "ai", "io", "http", "ws"]);
const SECRET_FILE = /(^|\/)(\.env(\..*)?|\.mcp\.json|.*\.pem|.*\.key|id_rsa.*|\.npmrc|\.pypirc|credentials.*)$/i;

// Connection kinds, strongest first: rank orders labels on one arrow, strength is 1..3.
const KIND = {
  websocket: { rank: 10, strength: 3 },
  hook: { rank: 9, strength: 3 },
  mcp: { rank: 8, strength: 3 },
  process: { rank: 8, strength: 3 },
  http: { rank: 7, strength: 3 },
  agent: { rank: 7, strength: 2 },
  serves: { rank: 6, strength: 2 },
  config: { rank: 5, strength: 2 },
  reads: { rank: 5, strength: 2 },
  imports: { rank: 4, strength: 1 }, // a line of code beats the manifest that allows it
  depends: { rank: 3, strength: 2 },
  tests: { rank: 2, strength: 1 },
};

const extOf = S.extOf;
const dirOf = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const baseOf = (rel) => rel.slice(rel.lastIndexOf("/") + 1);
const under = (p, dir) => dir === "" || p === dir || p.startsWith(dir + "/");
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "root";
const cap = (s, n) => {
  s = String(s || "").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;
};
const ev = (file, at) => ({ file, line: at.line, excerpt: at.excerpt });

function humanize(seg) {
  const words = String(seg).replace(/^@[^/]+\//, "").split(/[-_\s.]+/).filter(Boolean);
  if (!words.length) return seg;
  return words.map((w, i) => (ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(" ");
}

function isTestDir(seg) {
  return TEST_DIRS.has(seg.toLowerCase()) || /[a-z0-9]Tests?$/.test(seg) || /[-_]tests?$/i.test(seg);
}
function isTestFile(base) {
  return /\.(test|spec)\.[^.]+$/i.test(base) || /^test_.*\.py$/.test(base) || /_test\.(go|py)$/.test(base);
}

/** tests | docs | tooling | examples | null, from the path alone. */
function supportKind(rel) {
  const segs = rel.split("/");
  const dirs = segs.slice(0, -1);
  if (dirs.some(isTestDir) || isTestFile(segs[segs.length - 1])) return "tests";
  const top = dirs[0];
  if (top && EXAMPLE_DIRS.has(top.toLowerCase())) return "examples";
  if (dirs.some((d) => DOC_DIRS.has(d.toLowerCase()))) return "docs";
  if (top && TOOL_DIRS.has(top)) return "tooling";
  return null;
}

function lineOf(text, needle) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) if (lines[i].includes(needle)) return { line: i + 1, excerpt: S.excerpt(lines[i]) };
  return null;
}

// ---- manifests ---------------------------------------------------------------

/** What a folder's manifests say: package.json, pyproject, Cargo, go.mod, *.esproj, Dockerfile. */
function readManifest(root, dir) {
  const rel = (name) => (dir ? dir + "/" : "") + name;
  const m = { dir, kinds: [], name: "", description: null, bin: [], scripts: {}, deps: [], workspaces: false, esproj: null, file: null, text: "" };
  const pkgText = readCapped(root, rel("package.json"));
  if (pkgText) {
    try {
      const j = JSON.parse(pkgText);
      m.kinds.push("node");
      m.file = rel("package.json");
      m.text = pkgText;
      m.name = typeof j.name === "string" ? j.name : "";
      if (typeof j.description === "string" && j.description.trim()) m.description = { text: j.description, file: m.file, ...lineOf(pkgText, '"description"') };
      if (typeof j.bin === "string") m.bin.push(j.bin);
      else if (j.bin && typeof j.bin === "object") m.bin.push(...Object.values(j.bin).filter((v) => typeof v === "string"));
      if (j.scripts && typeof j.scripts === "object") m.scripts = j.scripts;
      if (typeof j.main === "string") m.main = j.main;
      m.deps = Object.keys({ ...(j.dependencies || {}), ...(j.devDependencies || {}), ...(j.peerDependencies || {}) });
      m.workspaces = !!j.workspaces;
    } catch {
      /* unreadable package.json */
    }
  }
  for (const [name, kind] of [["pyproject.toml", "python"], ["Cargo.toml", "rust"], ["setup.py", "python"]]) {
    const t = readCapped(root, rel(name));
    if (!t) continue;
    m.kinds.push(kind);
    if (!m.file) { m.file = rel(name); m.text = t; }
    const nm = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(t);
    if (nm && !m.name) m.name = nm[1];
    const d = /^\s*description\s*=\s*["']([^"']+)["']/m.exec(t);
    if (d && !m.description) m.description = { text: d[1], file: rel(name), ...lineOf(t, d[0].trim()) };
    if (/\[project\.scripts\]|\[\[bin\]\]|entry_points/.test(t)) m.bin.push("(declared)");
  }
  const gomod = readCapped(root, rel("go.mod"));
  if (gomod) {
    m.kinds.push("go");
    if (!m.file) { m.file = rel("go.mod"); m.text = gomod; }
    const mod = /^module\s+(\S+)/m.exec(gomod);
    if (mod && !m.name) m.name = mod[1].split("/").pop();
  }
  let entries = [];
  try {
    entries = fs.readdirSync(dir ? path.join(root, ...dir.split("/")) : root);
  } catch {
    /* gone */
  }
  if (entries.includes("Dockerfile")) m.kinds.push("docker");
  const esproj = entries.find((e) => e.endsWith(".esproj"));
  if (esproj) {
    const t = readCapped(root, rel(esproj)) || "";
    const spectacles = /lensClientCompatibilities:[\s\S]{0,200}?-\s*Spectacles/.test(t);
    m.kinds.push("lens");
    m.esproj = { file: rel(esproj), spectacles, at: lineOf(t, "Spectacles") };
    if (!m.file) m.file = rel(esproj);
  }
  return m.kinds.length ? m : null;
}

// ---- grouping ----------------------------------------------------------------

function newGroup(id, kind, folder, extra = {}) {
  return { id, kind, folder, folders: folder === null ? [] : [folder], files: [], manifest: null, ...extra };
}

/**
 * Files -> groups. A group is a manifest folder (a package, a Lens Studio
 * project's Assets), a top-level folder, the repo root's own code, or one of
 * the quiet supporting groups (tests, docs, tooling, examples).
 */
function groupFiles(root, cityFiles, manifests) {
  const groups = new Map();
  const get = (id, kind, folder, extra) => {
    if (!groups.has(id)) groups.set(id, newGroup(id, kind, folder, extra));
    return groups.get(id);
  };
  const unitRoots = []; // {folder, id, manifest}
  for (const m of manifests.values()) {
    if (m.esproj) {
      const assets = (m.dir ? m.dir + "/" : "") + "Assets";
      if (cityFiles.some((f) => under(f.path, assets))) unitRoots.push({ folder: assets, id: "c-" + slug(m.dir ? m.dir + "-lens" : "lens"), manifest: m, kind: "lens" });
    }
    if (m.dir !== "" && m.kinds.some((k) => k !== "lens")) unitRoots.push({ folder: m.dir, id: "c-" + slug(m.dir), manifest: m, kind: "unit" });
  }
  unitRoots.sort((a, b) => b.folder.length - a.folder.length);
  const rootManifest = manifests.get("") || null;

  for (const f of cityFiles) {
    const sk = supportKind(f.path);
    if (sk) { get("s-" + sk, "support", null, { support: sk }).files.push(f); continue; }
    const u = unitRoots.find((r) => under(f.path, r.folder));
    if (u) { get(u.id, u.kind, u.folder, { manifest: u.manifest }).files.push(f); continue; }
    const segs = f.path.split("/");
    if (segs.length > 1) { get("c-" + slug(segs[0]), "top", segs[0]).files.push(f); continue; }
    const ext = extOf(f.path);
    if (DOC_EXT.has(ext)) get("s-docs", "support", null, { support: "docs" }).files.push(f);
    else get("c-root", "root", "", { manifest: rootManifest }).files.push(f);
  }

  // A group with no code is documentation (all prose) or tooling (config).
  for (const g of [...groups.values()]) {
    if (g.kind === "support" || g.kind === "lens") continue;
    if (g.files.some((f) => S.isCode(f.path) || extOf(f.path) === "html")) continue;
    const kind = g.files.every((f) => DOC_EXT.has(extOf(f.path))) ? "docs" : "tooling";
    get("s-" + kind, "support", null, { support: kind }).files.push(...g.files);
    groups.delete(g.id);
  }
  return groups;
}

// ---- the model ---------------------------------------------------------------

/**
 * @param {string} root repository root
 * @param {Array<{id, path, files: Array<{path, lines}>}>} districts the city's districts
 * @param {{claims?: object[], now?: number}} [opts]
 */
function buildArchitectureModel(root, districts, opts = {}) {
  const cityFiles = [];
  const districtOf = new Map();
  for (const d of districts || []) {
    for (const f of d.files || []) {
      cityFiles.push({ path: f.path, lines: f.lines || 0 });
      districtOf.set(f.path, d.id);
    }
  }
  cityFiles.sort((a, b) => a.path.localeCompare(b.path));
  const fileSet = new Set(cityFiles.map((f) => f.path));
  const repoName = path.basename(path.resolve(root));

  // Read once: texts and facts.
  const texts = new Map();
  const facts = new Map();
  let tooLarge = 0;
  for (const f of cityFiles) {
    const t = readCapped(root, f.path);
    if (t === null) { tooLarge++; continue; }
    texts.set(f.path, t);
    facts.set(f.path, S.scanText(f.path, t));
  }

  // Manifests in every folder that holds city files (and their ancestors), 4 levels deep.
  const dirs = new Set([""]);
  for (const f of cityFiles) {
    let d = dirOf(f.path);
    for (; d && !dirs.has(d); d = dirOf(d)) if (d.split("/").length <= 4) dirs.add(d);
  }
  const manifests = new Map();
  for (const d of [...dirs].sort()) {
    const m = readManifest(root, d);
    if (m) manifests.set(d, m);
  }

  const groups = groupFiles(root, cityFiles, manifests);
  const ownerOf = () => {
    const o = new Map();
    for (const g of groups.values()) for (const f of g.files) o.set(f.path, g.id);
    return o;
  };
  let owner = ownerOf();

  // File-level imports.
  const refs = []; // {from, target, line, text}
  for (const f of cityFiles) {
    const t = texts.get(f.path);
    if (t === undefined) continue;
    for (const r of importRefs(f.path, t, fileSet)) if (r.target !== f.path) refs.push({ from: f.path, ...r });
    if (extOf(f.path) === "html") {
      // <script src> and <link href> load files the same way an import does.
      t.split(/\r?\n/).forEach((line, i) => {
        for (const m of line.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*["']([^"':?#]+)["']/gi)) {
          const target = path.posix.normalize((dirOf(f.path) ? dirOf(f.path) + "/" : "") + m[1].replace(/^\.?\//, ""));
          if (fileSet.has(target) && target !== f.path) refs.push({ from: f.path, target, line: i + 1, text: line });
        }
      });
    }
  }

  // Imports of a workspace package by name ("@acme/shared") land on that package's manifest.
  const pkgFile = new Map();
  for (const m of manifests.values()) if (m.name && m.file && fileSet.has(m.file) && m.kinds.includes("node")) pkgFile.set(m.name, m.file);
  if (pkgFile.size) {
    const PKG_RE = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|^\s*import\s*)["']([^"'./][^"']*)["']/g;
    for (const f of cityFiles) {
      if (!/^(ts|tsx|js|jsx|mjs|cjs)$/.test(extOf(f.path))) continue;
      const t = texts.get(f.path);
      if (t === undefined) continue;
      t.split(/\r?\n/).forEach((line, i) => {
        if (line.trimStart().startsWith("//")) return;
        for (const m of line.matchAll(PKG_RE)) {
          const name = [...pkgFile.keys()].find((n) => m[1] === n || m[1].startsWith(n + "/"));
          if (name && pkgFile.get(name) !== f.path) refs.push({ from: f.path, target: pkgFile.get(name), line: i + 1, text: line });
        }
      });
    }
  }

  const isPrimary = (g) => g && g.kind !== "support" && g.kind !== "external";
  const signals = (g) => {
    const out = { server: false, client: false, web: false, entry: false };
    for (const f of g.files) {
      const x = facts.get(f.path);
      if (!x) continue;
      if (x.server.length || (x.listen.length && x.ports.length)) out.server = true;
      if (x.wsClient.length || x.httpClient.length) out.client = true;
      if (baseOf(f.path) === "index.html") out.web = true;
    }
    return out;
  };

  // A folder with no manifest and no role of its own, used by exactly one other
  // part, is part of that part ("several related directories make one component").
  for (let changed = true; changed; ) {
    changed = false;
    owner = ownerOf();
    for (const g of [...groups.values()]) {
      if (g.kind !== "top") continue;
      const s = signals(g);
      if (s.server || s.client || s.web) continue;
      // Only helpers: a folder named like one, or a very small one; and never down to one part.
      const small = g.files.filter((f) => S.isCode(f.path)).length <= 2;
      if (!small && !/^(lib|libs|utils?|helpers?|common|internal)$/i.test(g.folder)) continue;
      if ([...groups.values()].filter(isPrimary).length <= 2) continue;
      const users = new Set(refs.filter((r) => owner.get(r.target) === g.id && owner.get(r.from) !== g.id).map((r) => owner.get(r.from)).filter((id) => isPrimary(groups.get(id))));
      const uses = new Set(refs.filter((r) => owner.get(r.from) === g.id && owner.get(r.target) !== g.id).map((r) => owner.get(r.target)).filter((id) => isPrimary(groups.get(id))));
      if (users.size !== 1) continue;
      const [host] = users;
      if ([...uses].some((u) => u !== host)) continue;
      const h = groups.get(host);
      h.files.push(...g.files);
      h.folders.push(...g.folders);
      groups.delete(g.id);
      changed = true;
      break;
    }
  }

  // One part only: show the app's main internal modules instead (its subfolders).
  let primaries = [...groups.values()].filter(isPrimary);
  if (primaries.length === 1) {
    const p = primaries[0];
    const codeOf = (f) => S.isCode(f.path);
    const tryBase = (base) => {
      const subs = new Map();
      for (const f of p.files) {
        if (!under(f.path, base) || f.path === base) continue;
        const rest = base ? f.path.slice(base.length + 1) : f.path;
        if (!rest.includes("/")) continue;
        const sub = (base ? base + "/" : "") + rest.split("/")[0];
        if (!subs.has(sub)) subs.set(sub, []);
        subs.get(sub).push(f);
      }
      return [...subs.entries()].filter(([, fs2]) => fs2.filter(codeOf).length >= 2);
    };
    const base0 = p.folder || "";
    let found = tryBase(base0);
    if (found.length < 2 && p.files.some((f) => under(f.path, (base0 ? base0 + "/" : "") + "src"))) found = tryBase((base0 ? base0 + "/" : "") + "src");
    if (found.length >= 2) {
      found.sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
      for (const [sub, fs2] of found.slice(0, LIMITS.primary - 1)) {
        const g = newGroup("c-" + slug(sub), "sub", sub, { parent: p.id });
        g.files = fs2;
        groups.set(g.id, g);
        const set = new Set(fs2.map((f) => f.path));
        p.files = p.files.filter((f) => !set.has(f.path));
      }
      p.core = true;
      if (!p.files.some(codeOf)) {
        if (p.files.length) {
          const tooling = groups.get("s-tooling") || newGroup("s-tooling", "support", null, { support: "tooling" });
          tooling.files.push(...p.files);
          groups.set("s-tooling", tooling);
        }
        groups.delete(p.id);
      }
    }
  }

  // At most LIMITS.primary parts; the smallest fold into "Other parts".
  primaries = [...groups.values()].filter(isPrimary);
  let folded = 0;
  if (primaries.length > LIMITS.primary) {
    const score = (g) => g.files.length + (g.manifest ? 20 : 0) + (Object.values(signals(g)).some(Boolean) ? 20 : 0);
    primaries.sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id));
    const other = newGroup("s-other", "support", null, { support: "other" });
    for (const g of primaries.slice(LIMITS.primary - 1)) {
      other.files.push(...g.files);
      groups.delete(g.id);
      folded++;
    }
    groups.set(other.id, other);
  }
  owner = ownerOf();

  // ---- what each group is ----------------------------------------------------
  const lang = (g) => {
    const counts = {};
    for (const f of g.files) if (S.isCode(f.path)) counts[extOf(f.path)] = (counts[extOf(f.path)] || 0) + 1;
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    if (!top) return "";
    return { ts: "TypeScript", tsx: "TypeScript", js: "JavaScript", jsx: "JavaScript", mjs: "JavaScript", cjs: "JavaScript", py: "Python", go: "Go", rs: "Rust", java: "Java", kt: "Kotlin", cs: "C#", rb: "Ruby", php: "PHP", swift: "Swift", vue: "Vue", svelte: "Svelte" }[top[0]] || top[0];
  };
  const servedPorts = new Map(); // port -> [{group, file, at, ws}]
  const serverInfo = new Map(); // group id -> {ports:Set, routes: [{route,file,at}], ws: {file,at}|null, sends: {file,at}|null, files: []}
  for (const g of groups.values()) {
    const info = { ports: new Set(), routes: [], ws: null, sends: null, files: [], listen: null };
    for (const f of g.files) {
      const x = facts.get(f.path);
      if (!x || !(x.server.length || (x.listen.length && x.ports.length))) continue;
      info.files.push(f.path);
      if (!info.listen) info.listen = { file: f.path, at: x.listen[0] || x.server[0] };
      for (const p of x.ports) {
        if (!info.ports.has(p.port)) {
          info.ports.add(p.port);
          if (!servedPorts.has(p.port)) servedPorts.set(p.port, []);
          servedPorts.get(p.port).push({ group: g.id, file: f.path, at: p });
        }
      }
      if (x.wsServer.length && !info.ws) info.ws = { file: f.path, at: x.wsServer[0] };
      if (x.wsServer.length && x.sends.length && !info.sends) info.sends = { file: f.path, at: x.sends[0] };
    }
    for (const f of g.files) {
      const x = facts.get(f.path);
      if (x) for (const r of x.routes) info.routes.push({ route: r.route, file: f.path, at: r });
    }
    if (info.files.length) serverInfo.set(g.id, info);
  }

  // ---- connections -----------------------------------------------------------
  const conns = new Map(); // "from>to" -> {from, to, parts: Map(kind -> {label, count, evidence})}
  const externals = new Map(); // id -> {id, name, purpose, platform, evidence, agents:Set}
  const add = (from, to, kind, label, evidence, count = 1) => {
    if (!from || !to || from === to) return;
    const key = from + ">" + to;
    if (!conns.has(key)) conns.set(key, { from, to, parts: new Map() });
    const c = conns.get(key);
    const p = c.parts.get(kind) || { kind, label, count: 0, evidence: [] };
    p.count += count;
    for (const e of evidence.filter(Boolean)) if (!p.evidence.some((x) => x.file === e.file && x.line === e.line)) p.evidence.push(e);
    if (KIND[kind].rank >= (p.rank || 0)) p.label = label;
    p.rank = KIND[kind].rank;
    c.parts.set(kind, p);
  };
  const session = (agentName, evidence) => {
    const id = "x-coding-session";
    if (!externals.has(id)) externals.set(id, { id, agents: new Set(), evidence: [] });
    const x = externals.get(id);
    if (agentName) x.agents.add(agentName);
    for (const e of evidence.filter(Boolean)) if (x.evidence.length < LIMITS.evidence && !x.evidence.some((y) => y.file === e.file && y.line === e.line)) x.evidence.push(e);
    return id;
  };
  const routeEvidence = (serverId, urlPath) => {
    const info = serverInfo.get(serverId);
    if (!info || !urlPath) return null;
    const p = urlPath.replace(/[?#].*$/, "").replace(/\/+$/, "") || "/";
    const r = info.routes.find((x) => x.route === p) || info.routes.find((x) => x.route.length > 1 && p.startsWith(x.route + "/"));
    return r ? ev(r.file, r.at) : null;
  };

  // Imports and tests.
  const pairRefs = new Map();
  for (const r of refs) {
    const a = owner.get(r.from), b = owner.get(r.target);
    if (!a || !b || a === b) continue;
    const key = a + ">" + b;
    if (!pairRefs.has(key)) pairRefs.set(key, []);
    pairRefs.get(key).push(r);
  }
  for (const [key, list] of pairRefs) {
    const [a, b] = key.split(">");
    const kind = a === "s-tests" ? "tests" : "imports";
    add(a, b, kind, kind, list.slice(0, LIMITS.evidence).map((r) => ({ file: r.from, line: r.line, excerpt: S.excerpt(r.text) })), list.length);
  }

  // Workspace packages depending on each other.
  const byPkg = new Map();
  for (const g of groups.values()) if (g.manifest && g.manifest.name) byPkg.set(g.manifest.name, g.id);
  for (const g of groups.values()) {
    const m = g.manifest;
    if (!m || !m.deps) continue;
    for (const dep of m.deps) {
      const target = byPkg.get(dep);
      if (target && target !== g.id) add(g.id, target, "depends", "depends on", [{ file: m.file, ...lineOf(m.text, `"${dep}"`) }]);
    }
  }

  // Network: a client part that names a port another part serves.
  for (const g of groups.values()) {
    if (g.kind === "support" && g.support !== "tooling" && g.support !== "examples") continue;
    let wsClient = null, httpClient = null, listener = null;
    const addrs = []; // {port, file, at, path, scheme}
    const routeRefs = [];
    for (const f of g.files) {
      const x = facts.get(f.path);
      if (!x) continue;
      if (x.wsClient.length && !wsClient) wsClient = { file: f.path, at: x.wsClient[0] };
      if (x.httpClient.length && !httpClient) httpClient = { file: f.path, at: x.httpClient[0] };
      if (x.listener.length && !listener) listener = { file: f.path, at: x.listener[0] };
      for (const u of x.urls) if (S.LOOPBACK.has(u.host) && u.port && S.isCode(f.path)) addrs.push({ ...u, file: f.path, at: u, sameFileClient: !!(x.wsClient.length || x.httpClient.length) });
      for (const s of x.strings) routeRefs.push({ route: s.route, file: f.path, at: s });
    }
    if (!wsClient && !httpClient) continue;
    const seen = new Set();
    for (const a of addrs) {
      if (seen.has(a.port)) continue;
      seen.add(a.port);
      const servers = (servedPorts.get(a.port) || []).filter((s) => s.group !== g.id);
      if (!servers.length) continue;
      const sId = servers[0].group;
      const info = serverInfo.get(sId);
      const addrEv = ev(a.file, a.at);
      const wsHere = wsClient && (a.scheme.startsWith("ws") || a.scheme === "");
      if (wsHere && info.ws) {
        if (info.sends && listener) {
          // Data flows server -> client. A documented "<x> events" protocol names what flows.
          const doc = eventDoc(groups.get(sId), facts);
          const label = doc ? `sends ${doc.what} events` : "sends events over WebSocket";
          add(sId, g.id, "websocket", label, [ev(wsClient.file, wsClient.at), ev(info.sends.file, info.sends.at), addrEv, doc ? doc.ev : ev(info.ws.file, info.ws.at)]);
        } else {
          add(g.id, sId, "websocket", "connects over WebSocket", [ev(wsClient.file, wsClient.at), addrEv, ev(info.ws.file, info.ws.at)]);
        }
      }
      if (httpClient) {
        const known = new Set(info.routes.map((r) => r.route));
        const hit = [];
        for (const r of routeRefs) if (known.has(r.route) && !hit.some((h) => h.route === r.route)) hit.push(r);
        const pathRoute = a.path && a.path !== "/" ? a.path.replace(/[?#].*$/, "") : "";
        if (pathRoute && known.has(pathRoute) && !hit.some((h) => h.route === pathRoute)) hit.push({ route: pathRoute, file: a.file, at: a.at });
        if (hit.length || !wsHere) {
          const label = hit.length ? cap(`calls ${hit.slice(0, 2).map((h) => h.route).join(", ")}`, LIMITS.label) : "calls over HTTP";
          const routeEv = hit.length ? routeEvidence(sId, hit[0].route) : ev(info.listen.file, info.listen.at);
          add(g.id, sId, "http", label, [hit.length ? ev(hit[0].file, hit[0].at) : ev(httpClient.file, httpClient.at), addrEv, routeEv]);
        }
      }
    }
  }

  // Hook configs (a coding agent posting to a part of this repo) and `mcp add` lines in docs.
  const hookFiles = [];
  for (const f of cityFiles) if (extOf(f.path) === "json" && /"hooks"\s*:/.test(texts.get(f.path) || "")) hookFiles.push(f.path);
  for (const extra of [".claude/settings.json", ".codex/hooks.json"]) {
    const t = readCapped(root, extra);
    if (t && /"hooks"\s*:/.test(t)) {
      texts.set(extra, t);
      facts.set(extra, S.scanText(extra, t));
      hookFiles.push(extra);
    }
  }
  for (const hf of hookFiles) {
    const x = facts.get(hf);
    const served = x ? x.urls.filter((v) => S.LOOPBACK.has(v.host) && v.port && servedPorts.has(v.port)) : [];
    const u = served.find((v) => /"url"\s*:/.test(v.excerpt)) || served[0];
    if (!u) continue;
    const sId = servedPorts.get(u.port)[0].group;
    const agent = /claude/i.test(hf) ? "Claude Code" : /codex/i.test(hf) ? "Codex" : /cursor/i.test(hf) ? "Cursor" : null;
    const xId = session(agent, [ev(hf, u)]);
    add(xId, sId, "hook", "posts hook events", [ev(hf, u), routeEvidence(sId, u.path)]);
  }
  for (const f of cityFiles) {
    const x = facts.get(f.path);
    if (!x || !x.mcpAdd.length) continue;
    for (const m of x.mcpAdd) {
      const pm = /:\/\/[^/:]+:(\d+)(\/[^\s`"']*)?/.exec(m.url);
      if (!pm || !servedPorts.has(Number(pm[1]))) continue;
      const sId = servedPorts.get(Number(pm[1]))[0].group;
      const agent = /\bclaude\b/i.test(m.excerpt) ? "Claude Code" : /\bcodex\b/i.test(m.excerpt) ? "Codex" : null;
      const xId = session(agent, []);
      add(xId, sId, "mcp", "calls MCP tools", [ev(f.path, m), routeEvidence(sId, pm[2] || "")]);
    }
  }

  // Processes: a part that starts a known coding agent, or runs another part's file.
  for (const g of groups.values()) {
    if (g.kind === "support" && g.support === "tests") continue;
    for (const f of g.files) {
      const x = facts.get(f.path);
      if (!x) continue;
      for (const sp of x.spawns) {
        const agent = KNOWN_AGENTS[sp.cmd];
        if (!agent) continue;
        const xId = session(agent, [ev(f.path, sp)]);
        const extra = x.wsClient[0] ? ev(f.path, x.wsClient[0]) : null;
        add(g.id, xId, "process", cap(`starts ${sp.cmd} ${sp.arg}`.trim(), LIMITS.label), [ev(f.path, sp), extra]);
      }
    }
  }

  // Folders and config files of another part named in code.
  const folderOwner = new Map();
  for (const g of groups.values()) if (isPrimary(g)) for (const fo of g.folders) if (fo) folderOwner.set(fo, g.id);
  const fileByBase = new Map();
  for (const f of cityFiles) {
    const b = baseOf(f.path);
    if (CONFIG_EXT.has(extOf(f.path)) && /config|settings|rc\b|^\./i.test(b)) fileByBase.set(b, f.path);
  }
  for (const g of groups.values()) {
    if (!isPrimary(g)) continue;
    for (const f of g.files) {
      const x = facts.get(f.path);
      if (!x) continue;
      for (const r of x.folderRefs) {
        const cands = [path.posix.normalize((dirOf(f.path) ? dirOf(f.path) + "/" : "") + r.name), r.name];
        const target = cands.map((c) => folderOwner.get(c)).find((id) => id && id !== g.id);
        if (target) {
          add(g.id, target, r.serve ? "serves" : "reads", r.serve ? "serves its files" : "reads files from", [ev(f.path, r)]);
          continue;
        }
        const cfg = fileByBase.get(baseOf(r.name));
        const cfgOwner = cfg && owner.get(cfg);
        if (cfgOwner && cfgOwner !== g.id && isPrimary(groups.get(cfgOwner))) add(g.id, cfgOwner, "config", "reads configuration", [ev(f.path, r)]);
      }
    }
  }
  // A README line that says the same ("serves `web/` on ...") backs a "serves" link.
  for (const c of conns.values()) {
    const p = c.parts.get("serves");
    if (!p) continue;
    const folder = (groups.get(c.to).folders[0] || "").split("/").pop();
    const docs = [...texts.keys()].filter((k) => extOf(k) === "md" && (!k.includes("/") || (groups.get(c.from).folders.some((fo) => fo && under(k, fo)))));
    for (const d of docs) {
      const lines = texts.get(d).split(/\r?\n/);
      const i = lines.findIndex((l) => /serv/i.test(l) && new RegExp("\\b" + folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/").test(l));
      if (i >= 0) { p.evidence.push({ file: d, line: i + 1, excerpt: S.excerpt(lines[i]) }); break; }
    }
  }

  // ---- components ------------------------------------------------------------
  const components = [];
  const groupList = [...groups.values()];
  for (const g of groupList) components.push(describeGroup(g, { groups, facts, texts, manifests, serverInfo, signals: signals(g), lang: lang(g), conns, repoName, owner, refs }));
  for (const x of externals.values()) {
    const agents = [...x.agents].sort();
    components.push({
      id: x.id, name: "Coding session", tier: "external", role: "external", external: true,
      platform: agents.join(", ") || "coding agent",
      purpose: cap(`${agents.length ? agents.join(" or ") : "A coding agent"} working in this repo, on this computer`, LIMITS.purpose),
      purposeFrom: { derived: "hook configs, MCP setup lines and agent processes found in the repo" },
      folders: [], files: [], districts: [], fileCount: 0, entryFiles: [], modules: [], moreModules: 0,
      evidence: x.evidence,
    });
  }

  // Connection list, strongest first, capped.
  const tierOf = new Map(components.map((c) => [c.id, c.tier]));
  let connections = [...conns.values()].map((c) => {
    const parts = [...c.parts.values()].sort((a, b) => b.rank - a.rank || b.count - a.count);
    const top = parts[0];
    let strength = KIND[top.kind].strength;
    if (top.kind === "imports" && top.count >= 5) strength = 2;
    const evidence = [];
    for (const p of parts) for (const e of p.evidence) if (evidence.length < LIMITS.evidence + 1 && !evidence.some((x) => x.file === e.file && x.line === e.line)) evidence.push(e);
    return {
      id: c.from + ">" + c.to, from: c.from, to: c.to, label: top.label, kind: top.kind,
      basis: { imports: "import", tests: "import", depends: "manifest", hook: "config", mcp: "docs" }[top.kind] || "source",
      strength, count: parts.reduce((n, p) => n + p.count, 0),
      also: parts.slice(1).map((p) => ({ kind: p.kind, label: p.label, count: p.count })),
      evidence,
    };
  });
  const quiet = (id) => tierOf.get(id) === "supporting";
  connections.sort((a, b) => (quiet(a.from) || quiet(a.to) ? 1 : 0) - (quiet(b.from) || quiet(b.to) ? 1 : 0) || KIND[b.kind].rank - KIND[a.kind].rank || b.strength - a.strength || b.count - a.count || a.id.localeCompare(b.id));
  let prominentN = 0;
  for (const c of connections) {
    c.prominent = !quiet(c.from) && !quiet(c.to) && c.strength >= 2 && prominentN < LIMITS.prominent;
    if (c.prominent) prominentN++;
  }
  if (!prominentN) {
    for (const c of connections) {
      if (prominentN >= 4) break;
      if (!quiet(c.from) && !quiet(c.to)) { c.prominent = true; prominentN++; }
    }
  }
  const totalConnections = connections.length;
  const collapsed = connections.slice(LIMITS.connections);
  connections = connections.slice(0, LIMITS.connections);

  // Agent claims (verified evidence) adjust names, purposes, labels.
  const claimStats = applyClaims(root, components, connections, opts.claims || []);

  // Per-component connection lists and collapsed counts.
  for (const c of components) {
    c.incoming = connections.filter((k) => k.to === c.id).map((k) => k.id);
    c.outgoing = connections.filter((k) => k.from === c.id).map((k) => k.id);
    c.collapsedConnections = collapsed.filter((k) => k.from === c.id || k.to === c.id).length;
    for (const m of c.modules) m.carries = connections.filter((k) => k.evidence.some((e) => e.file === m.path)).map((k) => k.id);
  }

  // Membership the Lens can apply to buildings: longest `folders` prefix, unless listed in `files`.
  assignMembership(components, groups, cityFiles, owner, districtOf);

  // Stable order: primary, external, supporting; by id inside each.
  const tierRank = { primary: 0, external: 1, supporting: 2 };
  components.sort((a, b) => tierRank[a.tier] - tierRank[b.tier] || a.id.localeCompare(b.id));

  const primaryNames = components.filter((c) => c.tier !== "supporting").map((c) => c.name);
  const rootDesc = manifests.get("") && manifests.get("").description;
  const rootReadme = texts.has("README.md") ? S.headerOf("README.md", texts.get("README.md")) : null;
  const prominent = connections.filter((c) => c.prominent);
  const nameOf = (id) => (components.find((c) => c.id === id) || {}).name || id;
  const model = {
    version: 2,
    repo: repoName,
    summary: cap(rootDesc ? S.summarize(rootDesc.text, LIMITS.purpose) : rootReadme ? S.summarize(rootReadme.text, LIMITS.purpose) : `${primaryNames.length} main parts: ${primaryNames.join(", ")}`, 120),
    headline: cap(prominent.slice(0, 2).map((c) => `${nameOf(c.from)} ${c.label} → ${nameOf(c.to)}`).join("; "), 160),
    components,
    connections,
    limits: {
      truncated: false,
      components: { primary: components.filter((c) => c.tier === "primary").length, supporting: components.filter((c) => c.tier === "supporting").length, external: components.filter((c) => c.tier === "external").length, foldedIntoOther: folded },
      connections: { total: totalConnections, shown: connections.length, collapsed: collapsed.length },
      filesScanned: texts.size - hookFiles.filter((h) => !fileSet.has(h)).length,
      filesTooLarge: tooLarge,
      agentClaims: claimStats,
      notScanned: "Only the files in the city are read (no dependencies, build output, hidden or very large files). Imports: relative JS/TS/Python and workspace packages.",
    },
  };
  model.limits.truncated = collapsed.length > 0 || folded > 0 || components.some((c) => c.moreModules > 0 || c.filesTruncated);
  return fitBudget(model);
}

/** A documented "<x> events" in the server part's own docs (an H1 like "session-event protocol"). */
function eventDoc(g, facts) {
  if (!g) return null;
  for (const f of g.files) {
    if (extOf(f.path) !== "md") continue;
    const x = facts.get(f.path);
    const m = x && x.h1 && /\b([a-z]+)[- ]events?\b/i.exec(x.h1.text);
    if (m && !/^(the|an?|of|and|for|all)$/i.test(m[1])) return { what: m[1].toLowerCase(), ev: { file: f.path, line: x.h1.line, excerpt: x.h1.excerpt } };
  }
  return null;
}

function describeGroup(g, ctx) {
  const { facts, texts, serverInfo, signals, conns } = ctx;
  const m = g.manifest;
  const code = g.files.filter((f) => S.isCode(f.path) || extOf(f.path) === "html");
  const info = serverInfo.get(g.id);
  const tier = g.kind === "support" ? "supporting" : "primary";

  // Role.
  let role = "module";
  if (tier === "supporting") role = g.support === "other" ? "module" : g.support;
  else if (g.kind === "lens") role = "lens";
  else if (info) role = "server";
  else if (signals.web || (m && m.deps.some((d) => /^(react|vue|svelte|vite|next|@angular\/core|solid-js|preact)$/.test(d)))) role = "web";
  else if (/worker|jobs?|queue|consumer|cron/i.test(g.folder || "") || (m && m.deps.some((d) => /^(bullmq|bull|celery|rq|sidekiq|agenda)$/.test(d)))) role = "worker";
  else if (m && m.bin.length) role = "cli";
  else if (signals.client) role = "client";
  else if ([...conns.values()].some((c) => c.to === g.id && c.from !== g.id)) role = "library";
  else role = g.kind === "root" ? "app" : "module";

  // Platform.
  let platform = ctx.lang || "";
  if (g.kind === "lens") platform = m && m.esproj && m.esproj.spectacles ? "Spectacles (Lens Studio)" : "Lens Studio";
  else if (role === "web") platform = "browser";
  else if (m && m.kinds.includes("node")) platform = "Node.js";
  else if (m && m.kinds.includes("python")) platform = "Python";
  else if (m && m.kinds.includes("go")) platform = "Go";
  else if (m && m.kinds.includes("rust")) platform = "Rust";

  // Name.
  let name;
  if (tier === "supporting") name = { tests: "Tests", docs: "Docs", tooling: "Tooling", examples: "Examples", other: "Other parts" }[g.support];
  else if (g.kind === "lens") name = m && m.esproj && m.esproj.spectacles ? "Spectacles Lens" : "Snap Lens";
  else if (g.kind === "root") name = g.core ? humanize(ctx.repoName) + " core" : { server: "Server", web: "Web page", cli: "CLI", worker: "Worker" }[role] || humanize((m && m.name) || ctx.repoName);
  else {
    const seg = baseOf(g.folder);
    name = humanize(seg);
    if (role === "web" && /^(web|www|site|public)$/i.test(seg)) name = "Web page";
  }
  name = cap(name, LIMITS.name);

  // Entry files.
  const entryFiles = [];
  const pushEntry = (p, why) => {
    if (tier === "supporting") return;
    if (p && g.files.some((f) => f.path === p) && !entryFiles.some((e) => e.path === p) && entryFiles.length < LIMITS.entryFiles) entryFiles.push({ path: p, why: cap(why, 60) });
  };
  if (m && m.kinds.includes("node")) {
    const rel = (p) => path.posix.normalize((m.dir ? m.dir + "/" : "") + String(p).replace(/^\.\//, ""));
    for (const [k, v] of Object.entries(m.scripts || {})) {
      if (!/^(start|dev|serve|main)$/.test(k) || typeof v !== "string") continue;
      const hit = /\b(?:node|tsx|ts-node|bun|deno run|nodemon)\s+(?:--\S+\s+)*([\w./-]+\.[cm]?[jt]sx?)/.exec(v);
      if (hit) pushEntry(rel(hit[1]), `package.json "${k}": "${v}"`);
    }
    if (m.main) pushEntry(rel(m.main), `package.json "main"`);
    for (const b of m.bin) pushEntry(rel(b), `package.json "bin"`);
  }
  for (const f of g.files) {
    const t = texts.get(f.path) || "";
    if (/\.ts$/.test(f.path) && /^@component\b/m.test(t) && /main/i.test(baseOf(f.path))) pushEntry(f.path, "Lens Studio @component");
    if (extOf(f.path) === "py" && /if __name__ == ["']__main__["']/.test(t)) pushEntry(f.path, 'runs as a script (__main__)');
  }
  for (const f of g.files) if (baseOf(f.path) === "index.html") pushEntry(f.path, "page the browser opens");
  for (const f of g.files) {
    const stem = baseOf(f.path).replace(/\.[^.]+$/, "");
    const depth = f.path.split("/").length - ((g.folder ? g.folder.split("/").length : 0) + 1);
    if (S.isCode(f.path) && depth <= 1 && /^(main|index|app|server|cli|__main__|mod|lib)$/i.test(stem)) pushEntry(f.path, `named ${baseOf(f.path)}`);
  }
  if (info && info.listen) pushEntry(info.listen.file, "starts the server");

  // Purpose.
  let purpose = null, purposeFrom = null;
  const readme = (g.folder !== null && g.folder !== "" && texts.has(g.folder + "/README.md")) ? { file: g.folder + "/README.md", h: S.headerOf("README.md", texts.get(g.folder + "/README.md")) } : null;
  const entryHeader = entryFiles.map((e) => ({ file: e.path, h: facts.get(e.path) && facts.get(e.path).header })).find((x) => x.h);
  const ownDescription = m && m.description && (g.kind !== "root" || ctx.groups.size === 1 || ![...ctx.groups.values()].some((o) => o !== g && o.kind !== "support"));
  if (tier === "supporting") {
    const folders = topFolders(g.files);
    const testsWhat = g.support === "tests" ? [...conns.values()].filter((c) => c.from === g.id).map((c) => c.to) : [];
    const single = g.files.length === 1 && facts.get(g.files[0].path) && facts.get(g.files[0].path).header;
    if (g.support === "tests" && testsWhat.length) {
      purpose = `Checks ${testsWhat.map((id) => nameOfGroup(ctx.groups.get(id), ctx)).join(", ")}`;
      purposeFrom = { derived: "what the test files import" };
    } else if (single) {
      purpose = S.summarize(single.text, LIMITS.purpose);
      purposeFrom = { file: g.files[0].path, line: single.line, excerpt: S.excerpt(single.text) };
    } else {
      purpose = `${g.files.length} file${g.files.length === 1 ? "" : "s"}: ${folders.slice(0, 3).join(", ")}${folders.length > 3 ? "…" : ""}`;
      purposeFrom = { derived: "the files in this group" };
    }
  } else if (ownDescription) {
    purpose = S.summarize(m.description.text, LIMITS.purpose);
    purposeFrom = { file: m.description.file, line: m.description.line, excerpt: m.description.excerpt };
  } else if (readme && readme.h) {
    purpose = S.summarize(readme.h.text, LIMITS.purpose);
    purposeFrom = { file: readme.file, line: readme.h.line, excerpt: S.excerpt(readme.h.text) };
  } else if (g.kind === "lens" && m && m.esproj) {
    purpose = m.esproj.spectacles ? "Lens Studio project; runs on Spectacles glasses" : "Lens Studio project; runs in Snapchat";
    purposeFrom = m.esproj.at ? { file: m.esproj.file, line: m.esproj.at.line, excerpt: m.esproj.at.excerpt } : { file: m.esproj.file, line: 1, excerpt: "" };
  } else if (role === "server" && info) {
    const ports = [...info.ports].slice(0, 2).join(", ");
    const serves = [...conns.values()].find((c) => c.from === g.id && c.parts.has("serves"));
    purpose = serves ? `Serves ${ctx.groups.get(serves.to).folders[0]}/ over HTTP${ports ? " on port " + ports : ""}` : `${info.ws ? "HTTP and WebSocket" : "HTTP"} server${ports ? " on port " + ports : ""}`;
    purposeFrom = { file: info.listen.file, line: info.listen.at.line, excerpt: info.listen.at.excerpt };
  } else if (entryHeader && extOf(entryHeader.file) !== "html") {
    purpose = S.summarize(entryHeader.h.text, LIMITS.purpose);
    purposeFrom = { file: entryHeader.file, line: entryHeader.h.line, excerpt: S.excerpt(entryHeader.h.text) };
  } else if (role === "web") {
    const html = g.files.find((f) => extOf(f.path) === "html" && facts.get(f.path) && facts.get(f.path).header);
    purpose = html ? `Browser page "${facts.get(html.path).header.text}"` : "Browser page";
    if (html) purposeFrom = { file: html.path, line: facts.get(html.path).header.line, excerpt: S.excerpt(texts.get(html.path).split(/\r?\n/)[facts.get(html.path).header.line - 1]) };
  }
  if (!purpose) {
    purpose = `${code.length} ${ctx.lang || ""} file${code.length === 1 ? "" : "s"}`.replace(/\s+/g, " ");
    purposeFrom = { derived: "file count (no description, README or header comment found)" };
  }

  // Modules for the drill-down: entry files, files that carry a connection, files others import.
  const inComp = new Set(g.files.map((f) => f.path));
  const importedBy = new Map();
  for (const r of ctx.refs) if (inComp.has(r.target) && r.from !== r.target) {
    if (!importedBy.has(r.target)) importedBy.set(r.target, new Set());
    importedBy.get(r.target).add(r.from);
  }
  const carriers = new Set();
  for (const c of conns.values()) for (const p of c.parts.values()) for (const e of p.evidence) carriers.add(e.file);
  let modules;
  const usedBy = (p) => {
    const by = [...(importedBy.get(p) || [])];
    if (!by.length) return "";
    return by.length === 1 ? `Used by ${baseOf(by[0])}` : `Imported by ${by.length} files`;
  };
  if (tier === "supporting") {
    modules = topFolders(g.files).map((fo) => {
      const isFile = g.files.some((f) => f.path === fo);
      const n = g.files.filter((f) => f.path === fo || under(f.path, fo)).length;
      const h = isFile && facts.get(fo) && facts.get(fo).header;
      return { path: fo, name: baseOf(fo), kind: isFile ? "file" : "folder", purpose: h ? S.summarize(h.text, LIMITS.purpose) : isFile ? "" : `${n} files`, lines: 0 };
    });
  } else {
    const candidates = g.files.filter((f) => S.isCode(f.path) || extOf(f.path) === "html");
    const score = (f) => (entryFiles.some((e) => e.path === f.path) ? 10 : 0) + (carriers.has(f.path) ? 6 : 0) + Math.min(6, (importedBy.get(f.path) || new Set()).size) + (facts.get(f.path) && facts.get(f.path).header ? 1 : 0) + Math.min(2, (f.lines || 0) / 300);
    modules = candidates
      .map((f) => ({ f, s: score(f) }))
      .sort((a, b) => b.s - a.s || a.f.path.localeCompare(b.f.path))
      .map(({ f }) => {
        const h = facts.get(f.path) && facts.get(f.path).header;
        const n = (importedBy.get(f.path) || new Set()).size;
        const listens = info && info.listen && info.listen.file === f.path;
        const fallback = listens ? `Starts the server${info.ports.size ? " on port " + [...info.ports][0] : ""}` : usedBy(f.path) || (entryFiles.find((e) => e.path === f.path) || {}).why || "";
        return {
          path: f.path, name: baseOf(f.path), kind: "file",
          purpose: h ? S.summarize(h.text, LIMITS.purpose) : cap(fallback, LIMITS.purpose),
          purposeFrom: h ? { line: h.line } : null,
          lines: f.lines || 0, importedBy: n,
          entry: entryFiles.some((e) => e.path === f.path) || undefined,
        };
      });
  }
  const moreModules = Math.max(0, modules.length - LIMITS.modules);
  modules = modules.slice(0, LIMITS.modules);

  return {
    id: g.id, name, purpose: cap(purpose, LIMITS.purpose), purposeFrom, role, tier, platform,
    folders: [], files: [], districts: [], fileCount: g.files.length,
    entryFiles, modules, moreModules,
  };
}

function nameOfGroup(g, ctx) {
  if (!g) return "?";
  if (g.kind === "lens") return g.manifest && g.manifest.esproj && g.manifest.esproj.spectacles ? "Spectacles Lens" : "Snap Lens";
  if (g.kind === "root") return "the root";
  if (g.kind === "support") return humanize(g.support);
  return baseOf(g.folder) === "web" ? "Web page" : humanize(baseOf(g.folder));
}

/** The smallest folders (or root files) that hold these files, as "a/b/". */
function topFolders(files) {
  const out = [];
  const dirs = [...new Set(files.map((f) => dirOf(f.path)))].sort();
  for (const d of dirs) {
    if (d === "") continue;
    if (out.some((o) => under(d, o))) continue;
    out.push(d);
  }
  const rootFiles = files.filter((f) => !f.path.includes("/")).map((f) => f.path);
  // A folder holding one file is shown as that file.
  const shown = out.map((d) => {
    const inside = files.filter((f) => under(f.path, d));
    return inside.length === 1 ? inside[0].path : d;
  });
  return [...shown, ...rootFiles].slice(0, LIMITS.folders);
}

/**
 * folders/files/districts per component, so that for every building path:
 * owner = the component listing the path in `files`, else the one with the longest
 * `folders` prefix containing it. Verified here against the real assignment.
 */
function assignMembership(components, groups, cityFiles, owner, districtOf) {
  const byId = new Map(components.map((c) => [c.id, c]));
  const declared = []; // {folder, id}
  for (const g of groups.values()) {
    const c = byId.get(g.id);
    if (!c) continue;
    let folders = g.kind === "support" ? [] : g.folders.filter((f) => f !== "" && f !== null);
    if (g.kind === "support") {
      // Smallest folder prefixes whose files all belong here.
      const all = new Set(g.files.map((f) => f.path));
      for (const f of g.files) {
        const segs = f.path.split("/").slice(0, -1);
        for (let i = 1; i <= segs.length; i++) {
          const pre = segs.slice(0, i).join("/");
          if (folders.some((x) => under(pre, x))) break;
          if (cityFiles.every((cf) => !under(cf.path, pre) || all.has(cf.path))) { folders.push(pre); break; }
        }
      }
    }
    folders = [...new Set(folders)].sort();
    c.folders = folders;
    for (const fo of folders) declared.push({ folder: fo, id: g.id });
  }
  declared.sort((a, b) => b.folder.length - a.folder.length);
  for (const c of components) c.files = [];
  for (const f of cityFiles) {
    const actual = owner.get(f.path);
    if (!actual) continue;
    const sim = declared.find((d) => under(f.path, d.folder));
    if (!sim || sim.id !== actual) byId.get(actual).files.push(f.path);
  }
  for (const c of components) {
    if (c.files.length > LIMITS.files) { c.filesTruncated = c.files.length - LIMITS.files; c.files = c.files.slice(0, LIMITS.files); }
    const ds = new Set();
    for (const f of cityFiles) if (owner.get(f.path) === c.id && districtOf.get(f.path)) ds.add(districtOf.get(f.path));
    c.districts = [...ds].sort();
  }
}

/** Keep the frame small: drop module evidence lines, then modules, then evidence. */
function fitBudget(model) {
  const size = () => Buffer.byteLength(JSON.stringify(model));
  if (size() <= LIMITS.bytes) return model;
  model.limits.truncated = true;
  for (const c of model.components) for (const m of c.modules) delete m.purposeFrom;
  for (let n = LIMITS.modules - 1; n >= 3 && size() > LIMITS.bytes; n--) {
    for (const c of model.components) if (c.modules.length > n) { c.moreModules += c.modules.length - n; c.modules = c.modules.slice(0, n); }
  }
  if (size() > LIMITS.bytes) for (const k of model.connections) k.evidence = k.evidence.slice(0, 1);
  model.limits.bytesTrimmed = true;
  return model;
}

// ---- agent claims --------------------------------------------------------------

/**
 * Check that `file` (repo-relative, inside root) has `excerpt` on `line` (or within
 * 5 lines of it). -> {ok, file, line, excerpt} or {ok: false, reason}.
 */
function verifyEvidence(root, e) {
  if (!e || typeof e !== "object") return { ok: false, reason: "evidence must be {file, line, excerpt}" };
  const file = String(e.file || "").replace(/\\/g, "/").replace(/^\.\//, "");
  const want = String(e.excerpt || "").replace(/\s+/g, " ").trim();
  const line = Number(e.line);
  if (!file || path.isAbsolute(file) || /^[a-zA-Z]:/.test(file)) return { ok: false, reason: "file must be a repo-relative path" };
  const abs = path.resolve(root, ...file.split("/"));
  const rel = path.relative(path.resolve(root), abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return { ok: false, reason: "file is outside the repository" };
  if (SECRET_FILE.test(file)) return { ok: false, reason: "that file may hold secrets and is never quoted" };
  if (want.length < 8) return { ok: false, reason: "excerpt must be at least 8 characters of the line" };
  if (!Number.isInteger(line) || line < 1) return { ok: false, reason: "line must be a positive integer" };
  let text;
  try {
    if (fs.statSync(abs).size > MAX_BYTES) return { ok: false, reason: "file is too large" };
    text = fs.readFileSync(abs, "utf8");
  } catch {
    return { ok: false, reason: `no such file: ${file}` };
  }
  const lines = text.split(/\r?\n/);
  for (const d of [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5]) {
    const i = line - 1 + d;
    if (i < 0 || i >= lines.length) continue;
    if (lines[i].replace(/\s+/g, " ").includes(want)) return { ok: true, file, line: i + 1, excerpt: S.excerpt(lines[i]) };
  }
  return { ok: false, reason: `${file}:${line} does not contain that excerpt` };
}

/** Apply stored agent claims whose evidence still verifies. Returns counts. */
function applyClaims(root, components, connections, claims) {
  const stats = { applied: 0, dropped: 0 };
  const byId = new Map(components.map((c) => [c.id, c]));
  for (const cl of claims) {
    const checked = (cl.evidence || []).map((e) => verifyEvidence(root, e));
    const good = checked.filter((r) => r.ok).map(({ file, line, excerpt }) => ({ file, line, excerpt }));
    if (!good.length) { stats.dropped++; continue; }
    if (cl.kind === "component") {
      const c = byId.get(cl.id);
      if (!c) { stats.dropped++; continue; }
      if (cl.name) c.name = cap(cl.name, LIMITS.name);
      if (cl.purpose) { c.purpose = cap(cl.purpose, LIMITS.purpose); c.purposeFrom = { ...good[0], by: "agent" }; }
      c.basis = "agent";
      stats.applied++;
    } else if (cl.kind === "connection") {
      if (!byId.has(cl.from) || !byId.has(cl.to) || cl.from === cl.to) { stats.dropped++; continue; }
      let k = connections.find((x) => x.from === cl.from && x.to === cl.to);
      if (!k) {
        k = { id: cl.from + ">" + cl.to, from: cl.from, to: cl.to, label: "", kind: "agent", basis: "agent", strength: 2, count: 0, also: [], evidence: [], prominent: false };
        connections.push(k);
      } else if (k.kind !== "agent") {
        k.also = [{ kind: k.kind, label: k.label, count: k.count }, ...k.also];
      }
      k.label = cap(cl.label, LIMITS.label);
      k.labelBy = "agent";
      k.evidence = [...good, ...k.evidence.filter((e) => !good.some((g) => g.file === e.file && g.line === e.line))].slice(0, LIMITS.evidence + 1);
      stats.applied++;
    } else if (cl.kind === "module") {
      const c = byId.get(cl.component);
      const m = c && c.modules.find((x) => x.path === cl.path);
      if (!m) { stats.dropped++; continue; }
      m.purpose = cap(cl.purpose, LIMITS.purpose);
      m.purposeFrom = { line: good[0].line, by: "agent" };
      stats.applied++;
    } else stats.dropped++;
  }
  return stats;
}

const claimStore = new Map(); // root -> claims[]

function claimsFile(root, cacheDir) {
  const key = crypto.createHash("sha1").update(path.resolve(root)).digest("hex").slice(0, 12);
  return path.join(cacheDir || process.env.TG_CITY_CACHE_DIR || DEFAULT_CACHE_DIR, `architecture-${key}.json`);
}

/** The agent's verified claims for this repository (memory, else bridge/.cache). */
function loadClaims(root, cacheDir) {
  const k = path.resolve(root);
  if (claimStore.has(k)) return claimStore.get(k);
  let list = [];
  try {
    const j = JSON.parse(fs.readFileSync(claimsFile(root, cacheDir), "utf8"));
    if (Array.isArray(j.claims)) list = j.claims;
  } catch {
    /* none yet */
  }
  claimStore.set(k, list);
  return list;
}

/**
 * The coding agent describes parts of the architecture. Each item needs evidence
 * that is checked against the files now; accepted items replace earlier claims
 * about the same target and are re-checked on every scan.
 *
 * submission: { components?: [{id, name?, purpose?, evidence: [{file, line, excerpt}]}],
 *               connections?: [{from, to, label, evidence: [...]}],
 *               modules?: [{component, path, purpose, evidence: [...]}] }
 * model: the current model (ids are checked against it).
 * -> { accepted: [{kind, target}], rejected: [{kind, target, reason}] }
 */
function submitArchitectureClaims(root, submission, model, cacheDir) {
  const accepted = [], rejected = [];
  const list = loadClaims(root, cacheDir);
  const ids = new Set(((model && model.components) || []).map((c) => c.id));
  const text = (v, n) => (typeof v === "string" && v.trim() ? cap(v.replace(/[\r\n]+/g, " "), n) : "");
  const consider = (kind, target, claim, checkIds) => {
    const missing = checkIds.find((id) => !ids.has(id));
    if (missing) return rejected.push({ kind, target, reason: `no component with id "${missing}" (see the architecture event)` });
    const results = (Array.isArray(claim.evidence) ? claim.evidence : [claim.evidence]).slice(0, 4).map((e) => verifyEvidence(root, e));
    const good = results.filter((r) => r.ok);
    if (!good.length) return rejected.push({ kind, target, reason: results.length ? results[0].reason : "evidence is required" });
    const stored = { ...claim, kind, evidence: good.map(({ file, line, excerpt }) => ({ file, line, excerpt })) };
    const same = (c) => c.kind === kind && (kind === "component" ? c.id === claim.id : kind === "connection" ? c.from === claim.from && c.to === claim.to : c.component === claim.component && c.path === claim.path);
    const i = list.findIndex(same);
    if (i >= 0) list.splice(i, 1, stored);
    else list.push(stored);
    accepted.push({ kind, target });
  };
  const s = submission && typeof submission === "object" ? submission : {};
  for (const c of Array.isArray(s.components) ? s.components : []) {
    const claim = { id: String(c.id || ""), name: text(c.name, LIMITS.name), purpose: text(c.purpose, LIMITS.purpose), evidence: c.evidence };
    if (!claim.name && !claim.purpose) { rejected.push({ kind: "component", target: claim.id, reason: "give a name or a purpose" }); continue; }
    consider("component", claim.id, claim, [claim.id]);
  }
  for (const c of Array.isArray(s.connections) ? s.connections : []) {
    const claim = { from: String(c.from || ""), to: String(c.to || ""), label: text(c.label, LIMITS.label), evidence: c.evidence };
    if (!claim.label) { rejected.push({ kind: "connection", target: `${claim.from}>${claim.to}`, reason: "give a label" }); continue; }
    consider("connection", `${claim.from}>${claim.to}`, claim, [claim.from, claim.to]);
  }
  for (const m of Array.isArray(s.modules) ? s.modules : []) {
    const claim = { component: String(m.component || ""), path: String(m.path || ""), purpose: text(m.purpose, LIMITS.purpose), evidence: m.evidence };
    if (!claim.purpose) { rejected.push({ kind: "module", target: claim.path, reason: "give a purpose" }); continue; }
    consider("module", claim.path, claim, [claim.component]);
  }
  try {
    const file = claimsFile(root, cacheDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, root: path.resolve(root), claims: list }, null, 1));
  } catch {
    /* kept in memory */
  }
  return { accepted, rejected };
}

/** Forget the agent's claims for this repository. */
function clearArchitectureClaims(root, cacheDir) {
  claimStore.set(path.resolve(root), []);
  try { fs.unlinkSync(claimsFile(root, cacheDir)); } catch { /* none */ }
}

module.exports = { buildArchitectureModel, submitArchitectureClaims, clearArchitectureClaims, loadClaims, verifyEvidence, LIMITS };
