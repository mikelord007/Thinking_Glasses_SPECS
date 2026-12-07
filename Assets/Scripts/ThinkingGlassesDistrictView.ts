/**
 * ThinkingGlassesDistrictView - one district (folder) on its lot, at overview scale.
 *
 * Owns: District_<id> under DistrictsRoot at the lot centre; ONE mesh holding the
 * pad and every file building; the generous `Pick` pinch target covering the
 * whole block; the amber `HoverFrame`; the `FocusMarker` (enabled iff this
 * district's neighbourhood is open); the amber plot plate and the short beam
 * that marks the file being worked on.
 *
 * Expects: a parent at CityRoot's origin with unit scale, the vertex-colour
 * material, and update(dt) every frame. setDistrict() is called whenever the
 * files or the active file change; it rebuilds the single mesh.
 *
 * Must not: hold domain state, decide what a pinch means, or create text.
 */

import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import { MeshPart, Palette, makeChild } from "./Meshes/MeshKit";
import { addBuilding, addLotFrame, addPad, addPlotMarker, roofColor } from "./Meshes/CityBuilder";
import { DistrictState, FileState } from "./ThinkingGlassesCityState";
import { LOT_D, LOT_W, PAD_TOP, SKYLINE_MAX_CM, buildingShape, lotCenter, plotRect } from "./ThinkingGlassesCityLayout";
import { RuntimeNames, districtName } from "./ThinkingGlassesSceneContracts";

const BEAM_HEIGHT_CM = 9;
const BEAM_SEC = 2.6;
const PICK_MIN_HEIGHT_CM = 3;

export class ThinkingGlassesDistrictView {
  onPinched: (() => void) | null = null;
  onHover: ((hovered: boolean) => void) | null = null;

  readonly root: SceneObject;
  readonly lot: number;
  private material: Material;
  private meshObject: SceneObject | null = null;
  private frame: SceneObject;
  private marker: SceneObject;
  private beam: SceneObject;
  private pick: SceneObject;
  private pickShape: BoxShape;
  private hovered: boolean = false;
  private open: boolean = false;
  private beamT: number = 0;
  private tallest: number = 0;
  private destroyed: boolean = false;

  constructor(parent: SceneObject, district: DistrictState, material: Material) {
    this.material = material;
    this.lot = district.lot;
    this.root = makeChild(parent, districtName(district.id));
    this.root.getTransform().setLocalPosition(lotCenter(district.lot));

    this.frame = makeChild(this.root, RuntimeNames.districtFrame);
    const framePart = new MeshPart();
    framePart.shade = false;
    addLotFrame(framePart);
    framePart.attachTo(this.frame, material);
    this.frame.enabled = false;

    this.marker = makeChild(this.root, RuntimeNames.districtFocusMarker);
    this.marker.enabled = false;

    this.beam = makeChild(this.root, RuntimeNames.districtBeam);
    const beamPart = new MeshPart();
    beamPart.shade = false;
    // Unit column standing on y = 0: scaled per use.
    beamPart.box(0, 0.5, 0, 0.5, 0.5, 0.5, Palette.amberGlow);
    beamPart.attachTo(this.beam, material);
    this.beam.enabled = false;

    this.pick = makeChild(this.root, RuntimeNames.districtPick);
    const collider = this.pick.createComponent("Physics.ColliderComponent") as ColliderComponent;
    this.pickShape = Shape.createBoxShape();
    collider.shape = this.pickShape;
    const interactable = this.pick.createComponent(Interactable.getTypeName()) as Interactable;
    interactable.onHoverEnter.add(() => this.setHovered(true));
    interactable.onHoverExit.add(() => this.setHovered(false));
    interactable.onTriggerEnd.add(() => {
      if (!this.destroyed && this.onPinched) this.onPinched();
    });

    this.setDistrict(district, false);
  }

  /** Rebuild the district mesh. `pulse` plays the beam on the active file. */
  setDistrict(d: DistrictState, pulse: boolean): void {
    if (this.destroyed) return;
    if (this.meshObject && !isNull(this.meshObject)) this.meshObject.destroy();
    this.meshObject = makeChild(this.root, RuntimeNames.districtMesh);

    const part = new MeshPart();
    addPad(part, d.lot);
    let tallest = 0;
    let active: FileState | null = null;
    for (let i = 0; i < d.files.length; i++) {
      const f = d.files[i];
      const rect = plotRect(d.side, f.plot);
      const shape = buildingShape(f.path, f.tier, rect);
      const glow = d.activeFile !== "" && f.path === d.activeFile;
      if (glow) {
        active = f;
        addPlotMarker(part, rect.x, rect.z, rect.cellW, rect.cellD);
      }
      addBuilding(part, rect.x, rect.z, shape, roofColor(f.name), glow);
      if (shape.roofY > tallest) tallest = shape.roofY;
    }
    part.attachTo(this.meshObject, this.material);
    this.tallest = tallest;

    // The pinch target is the whole block, as tall as its skyline.
    const h = Math.max(PICK_MIN_HEIGHT_CM, Math.min(SKYLINE_MAX_CM, tallest + 0.3));
    this.pickShape.size = new vec3(LOT_W, h, LOT_D);
    this.pick.getTransform().setLocalPosition(new vec3(0, h / 2, 0));

    if (active && pulse) {
      const rect = plotRect(d.side, active.plot);
      const shape = buildingShape(active.path, active.tier, rect);
      const w = Math.max(0.5, shape.levels[0].hw * 1.2);
      const t = this.beam.getTransform();
      t.setLocalPosition(new vec3(rect.x, PAD_TOP + shape.roofY, rect.z));
      t.setLocalScale(new vec3(w, BEAM_HEIGHT_CM, w));
      this.beam.enabled = true;
      this.beamT = 1;
    } else if (!active) {
      this.beam.enabled = false;
      this.beamT = 0;
    }
  }

  /** Height of the tallest roof above the pad. */
  getTallest(): number {
    return this.tallest;
  }

  setOpen(open: boolean): void {
    this.open = open;
    if (!isNull(this.marker)) this.marker.enabled = open;
    this.applyFrame();
  }

  isOpen(): boolean {
    return this.open;
  }

  update(dt: number): void {
    if (this.destroyed || this.beamT <= 0) return;
    this.beamT = Math.max(0, this.beamT - Math.max(0, dt) / BEAM_SEC);
    if (this.beamT <= 0) {
      this.beam.enabled = false;
      return;
    }
    // The beam sinks into the roof it points at.
    const t = this.beam.getTransform();
    const s = t.getLocalScale();
    t.setLocalScale(new vec3(s.x, Math.max(0.01, BEAM_HEIGHT_CM * this.beamT * this.beamT), s.z));
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.onPinched = null;
    this.onHover = null;
    if (!isNull(this.root)) this.root.destroy();
  }

  private setHovered(hovered: boolean): void {
    if (this.destroyed || this.hovered === hovered) return;
    this.hovered = hovered;
    this.applyFrame();
    if (this.onHover) this.onHover(hovered);
  }

  private applyFrame(): void {
    if (!isNull(this.frame)) this.frame.enabled = this.hovered || this.open;
  }
}
