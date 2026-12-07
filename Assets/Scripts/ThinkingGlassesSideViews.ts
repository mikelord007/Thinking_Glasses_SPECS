/**
 * ThinkingGlassesSideViews - everything that stands beside the city: the web output board, the "Show the agent" card, the git
 * railway and the architecture links.
 *
 * Owns: those views and which of them is open (the head-locked menu opens and closes them
 * through toggle()). The "Show the agent" flow itself
 * (picture, mark, words, review, send) lives in ThinkingGlassesShowAgent.
 *
 * Expects: side events from Main (handle), update() every frame, and the city
 * controller / state for positions and names. It sends messages through the
 * feed Main holds; with no live feed an instruction becomes an honest handoff.
 *
 * Must not: change city state, or decide anything about questions and answers.
 */

import { MeshPart, Palette, makeChild } from "./Meshes/MeshKit";
import { ArchitectureEvent, GitGraphEvent, InstructionStatusEvent, PreviewUpdateEvent, SessionFeed, SideEvent } from "./ThinkingGlassesProtocol";
import { ThinkingGlassesCityController } from "./ThinkingGlassesCityController";
import { ThinkingGlassesCityState } from "./ThinkingGlassesCityState";
import { ThinkingGlassesInfoCard } from "./ThinkingGlassesInfoCard";
import { ThinkingGlassesGitRailway } from "./ThinkingGlassesGitRailway";
import { ThinkingGlassesArchitectureView } from "./ThinkingGlassesArchitectureView"; // [arch-model]
import { sameColor } from "./ThinkingGlassesColorSampler";
import { ThinkingGlassesShowAgent } from "./ThinkingGlassesShowAgent";
import { ExitOutcome, SoundMode, ThinkingGlassesEffects } from "./ThinkingGlassesEffects";
import { CITY_W, cityFootprint } from "./ThinkingGlassesCityLayout";
import { CitySize, isCitySize, parentSpotLocal } from "./ThinkingGlassesStreetsLayout"; // [CitySize] CitySize, isCitySize
import { RepoOpEvent } from "./ThinkingGlassesProtocol";
import { ThinkingGlassesPedestal } from "./ThinkingGlassesPedestal";
import { THEMES, ThemeId, isThemeId } from "./ThinkingGlassesTheme";
import { FrontCardOwner, FrontPose, frontBottom, frontPose, placeCardInFront } from "./ThinkingGlassesFrontPlacement"; // [front-cards]

/** The views the menu opens and closes. */
export type SideViewId = "web" | "show" | "git" | "model" | "architecture" | "settings";

// [front-cards] The web board, the Show-the-agent card and Settings open in front of the wearer
// (ThinkingGlassesFrontPlacement), no longer on stands by the city.
const BOARD_W = 21;
const BOARD_IMAGE_H = 12.9;
const SETTINGS_W = 34;
/** [front-cards] Show-the-agent card: its width and tallest step (picture, rows, field, swatch, buttons). */
const SHOW_W = 21;
const SHOW_MAX_H = 34;

const SOUND_MODES: { id: SoundMode; label: string }[] = [
  { id: "all", label: "All sounds" },
  { id: "requests", label: "Requests only" },
  { id: "mute", label: "Muted" },
];
export interface Settings {
  sound: SoundMode;
  reducedEffects: boolean;
  theme: ThemeId;
  /** [CitySize] Compact (desk) or Enlarged (floor). */
  size: CitySize;
}
const KEY_SOUND = "tg.sound";
const KEY_REDUCED = "tg.reducedEffects";
const KEY_THEME = "tg.theme";
const KEY_SIZE = "tg.citySize"; // [CitySize]
const SIZE_LABELS: { [size: string]: string } = { compact: "Compact (desk)", enlarged: "Enlarged (floor)" }; // [CitySize]

export interface SideViewDeps {
  uiRoot: SceneObject;
  cityRoot: SceneObject;
  camera: SceneObject;
  material: Material;
  city: ThinkingGlassesCityController;
  state: ThinkingGlassesCityState;
  getFeed: () => SessionFeed | null;
  isLive: () => boolean;
  /** [front-cards] One card at a time: the web board, Show agent, Settings and Architecture register here. */
  cards?: FrontCardOwner;
}

