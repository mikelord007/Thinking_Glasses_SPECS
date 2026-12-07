/**
 * ThinkingGlassesFigureView - one figure (worker or parent agent) in the city.
 *
 * Owns: the Figure_<agentId> root under FiguresRoot, the rig from FigureBuilder,
 * the HandRaised marker, the Outline inverted hull, the position tween, the
 * raised-hand pose and the small work animations.
 *
 * Expects: a parent SceneObject (FiguresRoot, city-local space), a vertex-colour
 * material (unlit, back-face culled) and update(dt) every frame from its owner.
 *
 * The figure is a pinch target of its own (a box a little larger than the rig):
 * pinching it asks for the agent's card. On a roof it can sit inside its
 * district's pick box, so the activity chip above the skyline is the second,
 * always reachable target for the same agent.
 *
 * Must not: create text, duplicate figure geometry, or hold domain state.
 */

import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable";

import { AgentAction, AgentRole } from "./ThinkingGlassesProtocol";
import { RuntimeNames, figureName } from "./ThinkingGlassesSceneContracts";
import { FigureRig, buildFigureVariant } from "./Meshes/FigureBuilder";
import { FigureVariant } from "./ThinkingGlassesTheme";
import { MeshPart, Palette, makeChild, roundedCylinderProfile } from "./Meshes/MeshKit";

const MOVE_SEC = 0.6;
const OUTLINE_MARGIN_CM = 0.35;
const OUTLINE_BELOW_FEET_CM = 0.15;
const POSE_EASE_PER_SEC = 9;
const RAISE_EASE_PER_SEC = 7;
const MAX_DT = 0.1;
const PICK_PAD_CM = 0.5;
// A finished worker stays a moment so the eye can catch it, then shrinks away.
const LEAVE_LINGER_SEC = 1.5;
const LEAVE_SHRINK_SEC = 0.4;

export class ThinkingGlassesFigureView {
  readonly root: SceneObject;
  readonly agentId: string;
  readonly role: AgentRole;
  onPinched: (() => void) | null = null;
  onHover: ((hovered: boolean) => void) | null = null;

  private rig: FigureRig;
  private material: Material;
  private variant: FigureVariant;
  private handMarker: SceneObject;
  private outline: SceneObject;
  private pick: SceneObject;

  private handRaised: boolean = false;
  private outlined: boolean = false;
  private done: boolean = false;
  private action: AgentAction = "idle";
  private destroyed: boolean = false;

  // 1 = fully present, 0 = left the city (root disabled).
  private presence: number = 1;
  private doneFor: number = 0;

  // Position tween (local to the parent).
  private moveFrom: vec3 = vec3.zero();
  private moveTo: vec3 = vec3.zero();
  private moveT: number = 1;
  private hasTarget: boolean = false;

  // Eased pose values.
  private time: number = 0;
  private raiseRight: number = 0;
  private swingLeft: number = 0;
  private swingRight: number = 0;
  private nod: number = 0;
  private bob: number = 0;
  private sway: number = 0;
  private haloAngle: number = 0;
  private haloSpeed: number = 0;

  constructor(parent: SceneObject, agentId: string, role: AgentRole, material: Material, variant: FigureVariant) {
    this.agentId = agentId;
    this.role = role;
    this.material = material;
    this.variant = variant;

    this.root = makeChild(parent, figureName(agentId));
    this.rig = buildFigureVariant(this.root, material, variant);

    this.handMarker = makeChild(this.root, RuntimeNames.handRaisedMarker);
    this.handMarker.enabled = false;

    this.outline = makeChild(this.root, RuntimeNames.outline);
    this.buildOutline(material);
    this.outline.enabled = false;
    this.pick = this.buildPick();

    // Offset the phase per figure so a row of workers does not move in lockstep.
    let seed = 0;
    for (let i = 0; i < agentId.length; i++) seed = (seed * 31 + agentId.charCodeAt(i)) % 1000;
    this.time = seed * 0.013;

    this.applyPose();
  }

  // ---- Placement -----------------------------------------------------------

  setTargetLocalPosition(p: vec3, snap: boolean): void {
    if (this.destroyed || isNull(this.root)) return;
    const tr = this.root.getTransform();
    const target = new vec3(p.x, p.y, p.z);
    if (snap || !this.hasTarget) {
      this.moveFrom = target;
      this.moveTo = target;
      this.moveT = 1;
      this.hasTarget = true;
      tr.setLocalPosition(target);
      return;
    }
    if (this.moveTo.distance(target) < 0.01) return; // already heading there
    this.moveFrom = tr.getLocalPosition();
    this.moveTo = target;
    this.moveT = 0;
  }

