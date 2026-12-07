/**
 * ThinkingGlassesPedestal - the project's 3D output on a small plinth to the right of
 * the city: the exported model (a .glb, or a self-contained .gltf, served by the bridge),
 * scaled to desk size, turning slowly, with a plate that says what it is.
 *
 * Owns: the plinth, the loaded model, and the plate (file, version, status, source project).
 *
 * Expects: model_update side events (handle), update() every frame, a function that turns
 * city-local positions into world ones, and the feed's file base for loading.
 *
 * Honesty rules: version/url in the event always name the last good file. A missing,
 * broken or too-large file, or one that fails to load here, keeps the last good model on
 * the plinth and the plate says why. With nothing ever loaded, the plinth holds an empty
 * frame and the plate says "No 3D output yet".
 *
 * It never renders or captures the target project: it shows the file the project made,
 * and the plate names that project, so it can't be mistaken for Thinking Glasses itself.
 *
 * Handling: the model can be picked up (InteractionKit InteractableManipulation): one hand
 * moves it anywhere (and turns it with a direct grab), two hands scale and turn it, within
 * SCALE_MIN..SCALE_MAX of its fitted size. It rises a little while held and its turntable
 * spin pauses; released near the plinth it is put back (upright, spinning again), elsewhere it
 * stays where it was left. The plate has -/+ (size by pinches, for one hand or the Preview's
 * mouse) and Reset (back on the plinth at the fitted size). A new version of the same model
 * keeps the placement; a different model (another file or project) starts on the plinth.
 *
 * Hierarchy: Pedestal (city-local) > PedestalGrab (the manipulated root; scale 1 = fitted size)
 * > PedestalSpinner (turntable, lift, pop) > PedestalModel_vN (fitted) and PedestalPick (the
 * collider + Interactable + manipulation, sized to the fitted model).
 */

import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import { InteractableManipulation } from "InteractionKit.lspkg/Components/Interaction/InteractableManipulation/InteractableManipulation";
import { MeshPart, Palette, RGBA, makeChild } from "./Meshes/MeshKit";
import { ModelUpdateEvent } from "./ThinkingGlassesProtocol";
import { InfoButton, InfoRow, ThinkingGlassesInfoCard } from "./ThinkingGlassesInfoCard";
import { CITY_W } from "./ThinkingGlassesCityLayout";

const gltfMaterial = requireAsset("../Materials/PedestalGltf.mat") as Material;

/** Centre of the plinth's footprint, city-local cm: right of the city, clear of the settings card (z 8, y >= 17) and the railway (z -17). */
export const PEDESTAL_LOCAL = new vec3(CITY_W / 2 + 4.5, 0, 1);
const PLINTH_HW = 3;
const PLINTH_H = 3;
const CAP_HW = 3.5;
const CAP_H = 0.6;
const TOP_Y = PLINTH_H + CAP_H;
/** The model's largest side after fitting, cm. */
export const MODEL_FIT_CM = 8;
const SPIN_RAD_PER_SEC = 0.35;
const APPEAR_SEC = 0.45;
/** The plate floats over the model. */
const PLATE_OFFSET = new vec3(-3, PLINTH_H + MODEL_FIT_CM + 6, -1); // above the model, never in front of it
const PLATE_W = 12; // was 11: room for the three size buttons

/** The user's size relative to the fitted size (MODEL_FIT_CM): the manipulation and -/+ stay inside. */
export const SCALE_MIN = 0.5;
export const SCALE_MAX = 6;
/** One -/+ pinch multiplies or divides the size by this. */
export const SCALE_STEP = 1.25;
/** Released this close (cm, pedestal-local) to its place on the plinth, the model is put back. */
export const HOME_SNAP_CM = 4;
/** Where the model stands on the plinth, pedestal-local. */
const HOME_LOCAL = new vec3(0, TOP_Y, 0);
/** How far the model rises inside its handle while held, cm. */
const LIFT_CM = 1.2;
const LIFT_RATE = 10;
/** Thinnest side of the grab box, cm: a flat model is still easy to pinch. */
const PICK_MIN_CM = 1.5;

const PLINTH_COLOR: RGBA = Palette.paleGrey;
const CAP_COLOR: RGBA = Palette.skyBlue;
const FRAME_COLOR: RGBA = [0.42, 0.76, 1.0, 0.9];