export class ThinkingGlassesSideViews {
  /** A setting changed (also called once at start with the stored values). */
  onSettingsChanged: ((settings: Settings) => void) | null = null;
  /** [arch-model] The Architecture view opened (true) or closed (false). */
  onArchitectureChanged: ((active: boolean) => void) | null = null;
  /** [CitySize] Settings' "Reset position" was pinched. */
  onResetPosition: (() => void) | null = null;
  /** [CitySize] Whether the city stands where the user moved it (shown on the Settings card). */
  isCityMoved: () => boolean = () => false;

  private deps: SideViewDeps;
  private board: ThinkingGlassesInfoCard;
  private show: ThinkingGlassesShowAgent;
  private railway: ThinkingGlassesGitRailway;
  private architecture: ThinkingGlassesArchitectureView; // [arch-model]
  private pedestal: ThinkingGlassesPedestal;
  private commitMarks: SceneObject | null = null;
  private commitMarkCount: number = 0;
  private effects: ThinkingGlassesEffects;
  private settingsCard: ThinkingGlassesInfoCard;
  private settingsOpen: boolean = false;
  private settings: Settings = { sound: "all", reducedEffects: false, theme: "classic", size: "compact" };
  private opLog: string[] = [];
  /** [front-cards] Where the open Show-the-agent card stands (null while closed). */
  private showPose: FrontPose | null = null;

  private remoteMedia: RemoteMediaModule = require("LensStudio:RemoteMediaModule");
  private internet: InternetModule = require("LensStudio:InternetModule");

  // Web board.
  private preview: PreviewUpdateEvent | null = null;
  private boardOpen: boolean = false;
  private boardTexture: Texture | null = null;
  private boardTextureVersion: number = 0;
  private loadingVersion: number = 0;
  private boardNote: string = "";

  constructor(deps: SideViewDeps) {
    this.deps = deps;

    this.board = new ThinkingGlassesInfoCard(deps.uiRoot, "WebBoard", {
      width: BOARD_W, rows: 2, buttons: 2, viewDistanceCm: 90, image: { height: BOARD_IMAGE_H },
      citySized: false, // [front-cards] in front of the wearer: one size for both city sizes
    });
    this.board.onClose = () => this.setBoardOpen(false);
    this.board.onButton = (id) => {
      if (id === "refresh") this.refreshPreview();
      else if (id === "show") this.openShow();
    };

    this.show = new ThinkingGlassesShowAgent({
      uiRoot: deps.uiRoot,
      camera: deps.camera,
      // [front-cards] The card's bottom: taken in front of the wearer when it opens, then fixed (it grows upward).
      standWorld: () => {
        if (!this.showPose) this.showPose = frontPose(this.deps.camera, SHOW_W, SHOW_MAX_H);
        return frontBottom(this.showPose, SHOW_MAX_H);
      },
      getFeed: deps.getFeed,
      isLive: deps.isLive,
    });
    // [front-cards] Whatever opens it (menu, board button, its own flow): one card at a time; a new pose next time.
    this.show.onOpenChanged = () => {
      if (this.show.isOpen()) this.cardOpening("show");
      else this.showPose = null;
    };
    this.show.onBoardNote = (note) => {
      this.boardNote = note;
      this.renderBoard();
    };
    // A page-colour instruction is on its way: show the page it will change.
    this.show.onSteppedAside = () => {
      if (this.preview && this.preview.configured) this.setBoardOpen(true);
    };

    this.railway = new ThinkingGlassesGitRailway(deps.cityRoot, deps.material);
    this.railway.onStationPinched = (sha) => this.selectCommit(this.railway.getSelected() === sha ? "" : sha);

    // [arch-model] begin: the Architecture view (replaces the old ring/arrow overlay).
    this.architecture = new ThinkingGlassesArchitectureView({
      cityRoot: deps.cityRoot, uiRoot: deps.uiRoot, material: deps.material, camera: deps.camera,
      toWorld: (local) => this.deps.city.localToWorld(local),
      district: (districtId) => {
        const d = this.deps.state.getDistrict(districtId);
        return d ? { name: d.name, path: d.path, fileCount: d.files.length } : null;
      },
      repoName: () => {
        const s = this.deps.state.getSession();
        return s ? s.repo : "";
      },
      pendingQuestion: () => this.pendingQuestion(),
      isLive: () => this.deps.isLive(),
    });
    this.architecture.onBack = () => this.setArchitectureActive(false);
    // [arch-model] end
    this.effects = new ThinkingGlassesEffects(deps.cityRoot, deps.material);
    this.pedestal = new ThinkingGlassesPedestal({
      cityRoot: deps.cityRoot, uiRoot: deps.uiRoot, material: deps.material, camera: deps.camera,
      toWorld: (local) => this.deps.city.localToWorld(local),
      getFileBase: () => {
        const feed = this.deps.getFeed();
        return feed ? feed.getFileBase() : "";
      },
      isLive: () => this.deps.isLive(),
    });
    this.pedestal.onClose = () => this.setPedestalOpen(false);
    // [CitySize] was width 21, rows 3, buttons 3: + "Size" row/button and "Reset position".
    this.settingsCard = new ThinkingGlassesInfoCard(deps.uiRoot, "SettingsCard", { width: SETTINGS_W, rows: 5, buttons: 5, viewDistanceCm: 85, citySized: false }); // [front-cards] citySized
    this.settingsCard.onClose = () => this.setSettingsOpen(false);
    this.settingsCard.onButton = (id) => this.cycleSetting(id);
    this.loadSettings();

    // [front-cards] begin: one card at a time. Each closer is a no-op when its card is closed.
    const cards = deps.cards;
    if (cards) {
      cards.register("web", () => {
        if (this.boardOpen) this.setBoardOpen(false);
      });
      cards.register("show", () => {
        if (this.show.isOpen()) this.show.close();
      });
      cards.register("settings", () => {
        if (this.settingsOpen) this.setSettingsOpen(false);
      });
      cards.register("architecture", () => this.setArchitectureActive(false));
    }
    // [front-cards] end
  }

