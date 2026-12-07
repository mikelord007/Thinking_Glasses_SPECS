// Repository inventory: every eligible source file becomes a building on a
// stable plot inside a district (a folder). Lots and plots are persisted in
// bridge/.cache so the skyline does not shuffle across bridge restarts or
// when files are added.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync, spawnSync } = require("child_process");

const MAX_DISTRICTS = 10;
const MAX_SIDE = 10;
const MAX_FILES_PER_DISTRICT = MAX_SIDE * MAX_SIDE;
const MAX_BYTES = 512 * 1024;
const DEFAULT_CACHE_DIR = path.join(__dirname, "..", ".cache");

const SKIP_SEGMENTS = new Set([
  "node_modules", "dist", "build", "out", "target", "coverage", "vendor",
  "__pycache__", "venv", "bin", "obj", "Cache", "Support", "Packages", "Plugins", "tempAssetGen",
]);
const LOCK_FILES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml"]);
const SOURCE_EXT = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rs", "go", "java", "kt", "cs", "cpp", "c", "h",
  "rb", "php", "swift", "vue", "svelte", "html", "css", "scss", "sql", "json", "md", "yaml", "yml",
  "toml", "sh", "ps1",
]);
const ACRONYMS = new Set(["api", "ui", "cli", "sdk", "db", "ci", "vr", "ar", "ml", "ai", "ux", "io"]);
const RESERVED_IDS = new Set(["root", "square"]);

function tierFor(lines) {
  if (lines <= 40) return 1;
  if (lines <= 120) return 2;
  if (lines <= 250) return 3;
  if (lines <= 450) return 4;
  return 5;
}

/**
 * Grid side for a district first seen with n files: room for the files plus
 * spare plots (a quarter more, at least two), capped at MAX_SIDE. A grid that
 * has to grow makes the Lens draw the whole block tighter, so large districts
 * start with enough room that this is rare.
 */
function sideFor(n) {
  const want = n + Math.max(2, Math.ceil(n / 4));
  let s = 2;
  while (s * s < want && s < MAX_SIDE) s++;
  return s;
}

function toPosix(p) {
  return p.split(path.sep).join("/").split("\\").join("/");
}