export interface PedestalDeps {
  cityRoot: SceneObject;
  uiRoot: SceneObject;
  /** Unlit vertex-colour material for the plinth. */
  material: Material;
  camera: SceneObject;
  toWorld: (cityLocal: vec3) => vec3;
  /** "http://127.0.0.1:8787" or "" with no live companion. */
  getFileBase: () => string;
  isLive: () => boolean;
}

export class ThinkingGlassesPedestal {
  /** The plate's close button was pinched. */
  onClose: (() => void) | null = null;

  private deps: PedestalDeps;
  private root: SceneObject;
  /** The manipulated root: where the user put the model, its turn and its size (1 = fitted). */
  private grab: SceneObject;
  private spinner: SceneObject;
  /** Collider + Interactable + manipulation, sized to the fitted model (disabled with no model). */
  private pick: SceneObject;
  private pickCollider: ColliderComponent;
  private pickSize: vec3 = vec3.zero();
  private manipulation: InteractableManipulation | null = null;
  /** Held by a hand (or the Preview's mouse) right now. */
  private held: boolean = false;
  /** On the plinth (spinning when not held); false once it was left somewhere else. */
  private atHome: boolean = true;
  private lift: number = 0;
  /** Which model the placement belongs to: a different one starts on the plinth. */
  private shownKey: string = "";
  private emptyFrame: SceneObject;
  private plate: ThinkingGlassesInfoCard;
  private open: boolean = false;
  private angle: number = 0;
  private local: vec3 = PEDESTAL_LOCAL;

  private remoteMedia: RemoteMediaModule = require("LensStudio:RemoteMediaModule");
  private internet: InternetModule = require("LensStudio:InternetModule");

  private event: ModelUpdateEvent | null = null;
  private model: SceneObject | null = null;
  private shownVersion: number = 0;
  private shownFile: string = "";
  private loadingVersion: number = 0;
  /** Why the newest version could not be shown here ("" when it was, or none was tried). */
  private loadError: string = "";
  private loadErrorVersion: number = 0;
  private appearT: number = 0;
  private appearAnimated: boolean = false;

  constructor(deps: PedestalDeps) {
    this.deps = deps;
    this.root = makeChild(deps.cityRoot, "Pedestal");
    this.root.getTransform().setLocalPosition(PEDESTAL_LOCAL);
    this.buildPlinth();
    this.grab = makeChild(this.root, "PedestalGrab");
    this.grab.getTransform().setLocalPosition(HOME_LOCAL);
    this.spinner = makeChild(this.grab, "PedestalSpinner");
    this.pick = makeChild(this.spinner, "PedestalPick");
    this.pickCollider = this.buildHandle();
    this.pick.enabled = false;
    this.emptyFrame = this.buildEmptyFrame();
    this.root.enabled = false;

    this.plate = new ThinkingGlassesInfoCard(deps.uiRoot, "ModelPlate", { width: PLATE_W, rows: 3, buttons: 3, viewDistanceCm: 80 });
    this.plate.onClose = () => {
      if (this.onClose) this.onClose();
      else this.setOpen(false);
    };
    this.plate.onButton = (id) => {
      if (id === "smaller") this.nudgeScale(-1);
      else if (id === "bigger") this.nudgeScale(1);
      else if (id === "reset" && !this.held) this.resetPlacement();
    };
  }

  /**
   * The grab handle: a box collider, an Interactable and InteractionKit's manipulation, which
   * moves / turns / scales PedestalGrab (not the pick itself). Scale limits are relative to the
   * grab's scale when the root is set (1 = fitted size).
   */
  private buildHandle(): ColliderComponent {
    const collider = this.pick.createComponent("Physics.ColliderComponent") as ColliderComponent;
    const box = Shape.createBoxShape();
    box.size = new vec3(PICK_MIN_CM, PICK_MIN_CM, PICK_MIN_CM);
    collider.shape = box;
    const interactable = this.pick.createComponent(Interactable.getTypeName()) as Interactable;
    // A drag starts as soon as the pinch does (no dead zone before the model follows).
    interactable.enableInstantDrag = true;
    try {
      const manipulation = this.pick.createComponent(InteractableManipulation.getTypeName()) as InteractableManipulation;
      manipulation.setManipulateRoot(this.grab.getTransform());
      manipulation.setNewInteractable(interactable);
      manipulation.setCanTranslate(true);
      // Stretch Z multiplies hand depth motion (up to 12x far away): a desk object would fly off.
      manipulation.enableStretchZ = false;
      manipulation.setCanRotate(true);
      manipulation.setCanScale(true);
      manipulation.minimumScaleFactor = SCALE_MIN;
      manipulation.maximumScaleFactor = SCALE_MAX;
      manipulation.onManipulationStart.add(() => this.onGrabbed());
      manipulation.onManipulationEnd.add(() => this.onReleased());
      this.manipulation = manipulation;
    } catch (err) {
      // Without it the model still shows and -/+ / Reset still work; say why it cannot be moved.
      print("[ThinkingGlasses] the 3D output cannot be picked up: " + err);
      this.manipulation = null;
    }
    return collider;
  }