  /** [front-cards] A card here is opening: the shared owner closes every other card. */
  private cardOpening(id: string): void {
    if (this.deps.cards) this.deps.cards.opening(id);
  }

  // ---- Events -----------------------------------------------------------------

  handle(e: SideEvent): void {
    switch (e.type) {
      case "model_update":
        this.pedestal.handle(e);
        break;
      case "preview_update":
        this.onPreview(e);
        break;
      case "git_graph":
        this.onGraph(e);
        break;
      case "architecture":
        this.onArchitecture(e);
        break;
      case "instruction_status":
        this.show.handleStatus(e);
        this.renderBoard();
        break;
      case "repo_op":
        this.onRepoOp(e);
        break;
      default:
        break;
    }
  }

  /** The city was rebuilt or changed shape: positions the views depend on may have moved. */
  cityChanged(): void {
    this.architecture.refreshNames(); // [arch-model]
    if (this.railway.getSelected()) this.drawCommitMarks(this.railway.getSelected());
    this.cityMoved(); // [CitySize] the footprint may have changed
  }

  /**
   * [CitySize] The city was moved, turned, resized or switched size: the railway
   * and pedestal keep their distance from its edges; open cards beside it follow.
   */
  cityMoved(): void {
    const fp = cityFootprint();
    this.railway.setCityDepth(fp.d);
    this.pedestal.setCityWidth(fp.w);
    // [front-cards] The board, Settings and Show agent stand in front of the wearer, not by the city: they stay put.
  }

  /** A new session (or mode): forget what belonged to the old one. */
  reset(): void {
    this.preview = null;
    this.boardTexture = null;
    this.boardTextureVersion = 0;
    this.loadingVersion = 0;
    this.boardNote = "";
    this.show.reset();
    this.selectCommit("");
    this.railway.setGraph({ type: "git_graph", seq: 0, state: "no-git", branch: "", detached: false, truncated: false, lanes: 1, commits: [] });
    this.architecture.setData(null); // [arch-model] (stays open if it was: it shows "waiting")
    this.pedestal.reset();
    this.effects.clear();
    this.opLog = [];
    this.renderBoard();
  }

