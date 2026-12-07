/**
 * ThinkingGlassesSideViews - everything that stands beside the city: the dock of
 * view controls, the web output board, the colour-from-the-room card, the git
 * railway and the architecture links.
 *
 * Owns: those views, which of them is open, and the colour -> instruction flow
 * (sample, confirm, send, report what became of it).
 *
 * Expects: side events from Main (handle), update() every frame, and the city
 * controller / state for positions and names. It sends messages through the
 * feed Main holds; with no live feed an instruction becomes an honest handoff.
 *
 * Must not: change city state, or decide anything about questions and answers.
 */

import { CanvasController } from "UIKit.lspkg/Scripts/Utility/CanvasController";
import { ElementContent, FlexAlign, FlexJustify, addButton, contentHost, flexRow, makeCardRect, obj, roleSize } from "./UIKitHelpers";
import { MeshPart, Palette, makeChild } from "./Meshes/MeshKit";
import { ArchitectureEvent, GitGraphEvent, InstructionStatusEvent, PreviewUpdateEvent, SessionFeed, SideEvent } from "./ThinkingGlassesProtocol";
import { ThinkingGlassesCityController } from "./ThinkingGlassesCityController";
import { ThinkingGlassesCityState } from "./ThinkingGlassesCityState";
import { ThinkingGlassesInfoCard } from "./ThinkingGlassesInfoCard";
import { ThinkingGlassesGitRailway } from "./ThinkingGlassesGitRailway";
import { ThinkingGlassesArchitectureOverlay } from "./ThinkingGlassesArchitectureOverlay";
import { ColorSampler, hexOf, instructionFor, sameColor } from "./ThinkingGlassesColorSampler";
import { ExitOutcome, SoundMode, ThinkingGlassesEffects } from "./ThinkingGlassesEffects";
import { CITY_W, parentSpotLocal } from "./ThinkingGlassesCityLayout";
import { RepoOpEvent } from "./ThinkingGlassesProtocol";
import { ThinkingGlassesPedestal } from "./ThinkingGlassesPedestal";
import { THEMES, ThemeId, isThemeId } from "./ThinkingGlassesTheme";

const roomFixture = requireAsset("../Textures/RoomFixture.png") as Texture;

export type DockView = "web" | "color" | "git" | "model" | "architecture" | "settings";

const DOCK_ITEMS: { id: DockView; label: string; name: string; w: number }[] = [
  { id: "web", label: "Web", name: "DockWeb", w: 3.9 },
  { id: "color", label: "Color", name: "DockColor", w: 4.7 },
  { id: "git", label: "Git", name: "DockGit", w: 3.5 },
  { id: "model", label: "3D", name: "DockModel", w: 3.2 },
  { id: "architecture", label: "Architecture", name: "DockArchitecture", w: 8.4 },
  { id: "settings", label: "Settings", name: "DockSettings", w: 6.0 },
];
const DOCK_BUTTON_H = 3;
const DOCK_GAP = 0.3;
const DOCK_PAD_X = 0.4;
const DOCK_PAD_Y = 0.5;
const DOCK_W = 32; // 3.9 + 4.7 + 3.5 + 3.2 + 8.4 + 6.0 + 5 * 0.3 + 2 * 0.4
const DOCK_H = DOCK_BUTTON_H + 2 * DOCK_PAD_Y;
const MODE_BAR_H = 6;
/** The dock lies flatter than the mode bar, like the front lip of a console. */
const DOCK_EXTRA_PITCH_DEG = -40;
const DOCK_SEAM_CM = 0.3;
const DOCK_FILL = new vec4(0.07, 0.19, 0.4, 0.88);
const DOCK_BORDER = new vec4(0.85, 0.94, 1.0, 0.75);
const TEXT_ON = new vec4(1.0, 0.78, 0.35, 1);
const TEXT_OFF = new vec4(1, 1, 1, 1);