  // ---- Public --------------------------------------------------------------------

  handle(e: ModelUpdateEvent): void {
    const firstSight = !this.event;
    this.event = e;
    if (e.version > 0 && e.url && e.version !== this.shownVersion && e.version !== this.loadingVersion && e.version > this.loadErrorVersion) {
      // A replayed snapshot rebuilds the pedestal quietly; a new version arriving now pops in.
      this.load(e.version, e.url, e.file, !e.replayed && !firstSight);
    }
    this.render();
  }

  setOpen(open: boolean): void {
    const opening = open && !this.open;
    this.open = open;
    this.root.enabled = open;
    // Something may have arrived while the pedestal was closed and not connected yet.
    if (open && this.event && this.event.version > this.shownVersion && this.event.version !== this.loadingVersion && this.event.version > this.loadErrorVersion) {
      this.load(this.event.version, this.event.url, this.event.file, false);
    }
    this.render();
    if (opening) this.posePlate();
  }

  /**
   * The city's width (CityRoot-local cm; 35 on the desk): the plinth keeps the
   * same distance right of the right edge. Re-poses the open plate (the city may
   * also have moved).
   */
  setCityWidth(widthCm: number): void {
    this.local = new vec3(widthCm / 2 + 4.5, PEDESTAL_LOCAL.y, PEDESTAL_LOCAL.z);
    this.root.getTransform().setLocalPosition(this.local);
    if (this.open) this.posePlate();
  }

  /** Where the plinth stands, CityRoot-local (test surface). */
  getLocalPosition(): vec3 {
    return this.local;
  }

  isOpen(): boolean {
    return this.open;
  }

  /** A new session: what stood here belonged to the old one. */
  reset(): void {
    this.event = null;
    this.dropModel();
    this.shownVersion = 0;
    this.shownFile = "";
    this.loadingVersion = 0;
    this.loadError = "";
    this.loadErrorVersion = 0;
    this.shownKey = "";
    this.resetPlacement();
    this.syncPick();
    this.render();
  }

  update(dt: number): void {
    if (!this.open) return;
    // The turntable turns only while the model stands on the plinth and nobody holds it.
    if (this.isSpinning()) this.angle = (this.angle + SPIN_RAD_PER_SEC * dt) % (Math.PI * 2);
    this.lift += ((this.held ? LIFT_CM : 0) - this.lift) * Math.min(1, dt * LIFT_RATE);
    let s = 1;
    if (this.appearT > 0) {
      this.appearT = Math.max(0, this.appearT - dt);
      const u = 1 - this.appearT / APPEAR_SEC;
      s = 1 + 0.12 * Math.sin(u * Math.PI) - (1 - u) * (1 - u) * 0.6; // grows in with a small overshoot
    }
    const t = this.spinner.getTransform();
    t.setLocalPosition(new vec3(0, this.lift, 0));
    t.setLocalRotation(quat.angleAxis(this.angle, vec3.up()));
    t.setLocalScale(new vec3(s, s, s));
    // The plate stays above the model as it grows (a 6x model would swallow its own - / Reset).
    const rise = MODEL_FIT_CM * (Math.max(1, this.getUserScale()) - 1);
    if (Math.abs(rise - this.plateRise) > 0.5 && this.plate.isOpen()) {
      this.plateRise = rise;
      this.posePlate();
    }
  }

  private plateRise: number = 0;

  private posePlate(): void {
    const at = this.local.add(PLATE_OFFSET).add(new vec3(0, this.plateRise, 0));
    this.plate.setPose(this.deps.toWorld(at), this.deps.camera.getTransform().getWorldPosition());
  }

  // ---- Handling ---------------------------------------------------------------------

  /** Picked up: it rises a little and stops turning. */
  private onGrabbed(): void {
    this.held = true;
    this.atHome = false;
    this.render();
  }