  update(dt: number): void {
    const camera = this.deps.camera.getTransform().getWorldPosition();
    this.railway.update(dt, camera);
    this.architecture.update(dt, camera); // [arch-model]
    this.effects.update(dt, camera);
    this.pedestal.update(dt);
    this.show.update(dt);
  }

  // ---- Opening and closing views ---------------------------------------------------

  toggle(view: SideViewId): void {
    if (view === "web") this.setBoardOpen(!this.boardOpen);
    else if (view === "show") {
      if (this.show.isOpen()) this.show.close();
      else this.openShow();
    } else if (view === "git") {
      // [arch-model] the railway and the 3D model live in the city: show the city first.
      if (this.architecture.isActive()) this.setArchitectureActive(false);
      this.setRailwayVisible(!this.railway.isVisible());
    } else if (view === "architecture") this.setArchitectureActive(!this.architecture.isActive());
    else if (view === "settings") this.setSettingsOpen(!this.settingsOpen);
    else if (view === "model") {
      if (this.architecture.isActive()) this.setArchitectureActive(false); // [arch-model]
      this.setPedestalOpen(!this.pedestal.isOpen());
    }
  }

  isViewOn(view: SideViewId): boolean {
    if (view === "web") return this.boardOpen;
    if (view === "show") return this.show.isOpen();
    if (view === "git") return this.railway.isVisible();
    if (view === "architecture") return this.architecture.isActive(); // [arch-model]
    if (view === "model") return this.pedestal.isOpen();
    return this.settingsOpen;
  }

  private setPedestalOpen(open: boolean): void {
    this.pedestal.setOpen(open);
  }

  // ---- Web output board ---------------------------------------------------------

  private onPreview(e: PreviewUpdateEvent): void {
    this.preview = e;
    if (e.version > 0 && e.image && e.version !== this.boardTextureVersion && e.version !== this.loadingVersion) {
      this.loadPreviewImage(e.version, e.image);
    }
    // The page now shows the colour that was asked for: say so.
    const asked = this.show.getLastPageColor();
    if (asked && e.status === "ok" && e.background && sameColor(e.background, asked)) {
      this.boardNote = "Page background is now " + e.background.toUpperCase() + ", as sampled";
    }
    this.renderBoard();
  }

  private loadPreviewImage(version: number, image: string): void {
    const feed = this.deps.getFeed();
    const base = feed ? feed.getFileBase() : "";
    if (!base) return;
    this.loadingVersion = version;
    try {
      const resource = this.internet.makeResourceFromUrl(base + image);
      this.remoteMedia.loadResourceAsImageTexture(
        resource,
        (texture) => {
          if (this.loadingVersion === version) this.loadingVersion = 0;
          if (version < this.boardTextureVersion) return; // a newer picture is already up
          this.boardTexture = texture;
          this.boardTextureVersion = version;
          this.renderBoard();
        },
        (message) => {
          if (this.loadingVersion === version) this.loadingVersion = 0;
          print("[ThinkingGlasses] preview image v" + version + " did not load: " + message);
          this.renderBoard();
        }
      );
    } catch (err) {
      this.loadingVersion = 0;
      print("[ThinkingGlasses] preview image could not be requested: " + err);
    }
  }

  private refreshPreview(): void {
    const feed = this.deps.getFeed();
    if (!feed || !feed.send({ type: "preview_refresh" })) {
      this.boardNote = "Not connected: go Live to refresh";
      this.renderBoard();
    }
  }

  private setBoardOpen(open: boolean): void {
    if (open && this.show.isOpen()) this.show.close();
    const opening = open && !this.boardOpen;
    if (opening) this.cardOpening("web"); // [front-cards]
    this.boardOpen = open;
    this.renderBoard();
    if (opening) placeCardInFront(this.board, this.deps.camera, BOARD_W); // [front-cards] was the stand left of the city
  }

