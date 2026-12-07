/**
 * ThinkingGlassesCityPlacement - where CityRoot is, how big it is drawn, and
 * the handle that moves it.
 *
 * Owns: CityRoot's world pose and scale for each city size, the pose the user
 * gave it by hand (per size, for the session only), the grab bar on the map's
 * front edge (Interactable + InteractionKit's InteractableManipulation, with
 * CityRoot as the manipulate root), the turn tab (Enlarged only), the world
 * objects that follow the city (the mode bar, the old dock if it is there),
 * and the best-effort floor probe.
 *
 * Placement:
 *  - Compact: the authored desk pose of CityRoot (on the virtual desk), unit scale.
 *  - Enlarged: on the floor straight ahead of the wearer, the near edge
 *    FLOOR_NEAR_EDGE_CM away, scaled by the profile's worldScale, front toward
 *    the wearer. The floor is the virtual room's floor (DeskRoot stands on it)
 *    unless WorldQuery reports a level surface well below the eye while the
 *    wearer looks down at it; with neither, FALLBACK_EYE_HEIGHT_CM below the eye.
 *    With the virtual desk (it stays visible): beyond the desk on the far side
 *    from the seat, near edge BEYOND_DESK_GAP_CM past the desk's far edge.
 *  - Grabbing the bar moves the city (both sizes; Enlarged can also be turned
 *    about Y with two hands or a direct grab, or a quarter-step with the turn
 *    tab). The new pose is kept per size for the session; resetPosition() puts
 *    the default back (Enlarged: in front of the wearer, where they are now).
 *
 * Everything under CityRoot (districts, figures, bubbles, chips, railway,
 * pedestal, overlays, effects, decor) follows by parenting. World-space things
 * posed from the city (cards, name plates) are re-posed by Main when
 * getPoseVersion() changes.
 *
 * Expects: construction after OnStart (Main.initialize), update() every frame.
 * Must not: touch city state or decide anything about what the city shows.
 */

import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import { InteractableManipulation, RotationAxis } from "InteractionKit.lspkg/Components/Interaction/InteractableManipulation/InteractableManipulation";
import { MeshPart, Palette, RGBA, makeChild, roundedCylinderProfile } from "./Meshes/MeshKit";
import { CitySize } from "./ThinkingGlassesStreetsLayout";
import {
  BEYOND_DESK_GAP_CM, FALLBACK_EYE_HEIGHT_CM, SizeProfile, floorCentre, floorYaw, remapCompactXZ, sizeProfile, uiHeightWorld,
} from "./ThinkingGlassesCitySize";

export const PlacementNames = {
  handle: "CityGrabBar",
  handleHover: "CityGrabBarHover",
  turnTab: "CityTurnTab",
};

const LOG = "[ThinkingGlassesCityPlacement] ";
const BAR_COLOR: RGBA = [0.55, 0.74, 1.0, 1];
const BAR_GRIP: RGBA = [0.9, 0.96, 1.0, 1];
const BAR_HOVER: RGBA = Palette.amberGlow;
const TURN_STEP_DEG = 45;
/** Seconds between floor probes while the Enlarged map waits for a real floor. */
const PROBE_PERIOD_SEC = 0.5;
/** A floor hit must be at least this far below the eye and face up. */
const PROBE_MIN_DROP_CM = 70;
const PROBE_MIN_NORMAL_Y = 0.85;

export interface PlacementDeps {
  cityRoot: SceneObject;
  camera: SceneObject;
  material: Material;
  /** The virtual desk stand-in: its y is the virtual room's floor; Enlarged stands beyond it. */
  deskRoot: SceneObject | null;
  /** CityRoot-local footprint of the city as laid out now. */
  getFootprint: () => { w: number; d: number };
}

interface Pose {
  pos: vec3;
  rot: quat;
}

interface Follower {
  object: SceneObject;
  /** Compact desk pose relative to CityRoot (CityRoot-local position, relative rotation). */
  local: vec3;
  rot: quat;
  scale: vec3;
}