  /** Let go: near the plinth it is put back (upright, turning again); elsewhere it stays. */
  private onReleased(): void {
    if (!this.held) return;
    this.held = false;
    const g = this.grab.getTransform();
    if (g.getLocalPosition().distance(HOME_LOCAL) <= HOME_SNAP_CM) {
      g.setLocalPosition(HOME_LOCAL);
      g.setLocalRotation(quat.quatIdentity());
      this.atHome = true;
    }
    this.render();
  }

  /** One -/+ step of the size (relative to the fitted size), inside SCALE_MIN..SCALE_MAX. */
  nudgeScale(direction: number): void {
    if (!this.hasModel() || direction === 0) return;
    const now = this.getUserScale();
    const next = Math.max(SCALE_MIN, Math.min(SCALE_MAX, direction > 0 ? now * SCALE_STEP : now / SCALE_STEP));
    this.grab.getTransform().setLocalScale(new vec3(next, next, next));
    this.render();
  }

  /** Back on the plinth, upright, at the fitted size, turning. */
  resetPlacement(): void {
    const g = this.grab.getTransform();
    g.setLocalPosition(HOME_LOCAL);
    g.setLocalRotation(quat.quatIdentity());
    g.setLocalScale(vec3.one());
    this.held = false;
    this.atHome = true;
    this.lift = 0;
    this.render();
  }

  /** The grab box follows the fitted model; nothing to grab without one. */
  private syncPick(): void {
    const has = this.hasModel();
    if (this.pick.enabled !== has) this.pick.enabled = has;
  }

  /** Size the grab box to the fitted model (w x h x d cm, standing on the spinner's origin). */
  private fitPick(w: number, h: number, d: number): void {
    const size = new vec3(Math.max(PICK_MIN_CM, w), Math.max(PICK_MIN_CM, h), Math.max(PICK_MIN_CM, d));
    const box = Shape.createBoxShape();
    box.size = size;
    this.pickCollider.shape = box;
    this.pick.getTransform().setLocalPosition(new vec3(0, h / 2, 0));
    this.pickSize = size;
  }

  // ---- Test surface ----------------------------------------------------------------

  getPlateTitle(): string {
    return this.plate.isOpen() ? this.plate.getTitle() : "";
  }
  getPlateRows(): string[] {
    return this.plate.isOpen() ? this.plate.getRowTexts() : [];
  }
  /** Version of the model on the plinth (0 = none). */
  getShownVersion(): number {
    return this.shownVersion;
  }
  getLoadingVersion(): number {
    return this.loadingVersion;
  }
  hasModel(): boolean {
    return !!this.model && !isNull(this.model);
  }
  /** Whether the last model that appeared did so with the pop (false for a replayed snapshot). */
  wasLastAppearAnimated(): boolean {
    return this.appearAnimated;
  }
  /** The model's fitted size (largest side, cm, in city units); 0 without a model. */
  getModelSizeCm(): number {
    if (!this.hasModel()) return 0;
    const b = this.boundsIn(this.model!, this.spinner);
    if (!b) return 0;
    const e = b.max.sub(b.min);
    return Math.max(e.x, e.y, e.z);
  }
  getRoot(): SceneObject {
    return this.root;
  }
  getModelObject(): SceneObject | null {
    return this.hasModel() ? this.model : null;
  }
  /** A plain box of the given size (cm) with its centre at its origin, to stand in for a loaded model in tests. */
  makeStandInForTest(name: string, w: number, h: number, d: number): SceneObject {
    const o = global.scene.createSceneObject(name);
    const part = new MeshPart();
    part.box(0, 0, 0, w / 2, h / 2, d / 2, Palette.coral);
    part.attachTo(o, this.deps.material);
    return o;
  }
  /** Pretend a version finished loading as a model (for tests without a companion): shows `obj` as that version. */
  showLoadedForTest(version: number, file: string, obj: SceneObject, animate: boolean): void {
    this.place(version, file, obj, animate);
  }
  /** The user's size relative to the fitted size (1 = fitted, MODEL_FIT_CM). */
  getUserScale(): number {
    return this.grab.getTransform().getLocalScale().x;
  }
  isHeld(): boolean {
    return this.held;
  }
  /** Standing on the plinth (not left somewhere else). */
  isAtHome(): boolean {
    return this.atHome;
  }
  /** The idle turntable turns now (on the plinth, not held). */
  isSpinning(): boolean {
    return this.atHome && !this.held;
  }
  /** Turntable angle, radians. */
  getSpinAngle(): number {
    return this.angle;
  }
  /** Where the model stands (the grab handle's origin: the model's bottom centre), world cm. */
  getModelWorldPosition(): vec3 {
    return this.grab.getTransform().getWorldPosition();
  }
  /** Where it stands on the plinth, world cm. */
  getHomeWorldPosition(): vec3 {
    return this.root.getTransform().getWorldTransform().multiplyPoint(HOME_LOCAL);
  }
  getModelWorldRotation(): quat {
    return this.grab.getTransform().getWorldRotation();
  }
  /** The object carrying the collider, Interactable and manipulation (enabled only with a model). */
  getPickObject(): SceneObject {
    return this.pick;
  }
  getPickInteractable(): Interactable | null {
    return this.pick.getComponent(Interactable.getTypeName()) as Interactable | null;
  }
  getManipulation(): InteractableManipulation | null {
    return this.manipulation;
  }
  /** Size of the grab box, cm in the model's fitted frame. */
  getPickSize(): vec3 {
    return this.pickSize;
  }
  /** Test hook: what a hand does, without a hand - pick it up, carry it to `world`, let go. */
  moveForTest(world: vec3, release: boolean): void {
    if (!this.held) this.onGrabbed();
    this.grab.getTransform().setWorldPosition(world);
    if (release) this.onReleased();
  }
  /** Test hook: let go of a model held with moveForTest(…, false). */
  releaseForTest(): void {
    this.onReleased();
  }
  /** Pretend loading a version failed here (for tests). */
  failLoadForTest(version: number, message: string): void {
    this.loadingVersion = 0;
    this.loadError = message;
    this.loadErrorVersion = version;
    this.render();
  }