  getWorldPosition(): vec3 {
    if (this.destroyed || isNull(this.root)) return vec3.zero();
    return this.root.getTransform().getWorldPosition();
  }

  getTopWorldPosition(): vec3 {
    if (this.destroyed || isNull(this.root)) return vec3.zero();
    return this.root.getTransform().getWorldTransform().multiplyPoint(new vec3(0, this.rig.topY, 0));
  }

  getTopY(): number {
    return this.rig.topY;
  }

  // ---- Look ------------------------------------------------------------------

  /**
   * Swap the figure's look (a theme change) in place: the rig, its outline and
   * its pick box are rebuilt; the root, its position, the raised hand, the
   * current action and the pose all carry over.
   */
  setVariant(variant: FigureVariant): void {
    if (this.destroyed || isNull(this.root) || variant === this.variant) return;
    this.variant = variant;
    if (!isNull(this.rig.root)) this.rig.root.destroy();
    this.rig = buildFigureVariant(this.root, this.material, variant);
    if (!isNull(this.outline)) this.outline.destroy();
    this.outline = makeChild(this.root, RuntimeNames.outline);
    this.buildOutline(this.material);
    this.outline.enabled = this.outlined;
    if (!isNull(this.pick)) this.pick.destroy();
    this.pick = this.buildPick();
    this.applyPose();
  }

  getVariant(): FigureVariant {
    return this.variant;
  }

  // ---- State ---------------------------------------------------------------

  setHandRaised(raised: boolean): void {
    this.handRaised = raised;
    if (this.destroyed || isNull(this.handMarker)) return;
    this.handMarker.enabled = raised;
  }

  isHandRaised(): boolean {
    return this.handRaised;
  }

  setAction(action: AgentAction): void {
    this.action = action;
  }

  setDone(done: boolean): void {
    this.done = done;
  }

  setOutline(on: boolean): void {
    this.outlined = on;
    if (this.destroyed || isNull(this.outline)) return;
    this.outline.enabled = on;
  }

  isOutlined(): boolean {
    return this.outlined;
  }

  /** False once a finished worker has left; it returns if the agent works again. */
  isPresent(): boolean {
    return this.presence > 0;
  }

  // ---- Per frame -----------------------------------------------------------

  update(dt: number): void {
    if (this.destroyed || isNull(this.root)) return;
    const step = Math.max(0, Math.min(dt, MAX_DT));
    this.time += step;

    // A finished worker leaves, unless it still has a question waiting.
    const leaving = this.done && this.role !== "parent" && !this.handRaised;
    this.doneFor = leaving ? this.doneFor + step : 0;
    const wanted = leaving && this.doneFor >= LEAVE_LINGER_SEC ? 0 : 1;
    if (this.presence !== wanted) {
      const d = step / LEAVE_SHRINK_SEC;
      this.presence = wanted > this.presence ? Math.min(1, this.presence + d) : Math.max(0, this.presence - d);
      const k = Math.max(this.presence, 0.001);
      this.root.getTransform().setLocalScale(new vec3(k, k, k));
      this.root.enabled = this.presence > 0;
    }
    if (this.presence <= 0) return;

    // Position tween (smoothstep).
    if (this.moveT < 1) {
      this.moveT = Math.min(1, this.moveT + step / MOVE_SEC);
      const k = this.moveT * this.moveT * (3 - 2 * this.moveT);
      this.root.getTransform().setLocalPosition(vec3.lerp(this.moveFrom, this.moveTo, k));
    }

    // Target pose for the current state.
    const t = this.time;
    const isParent = this.role === "parent";
    const working = !this.handRaised && !this.done;
    const action: AgentAction = working ? this.action : "idle";

    let swingL = 0;
    let swingR = 0;
    let nod = 0;
    let bob = 0;
    let sway = 0;
    let haloSpeed = 0;

    if (action === "edit") {
      // Both arms tapping alternately.
      const s = Math.sin(t * 9);
      swingL = 0.55 + 0.3 * s;
      swingR = 0.55 - 0.3 * s;
    } else if (action === "read") {
      // Slow head nod (positive = face tips down).
      nod = 0.14 + 0.12 * Math.sin(t * 1.8);
    } else if (action === "run") {
      // Quick body bob.
      bob = 0.11 * Math.abs(Math.sin(t * 8));
    } else if (action === "think") {
      // Slow sway.
      sway = 0.07 * Math.sin(t * 1.3);
      haloSpeed = 0.9;
    }

    // A parent sways gently even when idle (but holds still with a hand up).
    if (isParent && action !== "think" && !this.handRaised) {
      sway = 0.035 * Math.sin(t * 0.9);
      haloSpeed = 0.25;
    }

    const kPose = Math.min(1, step * POSE_EASE_PER_SEC);
    const kRaise = Math.min(1, step * RAISE_EASE_PER_SEC);
    this.swingLeft += (swingL - this.swingLeft) * kPose;
    this.swingRight += (swingR - this.swingRight) * kPose;
    this.nod += (nod - this.nod) * kPose;
    this.bob += (bob - this.bob) * kPose;
    this.sway += (sway - this.sway) * kPose;
    this.haloSpeed += (haloSpeed - this.haloSpeed) * kPose;
    this.raiseRight += ((this.handRaised ? 1 : 0) - this.raiseRight) * kRaise;
    if (this.handRaised && this.raiseRight > 0.995) this.raiseRight = 1;
    if (!this.handRaised && this.raiseRight < 0.005) this.raiseRight = 0;
    this.haloAngle = (this.haloAngle + this.haloSpeed * step) % (Math.PI * 2);

    this.applyPose();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (!isNull(this.root)) this.root.destroy();
  }