  private boardStatus(): string {
    const p = this.preview;
    if (!p) return this.deps.isLive() ? "Waiting for the companion…" : "Replay has no project page. Go Live to see it.";
    if (!p.configured) return "This project names no web page (.thinking-glasses.json)";
    const shown = this.boardTextureVersion > 0 ? "capture #" + this.boardTextureVersion : "";
    if (p.status === "capturing") return shown ? "Capturing… showing " + shown : "Capturing the page…";
    if (p.status === "failed") return (shown ? "Showing " + shown + ". " : "") + "Capture failed: " + (p.error || "page did not load");
    if (p.status === "ok") return "Screenshot #" + p.version + " of " + shortUrl(p.pageUrl) + (this.boardTextureVersion !== p.version ? " (loading…)" : "");
    return "No capture yet";
  }

  private renderBoard(): void {
    if (!this.boardOpen) {
      if (this.board.isOpen()) this.board.hide();
      return;
    }
    const p = this.preview;
    const rows = [{ text: this.boardStatus(), accent: !!p && p.status === "failed" }];
    const second = this.boardNote || (p && p.background ? "Page background: " + p.background.toUpperCase() : "");
    if (second) rows.push({ text: second, accent: false });
    const live = !!p && p.configured;
    this.board.show({
      title: "Web output",
      rows: rows,
      image: this.boardTexture,
      imageAspect: p && p.width > 0 && p.height > 0 ? p.width / p.height : 1.5,
      buttons: [{ id: "refresh", label: "Refresh", disabled: !live }, { id: "show", label: "Show agent" }],
    });
  }

  // ---- Show the agent ----------------------------------------------------------------

  private openShow(): void {
    if (this.boardOpen) {
      this.boardOpen = false;
      this.renderBoard();
    }
    this.show.open();
  }

  // ---- Git railway ----------------------------------------------------------------

  private onGraph(e: GitGraphEvent): void {
    this.railway.setGraph(e);
    this.drawCommitMarks(this.railway.getSelected());
  }

  private setRailwayVisible(visible: boolean): void {
    this.railway.setVisible(visible);
    if (!visible) this.selectCommit("");
  }

  /** Choose a station: its commit's files light up in the city. "" clears. */
  selectCommit(sha: string): void {
    this.railway.setSelected(sha);
    this.drawCommitMarks(this.railway.getSelected());
  }

  /** A small amber beacon over every building the chosen commit changed. */
  private drawCommitMarks(sha: string): void {
    if (this.commitMarks && !isNull(this.commitMarks)) this.commitMarks.destroy();
    this.commitMarks = null;
    this.commitMarkCount = 0;
    const commit = sha ? this.railway.getCommit(sha) : null;
    if (!commit) return;
    const part = new MeshPart();
    part.shade = false;
    for (let i = 0; i < commit.files.length; i++) {
      const roof = this.deps.city.getFileRoofLocal(commit.files[i].district, commit.files[i].path);
      if (!roof) continue;
      // A stem and a diamond head, like a map pin.
      part.box(roof.x, roof.y + 0.7, roof.z, 0.05, 0.7, 0.05, Palette.amberGlow);
      part.box(roof.x, roof.y + 1.7, roof.z, 0.32, 0.32, 0.32, Palette.amberGlow);
      part.box(roof.x, roof.y + 1.7, roof.z, 0.2, 0.44, 0.2, Palette.white);
      this.commitMarkCount++;
    }
    if (this.commitMarkCount === 0) return;
    const marks = makeChild(this.deps.cityRoot, "CommitMarks");
    part.attachTo(marks, this.deps.material);
    this.commitMarks = marks;
  }

  // ---- Architecture ------------------------------------------------------------------

  // [arch-model] begin: Architecture replaces the city with the model while open.
  private onArchitecture(e: ArchitectureEvent): void {
    this.architecture.setData(e);
  }

  private setArchitectureActive(active: boolean): void {
    if (active === this.architecture.isActive()) return;
    if (active) this.cardOpening("architecture"); // [front-cards]
    // The 3D model's plate would float over the board: put it away (the railway is hidden with the city).
    if (active && this.pedestal.isOpen()) this.pedestal.setOpen(false);
    this.architecture.setActive(active);
    if (this.onArchitectureChanged) this.onArchitectureChanged(active);
  }