  // ---- Loading ----------------------------------------------------------------------

  private load(version: number, url: string, file: string, animate: boolean): void {
    const base = this.deps.getFileBase();
    if (!base || !this.open) return; // tried again when the pedestal opens
    this.loadingVersion = version;
    const fail = (message: string) => {
      if (this.loadingVersion === version) this.loadingVersion = 0;
      print("[ThinkingGlasses] model v" + version + " did not load: " + message);
      this.loadError = message || "could not load";
      this.loadErrorVersion = version;
      this.render();
    };
    try {
      const resource = this.internet.makeResourceFromUrl(base + url);
      this.remoteMedia.loadResourceAsGltfAsset(
        resource,
        (asset) => {
          if (version < this.shownVersion) {
            if (this.loadingVersion === version) this.loadingVersion = 0;
            return; // a newer model is already up
          }
          const holder = makeChild(this.spinner, "PedestalModel_v" + version);
          const settings = GltfSettings.create();
          settings.convertMetersToCentimeters = true;
          try {
            asset.tryInstantiateAsync(
              holder,
              gltfMaterial,
              () => {
                if (this.loadingVersion === version) this.loadingVersion = 0;
                if (version < this.shownVersion) {
                  holder.destroy();
                  return;
                }
                this.place(version, file, holder, animate);
              },
              (message) => {
                holder.destroy();
                fail("the model could not be built: " + message);
              },
              () => {},
              settings
            );
          } catch (err) {
            holder.destroy();
            fail("the model could not be built: " + err);
          }
        },
        (message) => fail(message)
      );
    } catch (err) {
      fail("could not be requested: " + err);
    }
  }