  // ---- Private ---------------------------------------------------------------

  private buildPick(): SceneObject {
    const rig = this.rig;
    // A box shape is centred on its object; the rig stands on its origin, so the
    // pick box sits on a child raised to the middle of the body.
    const pick = makeChild(this.root, RuntimeNames.figurePick);
    pick.getTransform().setLocalPosition(new vec3(rig.centerLocal.x, (rig.topY + PICK_PAD_CM) / 2, rig.centerLocal.z));
    const collider = pick.createComponent("Physics.ColliderComponent") as ColliderComponent;
    const box = Shape.createBoxShape();
    box.size = new vec3(rig.sizeCm.x + PICK_PAD_CM * 2, rig.topY + PICK_PAD_CM, rig.sizeCm.z + PICK_PAD_CM * 2);
    collider.shape = box;
    const interactable = pick.createComponent(Interactable.getTypeName()) as Interactable;
    interactable.onTriggerEnd.add(() => {
      if (!this.destroyed && this.onPinched) this.onPinched();
    });
    interactable.onHoverEnter.add(() => {
      if (!this.destroyed && this.onHover) this.onHover(true);
    });
    interactable.onHoverExit.add(() => {
      if (!this.destroyed && this.onHover) this.onHover(false);
    });
    return pick;
  }

  private applyPose(): void {
    const rig = this.rig;
    if (isNull(rig.root)) return;

    rig.setArmPose("left", 0, this.swingLeft);
    rig.setArmPose("right", this.raiseRight, this.swingRight);

    const bodyTr = rig.body.getTransform();
    bodyTr.setLocalPosition(new vec3(0, rig.hipY + this.bob, 0));
    bodyTr.setLocalRotation(quat.angleAxis(this.sway, vec3.forward()));

    rig.head.getTransform().setLocalRotation(quat.angleAxis(this.nod, vec3.right()));

    if (rig.halo && !isNull(rig.halo)) {
      rig.halo.getTransform().setLocalRotation(quat.angleAxis(this.haloAngle, vec3.up()));
    }
  }

  /**
   * Inverted hull: a rounded cylinder slightly larger than the rig with every
   * triangle's winding reversed, so back-face culling leaves only the far inner
   * wall visible as a bright rim behind the figure.
   */
  private buildOutline(material: Material): void {
    const rig = this.rig;
    const radius = Math.max(rig.sizeCm.x, rig.sizeCm.z) / 2 + OUTLINE_MARGIN_CM;
    const height = rig.topY + 0.5;
    const corner = Math.min(radius * 0.8, height / 2);

    const part = new MeshPart();
    part.shade = false;
    part.lathe(
      roundedCylinderProfile(radius, height, corner, corner, 5),
      20,
      Palette.amberGlow,
      rig.centerLocal.x,
      -OUTLINE_BELOW_FEET_CM,
      rig.centerLocal.z
    );

    const idx = part.indices;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const tmp = idx[i + 1];
      idx[i + 1] = idx[i + 2];
      idx[i + 2] = tmp;
    }

    part.attachTo(this.outline, material);
  }
}
