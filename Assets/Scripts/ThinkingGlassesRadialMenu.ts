/**
 * ThinkingGlassesRadialMenu - the head-locked menu that replaces the desk dashboard and dock.
 *
 * Closed, it is one small launcher at the bottom centre of the SPECS display (a visible
 * 2.4 cm disc inside a 4 cm invisible hit area). Opening it takes its own pinch; the wheel
 * then fans upward: seven round icon buttons on a half circle centred on the launcher, each
 * labelled above, from Web on the left over the top to Session on the right (Web, Show agent,
 * Git, 3D, Architecture, Settings, Session). The entry being pointed at grows and brightens
 * before the pinch; selecting one runs its action once and collapses the wheel. Session opens
 * a small card above the launcher with the mode, the connection status and Start Replay /
 * Go Live. Pinching the launcher again closes whatever is open.
 *
 * Owns: the menu's objects, whether it is open, the pose that follows the head.
 * Expects: update() every frame; the views it opens are reported through onSelect and their
 * on/off state is read through isOn.
 * Must not: open by itself. Questions and session changes never open the wheel.
 *
 * Placement, in the head's frame at MENU_DISTANCE_CM (55 cm, nearer than the desk city so the
 * menu is never inside the desk): the SPECS 27 display spans about +/-16 deg across and
 * +/-18 deg up and down (measured in a stereo-simulated Preview: vertical FOV 36.6 deg, the
 * Lens drawn over 87.5 % of the width), i.e. +/-15.9 cm by +/-18.2 cm at 55 cm. Everything
 * stays inside 85 % of that; width is the tight side, so the radius is set by the outer
 * labels. The open wheel stays in the lower half of the view, below what the wearer looks at.
 */

import { CanvasController } from "UIKit.lspkg/Scripts/Utility/CanvasController";
import { Button, RoundedRectangle, addIconButton, applyTextRole, contentHost, dynamicText, fitElementCollider, makeCardRect, obj } from "./UIKitHelpers";
import { ThinkingGlassesInfoCard } from "./ThinkingGlassesInfoCard";

export type MenuEntryId = "web" | "show" | "git" | "model" | "architecture" | "settings" | "session";

const ENTRIES: { id: MenuEntryId; label: string; name: string; icon: Texture }[] = [
  { id: "web", label: "Web", name: "MenuWeb", icon: requireAsset("../Icons/language.png") as Texture },
  { id: "show", label: "Show agent", name: "MenuShowAgent", icon: requireAsset("../Icons/photo_camera.png") as Texture },
  { id: "git", label: "Git", name: "MenuGit", icon: requireAsset("../Icons/commit.png") as Texture },
  { id: "model", label: "3D", name: "MenuModel", icon: requireAsset("../Icons/view_in_ar.png") as Texture },
  { id: "architecture", label: "Architecture", name: "MenuArchitecture", icon: requireAsset("../Icons/hub.png") as Texture },
  { id: "settings", label: "Settings", name: "MenuSettings", icon: requireAsset("../Icons/settings.png") as Texture },
  { id: "session", label: "Session", name: "MenuSession", icon: requireAsset("../Icons/play_circle.png") as Texture },
];

/** Distance of the menu plane from the eye (cm). */
export const MENU_DISTANCE_CM = 55;
/** Half extents of the SPECS display at MENU_DISTANCE_CM (cm). */
export const DISPLAY_HALF_W_CM = 15.9;
export const DISPLAY_HALF_H_CM = 18.2;

const LAUNCHER = new vec2(0, -13.5);
const LAUNCHER_VISUAL_CM = 2.4;
const LAUNCHER_HIT_CM = 4.0;
/** The wheel: a circle of this radius around the launcher, entries this far apart in angle. */
const WHEEL_RADIUS_CM = 9;
const WHEEL_STEP_DEG = 30;
/** Round entry buttons: visible disc and (larger) hit area. */
const ENTRY_DISC_CM = 2.8;
const ENTRY_HIT_CM = 3.6;
/** Label above each disc. */
const LABEL_W = 4.2;
const LABEL_H = 1.0;
const LABEL_GAP = 0.15;
const HOVER_SCALE = 1.12;
/** Seconds for the menu to catch up with a head turn (exponential smoothing). */
const FOLLOW_RATE = 10;