  /** Put a built model on the plinth: fitted, grounded, replacing the old one. */
  private place(version: number, file: string, holder: SceneObject, animate: boolean): void {
    if (holder.getParent() === null || !holder.getParent().isSame(this.spinner)) holder.setParent(this.spinner);
    setLayerDeep(holder, this.deps.cityRoot.layer);
    const t = holder.getTransform();
    t.setLocalPosition(vec3.zero());
    t.setLocalRotation(quat.quatIdentity());
    t.setLocalScale(vec3.one());
    const spinT = this.spinner.getTransform();
    const keepRot = spinT.getLocalRotation();
    const keepScale = spinT.getLocalScale();
    spinT.setLocalRotation(quat.quatIdentity());
    spinT.setLocalScale(vec3.one());
    const b = this.boundsIn(holder, this.spinner);
    spinT.setLocalRotation(keepRot);
    spinT.setLocalScale(keepScale);
    if (!b) {
      holder.destroy();
      this.loadError = "the file has no visible meshes";
      this.loadErrorVersion = version;
      this.render();
      return;
    }
    const size = b.max.sub(b.min);
    const largest = Math.max(size.x, size.y, size.z);
    const s = largest > 1e-5 ? MODEL_FIT_CM / largest : 1;
    const center = b.min.add(b.max).uniformScale(0.5);
    // Centred over the plinth, its lowest point on the cap.
    t.setLocalScale(new vec3(s, s, s));
    t.setLocalPosition(new vec3(-center.x * s, -b.min.y * s, -center.z * s));

    // A new version of the same model keeps where the user put it and its size; another model starts on the plinth.
    const key = this.modelKey(file);
    if (this.shownKey && key !== this.shownKey && !this.held) this.resetPlacement();
    this.shownKey = key;

    this.dropModel();
    this.model = holder;
    this.fitPick(size.x * s, size.y * s, size.z * s);
    this.syncPick();
    this.shownVersion = version;
    this.shownFile = file;
    if (this.loadErrorVersion <= version) {
      this.loadError = "";
      this.loadErrorVersion = 0;
    }
    this.appearAnimated = animate;
    this.appearT = animate ? APPEAR_SEC : 0;
    this.render();
  }

  /** "<project>/<path>" of the model being placed (the file name when the event names no path). */
  private modelKey(file: string): string {
    const e = this.event;
    const path = e && e.file === file && e.path ? e.path : file;
    return (e ? e.repo : "") + "/" + path;
  }

  private dropModel(): void {
    if (this.model && !isNull(this.model)) this.model.destroy();
    this.model = null;
  }

  /** Axis-aligned bounds of every mesh under `obj`, in `space`'s local coordinates. */
  private boundsIn(obj: SceneObject, space: SceneObject): { min: vec3; max: vec3 } | null {
    const toSpace = space.getTransform().getInvertedWorldTransform();
    let min: vec3 | null = null;
    let max: vec3 | null = null;
    const visit = (o: SceneObject) => {
      const visuals = o.getComponents("Component.BaseMeshVisual") as BaseMeshVisual[];
      if (visuals.length > 0) {
        const m = toSpace.mult(o.getTransform().getWorldTransform());
        for (let i = 0; i < visuals.length; i++) {
          const lo = visuals[i].localAabbMin();
          const hi = visuals[i].localAabbMax();
          if (!lo || !hi || hi.x < lo.x) continue;
          for (let c = 0; c < 8; c++) {
            const p = m.multiplyPoint(new vec3(c & 1 ? hi.x : lo.x, c & 2 ? hi.y : lo.y, c & 4 ? hi.z : lo.z));
            min = min ? vec3.min(min, p) : p;
            max = max ? vec3.max(max, p) : p;
          }
        }
      }
      for (let i = 0; i < o.getChildrenCount(); i++) visit(o.getChild(i));
    };
    visit(obj);
    return min && max ? { min: min, max: max } : null;
  }

  // ---- Plate --------------------------------------------------------------------------

  private statusRows(): { text: string; accent?: boolean; dim?: boolean }[] {
    const e = this.event;
    const shown = this.shownVersion > 0 ? "version " + this.shownVersion : "";
    const showing = shown ? "Showing " + shown + ". " : "";
    if (!e) {
      return [
        { text: "No 3D output yet", accent: true },
        { text: this.deps.isLive() ? "Waiting for the companion…" : "Replay has no project model. Go Live to see it.", dim: true },
      ];
    }
    const source = (e.repo ? "From " + e.repo : "From the project") + (e.path ? " · " + e.path : "");
    if (!e.configured) {
      return [
        { text: "No 3D output yet", accent: true },
        { text: e.error ? e.error : "Name one in .thinking-glasses.json: \"model\": \"out/thing.glb\"", dim: true },
      ];
    }
    let status = "";
    let accent = false;
    if (e.state === "missing") {
      status = shown ? "File is gone. " + showing.trim() : "No 3D output yet: waiting for " + (e.path || e.file);
      accent = !!shown;
    } else if (e.state === "too_large") {
      status = showing + "New file too large: " + (e.error || formatSize(e.size));
      accent = true;
    } else if (e.state === "error") {
      status = showing + "Can't show it: " + (e.error || "the file is not a usable model");
      accent = true;
    } else if (this.loadError && this.loadErrorVersion >= e.version) {
      status = showing + "Version " + this.loadErrorVersion + " did not load: " + this.loadError;
      accent = true;
    } else if (this.loadingVersion > 0) {
      status = shown ? "Loading version " + this.loadingVersion + "… showing " + shown : "Loading version " + this.loadingVersion + "…";
    } else if (e.version > 0 && this.shownVersion === e.version) {
      status = "Version " + e.version + " · " + formatSize(e.size);
    } else if (e.version > 0) {
      status = this.deps.getFileBase() ? "Version " + e.version + " ready to load" : showing + "Not connected: go Live to load version " + e.version;
    } else {
      status = "No 3D output yet";
    }
    return [{ text: status, accent: accent }, { text: source, dim: true }];
  }

