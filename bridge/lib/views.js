// Everything the Lens shows beside the city itself: the web preview board, the
// git railway and the architecture links. They are read from the session's
// repository, re-read when the repository changes, and re-sent to a Lens that
// reconnects. None of it is agent state, so it lives outside City.
const path = require("path");
const { WebPreview, readPreviewConfig, normalizeConfig } = require("./preview");
const { readGitGraph } = require("./gitgraph");
const { readArchitecture } = require("./architecture");

const PREVIEW_AFTER_EDIT_MS = 1200; // let a dev server rebuild before the screenshot
const VIEWS_AFTER_CHANGE_MS = 1500;
const MAX_COMMITS = 24;

class RepoViews {
  /** `districts`: () => the city's current districts (for mapping files to buildings). */
  constructor({ emit, log, dir, districts }) {
    this.emit = emit;
    this.log = log;
    this.districts = districts;
    this.preview = new WebPreview({ log, dir });
    this.root = null;
    this.graph = null;
    this.architecture = null;
    this.previewTimer = null;
    this.viewsTimer = null;
    this.stale = false; // an edit was announced but not yet seen on disk
  }

  /** A session was bound to a repository (or to none). */
  attach(root, { previewUrl } = {}) {
    clearTimeout(this.previewTimer);
    clearTimeout(this.viewsTimer);
    this.root = root || null;
    this.graph = null;
    this.architecture = null;
    let config = this.root ? readPreviewConfig(this.root) : null;
    if (!config && previewUrl) config = normalizeConfig({ url: previewUrl });
    this.preview.configure(config);
    this.emit(this._previewEvent());
    if (!this.root) return;
    this.refreshViews();
    if (this.preview.isConfigured()) this.refreshPreview("session start");
  }

  /** Events that rebuild the boards and graphs in a Lens that just (re)connected. */
  snapshot() {
    const out = [this._previewEvent()];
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
    this._scheduleViews();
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
      const architecture = { type: "architecture", edges: a.edges };
      if (JSON.stringify(architecture) !== JSON.stringify(this.architecture)) {
        this.architecture = architecture;
        this.emit(architecture);
      }
    } catch (err) {
      this.log("repo views failed", String(err && err.message ? err.message : err));
    }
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
    };
  }

  /** Absolute path of a preview image for GET /preview/<version>.png, or null. */
  imagePath(version) {
    return this.preview.filePath(version);
  }

  async close() {
    clearTimeout(this.previewTimer);
    clearTimeout(this.viewsTimer);
    await this.preview.close();
  }
}

module.exports = { RepoViews };