export class ThinkingGlassesCityPlacement {
  private deps: PlacementDeps;
  private size: CitySize = "compact";
  private deskPose: Pose;
  private deskScale: vec3;
  /** Pose the user gave each size by hand; null = the default. */
  private userPose: { [size: string]: Pose | null } = { compact: null, enlarged: null };
  /** The Enlarged default, fixed when Enlarged is entered or reset (in front of the wearer then). */
  private floorPose: Pose | null = null;
  private floorY: number | null = null;
  private floorFromProbe: boolean = false;
  private handle: SceneObject | null = null;
  private handleHover: SceneObject | null = null;
  private manipulation: InteractableManipulation | null = null;
  private turnTab: SceneObject | null = null;
  private followers: Follower[] = [];
  private manipulating: boolean = false;
  private lastKey: string = "";
  private poseVersion: number = 0;
  private footprintKey: string = "";
  private session: HitTestSession | null = null;
  private probeT: number = 0;

  constructor(deps: PlacementDeps) {
    this.deps = deps;
    const t = deps.cityRoot.getTransform();
    this.deskPose = { pos: t.getWorldPosition(), rot: t.getWorldRotation() };
    this.deskScale = t.getWorldScale();
    this.footprintKey = this.footprintNow();
    this.startFloorSession();
    this.buildHandle();
    this.lastKey = this.transformKey();
  }

  // ---- Public ---------------------------------------------------------------

  /** Keep `object` at its current pose relative to the desk city, in every size and wherever the city is moved. */
  follow(object: SceneObject | null): void {
    if (!object || isNull(object)) return;
    for (let i = 0; i < this.followers.length; i++) if (this.followers[i].object === object) return;
    const inv = this.deps.cityRoot.getTransform().getInvertedWorldTransform();
    const t = object.getTransform();
    this.followers.push({
      object: object,
      local: inv.multiplyPoint(t.getWorldPosition()),
      rot: this.deskPose.rot.invert().multiply(t.getWorldRotation()),
      scale: t.getWorldScale(),
    });
  }

  getSize(): CitySize {
    return this.size;
  }

  getProfile(): SizeProfile {
    return sizeProfile(this.size);
  }

  /** Changes whenever CityRoot's pose or scale changed (by hand, by reset, by a size switch). */
  getPoseVersion(): number {
    return this.poseVersion;
  }

  /** True while the user's own pose (not the default) is in use for this size. */
  isMoved(): boolean {
    return !!this.userPose[this.size];
  }

  isManipulating(): boolean {
    return this.manipulating;
  }

  /** The grab bar (test surface: LEAF pinches it, or reads its world position). */
  getHandle(): SceneObject | null {
    return this.handle;
  }

  getTurnTab(): SceneObject | null {
    return this.turnTab;
  }

  getManipulation(): InteractableManipulation | null {
    return this.manipulation;
  }

  /** Where CityRoot stands by default in this size right now (world). */
  getDefaultPosition(): vec3 {
    return this.defaultPose().pos;
  }

  /** Floor height used by Enlarged, and whether WorldQuery found it (else the virtual floor / fallback). */
  getFloorInfo(): { y: number; fromProbe: boolean } {
    return { y: this.floorY !== null ? this.floorY : this.virtualFloorY(), fromProbe: this.floorFromProbe };
  }

  /** Switch size: scale, default (or remembered) pose, desk stand-in, handle. */
  setSize(size: CitySize): void {
    if (size === this.size && this.handle) {
      this.apply();
      return;
    }
    this.size = size;
    if (size === "enlarged" && !this.floorPose) this.floorPose = this.computeFloorPose();
    this.buildHandle();
    this.apply();
  }

  /** "Reset position": the default pose for this size (Enlarged: in front of the wearer now). */
  resetPosition(): void {
    this.userPose[this.size] = null;
    if (this.size === "enlarged") this.floorPose = this.computeFloorPose();
    this.apply();
  }

  /** Move the city by a world offset, as a grab would (test surface and keyboard-free fallback). */
  moveBy(deltaWorld: vec3): void {
    const t = this.deps.cityRoot.getTransform();
    t.setWorldPosition(t.getWorldPosition().add(deltaWorld));
    this.rememberUserPose();
    this.afterPoseChange();
  }