/** Bottom centre of the output stand (board and colour card), city-local cm: left of the city. */
const STAND_LOCAL = new vec3(-(CITY_W / 2 + 12), 1, 3);
const BOARD_W = 21;
const BOARD_IMAGE_H = 12.9;
const COLOR_W = 21;
const COLOR_IMAGE_H = 12.9;
const SENT_HOLD_SEC = 2.6;
/** Bottom centre of the settings card, city-local cm. */
const SETTINGS_LOCAL = new vec3(-10, 14, -2); // over the left of the city: clear of the boards, the question card and the 3D plate

const SOUND_MODES: { id: SoundMode; label: string }[] = [
  { id: "all", label: "All sounds" },
  { id: "requests", label: "Requests only" },
  { id: "mute", label: "Muted" },
];
export interface Settings {
  sound: SoundMode;
  reducedEffects: boolean;
  theme: ThemeId;
}
const KEY_SOUND = "tg.sound";
const KEY_REDUCED = "tg.reducedEffects";
const KEY_THEME = "tg.theme";

export interface SideViewDeps {
  uiRoot: SceneObject;
  cityRoot: SceneObject;
  modeBarRoot: SceneObject;
  camera: SceneObject;
  material: Material;
  city: ThinkingGlassesCityController;
  state: ThinkingGlassesCityState;
  getFeed: () => SessionFeed | null;
  isLive: () => boolean;
}

interface PendingInstruction {
  id: string;
  text: string;
  hex: string;
  state: string; // "" (not sent) | sending | sent | queued | handoff | failed
  detail: string;
}

export class ThinkingGlassesSideViews {
  /** A setting changed (also called once at start with the stored values). */
  onSettingsChanged: ((settings: Settings) => void) | null = null;

  private deps: SideViewDeps;
  private dockRoot!: SceneObject;
  private dockLabels: { [id: string]: ElementContent } = {};
  private board: ThinkingGlassesInfoCard;
  private colorCard: ThinkingGlassesInfoCard;
  private railway: ThinkingGlassesGitRailway;
  private overlay: ThinkingGlassesArchitectureOverlay;
  private pedestal: ThinkingGlassesPedestal;
  private commitMarks: SceneObject | null = null;
  private commitMarkCount: number = 0;
  private effects: ThinkingGlassesEffects;
  private settingsCard: ThinkingGlassesInfoCard;
  private settingsOpen: boolean = false;
  private settings: Settings = { sound: "all", reducedEffects: false, theme: "classic" };
  private opLog: string[] = [];

  private remoteMedia: RemoteMediaModule = require("LensStudio:RemoteMediaModule");
  private internet: InternetModule = require("LensStudio:InternetModule");

  // Web board.
  private preview: PreviewUpdateEvent | null = null;
  private boardOpen: boolean = false;
  private boardTexture: Texture | null = null;
  private boardTextureVersion: number = 0;
  private loadingVersion: number = 0;
  private boardNote: string = "";

  // Colour card.
  private colorOpen: boolean = false;
  private sampler: ColorSampler = new ColorSampler();
  private roomTexture: Texture | null = null;
  private roomNote: string = "";
  private sampled: { hex: string; rgb: vec3; u: number; v: number } | null = null;
  private objectLabel: string = "";
  private pending: PendingInstruction | null = null;
  private lastInstruction: PendingInstruction | null = null;
  private sentTimer: number = 0;
  private instructionSeq: number = 0;

