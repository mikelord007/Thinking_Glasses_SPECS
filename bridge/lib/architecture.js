// Which districts depend on which. "import" edges are verified: a relative
// import that resolves to a building in another district, or a workspace
// package.json naming another workspace package. "folder" edges are the weaker
// structural link from a district to the nearest district folder around it.
const fs = require("fs");
const path = require("path");

const MAX_BYTES = 512 * 1024;
const MAX_EDGES = 40;
const JS_EXT = new Set(["ts", "tsx", "js", "jsx", "mjs", "cjs"]);
const RESOLVE_EXT = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json"];
// ESM TypeScript writes "./x.js" for a file that is x.ts on disk.
const TS_SWAP = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };

const JS_PATTERNS = [
  /\bfrom\s*["']([^"'\n]+)["']/g, // import ... from "x" / export ... from "x"
  /^\s*import\s*["']([^"'\n]+)["']/g, // import "x"
  /\brequire\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
  /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
];
const PY_FROM = /^\s*from\s+(\.+)([\w.]*)\s+import\s+(.+)$/;

function normDir(p) {
  const s = String(p || "").replace(/\\/g, "/").replace(/^\.\/?/, "").replace(/\/+$/, "");
  return s === "." ? "" : s;
}

function extOf(rel) {
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

function readCapped(root, rel) {
  try {
    const abs = path.join(root, ...rel.split("/"));
    if (fs.statSync(abs).size > MAX_BYTES) return null;
    return fs.readFileSync(abs, "utf8");
  } catch {
    return null;
  }
}

/** Joined repo-relative path, or null when it climbs out of the repo. */
function joinRel(dir, spec) {
  const j = path.posix.normalize((dir ? dir + "/" : "") + spec).replace(/\/+$/, "");
  if (j === "." || j === ".." || j.startsWith("../") || j.startsWith("/")) return null;
  return j;
}

function resolveJs(fromRel, spec, files) {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
  const base = joinRel(path.posix.dirname(fromRel).replace(/^\.$/, ""), spec);
  if (!base) return null;
  const tries = [base, ...RESOLVE_EXT.map((e) => base + e)];
  const ext = path.posix.extname(base);
  for (const swap of TS_SWAP[ext] || []) tries.push(base.slice(0, -ext.length) + swap);
  tries.push(...RESOLVE_EXT.map((e) => base + "/index" + e));
  return tries.find((t) => files.has(t)) || null;
}

/** Relative Python imports: `from .x import y`, `from ..pkg import y`, `from . import y`. */
function resolvePy(fromRel, line, files) {
  const m = PY_FROM.exec(line);
  if (!m) return [];
  let dir = path.posix.dirname(fromRel).replace(/^\.$/, "");
  for (let i = 1; i < m[1].length; i++) {
    if (dir === "") return [];
    dir = path.posix.dirname(dir).replace(/^\.$/, "");
  }
  const prefix = dir ? dir + "/" : "";
  const asModule = (mod) => [prefix + mod + ".py", prefix + mod + "/__init__.py"].find((t) => files.has(t));
  if (m[2]) {
    const hit = asModule(m[2].replace(/\./g, "/"));
    return hit ? [hit] : [];
  }
  // `from . import a, b`: each name may be a sibling module, else the package itself.
  const names = m[3].replace(/[()]/g, "").split(",").map((s) => s.trim().split(/\s+/)[0]).filter((s) => /^\w+$/.test(s));
  const hits = names.map(asModule).filter(Boolean);
  if (hits.length) return hits;
  return files.has(prefix + "__init__.py") ? [prefix + "__init__.py"] : [];
}

/** Every relative import in one file that resolves to a file in `files`: {target, line (1-based), text}. */
function importRefs(rel, text, files) {
  const ext = extOf(rel);
  const out = [];
  if (!JS_EXT.has(ext) && ext !== "py") return out;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trimStart().startsWith("//") || line.trimStart().startsWith("#")) continue;
    if (ext === "py") {
      for (const target of resolvePy(rel, line, files)) out.push({ target, line: i + 1, text: line });
      continue;
    }
    for (const re of JS_PATTERNS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(line))) {
        const hit = resolveJs(rel, m[1], files);
        if (hit) out.push({ target: hit, line: i + 1, text: line });
      }
    }
  }
  return out;
}

/** Resolved repo-relative targets of every relative import in one file. */
function importsOf(rel, text, files) {
  return importRefs(rel, text, files).map((r) => r.target);
}

/**
 * @param {string} root repository root
 * @param {Array<{id: string, path: string, files: Array<{path: string}>}>} districts
 * @returns {{edges: Array<{from: string, to: string, kind: "import"|"folder", count: number, example: string}>}}
 */
function readArchitecture(root, districts) {
  try {
    const owner = new Map(); // file path -> district id
    for (const d of districts || []) for (const f of d.files || []) owner.set(f.path, d.id);
    const files = new Set(owner.keys());
    const imports = new Map(); // "from\0to" -> edge

    const addImport = (from, to, example) => {
      if (!from || !to || from === to) return;
      const key = from + "\0" + to;
      const e = imports.get(key);
      if (e) e.count++;
      else imports.set(key, { from, to, kind: "import", count: 1, example });
    };

    for (const rel of files) {
      const ext = extOf(rel);
      if (!JS_EXT.has(ext) && ext !== "py") continue;
      const text = readCapped(root, rel);
      if (text === null) continue;
      for (const target of importsOf(rel, text, files)) {
        addImport(owner.get(rel), owner.get(target), `${rel} imports ${target}`);
      }
    }

    // Workspace manifests: a package.json depending on another package.json in the repo.
    const manifests = [];
    for (const rel of files) {
      if (rel !== "package.json" && !rel.endsWith("/package.json")) continue;
      try {
        const json = JSON.parse(readCapped(root, rel));
        manifests.push({ rel, json });
      } catch {
        /* not a readable manifest */
      }
    }
    const byName = new Map(manifests.filter((m) => typeof m.json.name === "string").map((m) => [m.json.name, m.rel]));
    for (const m of manifests) {
      const deps = { ...(m.json.dependencies || {}), ...(m.json.devDependencies || {}) };
      for (const name of Object.keys(deps)) {
        const target = byName.get(name);
        if (target && target !== m.rel) addImport(owner.get(m.rel), owner.get(target), `${m.rel} depends on ${name}`);
      }
    }

    // Folder edges to the nearest enclosing district, never to the root (it would link everything).
    const folder = [];
    const dirs = (districts || []).map((d) => ({ id: d.id, path: normDir(d.path) })).filter((d) => d.path !== "");
    for (const a of dirs) {
      let best = null;
      for (const b of dirs) {
        if (b !== a && a.path.startsWith(b.path + "/") && (!best || b.path.length > best.path.length)) best = b;
      }
      if (best && best.id !== a.id) {
        folder.push({ from: a.id, to: best.id, kind: "folder", count: 1, example: `${a.path} is inside ${best.path}` });
      }
    }

    const sorted = [...imports.values()].sort((x, y) => y.count - x.count || x.from.localeCompare(y.from) || x.to.localeCompare(y.to));
    folder.sort((x, y) => x.from.localeCompare(y.from));
    return { edges: [...sorted, ...folder].slice(0, MAX_EDGES) };
  } catch {
    return { edges: [] };
  }
}

module.exports = { readArchitecture, importRefs, readCapped, normDir };