  private render(): void {
    if (!this.open) {
      if (this.plate.isOpen()) this.plate.hide();
      return;
    }
    const has = this.hasModel();
    this.emptyFrame.enabled = !has;
    const e = this.event;
    const name = this.shownFile || (e ? e.file : "");
    const rows: InfoRow[] = this.statusRows();
    if (has) rows.push({ text: this.placementLine(), dim: true });
    const scale = this.getUserScale();
    const placed = !this.atHome || Math.abs(scale - 1) > 0.001;
    const buttons: InfoButton[] = [
      { id: "smaller", label: "−", disabled: !has || scale <= SCALE_MIN + 0.001 },
      { id: "bigger", label: "+", disabled: !has || scale >= SCALE_MAX - 0.001 },
      { id: "reset", label: "Reset", disabled: !has || !placed || this.held },
    ];
    this.plate.show({ title: "3D output" + (name ? " · " + name : ""), rows: rows, buttons: buttons });
  }

  /** What the user did with the model, or how to handle it. */
  private placementLine(): string {
    const scale = this.getUserScale();
    const size = Math.abs(scale - 1) > 0.001 ? "Size " + formatScale(scale) : "";
    if (this.held) return "Held" + (size ? " · " + size : "");
    if (!this.atHome) return "Moved off the plinth" + (size ? " · " + size : "") + ". Reset puts it back.";
    if (size) return size + " on the plinth";
    return "Pinch the model to move it; − / + to resize";
  }

  // ---- Geometry -------------------------------------------------------------------------

  private buildPlinth(): void {
    const part = new MeshPart();
    part.box(0, PLINTH_H / 2, 0, PLINTH_HW, PLINTH_H / 2, PLINTH_HW, PLINTH_COLOR);
    part.box(0, PLINTH_H + CAP_H / 2, 0, CAP_HW, CAP_H / 2, CAP_HW, CAP_COLOR);
    part.box(0, 0.2, 0, CAP_HW, 0.2, CAP_HW, CAP_COLOR); // foot
    part.attachTo(makeChild(this.root, "PedestalPlinth"), this.deps.material);
  }

  /** An empty wire cube where a model would stand: the plinth is waiting, not broken. */
  private buildEmptyFrame(): SceneObject {
    const part = new MeshPart();
    part.shade = false;
    const h = 2.8;
    const w = 0.07;
    const y0 = 0.1;
    for (let i = 0; i < 4; i++) {
      const sx = i & 1 ? h : -h;
      const sz = i & 2 ? h : -h;
      part.box(sx, y0 + h, sz, w, h, w, FRAME_COLOR); // uprights
    }
    for (let k = 0; k < 2; k++) {
      const y = y0 + k * 2 * h;
      part.box(0, y, -h, h, w, w, FRAME_COLOR);
      part.box(0, y, h, h, w, w, FRAME_COLOR);
      part.box(-h, y, 0, w, w, h, FRAME_COLOR);
      part.box(h, y, 0, w, w, h, FRAME_COLOR);
    }
    const frame = makeChild(this.root, "PedestalEmpty");
    frame.getTransform().setLocalPosition(new vec3(0, TOP_Y, 0));
    part.attachTo(frame, this.deps.material);
    return frame;
  }
}

function setLayerDeep(o: SceneObject, layer: LayerSet): void {
  o.layer = layer;
  for (let i = 0; i < o.getChildrenCount(); i++) setLayerDeep(o.getChild(i), layer);
}

/** "1.6×", "0.5×", "6×". */
function formatScale(s: number): string {
  const r = Math.round(s * 10) / 10;
  return (r % 1 === 0 ? r.toFixed(0) : r.toFixed(1)) + "×";
}

function formatSize(bytes: number): string {
  if (!(bytes > 0)) return "";
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}