  /** Turn the city about its own centre (world Y), Enlarged only. */
  turnBy(degrees: number): void {
    if (!sizeProfile(this.size).canTurn) return;
    const t = this.deps.cityRoot.getTransform();
    t.setWorldRotation(quat.angleAxis((degrees * Math.PI) / 180, vec3.up()).multiply(t.getWorldRotation()));
    this.rememberUserPose();
    this.afterPoseChange();
  }

  /**
   * The city's footprint changed (an Enlarged grid grew at the first layout):
   * keep the near edge where it was for the default pose and refit the handle.
   */
  footprintChanged(): void {
    const key = this.footprintNow();
    if (key === this.footprintKey) return;
    this.footprintKey = key;
    if (this.size === "enlarged" && !this.userPose.enlarged) this.floorPose = this.computeFloorPose();
    this.buildHandle();
    this.apply();
  }

  update(dt: number): void {
    if (this.manipulation && !isNull(this.manipulation)) {
      const now = this.manipulation.isManipulating();
      if (now && !this.manipulating) this.manipulating = true;
      if (!now && this.manipulating) {
        this.manipulating = false;
        this.rememberUserPose();
      }
    }
    if (this.manipulating) this.keepLevel();
    const key = this.transformKey();
    if (key !== this.lastKey) this.afterPoseChange();
    this.probeFloor(dt);
  }

  // ---- Poses ----------------------------------------------------------------

  private defaultPose(): Pose {
    if (this.size === "compact") return this.deskPose;
    return this.floorPose || this.computeFloorPose();
  }

  private apply(): void {
    const p = sizeProfile(this.size);
    const pose = this.userPose[this.size] || this.defaultPose();
    const t = this.deps.cityRoot.getTransform();
    t.setWorldScale(this.size === "compact" ? this.deskScale : new vec3(p.worldScale, p.worldScale, p.worldScale));
    t.setWorldRotation(pose.rot);
    t.setWorldPosition(pose.pos);
    if (this.manipulation && !isNull(this.manipulation)) this.manipulation.setCanRotate(p.canTurn);
    this.afterPoseChange();
  }

  private computeFloorPose(): Pose {
    const cam = this.deps.camera.getTransform();
    const eye = cam.getWorldPosition();
    const fwd = cam.getWorldRotation().multiplyVec3(new vec3(0, 0, -1));
    let fx = fwd.x, fz = fwd.z;
    if (Math.hypot(fx, fz) < 0.2) {
      // Looking straight down or up: use the head's up axis for "ahead".
      const up = cam.getWorldRotation().multiplyVec3(vec3.up());
      fx = up.x;
      fz = up.z;
      if (Math.hypot(fx, fz) < 1e-3) { fx = 0; fz = -1; }
    }
    const p = sizeProfile("enlarged");
    const depth = this.deps.getFootprint().d * p.worldScale;
    const floorY = this.floorY !== null ? this.floorY : this.virtualFloorY();
    // With the virtual desk: beyond it, on the far side from the seat, near edge
    // BEYOND_DESK_GAP_CM past the desk's far edge, still facing the seat.
    const desk = this.deskFarEdge(eye);
    if (desk) {
      const c = floorCentre({ x: eye.x, z: eye.z }, desk.dir, depth, floorY, desk.far + BEYOND_DESK_GAP_CM);
      return { pos: new vec3(c.x, c.y, c.z), rot: quat.angleAxis(floorYaw(desk.dir), vec3.up()) };
    }
    const c = floorCentre({ x: eye.x, z: eye.z }, { x: fx, z: fz }, depth, floorY);
    return { pos: new vec3(c.x, c.y, c.z), rot: quat.angleAxis(floorYaw({ x: fx, z: fz }), vec3.up()) };
  }