const SESSION_W = 13;
const SESSION_BOTTOM_GAP = 1.9;

const TEXT_OFF = new vec4(1, 1, 1, 1);
const TEXT_ON = new vec4(1.0, 0.78, 0.35, 1);
const TEXT_HOVER = new vec4(1.0, 0.9, 0.62, 1);
/** Plates behind the pills and the launcher: the house card colour, brighter under the pointer. */
const PLATE_FILL = new vec4(0.07, 0.19, 0.4, 0.92);
const PLATE_HOVER = new vec4(0.16, 0.36, 0.72, 0.96);
const PLATE_BORDER = new vec4(0.85, 0.94, 1.0, 0.75);
/** Label size: the Caption role at this reading distance. */
const LABEL_DISTANCE_CM = 62;

export interface RadialMenuDeps {
  parent: SceneObject;
  camera: SceneObject;
}

export class ThinkingGlassesRadialMenu {
  /** An entry was selected (once per selection). */
  onSelect: ((id: MenuEntryId) => void) | null = null;
  onStartReplay: (() => void) | null = null;
  onGoLive: (() => void) | null = null;
  /** Whether the view behind an entry is showing (its label turns amber). */
  isOn: ((id: MenuEntryId) => boolean) | null = null;
  /** [front-cards] The Session card opened (Main closes the other cards). */
  onSessionOpened: (() => void) | null = null;

  private deps: RadialMenuDeps;
  private root: SceneObject;
  private launcher: Button;
  private wheel: SceneObject;
  private entries: { id: MenuEntryId; button: Button; label: Text; object: SceneObject; plate: RoundedRectangle; on: boolean }[] = [];
  private sessionCard: ThinkingGlassesInfoCard;

  private open = false;
  private sessionOpen = false;
  /** Time the wheel opened: a pinch has to start after it to select anything. */
  private openedAt = -1;
  private armed: { [id: string]: boolean } = {};
  private highlighted = "";
  private placed = false;
  private selectCounts: { [id: string]: number } = {};

  private modeLabel = "";
  private activeMode: "replay" | "live" = "replay";
  private connection = "";