  constructor(deps: SideViewDeps) {
    this.deps = deps;
    this.buildDock();

    this.board = new ThinkingGlassesInfoCard(deps.uiRoot, "WebBoard", {
      width: BOARD_W, rows: 2, buttons: 2, viewDistanceCm: 90, image: { height: BOARD_IMAGE_H },
    });
    this.board.onClose = () => this.setBoardOpen(false);
    this.board.onButton = (id) => {
      if (id === "refresh") this.refreshPreview();
      else if (id === "color") this.openColor();
    };

    this.colorCard = new ThinkingGlassesInfoCard(deps.uiRoot, "ColorCard", {
      width: COLOR_W, rows: 3, buttons: 2, viewDistanceCm: 85,
      image: { height: COLOR_IMAGE_H, pinchable: true }, field: { placeholder: "What is it? Say or type: door" },
    });
    this.colorCard.onClose = () => this.closeColor(true);
    this.colorCard.onImagePinched = (u, v) => this.sampleAt(u, v);
    this.colorCard.onFieldChanged = (text) => {
      this.objectLabel = text;
      this.renderColor();
    };
    this.colorCard.onButton = (id) => {
      if (id === "use") this.confirmColor();
      else if (id === "frame") this.freezeRoom();
    };

    this.railway = new ThinkingGlassesGitRailway(deps.cityRoot, deps.material);
    this.railway.onStationPinched = (sha) => this.selectCommit(this.railway.getSelected() === sha ? "" : sha);

    this.overlay = new ThinkingGlassesArchitectureOverlay(deps.cityRoot, deps.material);
    this.overlay.setResolver((districtId) => {
      const d = this.deps.state.getDistrict(districtId);
      const top = this.deps.city.getDistrictLabelLocal(districtId);
      return d && top ? { top: top, name: d.name } : null;
    });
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
    this.settingsCard = new ThinkingGlassesInfoCard(deps.uiRoot, "SettingsCard", { width: 21, rows: 3, buttons: 3, viewDistanceCm: 85 });
    this.settingsCard.onClose = () => this.setSettingsOpen(false);
    this.settingsCard.onButton = (id) => this.cycleSetting(id);
    this.loadSettings();
    this.renderDock();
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
        this.onInstructionStatus(e);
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
    this.overlay.refresh();
    if (this.railway.getSelected()) this.drawCommitMarks(this.railway.getSelected());
  }

  /** A new session (or mode): forget what belonged to the old one. */
  reset(): void {
    this.preview = null;
    this.boardTexture = null;
    this.boardTextureVersion = 0;
    this.loadingVersion = 0;
    this.boardNote = "";
    this.pending = null;
    this.lastInstruction = null;
    this.sentTimer = 0;
    this.selectCommit("");
    this.railway.setGraph({ type: "git_graph", seq: 0, state: "no-git", branch: "", detached: false, truncated: false, lanes: 1, commits: [] });
    this.overlay.setEdges([]);
    this.pedestal.reset();
    this.overlay.selectDistrict("");
    this.effects.clear();
    this.opLog = [];
    this.renderBoard();
    this.renderColor();
  }

  update(dt: number): void {
    const camera = this.deps.camera.getTransform().getWorldPosition();
    this.railway.update(dt, camera);
    this.overlay.update(dt, camera);
    this.effects.update(dt, camera);
    this.pedestal.update(dt);
    if (this.sentTimer > 0) {
      this.sentTimer -= dt;
      if (this.sentTimer <= 0) {
        // The instruction is on its way: step aside and show the page it will change.
        this.closeColor(false);
        if (this.preview && this.preview.configured) this.setBoardOpen(true);
      }
    }
  }

  // ---- Dock --------------------------------------------------------------------

  toggle(view: DockView): void {
    if (view === "web") this.setBoardOpen(!this.boardOpen);
    else if (view === "color") {
      if (this.colorOpen) this.closeColor(true);
      else this.openColor();
    } else if (view === "git") this.setRailwayVisible(!this.railway.isVisible());
    else if (view === "architecture") this.setArchitectureActive(!this.overlay.isActive());
    else if (view === "settings") this.setSettingsOpen(!this.settingsOpen);
    else if (view === "model") this.setPedestalOpen(!this.pedestal.isOpen());
    this.renderDock();
  }

  isViewOn(view: DockView): boolean {
    if (view === "web") return this.boardOpen;
    if (view === "color") return this.colorOpen;
    if (view === "git") return this.railway.isVisible();
    if (view === "architecture") return this.overlay.isActive();
    if (view === "model") return this.pedestal.isOpen();
    return this.settingsOpen;
  }

  private setPedestalOpen(open: boolean): void {
    this.pedestal.setOpen(open);
    this.renderDock();
  }