  /**
   * Horizontal direction from the eye to the virtual desk's centre, and how far
   * along it the desk (and laptop) reach, from DeskRoot's mesh bounds; null without them.
   */
  private deskFarEdge(eye: vec3): { dir: { x: number; z: number }; far: number } | null {
    const root = this.deps.deskRoot;
    if (!root || isNull(root) || !root.enabled) return null;
    const visuals: BaseMeshVisual[] = [];
    collectMeshVisuals(root, visuals);
    let min: vec3 | null = null, max: vec3 | null = null;
    for (let i = 0; i < visuals.length; i++) {
      const a = visuals[i].worldAabbMin(), b = visuals[i].worldAabbMax();
      if (b.x - a.x <= 0 && b.z - a.z <= 0) continue;
      min = min ? new vec3(Math.min(min.x, a.x), Math.min(min.y, a.y), Math.min(min.z, a.z)) : a;
      max = max ? new vec3(Math.max(max.x, b.x), Math.max(max.y, b.y), Math.max(max.z, b.z)) : b;
    }
    if (!min || !max) return null;
    const cx = (min.x + max.x) / 2 - eye.x, cz = (min.z + max.z) / 2 - eye.z;
    const len = Math.hypot(cx, cz);
    if (len < 1) return null;
    const dir = { x: cx / len, z: cz / len };
    let far = 0;
    const xs = [min.x, max.x], zs = [min.z, max.z];
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
      far = Math.max(far, (xs[i] - eye.x) * dir.x + (zs[j] - eye.z) * dir.z);
    }
    return { dir: dir, far: far };
  }

  /** The virtual room's floor (DeskRoot stands on it), else a standing eye height below the camera. */
  private virtualFloorY(): number {
    if (this.deps.deskRoot && !isNull(this.deps.deskRoot)) return this.deps.deskRoot.getTransform().getWorldPosition().y;
    return this.deps.camera.getTransform().getWorldPosition().y - FALLBACK_EYE_HEIGHT_CM;
  }

  private rememberUserPose(): void {
    const t = this.deps.cityRoot.getTransform();
    this.userPose[this.size] = { pos: t.getWorldPosition(), rot: t.getWorldRotation() };
  }

  /** A grab may tilt the map a little: keep it level (yaw only). */
  private keepLevel(): void {
    const t = this.deps.cityRoot.getTransform();
    const r = t.getWorldRotation();
    const fwd = r.multiplyVec3(new vec3(0, 0, -1));
    if (Math.hypot(fwd.x, fwd.z) < 1e-4) return;
    const level = quat.angleAxis(floorYaw({ x: fwd.x, z: fwd.z }), vec3.up());
    if (quat.angleBetween(level, r) > 0.001) t.setWorldRotation(level);
  }

  private afterPoseChange(): void {
    this.lastKey = this.transformKey();
    this.poseVersion++;
    this.applyFollowers();
  }

  private transformKey(): string {
    const t = this.deps.cityRoot.getTransform();
    const p = t.getWorldPosition(), r = t.getWorldRotation(), s = t.getWorldScale();
    const f = (v: number) => v.toFixed(3);
    return f(p.x) + "," + f(p.y) + "," + f(p.z) + "|" + f(r.x) + "," + f(r.y) + "," + f(r.z) + "," + f(r.w) + "|" + f(s.x);
  }

  private footprintNow(): string {
    const fp = this.deps.getFootprint();
    return fp.w.toFixed(2) + "x" + fp.d.toFixed(2);
  }

  /** Followers keep their desk-relative place; in Enlarged they float at card height and card scale. */
  private applyFollowers(): void {
    const p = sizeProfile(this.size);
    const city = this.deps.cityRoot.getTransform();
    const cityRot = city.getWorldRotation();
    for (let i = 0; i < this.followers.length; i++) {
      const f = this.followers[i];
      if (isNull(f.object)) continue;
      const t = f.object.getTransform();
      if (this.size === "compact") {
        t.setWorldPosition(city.getWorldTransform().multiplyPoint(f.local));
        t.setWorldScale(f.scale);
      } else {
        const xz = remapCompactXZ(f.local.x, f.local.z, this.deps.getFootprint(), p);
        const base = city.getWorldTransform().multiplyPoint(new vec3(xz.x, 0, xz.z));
        const up = cityRot.multiplyVec3(vec3.up());
        t.setWorldPosition(base.add(up.uniformScale(uiHeightWorld(f.local.y, p))));
        t.setWorldScale(f.scale.uniformScale(p.cardScale));
      }
      t.setWorldRotation(cityRot.multiply(f.rot));
    }
  }

  // ---- The grab bar and the turn tab -------------------------------------------

  private buildHandle(): void {
    if (this.handle && !isNull(this.handle)) this.handle.destroy();
    if (this.turnTab && !isNull(this.turnTab)) this.turnTab.destroy();
    this.handle = null;
    this.handleHover = null;
    this.manipulation = null;
    this.turnTab = null;
    this.manipulating = false;

    const p = sizeProfile(this.size);
    const s = p.worldScale;
    const fp = this.deps.getFootprint();
    // Local (CityRoot) sizes: the handle's world size is fixed per size, whatever the city scale.
    const w = p.handleCm.w / s, d = p.handleCm.d / s, h = p.handleCm.h / s;
    const z = fp.d / 2 + p.handleGapCm / s + d / 2;

    const handle = makeChild(this.deps.cityRoot, PlacementNames.handle);
    handle.getTransform().setLocalPosition(new vec3(0, h / 2, z));
    const look = new MeshPart();
    addBar(look, w, d, h, BAR_COLOR, BAR_GRIP);
    look.attachTo(makeChild(handle, "Look"), this.deps.material);
    const hover = makeChild(handle, PlacementNames.handleHover);
    const hoverPart = new MeshPart();
    hoverPart.shade = false;
    addBar(hoverPart, w * 1.04, d * 1.15, h * 1.15, BAR_HOVER, BAR_HOVER);
    hoverPart.attachTo(hover, this.deps.material);
    hover.enabled = false;

    // Pinch target: a little larger than the bar so a far-field ray finds it easily.
    const collider = handle.createComponent("Physics.ColliderComponent") as ColliderComponent;
    const box = Shape.createBoxShape();
    box.size = new vec3(w * 1.1, Math.max(h * 2.2, 2.4 / s), d * 2.2);
    collider.shape = box;
    const interactable = handle.createComponent(Interactable.getTypeName()) as Interactable;
    interactable.onHoverEnter.add(() => this.setHover(true));
    interactable.onHoverExit.add(() => this.setHover(false));

    // InteractionKit's manipulation, moving CityRoot (the grab-bar pattern): translate
    // freely (a wrong floor guess can be lifted or lowered by hand), turn only about Y
    // and only in Enlarged, never scale (the size is the Settings choice).
    try {
      const manip = handle.createComponent(InteractableManipulation.getTypeName()) as InteractableManipulation;
      manip.setManipulateRoot(this.deps.cityRoot.getTransform());
      manip.setCanScale(false);
      manip.setCanTranslate(true);
      manip.setCanRotate(p.canTurn);
      manip.rotationAxis = RotationAxis.Y;
      manip.setNewInteractable(interactable);
      manip.onManipulationEnd.add(() => {
        this.manipulating = false;
        this.rememberUserPose();
      });
      this.manipulation = manip;
    } catch (err) {
      print(LOG + "could not attach InteractableManipulation to the grab bar: " + err);
    }
    this.handle = handle;
    this.handleHover = hover;

    if (p.canTurn) {
      // A round tab at the front-right corner: one pinch turns the map a step clockwise (seen from above).
      const r = 4.5 / s;
      const tab = makeChild(this.deps.cityRoot, PlacementNames.turnTab);
      tab.getTransform().setLocalPosition(new vec3(fp.w / 2 + r * 0.4, h / 2, z));
      const tabPart = new MeshPart();
      tabPart.lathe(roundedCylinderProfile(r, h, 0, h * 0.3, 2), 18, BAR_COLOR, 0, -h / 2, 0);
      // An arrow head on the rim says "turn".
      tabPart.box(r * 0.55, h * 0.55, 0, r * 0.12, h * 0.1, r * 0.35, BAR_GRIP);
      tabPart.box(r * 0.55, h * 0.55, -r * 0.3, r * 0.3, h * 0.1, r * 0.08, BAR_GRIP);
      tabPart.attachTo(makeChild(tab, "Look"), this.deps.material);
      const tabCollider = tab.createComponent("Physics.ColliderComponent") as ColliderComponent;
      const tabBox = Shape.createBoxShape();
      tabBox.size = new vec3(r * 2.2, Math.max(h * 2.2, 2.4 / s), r * 2.2);
      tabCollider.shape = tabBox;
      const tabInteractable = tab.createComponent(Interactable.getTypeName()) as Interactable;
      tabInteractable.onTriggerEnd.add(() => this.turnBy(-TURN_STEP_DEG));
      this.turnTab = tab;
    }
  }

  private setHover(on: boolean): void {
    if (this.handleHover && !isNull(this.handleHover)) this.handleHover.enabled = on;
  }

  // ---- Floor probe (best effort, unverified off-device) ---------------------------

  private startFloorSession(): void {
    // The same pattern as ThinkingGlassesRoomCapture.startHitSession.
    try {
      const worldQuery = require("LensStudio:WorldQueryModule") as WorldQueryModule;
      this.session = worldQuery.createHitTestSession();
      this.session.start();
    } catch (err) {
      this.session = null;
      print(LOG + "WorldQuery is not available; the Enlarged map uses the virtual floor: " + err);
    }
  }

  /**
   * While the Enlarged map still stands on a guessed floor and the user has not
   * moved it: cast the gaze ray when the wearer looks down; a level surface well
   * below the eye becomes the floor and the map drops (or rises) onto it.
   */
  private probeFloor(dt: number): void {
    if (!this.session || this.size !== "enlarged" || this.floorFromProbe || this.userPose.enlarged) return;
    this.probeT -= dt;
    if (this.probeT > 0) return;
    this.probeT = PROBE_PERIOD_SEC;
    const cam = this.deps.camera.getTransform();
    const eye = cam.getWorldPosition();
    const fwd = cam.getWorldRotation().multiplyVec3(new vec3(0, 0, -1));
    if (fwd.y > -0.35) return; // only when looking down toward the floor
    try {
      this.session.hitTest(eye, eye.add(fwd.uniformScale(500)), (result?: WorldQueryHitTestResult | null) => {
        if (!result || this.floorFromProbe || this.userPose.enlarged || this.size !== "enlarged") return;
        const n = result.normal;
        const pos = result.position;
        if (!n || !pos || n.normalize().y < PROBE_MIN_NORMAL_Y || pos.y > eye.y - PROBE_MIN_DROP_CM) return;
        this.floorY = pos.y;
        this.floorFromProbe = true;
        if (this.floorPose) this.floorPose = { pos: new vec3(this.floorPose.pos.x, pos.y, this.floorPose.pos.z), rot: this.floorPose.rot };
        print(LOG + "floor found by WorldQuery at y " + pos.y.toFixed(1));
        this.apply();
      });
    } catch (err) {
      print(LOG + "floor probe failed: " + err);
      this.session = null;
    }
  }
}