  constructor(deps: RadialMenuDeps) {
    this.deps = deps;
    // A scene root created at runtime comes last in the hierarchy, so the menu draws after
    // (over) the city, its bubbles and cards; it is nearer than all of them anyway.
    const root = global.scene.createSceneObject("RadialMenu");
    root.layer = deps.parent.layer;
    this.root = root;

    // One canvas for the whole menu plane, pushed out to the reading distance.
    const plane = obj(root, "MenuPlane");
    plane.getTransform().setLocalPosition(new vec3(0, 0, -MENU_DISTANCE_CM));
    new CanvasController(plane).ensure(new vec2(DISPLAY_HALF_W_CM * 2, DISPLAY_HALF_H_CM * 2));
    const host = contentHost(plane);

    const icon = requireAsset("../Icons/menu.png") as Texture;
    const disc = obj(host, "MenuLauncherPlate");
    disc.getTransform().setLocalPosition(new vec3(LAUNCHER.x, LAUNCHER.y, -0.05));
    const discRect = makeCardRect(disc, LAUNCHER_VISUAL_CM, LAUNCHER_VISUAL_CM, { color: PLATE_FILL, border: true, cornerRadius: LAUNCHER_VISUAL_CM / 2 });
    discRect.borderSize = 0.08;
    discRect.borderColor = PLATE_BORDER;
    discRect.initialize();
    const made = addIconButton(host, icon, LAUNCHER_VISUAL_CM, () => this.toggle(), {
      variant: { shape: "Round", style: "Secondary" }, iconScale: 0.6,
    });
    made.button.sceneObject.name = "MenuLauncher";
    made.button.sceneObject.getTransform().setLocalPosition(new vec3(LAUNCHER.x, LAUNCHER.y, 0));
    // Small visible disc, larger invisible hit area.
    fitElementCollider(made.button, LAUNCHER_HIT_CM, LAUNCHER_HIT_CM);
    made.button.onInitialized.add(() => fitElementCollider(made.button, LAUNCHER_HIT_CM, LAUNCHER_HIT_CM));
    made.button.initialize();
    this.launcher = made.button;

    this.wheel = obj(host, "MenuWheel");
    for (let i = 0; i < ENTRIES.length; i++) {
      const entry = ENTRIES[i];
      const pos = entryCentre(i);
      // One holder per entry: its disc plate, its round button, its label; the holder grows under the pointer.
      const holder = obj(this.wheel, entry.name + "Holder");
      holder.getTransform().setLocalPosition(new vec3(pos.x, pos.y, 0));
      const plateObject = obj(holder, "Plate");
      plateObject.getTransform().setLocalPosition(new vec3(0, 0, -0.05));
      const plate = makeCardRect(plateObject, ENTRY_DISC_CM, ENTRY_DISC_CM, { color: PLATE_FILL, border: true, cornerRadius: ENTRY_DISC_CM / 2 });
      plate.borderSize = 0.08;
      plate.borderColor = PLATE_BORDER;
      plate.initialize();
      const b = addIconButton(holder, entry.icon, ENTRY_DISC_CM, () => this.release(entry.id), {
        variant: { shape: "Round", style: "Ghost" }, iconScale: 0.55,
      });
      b.button.sceneObject.name = entry.name;
      fitElementCollider(b.button, ENTRY_HIT_CM, ENTRY_HIT_CM);
      b.button.onInitialized.add(() => fitElementCollider(b.button, ENTRY_HIT_CM, ENTRY_HIT_CM));
      // A dark plate under each label keeps it readable over a bright desk or room.
      const labelY = ENTRY_DISC_CM / 2 + LABEL_GAP + LABEL_H / 2;
      const tagObject = obj(holder, "LabelPlate");
      tagObject.getTransform().setLocalPosition(new vec3(0, labelY, -0.05));
      const tag = makeCardRect(tagObject, labelPlateWidth(entry.label), LABEL_H, { color: PLATE_FILL, border: false, cornerRadius: LABEL_H / 2 });
      tag.initialize();
      const label = dynamicText(holder, entry.label, "Caption", LABEL_W, LABEL_H, TEXT_OFF);
      applyTextRole(label, "Caption", LABEL_DISTANCE_CM);
      label.getSceneObject().name = entry.name + "Label";
      label.getSceneObject().getTransform().setLocalPosition(new vec3(0, labelY, 0.05));
      b.button.onTriggerDown.add(() => this.press(entry.id));
      b.button.onHoverEnter.add(() => this.setHighlighted(entry.id));
      b.button.onHoverExit.add(() => {
        if (this.highlighted === entry.id) this.setHighlighted("");
      });
      b.button.initialize();
      this.entries.push({ id: entry.id, button: b.button, label: label, object: holder, plate: plate, on: false });
    }
    this.wheel.enabled = false;

    // The Session card: mode, connection, Start Replay / Go Live.
    const cardHolder = obj(root, "SessionHolder");
    cardHolder.getTransform().setLocalPosition(new vec3(0, 0, -MENU_DISTANCE_CM + 0.2));
    this.sessionCard = new ThinkingGlassesInfoCard(cardHolder, "SessionCard", {
      width: SESSION_W, rows: 2, buttons: 2, viewDistanceCm: 70, rowLines: 2,
      citySized: false, // head-locked with the menu: the same size in both city sizes
    });
    this.sessionCard.onClose = () => this.setSessionOpen(false);
    this.sessionCard.onButton = (id) => {
      if (id === "replay" && this.onStartReplay) this.onStartReplay();
      else if (id === "live" && this.onGoLive) this.onGoLive();
    };
    this.setLayer(root, root.layer);
  }