  private buildDock(): void {
    const bar = this.deps.modeBarRoot.getTransform();
    const root = global.scene.createSceneObject("ViewDock");
    root.setParent(this.deps.uiRoot);
    root.layer = this.deps.uiRoot.layer;
    // A strip in front of the mode bar's lower edge, lying flatter than the bar.
    const barRotation = bar.getWorldRotation();
    const rotation = barRotation.multiply(quat.angleAxis((DOCK_EXTRA_PITCH_DEG * Math.PI) / 180, vec3.right()));
    const barBottom = bar.getWorldPosition().sub(barRotation.multiplyVec3(vec3.up()).uniformScale(MODE_BAR_H / 2));
    const position = barBottom
      .sub(rotation.multiplyVec3(vec3.up()).uniformScale(DOCK_H / 2 + DOCK_SEAM_CM))
      .add(rotation.multiplyVec3(vec3.forward()).uniformScale(0.3));
    root.getTransform().setWorldRotation(rotation);
    root.getTransform().setWorldPosition(position);

    new CanvasController(root).ensure(new vec2(DOCK_W, DOCK_H));
    const plate = makeCardRect(obj(root, "Plate"), DOCK_W, DOCK_H, { color: DOCK_FILL, border: true, cornerRadius: 1.1 });
    plate.borderSize = 0.1;
    plate.borderColor = DOCK_BORDER;
    plate.initialize();
    const column = flexRow(contentHost(root), DOCK_W, DOCK_H, {
      gap: DOCK_GAP, padX: DOCK_PAD_X, padY: DOCK_PAD_Y, justify: FlexJustify.Start, align: FlexAlign.Center,
    });
    for (let i = 0; i < DOCK_ITEMS.length; i++) {
      const item = DOCK_ITEMS[i];
      const made = addButton(column, item.label, item.w, DOCK_BUTTON_H, () => this.toggle(item.id), {
        role: "Button", variant: { shape: "Rectangle", style: "Secondary" }, padX: 0.4,
      });
      made.button.sceneObject.name = item.name;
      made.content.textSize = roleSize("Button", 78);
      made.content.useTextColorOverride = true;
      made.content.textColorOverride = TEXT_OFF;
      made.button.initialize();
      this.dockLabels[item.id] = made.content;
    }
    this.setLayer(root, root.layer);
    this.dockRoot = root;
  }

  private renderDock(): void {
    for (let i = 0; i < DOCK_ITEMS.length; i++) {
      const id = DOCK_ITEMS[i].id;
      const label = this.dockLabels[id];
      if (label) label.textColorOverride = this.isViewOn(id) ? TEXT_ON : TEXT_OFF;
    }
  }

  // ---- Web output board ---------------------------------------------------------