  isArchitectureActive(): boolean {
    return this.architecture.isActive();
  }

  /** The first agent waiting for an answer, as a short phrase ("" when none). */
  private pendingQuestion(): string {
    const requests = this.deps.state.getRequests();
    for (let i = 0; i < requests.length; i++) {
      const r = requests[i];
      if (r.status !== "pending" && r.status !== "open") continue;
      const a = r.ownerAgentId ? this.deps.state.getAgent(r.ownerAgentId) : null;
      return (a && a.label ? a.label : "An agent") + " asks";
    }
    return "";
  }
  // [arch-model] end

  // ---- Event animations ----------------------------------------------------------------

  /** A worker finished (observed now, not replayed from a snapshot): it leaves in style. */
  workerDone(agentId: string, outcome: ExitOutcome): void {
    const world = this.deps.city.getFigureWorldPosition(agentId);
    const local = this.deps.cityRoot.getTransform().getInvertedWorldTransform().multiplyPoint(world);
    this.effects.workerExit(new vec3(local.x, 0, local.z), parentSpotLocal(), outcome);
  }

  /** An agent ran a git operation and this was its result. A commit is not a push: it gets no effect. */
  private onRepoOp(e: RepoOpEvent): void {
    if (e.replayed) return; // a reconnect must not replay old operations
    this.opLog.push(e.op + ":" + (e.ok ? "ok" : "failed"));
    const remote = e.remote || "origin";
    if (e.op === "push") this.effects.push(parentSpotLocal(), e.ok, remote);
    else if (e.op === "pull") {
      const target = e.district ? this.deps.city.getDistrictLabelLocal(e.district) : null;
      this.effects.pull(target ? new vec3(target.x, 0, target.z) : null, e.ok, remote);
    } else if (e.op === "clone") this.effects.clone(e.ok, remote);
  }

  // ---- Settings ------------------------------------------------------------------------

  getSettings(): Settings {
    return { sound: this.settings.sound, reducedEffects: this.settings.reducedEffects, theme: this.settings.theme, size: this.settings.size };
  }

  /** Change settings (any subset); stored for the next session where the device allows it. */
  applySettings(change: { sound?: SoundMode; reducedEffects?: boolean; theme?: ThemeId; size?: CitySize }): void {
    if (change.sound !== undefined) this.settings.sound = change.sound;
    if (change.reducedEffects !== undefined) this.settings.reducedEffects = change.reducedEffects;
    if (change.theme !== undefined) this.settings.theme = change.theme;
    if (change.size !== undefined && isCitySize(change.size)) this.settings.size = change.size; // [CitySize]
    this.effects.setSoundMode(this.settings.sound);
    this.effects.setReducedEffects(this.settings.reducedEffects);
    this.saveSettings();
    this.renderSettings();
    if (this.onSettingsChanged) this.onSettingsChanged(this.getSettings());
  }

  private cycleSetting(id: string): void {
    const s = this.settings;
    if (id === "sound") {
      const i = SOUND_MODES.map((m) => m.id).indexOf(s.sound);
      this.applySettings({ sound: SOUND_MODES[(i + 1) % SOUND_MODES.length].id });
    } else if (id === "effects") {
      this.applySettings({ reducedEffects: !s.reducedEffects });
    } else if (id === "theme") {
      const i = THEMES.map((t) => t.id).indexOf(s.theme);
      this.applySettings({ theme: THEMES[(i + 1) % THEMES.length].id });
    } else if (id === "size") {
      // [CitySize]
      this.applySettings({ size: s.size === "compact" ? "enlarged" : "compact" });
    } else if (id === "resetPosition") {
      // [CitySize]
      if (this.onResetPosition) this.onResetPosition();
      this.renderSettings();
    }
  }

  private setSettingsOpen(open: boolean): void {
    const opening = open && !this.settingsOpen;
    if (opening) this.cardOpening("settings"); // [front-cards]
    this.settingsOpen = open;
    this.renderSettings();
    if (opening) placeCardInFront(this.settingsCard, this.deps.camera, SETTINGS_W); // [front-cards] was over the left of the city
  }