  // ---- State pushed by Main ----------------------------------------------------------

  /** The session's mode and what to say about it ("Replay", "Live: connecting..." ...). */
  setSession(modeLabel: string, activeMode: "replay" | "live", connection: string): void {
    this.modeLabel = modeLabel;
    this.activeMode = activeMode;
    this.connection = connection;
    if (this.sessionOpen) this.renderSession();
  }

  getModeLabelText(): string {
    return this.modeLabel;
  }

  // ---- Open / close --------------------------------------------------------------------

  toggle(): void {
    if (this.open || this.sessionOpen) this.close();
    else this.openWheel();
  }

  openWheel(): void {
    if (this.open) return;
    this.setSessionOpen(false);
    this.open = true;
    this.openedAt = getTime();
    this.armed = {};
    this.setHighlighted("");
    this.renderEntries();
    this.wheel.enabled = true;
  }

  close(): void {
    this.open = false;
    this.armed = {};
    this.setHighlighted("");
    this.wheel.enabled = false;
    this.setSessionOpen(false);
  }

  isOpen(): boolean {
    return this.open;
  }

  isSessionOpen(): boolean {
    return this.sessionOpen;
  }

  /** Entry that is highlighted under the pointer, "" when none. */
  getHighlighted(): string {
    return this.highlighted;
  }

  /** How many times an entry's action ran. */
  getSelectCount(id: MenuEntryId): number {
    return this.selectCounts[id] || 0;
  }

  getSessionCard(): ThinkingGlassesInfoCard {
    return this.sessionCard;
  }

  getRoot(): SceneObject {
    return this.root;
  }

  /** World position of the launcher's centre. */
  getLauncherWorld(): vec3 {
    return this.launcher.sceneObject.getTransform().getWorldPosition();
  }

  /** Each entry's disc and label as one world rectangle (centre, half width, half height), for bounds checks. */
  getEntryWorldRects(): { id: string; centre: vec3; right: vec3; up: vec3 }[] {
    const out: { id: string; centre: vec3; right: vec3; up: vec3 }[] = [];
    const top = ENTRY_DISC_CM / 2 + LABEL_GAP + LABEL_H;
    const bottom = -ENTRY_DISC_CM / 2;
    const halfW = Math.max(ENTRY_DISC_CM, LABEL_W) / 2;
    for (let i = 0; i < this.entries.length; i++) {
      const t = this.entries[i].object.getTransform();
      const rot = t.getWorldRotation();
      const s = t.getWorldScale().x;
      const up = rot.multiplyVec3(vec3.up());
      out.push({
        id: this.entries[i].id,
        centre: t.getWorldPosition().add(up.uniformScale(((top + bottom) / 2) * s)),
        right: rot.multiplyVec3(vec3.right()).uniformScale(halfW * s),
        up: up.uniformScale(((top - bottom) / 2) * s),
      });
    }
    return out;
  }

  /** Wheel geometry in the menu plane (cm): launcher centre and each entry's centre. */
  getWheelLayout(): { launcher: vec2; entries: vec2[] } {
    const entries: vec2[] = [];
    for (let i = 0; i < ENTRIES.length; i++) entries.push(entryCentre(i));
    return { launcher: LAUNCHER, entries: entries };
  }

  // ---- Frame ----------------------------------------------------------------------------

  update(dt: number): void {
    const cam = this.deps.camera.getTransform();
    const t = this.root.getTransform();
    t.setWorldPosition(cam.getWorldPosition());
    const target = cam.getWorldRotation();
    if (!this.placed) {
      t.setWorldRotation(target);
      this.placed = true;
    } else {
      const k = 1 - Math.exp(-FOLLOW_RATE * Math.max(0, dt));
      t.setWorldRotation(quat.slerp(t.getWorldRotation(), target, k));
    }
    if (this.open) this.renderEntries();
  }

