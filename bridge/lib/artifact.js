// AR output: the 3D model a project produces (an exported .glb or a
// self-contained .gltf), shown on the pedestal beside the city.
//
// The project names the file in `.thinking-glasses.json`:
//   { "model": "out/thing.glb" }   or   { "model": { "path": "out/thing.glb", "maxMB": 25 } }
//
// Every good version of the file is copied into the bridge's own folder and
// served from there by number (`/model/<version>.glb`): what the Lens loads is
// exactly what was checked, a half-written file is never served, and the HTTP
// side never touches a path that came from outside.
const fs = require("fs");
const path = require("path");

const CONFIG_FILE = ".thinking-glasses.json";
const KEEP_FILES = 3;
const DEFAULT_MAX_MB = 25;
const MAX_MAX_MB = 100;
const FILE_RE = /^model-(\d+)\.(glb|gltf)$/;
const GLB_MAGIC = 0x46546c67; // "glTF" little-endian

/** Reads `<root>/.thinking-glasses.json` -> {rel, abs, ext, maxBytes} or null (none named) or {error}. */
function readModelConfig(root) {
  if (!root) return null;
  let json;
  try {
    json = JSON.parse(fs.readFileSync(path.join(root, CONFIG_FILE), "utf8"));
  } catch {
    return null;
  }
  return normalizeModelConfig(root, json && json.model);
}

function normalizeModelConfig(root, raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const spec = typeof raw === "string" ? { path: raw } : raw;
  if (!spec || typeof spec !== "object" || typeof spec.path !== "string" || !spec.path.trim()) {
    return { error: "\"model\" in .thinking-glasses.json should be a path like \"out/thing.glb\"" };
  }
  const given = spec.path.trim();
  const ext = path.extname(given).toLowerCase();
  if (ext !== ".glb" && ext !== ".gltf") return { error: `Only .glb and .gltf files can be shown (got ${path.basename(given)})` };
  if (path.isAbsolute(given) || /^[a-zA-Z]:/.test(given)) return { error: "The model path must be relative to the project" };
  const abs = path.resolve(root, given);
  if (!inside(path.resolve(root), abs)) return { error: "The model path must stay inside the project" };
  const mb = Number(spec.maxMB);
  const maxMB = Number.isFinite(mb) && mb > 0 ? Math.min(MAX_MAX_MB, mb) : DEFAULT_MAX_MB;
  return { rel: path.relative(root, abs).split(path.sep).join("/"), abs, ext: ext.slice(1), maxBytes: Math.round(maxMB * 1024 * 1024) };
}