  private onPreview(e: PreviewUpdateEvent): void {
    this.preview = e;
    if (e.version > 0 && e.image && e.version !== this.boardTextureVersion && e.version !== this.loadingVersion) {
      this.loadPreviewImage(e.version, e.image);
    }
    // The page now shows the colour that was asked for: say so.
    const last = this.lastInstruction;
    if (last && e.status === "ok" && e.background && sameColor(e.background, last.hex)) {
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
    if (open && this.colorOpen) this.closeColor(true);
    const opening = open && !this.boardOpen;
    this.boardOpen = open;
    this.renderBoard();
    if (opening) this.board.setPose(this.deps.city.localToWorld(STAND_LOCAL), this.deps.camera.getTransform().getWorldPosition());
    this.renderDock();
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
      buttons: [{ id: "refresh", label: "Refresh", disabled: !live }, { id: "color", label: "Color from room" }],
    });
  }

  // ---- Colour from the room ------------------------------------------------------

  private openColor(): void {
    if (this.boardOpen) {
      this.boardOpen = false;
      this.renderBoard();
    }
    const opening = !this.colorOpen;
    this.colorOpen = true;
    this.sentTimer = 0;
    if (opening) {
      this.sampled = null;
      this.pending = null;
      if (!this.roomTexture) this.freezeRoom();
    }
    this.renderColor();
    if (opening) this.colorCard.setPose(this.deps.city.localToWorld(STAND_LOCAL), this.deps.camera.getTransform().getWorldPosition());
    this.renderDock();
  }

  private closeColor(reopenNothing: boolean): void {
    if (!this.colorOpen) return;
    this.colorOpen = false;
    this.sentTimer = 0;
    this.renderColor();
    this.renderDock();
    if (reopenNothing) return;
  }

  /** Freeze one frame of the room: the colour camera on the glasses, a labelled sample picture in Lens Studio. */
  private freezeRoom(): void {
    this.sampled = null;
    this.pending = null;
    const frozen = this.sampler.freeze(roomFixture, (texture, note) => {
      // The camera delivered its frame a moment later.
      this.roomTexture = texture;
      this.roomNote = note;
      this.renderColor();
    });
    this.roomTexture = frozen.texture;
    this.roomNote = frozen.note;
    this.renderColor();
  }

  /** Sample a small patch at (u, v) of the frozen picture (0..1, v up). */
  sampleAt(u: number, v: number): void {
    if (!this.colorOpen || !this.roomTexture) return;
    const rgb = this.sampler.sample(u, v);
    if (!rgb) return;
    this.sampled = { hex: hexOf(rgb), rgb: rgb, u: u, v: v };
    this.pending = null;
    this.sentTimer = 0;
    this.renderColor();
  }

  private confirmColor(): void {
    if (!this.sampled || (this.pending && this.pending.state !== "failed")) return;
    const text = instructionFor(this.sampled.hex, this.objectLabel);
    const id = "lens-" + Date.now() + "-" + ++this.instructionSeq;
    const pending: PendingInstruction = { id: id, text: text, hex: this.sampled.hex, state: "sending", detail: "" };
    this.pending = pending;
    this.lastInstruction = pending;
    this.boardNote = "";
    const feed = this.deps.getFeed();
    const sent = !!feed && feed.send({ type: "instruction", id: id, agentId: "parent", text: text });
    if (!sent) {
      // Nothing to hand it to: say so, and show the words to type.
      pending.state = "handoff";
      pending.detail = this.deps.isLive() ? "The companion is not connected. Type it in the agent's terminal." : "Replay sends nothing. In Live this goes to the parent agent.";
    }
    this.renderColor();
  }

  private onInstructionStatus(e: InstructionStatusEvent): void {
    const p = this.pending && this.pending.id === e.id ? this.pending : this.lastInstruction && this.lastInstruction.id === e.id ? this.lastInstruction : null;
    if (!p) return;
    p.state = e.state;
    p.detail = e.detail || "";
    if (e.text) p.text = e.text;
    if (e.state === "sent") {
      this.boardNote = "Sent to the agent: " + p.hex + " as page background";
      if (this.colorOpen && this.pending === p) this.sentTimer = SENT_HOLD_SEC;
    } else if (e.state === "queued") {
      this.boardNote = "Queued for the agent: " + p.hex + " as page background";
    }
    this.renderColor();
    this.renderBoard();
  }

  private renderColor(): void {
    if (!this.colorOpen) {
      if (this.colorCard.isOpen()) this.colorCard.hide();
      return;
    }
    const s = this.sampled;
    const p = this.pending;
    const rows: { text: string; accent?: boolean; dim?: boolean }[] = [];
    if (!s) {
      rows.push({ text: "Point at something and pinch to sample its colour", accent: true });
      rows.push({ text: this.roomNote, dim: true });
    } else if (!p) {
      rows.push({ text: "Sampled " + s.hex + "  →  page background", accent: true });
      rows.push({ text: "“" + instructionFor(s.hex, this.objectLabel) + "”" });
      rows.push({ text: "One pinch on the button sends this to the parent agent", dim: true });
    } else {
      rows.push({ text: statusLine(p.state), accent: true });
      rows.push({ text: "“" + p.text + "”" });
      if (p.detail) rows.push({ text: p.detail, dim: true });
    }
    const busy = !!p && p.state !== "failed";
    this.colorCard.show({
      title: "Color from the room",
      rows: rows,
      image: this.roomTexture,
      imageAspect: this.sampler.getAspect(),
      marker: s ? { u: s.u, v: s.v } : null,
      swatch: s ? s.rgb : null,
      buttons: [
        { id: "use", label: "Use as page background", disabled: !s || busy },
        { id: "frame", label: "New frame", disabled: busy && p!.state === "sending" },
      ],
    });
  }

  // ---- Git railway ----------------------------------------------------------------

  private onGraph(e: GitGraphEvent): void {
    this.railway.setGraph(e);
    this.drawCommitMarks(this.railway.getSelected());
  }

  private setRailwayVisible(visible: boolean): void {
    this.railway.setVisible(visible);
    if (!visible) this.selectCommit("");
    this.renderDock();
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

  private onArchitecture(e: ArchitectureEvent): void {
    this.overlay.setEdges(e.edges);
  }

  private setArchitectureActive(active: boolean): void {
    this.overlay.setActive(active);
    if (!active) this.overlay.selectDistrict("");
    this.renderDock();
  }

  isArchitectureActive(): boolean {
    return this.overlay.isActive();
  }

  /** While Architecture is on, choosing a district shows its links (again: clears them). */
  chooseDistrict(districtId: string): void {
    this.overlay.selectDistrict(this.overlay.getSelectedDistrict() === districtId ? "" : districtId);
  }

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
    return { sound: this.settings.sound, reducedEffects: this.settings.reducedEffects, theme: this.settings.theme };
  }

  /** Change settings (any subset); stored for the next session where the device allows it. */
  applySettings(change: { sound?: SoundMode; reducedEffects?: boolean; theme?: ThemeId }): void {
    if (change.sound !== undefined) this.settings.sound = change.sound;
    if (change.reducedEffects !== undefined) this.settings.reducedEffects = change.reducedEffects;
    if (change.theme !== undefined) this.settings.theme = change.theme;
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
    }
  }

  private setSettingsOpen(open: boolean): void {
    const opening = open && !this.settingsOpen;
    this.settingsOpen = open;
    this.renderSettings();
    if (opening) this.settingsCard.setPose(this.deps.city.localToWorld(SETTINGS_LOCAL), this.deps.camera.getTransform().getWorldPosition());
    this.renderDock();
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
      ],
      buttons: [{ id: "sound", label: "Sound" }, { id: "effects", label: "Effects" }, { id: "theme", label: "Theme" }],
    });
  }

  private loadSettings(): void {
    try {
      const store = global.persistentStorageSystem.store;
      const sound = store.getString(KEY_SOUND);
      const theme = store.getString(KEY_THEME);
      if (sound === "all" || sound === "requests" || sound === "mute") this.settings.sound = sound;
      if (store.has(KEY_REDUCED)) this.settings.reducedEffects = store.getBool(KEY_REDUCED);
      if (isThemeId(theme)) this.settings.theme = theme;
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
  getColorRows(): string[] {
    return this.colorCard.isOpen() ? this.colorCard.getRowTexts() : [];
  }
  getSampledHex(): string {
    return this.colorOpen && this.sampled ? this.sampled.hex : "";
  }
  getColorCard(): ThinkingGlassesInfoCard {
    return this.colorCard;
  }
  getInstructionText(): string {
    return this.lastInstruction ? this.lastInstruction.text : "";
  }
  getInstructionId(): string {
    return this.lastInstruction ? this.lastInstruction.id : "";
  }
  getInstructionState(): string {
    return this.lastInstruction ? this.lastInstruction.state : "";
  }
  getRailway(): ThinkingGlassesGitRailway {
    return this.railway;
  }
  getCommitMarkCount(): number {
    return this.commitMarkCount;
  }
  getOverlay(): ThinkingGlassesArchitectureOverlay {
    return this.overlay;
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

  private setLayer(parent: SceneObject, layer: LayerSet): void {
    for (let i = 0; i < parent.getChildrenCount(); i++) {
      const child = parent.getChild(i);
      child.layer = layer;
      this.setLayer(child, layer);
    }
  }
}

function statusLine(state: string): string {
  if (state === "sending") return "Sending…";
  if (state === "sent") return "Sent to the parent agent";
  if (state === "queued") return "Queued: the agent gets it after its current turn";
  if (state === "handoff") return "Not sent. Type this in the agent's terminal:";
  if (state === "failed") return "The agent did not take it";
  return "";
}

function shortUrl(url: string): string {
  return (url || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
}
