// Everything the Lens shows beside the city itself: the web preview board, the
// git railway and the architecture links. They are read from the session's
// repository, re-read when the repository changes, and re-sent to a Lens that
// reconnects. None of it is agent state, so it lives outside City.
const fs = require("fs");
const path = require("path");
const { WebPreview, readPreviewConfig, normalizeConfig } = require("./preview");
const { readGitGraph } = require("./gitgraph");
const { readArchitecture } = require("./architecture");
const { buildArchitectureModel, submitArchitectureClaims, loadClaims } = require("./archmodel");
const { ModelArtifact, normalizeModelConfig, inside } = require("./artifact");

const PREVIEW_AFTER_EDIT_MS = 1200; // let a dev server rebuild before the screenshot
const VIEWS_AFTER_CHANGE_MS = 1500;
const MODEL_AFTER_EDIT_MS = 400; // an exporter may still be writing
const MODEL_POLL_MS = 1000; // fs.watchFile interval: also sees a file that does not exist yet
const MAX_COMMITS = 24;

class RepoViews {
  /** `districts`: () => the city's current districts (for mapping files to buildings). */
  constructor({ emit, log, dir, modelDir, districts }) {
    this.emit = emit;
    this.log = log;
    this.districts = districts;
    this.model = new ModelArtifact({ log, dir: modelDir || path.join(dir, "..", "model") });
    this.modelTimer = null;
    this.watchedModel = null;
    this.preview = new WebPreview({ log, dir });
    this.root = null;
    this.graph = null;
    this.architecture = null;
    this.previewTimer = null;
    this.viewsTimer = null;
    this.stale = false; // an edit was announced but not yet seen on disk
    this.previewUrl = null; // --preview-url, used when the project's config names no page
    // What the agent declared through the MCP tools, over the config file, until cleared
    // or until another session is attached.
    this.declaredWeb = null;
    this.declaredModel = null;
  }

  /** A session was bound to a repository (or to none). */
  attach(root, { previewUrl } = {}) {
    clearTimeout(this.previewTimer);
    clearTimeout(this.viewsTimer);
    this.root = root || null;
    this.graph = null;
    this.architecture = null;
    this.previewUrl = previewUrl || null;
    this.declaredWeb = null;
    this.declaredModel = null;
    this.preview.configure(this._configuredWeb());
    this.emit(this._previewEvent());
    this.model.configure(this.root);
    this._watchModel();
    this.emit(this._modelEvent());
    if (!this.root) return;
    this.refreshViews();
    if (this.preview.isConfigured()) this.refreshPreview("session start");
  }

  /** The page the project's config (or --preview-url) names, or null. */
  _configuredWeb() {
    const config = this.root ? readPreviewConfig(this.root) : null;
    return config || (this.previewUrl ? normalizeConfig({ url: this.previewUrl }) : null);
  }

  // ---- outputs the agent declares (MCP tools) -----------------------------------

  /** Show this page on the board. -> {refused} (nothing changed) or the capture's state. */
  async declareWeb(raw) {
    const config = normalizeConfig(raw);
    if (!config) return { refused: "Only http(s) pages on this computer can be shown: localhost, 127.0.0.1 or [::1], with no user name or password in the address." };
    this.declaredWeb = config;
    this.preview.configure(config);
    return this.refreshPreview("agent");
  }