function inside(root, p) {
  const rel = path.relative(root, p);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Problems with the bytes of a model file, or "" when it can be served. */
function checkModelBytes(buf, ext) {
  if (ext === "glb") {
    if (buf.length < 12 || buf.readUInt32LE(0) !== GLB_MAGIC) return "Not a GLB file (no glTF header)";
    const declared = buf.readUInt32LE(8);
    if (declared !== buf.length) return `Incomplete GLB (header says ${declared} bytes, file has ${buf.length})`;
    return "";
  }
  let json;
  try {
    json = JSON.parse(buf.toString("utf8"));
  } catch {
    return "Not a glTF file (invalid JSON)";
  }
  if (!json || typeof json !== "object" || !json.asset) return "Not a glTF file (no \"asset\")";
  // External buffers or images would need their own addresses: only self-contained files are shown.
  const external = []
    .concat(Array.isArray(json.buffers) ? json.buffers : [], Array.isArray(json.images) ? json.images : [])
    .map((b) => (b && typeof b.uri === "string" ? b.uri : ""))
    .filter((u) => u && !u.startsWith("data:"));
  if (external.length) return `Only self-contained .gltf files are supported (external file: ${external[0]}). Export a .glb instead.`;
  return "";
}

class ModelArtifact {
  constructor({ log, dir } = {}) {
    if (!dir) throw new Error("ModelArtifact needs a dir");
    this.log = log || (() => {});
    this.dir = path.resolve(dir);
    fs.mkdirSync(this.dir, { recursive: true });
    // Versions restart at 1 each run: files from an earlier run would be stale under reused names.
    for (const name of fs.readdirSync(this.dir)) {
      if (FILE_RE.test(name)) fs.rmSync(path.join(this.dir, name), { force: true });
    }
    this._files = new Map(); // version -> { file, ext }
    this._config = null;
    this._seen = ""; // mtime/size of the file last checked
    this._state = blankState();
  }

  /**
   * The project root (or null) and its config; forgets nothing already served.
   * `spec` (a path or {path, maxMB}, as in the config file) replaces the config file's
   * "model", e.g. when the agent names its output through the MCP tool.
   */
  configure(root, spec) {
    const c = !root ? null : spec !== undefined ? normalizeModelConfig(root, spec) : readModelConfig(root);
    this._root = root || null;
    this._config = c && !c.error ? c : null;
    this._seen = "";
    Object.assign(this._state, {
      configured: !!c,
      repo: root ? path.basename(root) : "",
      path: c && !c.error ? c.rel : "",
      file: c && !c.error ? path.basename(c.rel) : "",
      maxBytes: c && !c.error ? c.maxBytes : 0,
      state: !c ? "none" : c.error ? "error" : this._state.state,
      error: c && c.error ? c.error : "",
    });
    return this.check();
  }

  isConfigured() {
    return !!this._config;
  }

  /** Absolute path of the configured file, or null. */
  watchedPath() {
    return this._config ? this._config.abs : null;
  }

  state() {
    return { ...this._state };
  }

  /** Look at the file on disk now. Returns true when anything the Lens sees changed. */
  check() {
    const c = this._config;
    if (!c) return this._bump(this._state.state, this._state.error);
    let st;
    try {
      st = fs.statSync(c.abs);
    } catch {
      return this._bump("missing", `No file at ${c.rel} yet`);
    }
    if (!st.isFile()) return this._bump("error", `${c.rel} is not a file`);
    const sig = `${st.mtimeMs}:${st.size}`;
    if (sig === this._seen && this._state.state !== "missing") return false;
    this._seen = sig;
    if (st.size > c.maxBytes) {
      this._state.size = st.size;
      return this._bump("too_large", `${mb(st.size)} is over the ${mb(c.maxBytes)} limit`, true);
    }
    let buf;
    try {
      // The real path must still be inside the project (a link could point anywhere).
      if (!inside(fs.realpathSync(this._root), fs.realpathSync(c.abs))) return this._bump("error", "The model path leads outside the project");
      buf = fs.readFileSync(c.abs);
    } catch (err) {
      return this._bump("error", `Could not read ${c.rel}: ${String(err && err.code ? err.code : err)}`);
    }
    const problem = checkModelBytes(buf, c.ext);
    if (problem) {
      this._state.size = buf.length;
      return this._bump("error", problem, true);
    }
    const last = this._state.version > 0 ? this._files.get(this._state.version) : null;
    if (last && last.ext === c.ext && fs.existsSync(last.file) && fs.readFileSync(last.file).equals(buf)) {
      // Touched but identical: still the same version.
      return this._bump("ok", "");
    }
    const version = this._state.version + 1;
    const file = path.join(this.dir, `model-${version}.${c.ext}`);
    fs.writeFileSync(file, buf);
    this._files.set(version, { file, ext: c.ext });
    this._prune();
    Object.assign(this._state, { version, ext: c.ext, size: buf.length, changedAt: Math.round(st.mtimeMs) || Date.now(), servedFile: path.basename(c.rel) });
    this.log("model", `v${version}`, c.rel, `${buf.length} bytes`);
    return this._bump("ok", "", true);
  }

  _bump(state, error, force) {
    const changed = force || this._state.state !== state || this._state.error !== error;
    this._state.state = state;
    this._state.error = error;
    return changed;
  }

  /** {file, ext} for GET /model/<version>.<ext>, or null. Only versions this run issued. */
  filePath(version, ext) {
    const v = typeof version === "string" && /^\d+$/.test(version) ? Number(version) : version;
    if (!Number.isSafeInteger(v) || v <= 0) return null;
    const f = this._files.get(v);
    if (!f || (ext && f.ext !== ext)) return null;
    return f;
  }

  _prune() {
    while (this._files.size > KEEP_FILES) {
      const [oldest, f] = this._files.entries().next().value;
      this._files.delete(oldest);
      fs.rm(f.file, { force: true }, () => {});
    }
  }
}

function blankState() {
  return {
    configured: false, state: "none", repo: "", path: "", file: "", servedFile: "", ext: "",
    size: 0, maxBytes: 0, version: 0, changedAt: 0, error: "",
  };
}

function mb(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

module.exports = { ModelArtifact, readModelConfig, normalizeModelConfig, checkModelBytes, inside };