function normRel(rel) {
  return toPosix(String(rel)).replace(/^\.\//, "").replace(/\/+$/, "");
}

function dirOf(rel) {
  const i = rel.lastIndexOf("/");
  return i < 0 ? "" : rel.slice(0, i);
}

/** True when `p` is `dir` itself or inside it ("" is the root and contains everything). */
function under(p, dir) {
  return dir === "" || p === dir || p.startsWith(dir + "/");
}

/** Repo-relative posix path for a file a tool touched, or null when it is outside the repo. */
function relativeToRepo(root, filePath) {
  if (!filePath || !root) return null;
  const abs = path.isAbsolute(filePath) ? filePath : path.join(root, filePath);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return toPosix(rel);
}

function countLines(abs) {
  try {
    const text = fs.readFileSync(abs, "utf8");
    let n = 1;
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
    return n;
  } catch {
    return 0;
  }
}

function slug(dir) {
  return dir.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "d";
}

function readableName(dir, repoName) {
  if (dir === "") return repoName;
  const segs = dir.split("/");
  const cap = (s) => (ACRONYMS.has(s.toLowerCase()) ? s.toUpperCase() : s.charAt(0).toUpperCase() + s.slice(1));
  if (segs.length === 1) return cap(segs[0]);
  if (dir.length <= 20) return dir;
  const lastTwo = segs.slice(-2).join("/");
  return lastTwo.length <= 20 ? lastTwo : cap(segs[segs.length - 1]);
}

const registry = new Map();

class Inventory {
  /**
   * @param {string} root repository root (absolute or relative to cwd)
   * @param {{cacheDir?: string, scan?: boolean}} [opts]
   */
  constructor(root, opts = {}) {
    this.root = path.resolve(root);
    this.repoName = path.basename(this.root);
    this.cacheDir = opts.cacheDir || process.env.TG_CITY_CACHE_DIR || DEFAULT_CACHE_DIR;
    const key = crypto.createHash("sha1").update(this.root).digest("hex").slice(0, 12);
    this.cacheFile = path.join(this.cacheDir, `city-${key}.json`);
    this.dists = new Map(); // id -> {id, name, path, lot, side, files: Map<path, FileEntry>}
    this.index = new Map(); // repo-relative path -> district id
    this.meta = new Map(); // path -> {mtimeMs, size}
    this.agentEdits = new Map(); // path -> last time an agent announced an edit
    this.excludes = [];
    this.isGit = false;
    this.scanned = false;
    if (opts.scan !== false) this.scan();
  }

  /** One shared instance per root, so the watcher and the adapters agree on the map. */
  static for(root, opts = {}) {
    const abs = path.resolve(root);
    const key = (process.platform === "win32" ? abs.toLowerCase() : abs) + "|" + (opts.cacheDir || process.env.TG_CITY_CACHE_DIR || "");
    let inv = registry.get(key);
    if (!inv) {
      inv = new Inventory(abs, { ...opts, scan: false });
      registry.set(key, inv);
    }
    return inv;
  }

  // ---- eligibility ---------------------------------------------------------
  _readConfig() {
    this.excludes = [];
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(this.root, ".thinking-glasses.json"), "utf8"));
      // `buildings` (v1 pinning) is still accepted in the file but no longer used.
      if (Array.isArray(cfg.exclude)) this.excludes = cfg.exclude.map((p) => normRel(p)).filter(Boolean);
    } catch {
      /* no config */
    }
  }

  /** Path-only rules (no disk access). */
  pathEligible(rel) {
    if (!rel) return false;
    rel = normRel(rel);
    const segs = rel.split("/");
    for (const s of segs) {
      if (!s || s === "." || s === ".." || s.startsWith(".") || SKIP_SEGMENTS.has(s)) return false;
    }
    const base = segs[segs.length - 1];
    const lower = base.toLowerCase();
    // Lock files: the named ones, `*.lock`, and the generic `*-lock.json|yaml` / `*.lock.json` family.
    if (LOCK_FILES.has(lower) || lower.endsWith(".lock") || /[-_.]lock\.(json|ya?ml)$/.test(lower)) return false;
    if (lower.endsWith(".meta") || lower.endsWith(".min.js") || lower.endsWith(".map")) return false;
    const dot = lower.lastIndexOf(".");
    if (dot <= 0 || !SOURCE_EXT.has(lower.slice(dot + 1))) return false;
    for (const ex of this.excludes) if (under(rel, ex)) return false;
    return true;
  }

  _abs(rel) {
    return path.join(this.root, ...rel.split("/"));
  }

  exists(rel) {
    try {
      return fs.statSync(this._abs(normRel(rel))).isFile();
    } catch {
      return false;
    }
  }

  /** Disk facts for an eligible path, or null when missing / too large. */
  _stat(rel) {
    let st;
    try {
      st = fs.statSync(this._abs(rel));
    } catch {
      return null;
    }
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    return { mtimeMs: st.mtimeMs, size: st.size, lines: countLines(this._abs(rel)) };
  }

  _gitIgnored(rel) {
    if (!this.isGit) return false;
    const r = spawnSync("git", ["-C", this.root, "check-ignore", "-q", "--", rel], { stdio: "ignore", windowsHide: true });
    return r.status === 0;
  }

  _listFiles() {
    this.isGit = false;
    try {
      const inside = execFileSync("git", ["-C", this.root, "rev-parse", "--is-inside-work-tree"], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).toString().trim();
      if (inside === "true") {
        const out = execFileSync("git", ["-C", this.root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
          stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024, windowsHide: true,
        });
        this.isGit = true;
        return [...new Set(out.toString("utf8").split("\0").filter(Boolean).map(normRel))];
      }
    } catch {
      /* not git, or git missing: walk the tree */
    }
    const out = [];
    const walk = (dirRel) => {
      let entries;
      try {
        entries = fs.readdirSync(dirRel ? this._abs(dirRel) : this.root, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith(".") || SKIP_SEGMENTS.has(e.name)) continue;
        const rel = dirRel ? dirRel + "/" + e.name : e.name;
        if (e.isDirectory()) walk(rel);
        else if (e.isFile()) out.push(rel);
      }
    };
    walk("");
    return out;
  }

  // ---- scan ----------------------------------------------------------------
  _loadCache() {
    try {
      const c = JSON.parse(fs.readFileSync(this.cacheFile, "utf8"));
      return c && c.districts && typeof c.districts === "object" ? c : null;
    } catch {
      return null;
    }
  }

  _cacheShape() {
    const districts = {};
    for (const d of this.dists.values()) {
      const plots = {};
      for (const f of d.files.values()) plots[f.path] = f.plot;
      districts[d.id] = { path: d.path, name: d.name, lot: d.lot, side: d.side, plots };
    }
    return { version: 1, root: this.root, districts };
  }

  _save() {
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(this.cacheFile, JSON.stringify(this._cacheShape(), null, 1));
    } catch {
      /* the map still works in memory */
    }
  }

  /** (Re)build the map from disk. Prior lots/plots (memory, else the cache file) are kept. */
  scan() {
    this._readConfig();
    const prior = this.scanned ? this._cacheShape() : this._loadCache();
    const entries = new Map(); // path -> {path, name, lines, mtimeMs, size}
    for (const rel of this._listFiles()) {
      if (!this.pathEligible(rel)) continue;
      const st = this._stat(rel);
      if (!st) continue;
      entries.set(rel, { path: rel, name: rel.split("/").pop(), ...st });
    }
    this.dists.clear();
    this.index.clear();
    this.meta.clear();
    if (prior && Object.keys(prior.districts).length) this._layoutWithCache(entries, prior.districts);
    else this._layoutFresh(entries);
    this.scanned = true;
    this._save();
    return this;
  }

  _newDistrict(dir, lot, side) {
    const taken = new Set([...this.dists.keys()]);
    let id = dir === "" ? "root" : slug(dir);
    if (dir !== "" && (RESERVED_IDS.has(id) || taken.has(id))) {
      let n = 2;
      while (taken.has(`${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }
    const d = { id, name: readableName(dir, this.repoName), path: dir, lot, side, files: new Map() };
    this.dists.set(id, d);
    return d;
  }

  _districtByPath(dir) {
    for (const d of this.dists.values()) if (d.path === dir) return d;
    return null;
  }

  /** District with the longest path that contains `rel`'s folder. */
  _longestPrefix(rel) {
    const dir = dirOf(rel);
    let best = null;
    for (const d of this.dists.values()) {
      if (under(dir, d.path) && (!best || d.path.length > best.path.length)) best = d;
    }
    return best;
  }

  _freeLot() {
    const used = new Set([...this.dists.values()].map((d) => d.lot));
    for (let i = 0; i < MAX_DISTRICTS; i++) if (!used.has(i)) return i;
    return -1;
  }

  _put(d, e, plot) {
    const f = { path: e.path, name: e.name, plot, tier: tierFor(e.lines), lines: e.lines };
    d.files.set(e.path, f);
    this.index.set(e.path, d.id);
    this.meta.set(e.path, { mtimeMs: e.mtimeMs, size: e.size });
    return f;
  }

  _lowestFreePlot(d) {
    const used = new Set([...d.files.values()].map((f) => f.plot));
    let p = 0;
    while (used.has(p)) p++;
    return p;
  }

  /** Fill free plots with new entries (sorted by path); grows `side` only when plots run out. */
  _placeNew(d, list) {
    const room = MAX_FILES_PER_DISTRICT - d.files.size;
    if (list.length > room) {
      // Over capacity: keep the largest by line count.
      list = [...list].sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path)).slice(0, Math.max(0, room));
    }
    list = [...list].sort((a, b) => a.path.localeCompare(b.path));
    for (const e of list) {
      const p = this._lowestFreePlot(d);
      if (p >= MAX_FILES_PER_DISTRICT) break;
      while (p >= d.side * d.side && d.side < MAX_SIDE) d.side++;
      this._put(d, e, p);
    }
  }

  _layoutFresh(entries) {
    const groups = new Map(); // dir -> count
    for (const e of entries.values()) {
      const dir = dirOf(e.path);
      groups.set(dir, (groups.get(dir) || 0) + 1);
    }
    while (groups.size > MAX_DISTRICTS) {
      let victim = null;
      for (const [dir, n] of groups) {
        if (dir === "") continue;
        if (!victim || n < victim[1] || (n === victim[1] && (dir.split("/").length > victim[0].split("/").length || (dir.split("/").length === victim[0].split("/").length && dir > victim[0])))) {
          victim = [dir, n];
        }
      }
      let target = "";
      for (let a = dirOf(victim[0]); a !== ""; a = dirOf(a)) {
        if (groups.has(a)) { target = a; break; }
      }
      groups.set(target, (groups.get(target) || 0) + victim[1]);
      groups.delete(victim[0]);
    }
    const order = [...groups.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    // Ids are handed out in path order so they do not depend on file counts.
    const byPath = [...order].sort((a, b) => a[0].localeCompare(b[0]));
    const lots = new Map(order.map(([dir], i) => [dir, i]));
    for (const [dir, n] of byPath) this._newDistrict(dir, lots.get(dir), sideFor(Math.min(n, MAX_FILES_PER_DISTRICT)));
    const members = new Map([...this.dists.keys()].map((id) => [id, []]));
    for (const e of entries.values()) members.get(this._longestPrefix(e.path).id).push(e);
    for (const d of this.dists.values()) this._placeNew(d, members.get(d.id));
  }

  _layoutWithCache(entries, cached) {
    // 1. Known districts keep their id, lot and side.
    const usedLots = new Set();
    for (const [id, c] of Object.entries(cached)) {
      if (typeof c.path !== "string") continue;
      const lot = Number.isInteger(c.lot) && c.lot >= 0 && c.lot < MAX_DISTRICTS && !usedLots.has(c.lot) ? c.lot : -1;
      if (lot < 0) continue;
      usedLots.add(lot);
      const side = Math.min(MAX_SIDE, Math.max(2, Number.isInteger(c.side) ? c.side : 2));
      this.dists.set(id, { id, name: c.name || readableName(c.path, this.repoName), path: c.path, lot, side, files: new Map(), plots: c.plots || {} });
    }
    // 2. Files that had a plot keep it.
    const fresh = [];
    for (const e of entries.values()) {
      let placed = false;
      for (const d of this.dists.values()) {
        const p = d.plots[e.path];
        if (p === undefined) continue;
        const free = ![...d.files.values()].some((f) => f.plot === p);
        if (Number.isInteger(p) && p >= 0 && p < MAX_FILES_PER_DISTRICT && free) {
          while (p >= d.side * d.side && d.side < MAX_SIDE) d.side++;
          this._put(d, e, p);
          placed = true;
        }
        break;
      }
      if (!placed) fresh.push(e);
    }
    for (const d of this.dists.values()) delete d.plots;
    // 3. Districts left with nothing (no kept file, no new file inside) free their lot.
    for (const d of [...this.dists.values()]) {
      if (d.files.size === 0 && !fresh.some((e) => this._longestPrefix(e.path) === d)) this.dists.delete(d.id);
    }
    // 4. New folders become new districts while lots remain, unless that would
    //    take a kept file away from an ancestor district.
    const newDirs = new Map();
    for (const e of fresh) {
      const dir = dirOf(e.path);
      const owner = this._longestPrefix(e.path);
      if (!owner || owner.path !== dir) newDirs.set(dir, (newDirs.get(dir) || 0) + 1);
    }
    const order = [...newDirs.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    for (const [dir, n] of order) this._maybeCreateDistrict(dir, n);
    // 5. New files go to the district that owns their folder.
    const members = new Map();
    for (const e of fresh) {
      const d = this._longestPrefix(e.path);
      if (!d) continue; // no district can take it (all lots taken, no ancestor)
      if (!members.has(d.id)) members.set(d.id, []);
      members.get(d.id).push(e);
    }
    for (const [id, list] of members) this._placeNew(this.dists.get(id), list);
  }

  /** Create a district for `dir` if a lot is free and no tracked file would change district. */
  _maybeCreateDistrict(dir, expected = 1) {
    if (this._districtByPath(dir)) return null;
    const lot = this._freeLot();
    if (lot < 0) return null;
    for (const [p, id] of this.index) {
      if (!under(p, dir)) continue;
      const owner = this.dists.get(id);
      if (owner.path.length < dir.length) return null; // an ancestor owns files in here
    }
    return this._newDistrict(dir, lot, sideFor(expected));
  }

  // ---- queries -------------------------------------------------------------
  _districtJson(d, withFiles = true) {
    const files = withFiles ? [...d.files.values()].sort((a, b) => a.plot - b.plot).map((f) => ({ ...f })) : [];
    return { id: d.id, name: d.name, path: d.path, lot: d.lot, side: d.side, files };
  }

  /** Protocol shape, ordered by lot. */
  districts() {
    return [...this.dists.values()].sort((a, b) => a.lot - b.lot).map((d) => this._districtJson(d));
  }

  has(rel) {
    return this.index.has(normRel(rel));
  }

  /** District id for a path, or "square" when it is not eligible / outside the repo. */
  districtFor(rel) {
    if (!rel) return "square";
    rel = normRel(rel);
    if (this.index.has(rel)) return this.index.get(rel);
    if (!this.pathEligible(rel)) return "square";
    const d = this._longestPrefix(rel);
    return d ? d.id : "square";
  }

  /** {district, file} for a tracked path, without touching the disk. */
  lookup(rel) {
    rel = normRel(rel);
    const id = this.index.get(rel);
    if (!id) return null;
    const f = this.dists.get(id).files.get(rel);
    return { added: null, newDistrict: null, district: id, side: this.dists.get(id).side, file: { ...f }, changed: false, prev: { tier: f.tier, lines: f.lines } };
  }

  trackedUnder(dir) {
    dir = normRel(dir);
    return [...this.index.keys()].filter((p) => under(p, dir));
  }

  // ---- mutations -----------------------------------------------------------
  /**
   * Re-stat one file. Returns null when the path is not an eligible file.
   * Otherwise {added, newDistrict, district, side, file, changed, prev}:
   *  - added: the FileEntry when the path was not tracked before (else null)
   *  - newDistrict: district JSON (files: []) when a district was created for it
   *  - file: the current FileEntry, or null when its district has no free plot
   *  - changed: mtime, size or line count differ from what was known
   *  - prev: {tier, lines} before this touch (null when added)
   */
  touch(rel) {
    if (!rel) return null;
    rel = normRel(rel);
    if (!this.pathEligible(rel)) return null;
    const st = this._stat(rel);
    if (!st) return null;
    const known = this.index.get(rel);
    if (known) {
      const d = this.dists.get(known);
      const f = d.files.get(rel);
      const m = this.meta.get(rel) || {};
      const prev = { tier: f.tier, lines: f.lines };
      const changed = m.mtimeMs !== st.mtimeMs || m.size !== st.size || f.lines !== st.lines;
      f.lines = st.lines;
      f.tier = tierFor(st.lines);
      this.meta.set(rel, { mtimeMs: st.mtimeMs, size: st.size });
      return { added: null, newDistrict: null, district: d.id, side: d.side, file: { ...f }, changed, prev };
    }
    if (this._gitIgnored(rel)) return null;
    let d = this._longestPrefix(rel);
    let newDistrict = null;
    if (!d || d.path !== dirOf(rel)) {
      const created = this._maybeCreateDistrict(dirOf(rel));
      if (created) {
        d = created;
        newDistrict = this._districtJson(created, false);
      }
    }
    if (!d) return null; // all lots taken and no ancestor district
    const plot = this._lowestFreePlot(d);
    if (plot >= MAX_FILES_PER_DISTRICT) {
      return { added: null, newDistrict, district: d.id, side: d.side, file: null, changed: false, prev: null };
    }
    while (plot >= d.side * d.side && d.side < MAX_SIDE) d.side++;
    const f = this._put(d, { path: rel, name: rel.split("/").pop(), ...st }, plot);
    if (newDistrict) newDistrict.side = d.side;
    this._save();
    return { added: { ...f }, newDistrict, district: d.id, side: d.side, file: { ...f }, changed: true, prev: null };
  }

  /** Forget a file (deleted on disk). Frees its plot. Returns {district, path} or null. */
  remove(rel) {
    rel = normRel(rel);
    const id = this.index.get(rel);
    if (!id) return null;
    this.dists.get(id).files.delete(rel);
    this.index.delete(rel);
    this.meta.delete(rel);
    this._save();
    return { district: id, path: rel };
  }

  /** Adapters call this when an agent announces an edit, so the watcher does not double-report it. */
  noteAgentEdit(rel, now = Date.now()) {
    if (rel) this.agentEdits.set(normRel(rel), now);
  }

  agentEditedWithin(rel, ms, now = Date.now()) {
    const t = this.agentEdits.get(normRel(rel));
    return t !== undefined && now - t < ms;
  }

  summary() {
    const ds = this.districts();
    return {
      root: this.root,
      repo: this.repoName,
      git: this.isGit,
      cache: this.cacheFile,
      totalFiles: ds.reduce((n, d) => n + d.files.length, 0),
      districts: ds.map((d) => ({ id: d.id, name: d.name, path: d.path, lot: d.lot, side: d.side, files: d.files.length })),
    };
  }
}

module.exports = { Inventory, tierFor, sideFor, relativeToRepo, toPosix, MAX_DISTRICTS, MAX_SIDE };
