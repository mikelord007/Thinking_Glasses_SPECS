/**
 * ThinkingGlassesBuildingView - one miniature building on one authored BuildingSlot<i>.
 *
 * Owns: the code-authored building rig (Meshes/BuildingBuilder), the `Roof` pinch
 * target (box collider + IK Interactable), the `RoofOpenMarker`, the roof open/close
 * animation, the interior file blocks (one per file) and the amber file highlight.
 *
 * Expects: an authored slot SceneObject (origin on the paving at the footprint
 * centre, front toward +Z), its slot index into BUILDING_SLOTS and the shared
 * vertex-colour material. Constructed by the city controller from Main's
 * OnStartEvent handler (never from onAwake), which then calls update(dt) every frame.
 *
 * Must not: hold domain state, decide when a roof opens (it only reports the pinch
 * through onRoofPinched), create text, or duplicate building geometry.
 */

import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import { BuildingRig, buildBuildingPreset } from "./Meshes/BuildingBuilder";
import { makeChild } from "./Meshes/MeshKit";
import { BUILDING_SLOTS, ROOF_COLLIDER_CM } from "./ThinkingGlassesCityLayout";
import { RuntimeNames } from "./ThinkingGlassesSceneContracts";

const MAX_FILES = 4;
const ROOF_ANIM_SEC = 0.35;
const HOVER_ANIM_SEC = 0.12;
const HOVER_SCALE = 1.06;
const HOVER_LIFT_CM = 0.15;
/** The Roof target sits this far below the roof top so it wraps the lid. */
const ROOF_TARGET_DROP_CM = 0.2;
const INTERIOR_VISIBLE_ABOVE = 0.02;

export class ThinkingGlassesBuildingView {
  onRoofPinched: (() => void) | null = null;

  private slotObject: SceneObject;
  private slotIndex: number;
  private material: Material;

  private rig: BuildingRig | null = null;
  private roofObject: SceneObject | null = null;
  private roofMarker: SceneObject | null = null;

  private files: string[] = [];
  /** The file asked to glow; only shown while it is in `files`. */
  private wantedFile: string = "";

  private roofOpen: boolean = false;
  /** Linear 0..1 progress of the roof animation (eased when applied). */
  private roofT: number = 0;
  private hover: boolean = false;
  private hoverT: number = 0;
  private destroyed: boolean = false;

  constructor(slotObject: SceneObject, slotIndex: number, material: Material) {
    this.slotObject = slotObject;
    this.slotIndex = Math.max(0, Math.min(BUILDING_SLOTS.length - 1, slotIndex));
    this.material = material;

    this.buildRig();
    this.buildRoofTarget();

    this.roofMarker = makeChild(slotObject, RuntimeNames.roofOpenMarker);
    this.roofMarker.enabled = false;

    this.applyRoof();
    this.applyHover();
  }

  // ---- Files ----------------------------------------------------------------

  setFiles(files: string[]): void {
    if (this.destroyed) return;
    const next: string[] = [];
    if (files) {
      for (let i = 0; i < files.length && next.length < MAX_FILES; i++) next.push(files[i]);
    }
    const oldBlocks = Math.max(1, this.files.length);
    const newBlocks = Math.max(1, next.length);
    this.files = next;

    if (newBlocks !== oldBlocks || !this.rigAlive()) {
      this.buildRig();
      this.applyRoof();
      this.applyHover();
    }
    this.applyHighlight();
  }

  getFiles(): string[] {
    return this.files.slice();
  }

  setHighlightedFile(file: string | null): void {
    this.wantedFile = file ? file : "";
    this.applyHighlight();
  }

  getHighlightedFile(): string {
    return this.highlightIndex() >= 0 ? this.wantedFile : "";
  }

  // ---- Roof -----------------------------------------------------------------

  setRoofOpen(open: boolean): void {
    this.roofOpen = open;
    if (this.roofMarker && !isNull(this.roofMarker)) this.roofMarker.enabled = open;
  }

  isRoofOpen(): boolean {
    return this.roofOpen;
  }

  setRoofHover(on: boolean): void {
    this.hover = on;
  }