/** A top-level scene object by name (e.g. DeskRoot), or null. */
export function findRootObject(name: string): SceneObject | null {
  const count = global.scene.getRootObjectsCount();
  for (let i = 0; i < count; i++) {
    const o = global.scene.getRootObject(i);
    if (o && !isNull(o) && o.name === name) return o;
  }
  return null;
}

function collectMeshVisuals(o: SceneObject, out: BaseMeshVisual[]): void {
  if (!o.enabled) return;
  const vs = o.getComponents("Component.RenderMeshVisual") as RenderMeshVisual[];
  for (let i = 0; i < vs.length; i++) if (vs[i].enabled) out.push(vs[i]);
  for (let i = 0; i < o.getChildrenCount(); i++) collectMeshVisuals(o.getChild(i), out);
}

/** A rounded grab bar centred on the origin: body, a lighter grip strip and two end caps. */
function addBar(part: MeshPart, w: number, d: number, h: number, body: RGBA, grip: RGBA): void {
  part.box(0, 0, 0, w / 2 - d / 2, h / 2, d / 2, body);
  part.lathe(roundedCylinderProfile(d / 2, h, 0, h * 0.25, 2), 12, body, -w / 2 + d / 2, -h / 2, 0);
  part.lathe(roundedCylinderProfile(d / 2, h, 0, h * 0.25, 2), 12, body, w / 2 - d / 2, -h / 2, 0);
  part.box(0, h / 2 + h * 0.06, 0, w * 0.32, h * 0.06, d * 0.22, grip);
}