  // ---- Selection ------------------------------------------------------------------------

  /** A pinch began on an entry: it counts only if it began after the wheel opened. */
  private press(id: MenuEntryId): void {
    if (!this.open) return;
    if (getTime() > this.openedAt) this.armed[id] = true;
  }

  private release(id: MenuEntryId): void {
    if (!this.open || !this.armed[id]) return;
    this.armed = {};
    this.select(id);
  }

  /** Run an entry's action once and collapse the wheel (also the test hook for the same path). */
  select(id: MenuEntryId): void {
    this.selectCounts[id] = (this.selectCounts[id] || 0) + 1;
    this.open = false;
    this.setHighlighted("");
    this.wheel.enabled = false;
    if (id === "session") {
      this.setSessionOpen(true);
      return;
    }
    if (this.onSelect) this.onSelect(id);
  }

  private setHighlighted(id: string): void {
    if (this.highlighted === id) return;
    this.highlighted = id;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      const hot = e.id === id;
      e.object.getTransform().setLocalScale(vec3.one().uniformScale(hot ? HOVER_SCALE : 1));
      e.plate.backgroundColor = hot ? PLATE_HOVER : PLATE_FILL;
    }
    this.renderEntries();
  }

  private renderEntries(): void {
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      const on = e.id === "session" ? this.sessionOpen : !!(this.isOn && this.isOn(e.id));
      e.on = on;
      e.label.textFill.color = e.id === this.highlighted ? TEXT_HOVER : on ? TEXT_ON : TEXT_OFF;
    }
  }

  // ---- Session card -----------------------------------------------------------------------

  /** [front-cards] Close the Session card only (another card is opening). */
  closeSession(): void {
    if (this.sessionOpen) this.setSessionOpen(false);
  }

  private setSessionOpen(open: boolean): void {
    const opening = open && !this.sessionOpen; // [front-cards]
    this.sessionOpen = open;
    if (opening && this.onSessionOpened) this.onSessionOpened(); // [front-cards] one card at a time
    if (open) {
      this.renderSession();
    } else if (this.sessionCard.isOpen()) {
      this.sessionCard.hide();
    }
  }

  private renderSession(): void {
    const rows = [{ text: this.modeLabel || "Replay", accent: true }];
    rows.push({
      text: this.connection || (this.activeMode === "live" ? "Following the bridge" : "A recorded session, played on the glasses"),
      accent: false,
    });
    this.sessionCard.show({
      title: "Session",
      rows: rows,
      buttons: [
        { id: "replay", label: "Start Replay" },
        { id: "live", label: "Go Live" },
      ],
    });
    // Centred above the launcher.
    this.sessionCard.setLocalPose(new vec3(LAUNCHER.x, LAUNCHER.y + LAUNCHER_VISUAL_CM / 2 + SESSION_BOTTOM_GAP, 0));
  }

  private setLayer(o: SceneObject, layer: LayerSet): void {
    o.layer = layer;
    for (let i = 0; i < o.getChildrenCount(); i++) this.setLayer(o.getChild(i), layer);
  }
}

/** Width of the plate under a label: the text's rough width at the label size, plus padding. */
function labelPlateWidth(text: string): number {
  return Math.min(LABEL_W, 0.25 * text.length + 0.9);
}

/**
 * Centre of entry `i` on the wheel, in the menu plane (cm): on a half circle of
 * WHEEL_RADIUS_CM above the launcher, WHEEL_STEP_DEG apart, first entry on the left (180 deg),
 * the middle one straight up (90 deg), the last on the right (0 deg).
 */
function entryCentre(i: number): vec2 {
  const deg = 90 - (i - (ENTRIES.length - 1) / 2) * WHEEL_STEP_DEG;
  const a = (deg * Math.PI) / 180;
  return new vec2(LAUNCHER.x + WHEEL_RADIUS_CM * Math.cos(a), LAUNCHER.y + WHEEL_RADIUS_CM * Math.sin(a));
}