  update(dt: number): void {
    if (this.destroyed) return;
    const step = dt > 0 ? dt : 0;

    const roofTarget = this.roofOpen ? 1 : 0;
    if (this.roofT !== roofTarget) {
      this.roofT = moveToward(this.roofT, roofTarget, step / ROOF_ANIM_SEC);
      this.applyRoof();
    }

    const hoverTarget = this.hover ? 1 : 0;
    if (this.hoverT !== hoverTarget) {
      this.hoverT = moveToward(this.hoverT, hoverTarget, step / HOVER_ANIM_SEC);
      this.applyHover();
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.onRoofPinched = null;
    this.destroyRig();
    if (this.roofObject && !isNull(this.roofObject)) this.roofObject.destroy();
    if (this.roofMarker && !isNull(this.roofMarker)) this.roofMarker.destroy();
    this.roofObject = null;
    this.roofMarker = null;
  }

  // ---- Internals ------------------------------------------------------------

  private rigAlive(): boolean {
    return this.rig !== null && !isNull(this.rig.root);
  }

  private destroyRig(): void {
    if (this.rig && !isNull(this.rig.root)) this.rig.root.destroy();
    this.rig = null;
  }

  private buildRig(): void {
    this.destroyRig();
    if (!this.slotObject || isNull(this.slotObject)) return;
    const spec = BUILDING_SLOTS[this.slotIndex];
    this.rig = buildBuildingPreset(spec.preset, this.slotObject, this.material, {
      moduleCount: Math.max(1, this.files.length),
      filesPerModule: 1,
    });
    setLayerDeep(this.rig.root, this.slotObject.layer);
  }

  /** `Roof`: created once, survives rig rebuilds (the tests look it up by name). */
  private buildRoofTarget(): void {
    const spec = BUILDING_SLOTS[this.slotIndex];
    const roof = makeChild(this.slotObject, RuntimeNames.roof);
    roof.getTransform().setLocalPosition(new vec3(0, spec.height - ROOF_TARGET_DROP_CM, 0));

    const collider = roof.createComponent("Physics.ColliderComponent") as ColliderComponent;
    const shape = Shape.createBoxShape();
    shape.size = new vec3(ROOF_COLLIDER_CM.x, ROOF_COLLIDER_CM.y, ROOF_COLLIDER_CM.z);
    collider.shape = shape;

    const interactable = roof.createComponent(Interactable.getTypeName()) as Interactable;
    interactable.onHoverEnter.add(() => {
      this.setRoofHover(true);
    });
    interactable.onHoverExit.add(() => {
      this.setRoofHover(false);
    });
    interactable.onTriggerEnd.add(() => {
      if (this.destroyed) return;
      if (this.onRoofPinched) this.onRoofPinched();
    });

    this.roofObject = roof;
  }

  private applyRoof(): void {
    if (!this.rigAlive()) return;
    const amount = smooth(this.roofT);
    this.rig.setRoofOpen(amount);
    this.rig.interior.enabled = amount > INTERIOR_VISIBLE_ABOVE;
  }

  /** The lid pops (slightly larger, slightly lifted) while the roof target is hovered. */
  private applyHover(): void {
    if (!this.rigAlive()) return;
    const k = smooth(this.hoverT);
    const s = 1 + (HOVER_SCALE - 1) * k;
    const lid = this.rig.roofLid.getTransform();
    lid.setLocalScale(new vec3(s, s, s));
    // Keep the scaled lid centred over the body (it scales about the hinge line).
    const c = this.rig.lidCenter;
    lid.setLocalPosition(new vec3(0, HOVER_LIFT_CM * k, -c.z * (s - 1)));
  }

  /** Index of the highlighted file in `files`, or -1. */
  private highlightIndex(): number {
    if (this.wantedFile === "") return -1;
    for (let i = 0; i < this.files.length; i++) {
      if (this.files[i] === this.wantedFile) return i;
    }
    return -1;
  }

  private applyHighlight(): void {
    if (!this.rigAlive()) return;
    this.rig.clearHighlights();
    const index = this.highlightIndex();
    if (index >= 0 && index < this.rig.moduleCount) {
      // filesPerModule is 1: file i is the single tile on module i.
      this.rig.setFileHighlight(index, 0, true);
    }
  }
}

function moveToward(value: number, target: number, maxDelta: number): number {
  if (value < target) return Math.min(target, value + maxDelta);
  return Math.max(target, value - maxDelta);
}

function smooth(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function setLayerDeep(obj: SceneObject, layer: LayerSet): void {
  obj.layer = layer;
  const count = obj.getChildrenCount();
  for (let i = 0; i < count; i++) setLayerDeep(obj.getChild(i), layer);
}