  /** Show this file on the pedestal. -> {refused} (nothing changed) or the model's state. */
  declareModel(given) {
    if (!this.root) return { refused: "No project is attached to the bridge yet, so there is nothing to resolve the path against." };
    let rel = typeof given === "string" ? given.trim() : "";
    if (!rel) return { refused: "Give the path of a .glb or .gltf file in the project." };
    // An absolute path is fine as long as it is inside the project.
    if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) {
      const abs = path.resolve(rel);
      if (!inside(path.resolve(this.root), abs)) return { refused: `The model must be inside the project (${this.root}).` };
      rel = path.relative(this.root, abs);
    }
    const spec = { path: rel.split(path.sep).join("/") };
    const config = normalizeModelConfig(this.root, spec);
    if (config && config.error) return { refused: config.error };
    this.declaredModel = spec;
    this.model.configure(this.root, spec);
    this._watchModel();
    this.emit(this._modelEvent());
    return this.model.state();
  }

  /** Forget what the agent declared; the config file's choice (if any) applies again. */
  async clearDeclared(kind) {
    if (kind === "web") {
      const had = !!this.declaredWeb;
      this.declaredWeb = null;
      this.preview.configure(this._configuredWeb());
      if (this.preview.isConfigured()) await this.refreshPreview("agent cleared");
      else this.emit(this._previewEvent());
      return { had, state: this.preview.state() };
    }
    const had = !!this.declaredModel;
    this.declaredModel = null;
    this.model.configure(this.root);
    this._watchModel();
    this.emit(this._modelEvent());
    return { had, state: this.model.state() };
  }

  /** Events that rebuild the boards and graphs in a Lens that just (re)connected. */
  snapshot() {
    const out = [this._previewEvent(), this._modelEvent()];
    if (this.graph) out.push(this.graph);
    if (this.architecture) out.push(this.architecture);
    return out;
  }

  /** Watch the outgoing city events for the moments that make a view stale. */
  observe(event) {
    if (!this.root || !event) return;
    // An agent's "edit" activity is sent when the edit starts; the file may not be written yet.
    // It only marks the page as stale: the screenshot waits for edited() or for the turn to end.
    if (event.type === "agent_activity" && event.action === "edit") this.stale = true;
    if (event.type === "file_touch" || event.type === "file_added" || event.type === "file_removed") this.edited();
    if (event.type === "agent_activity" && event.action === "idle" && this.stale) this.edited();
    if (event.type === "repo_op" && event.ok) this._scheduleViews();
  }

  /** A change is on disk now: re-read what shows the project's state, shortly. */
  edited() {
    if (!this.root) return;
    this.stale = false;
    if (this.preview.isConfigured()) {
      clearTimeout(this.previewTimer);
      this.previewTimer = setTimeout(() => this.refreshPreview("edit"), PREVIEW_AFTER_EDIT_MS);
    }
    if (this.model.isConfigured()) {
      clearTimeout(this.modelTimer);
      this.modelTimer = setTimeout(() => this.refreshModel("edit"), MODEL_AFTER_EDIT_MS);
    }
    this._scheduleViews();
  }

  /** Look at the model file again; tell the Lens only when what it shows changed. */
  refreshModel(reason) {
    try {
      if (this.model.check()) {
        const s = this.model.state();
        this.log("model", reason || "", s.state, "v" + s.version, s.error || "");
        this.emit(this._modelEvent());
      }
    } catch (err) {
      this.log("model check failed", String(err && err.message ? err.message : err));
    }
  }

  /** Stat-poll the configured file (works before it exists, and for writes no agent announced). */
  _watchModel() {
    const next = this.model.watchedPath();
    if (next === this.watchedModel) return;
    if (this.watchedModel) fs.unwatchFile(this.watchedModel, this._onModelFile);
    this.watchedModel = next;
    if (!next) return;
    this._onModelFile = this._onModelFile || (() => {
      clearTimeout(this.modelTimer);
      this.modelTimer = setTimeout(() => this.refreshModel("disk"), MODEL_AFTER_EDIT_MS);
    });
    fs.watchFile(next, { interval: MODEL_POLL_MS, persistent: false }, this._onModelFile);
  }

  _modelEvent() {
    const s = this.model.state();
    return {
      type: "model_update", configured: s.configured, state: s.state, repo: s.repo,
      path: s.path, file: s.file, size: s.size, maxBytes: s.maxBytes,
      // Like the preview: version/url always name the last good file; a new address per version.
      version: s.version, url: s.version > 0 ? `/model/${s.version}.${s.ext}?t=${s.changedAt}` : "",
      format: s.ext, servedFile: s.servedFile, changedAt: s.changedAt, error: s.error || "",
      // Optional: who named this output. Older Lenses ignore it.
      declaredBy: this.declaredModel ? "agent" : s.configured ? "config" : "",
    };
  }

  /** {file, ext} for GET /model/<version>.<ext>, or null. */
  modelPath(version, ext) {
    return this.model.filePath(version, ext);
  }

  _scheduleViews() {
    clearTimeout(this.viewsTimer);
    this.viewsTimer = setTimeout(() => this.refreshViews(), VIEWS_AFTER_CHANGE_MS);
  }

  /** Re-read the commit graph and the links between districts; send only what changed. */
  refreshViews() {
    if (!this.root) return;
    const districts = this.districts();
    try {
      const g = readGitGraph(this.root, { max: MAX_COMMITS, districts });
      const graph = { type: "git_graph", state: g.state, head: g.head, truncated: g.truncated, lanes: g.lanes, commits: g.commits };
      if (JSON.stringify(graph) !== JSON.stringify(this.graph)) {
        this.graph = graph;
        this.emit(graph);
      }
      const a = readArchitecture(this.root, districts);
      // `edges` stays for older Lenses; the model (components, connections, limits) rides along.
      let model = {};
      try {
        model = buildArchitectureModel(this.root, districts, { claims: loadClaims(this.root) });
      } catch (err) {
        this.log("architecture model failed", String(err && err.message ? err.message : err));
      }
      const architecture = { type: "architecture", edges: a.edges, ...model };
      if (JSON.stringify(architecture) !== JSON.stringify(this.architecture)) {
        this.architecture = architecture;
        this.emit(architecture);
      }
    } catch (err) {
      this.log("repo views failed", String(err && err.message ? err.message : err));
    }
  }

  /**
   * The coding agent names parts and labels links of the architecture, with evidence
   * (file, line, excerpt) that is checked now and on every later scan. For an MCP tool.
   * -> {refused} or {accepted, rejected, architecture} (the event as now sent).
   */
  describeArchitecture(submission) {
    if (!this.root) return { refused: "No project is attached to the bridge yet." };
    if (!this.architecture) this.refreshViews();
    const result = submitArchitectureClaims(this.root, submission, this.architecture);
    if (result.accepted.length) this.refreshViews();
    return { ...result, architecture: this.architecture };
  }

  /** Take a new screenshot. The Lens hears "capturing" first, then the result. */
  async refreshPreview(reason) {
    if (!this.preview.isConfigured()) {
      this.emit(this._previewEvent());
      return this.preview.state();
    }
    this.emit({ ...this._previewEvent(), status: "capturing" });
    const state = await this.preview.capture(reason);
    this.log("preview", reason, state.status, "v" + state.version, state.background || "", state.error || "");
    this.emit(this._previewEvent());
    return state;
  }

  _previewEvent() {
    const s = this.preview.state();
    return {
      type: "preview_update", configured: !!s.configured, status: s.status, version: s.version,
      // The query makes each capture a new address: version numbers restart with the bridge, and a client may cache by URL.
      image: s.version > 0 ? `/preview/${s.version}.png?t=${s.capturedAt}` : "", pageUrl: s.pageUrl || "",
      width: s.width, height: s.height, capturedAt: s.capturedAt, error: s.error || "",
      selector: s.selector || "", background: s.background || "",
      declaredBy: this.declaredWeb ? "agent" : s.configured ? "config" : "",
    };
  }

  /** Absolute path of a preview image for GET /preview/<version>.png, or null. */
  imagePath(version) {
    return this.preview.filePath(version);
  }

  async close() {
    clearTimeout(this.previewTimer);
    clearTimeout(this.viewsTimer);
    clearTimeout(this.modelTimer);
    if (this.watchedModel) fs.unwatchFile(this.watchedModel, this._onModelFile);
    this.watchedModel = null;
    await this.preview.close();
  }
}

module.exports = { RepoViews };