  private renderSettings(): void {
    if (!this.settingsOpen) {
      if (this.settingsCard.isOpen()) this.settingsCard.hide();
      return;
    }
    const s = this.settings;
    const sound = SOUND_MODES.filter((m) => m.id === s.sound)[0];
    const theme = THEMES.filter((t) => t.id === s.theme)[0];
    this.settingsCard.show({
      title: "Settings",
      rows: [
        { text: "Sound: " + (sound ? sound.label : s.sound), accent: s.sound !== "all" },
        { text: "Effects: " + (s.reducedEffects ? "Reduced (no particles or flashes)" : "Full") },
        { text: "Theme: " + (theme ? theme.label : s.theme) },
        // [CitySize] two rows and two buttons
        { text: "Size: " + (SIZE_LABELS[s.size] || s.size) },
        { text: "Position: " + (this.isCityMoved() ? "moved by hand (grab the bar to move again)" : "default (grab the bar at the front edge to move)") },
      ],
      buttons: [
        { id: "sound", label: "Sound" }, { id: "effects", label: "Effects" }, { id: "theme", label: "Theme" },
        { id: "size", label: "Size" }, { id: "resetPosition", label: "Reset position" },
      ],
    });
  }

  /** [CitySize] Re-render the Settings card (the city was moved or reset). */
  refreshSettings(): void {
    this.renderSettings();
  }

  /** [CitySize] Test surface: pinch a Settings button by id without a hand. */
  pressSetting(id: string): void {
    this.cycleSetting(id);
  }

  private loadSettings(): void {
    try {
      const store = global.persistentStorageSystem.store;
      const sound = store.getString(KEY_SOUND);
      const theme = store.getString(KEY_THEME);
      if (sound === "all" || sound === "requests" || sound === "mute") this.settings.sound = sound;
      if (store.has(KEY_REDUCED)) this.settings.reducedEffects = store.getBool(KEY_REDUCED);
      if (isThemeId(theme)) this.settings.theme = theme;
      const size = store.getString(KEY_SIZE); // [CitySize]
      if (isCitySize(size)) this.settings.size = size;
    } catch (err) {
      print("[ThinkingGlasses] settings could not be read: " + err);
    }
    this.effects.setSoundMode(this.settings.sound);
    this.effects.setReducedEffects(this.settings.reducedEffects);
  }

  private saveSettings(): void {
    try {
      const store = global.persistentStorageSystem.store;
      store.putString(KEY_SOUND, this.settings.sound);
      store.putBool(KEY_REDUCED, this.settings.reducedEffects);
      store.putString(KEY_THEME, this.settings.theme);
      store.putString(KEY_SIZE, this.settings.size); // [CitySize]
    } catch (err) {
      print("[ThinkingGlasses] settings could not be stored: " + err);
    }
  }

  // ---- Test surface -------------------------------------------------------------------

  getBoardStatus(): string {
    return this.board.isOpen() ? this.board.getRowTexts().join(" | ") : "";
  }
  getBoardVersion(): number {
    return this.board.isOpen() ? this.boardTextureVersion : 0;
  }
  getPreviewBackground(): string {
    return this.preview ? this.preview.background : "";
  }
  /** The "Show the agent" card and its flow. */
  getShowAgent(): ThinkingGlassesShowAgent {
    return this.show;
  }
  getRailway(): ThinkingGlassesGitRailway {
    return this.railway;
  }
  getCommitMarkCount(): number {
    return this.commitMarkCount;
  }
  /** [arch-model] The Architecture view (the model that replaces the city while open). */
  getArchitecture(): ThinkingGlassesArchitectureView {
    return this.architecture;
  }
  getPedestal(): ThinkingGlassesPedestal {
    return this.pedestal;
  }
  getEffects(): ThinkingGlassesEffects {
    return this.effects;
  }
  /** Repository operations observed live, oldest first: "push:ok", "commit:ok"… */
  getOpLog(): string[] {
    return this.opLog.slice();
  }
  getSettingsRows(): string[] {
    return this.settingsCard.isOpen() ? this.settingsCard.getRowTexts() : [];
  }
}

function shortUrl(url: string): string {
  return (url || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
}
