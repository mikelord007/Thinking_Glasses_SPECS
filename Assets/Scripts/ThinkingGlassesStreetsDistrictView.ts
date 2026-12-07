/**
 * ThinkingGlassesStreetsDistrictView - one district at overview scale in the Streets layout.
 *
 * Owns: District_<id> under DistrictsRoot at CityRoot's origin (its blocks can lie
 * anywhere on the plan); ONE mesh holding the district's block pads and every file
 * building; one `Pick` pinch target per block, each as tall as that block's
 * skyline; the amber `HoverFrame` round every block; the `FocusMarker` (enabled
 * iff the district is open); the short beam that marks the file being worked on.
 *
 * Same surface as ThinkingGlassesDistrictView so the city controller can hold either.
 *
 * Expects: a parent at CityRoot's origin with unit scale, the vertex-colour
 * material, the StreetsPlan the controller keeps in step with state, and
 * update(dt) every frame. setDistrict() rebuilds the mesh (and the picks when
 * the district's blocks changed).
 *
 * Must not: hold domain state, decide what a pinch means, or create text.
 */

import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import { MeshPart, Palette, makeChild } from "./Meshes/MeshKit";
import { addDistrictFrame, addStreetsDistrict } from "./Meshes/StreetsBuilder";
import { DistrictState } from "./ThinkingGlassesCityState";
import { PAD_TOP, SKYLINE_MAX_CM } from "./ThinkingGlassesCityLayout";
import { STREET_BLOCKS, StreetsPlan, streetShape } from "./ThinkingGlassesStreetsLayout";
import { RuntimeNames, districtName } from "./ThinkingGlassesSceneContracts";

const BEAM_HEIGHT_CM = 9;
const BEAM_SEC = 2.6;
const PICK_MIN_HEIGHT_CM = 2.5;

export class ThinkingGlassesStreetsDistrictView {
  onPinched: (() => void) | null = null;
  onHover: ((hovered: boolean) => void) | null = null;

  readonly root: SceneObject;
  readonly lot: number;
  private material: Material;
  private plan: StreetsPlan;
  private meshObject: SceneObject | null = null;
  private frame: SceneObject | null = null;
  private marker: SceneObject;
  private beam: SceneObject;
  private picks: { block: number; object: SceneObject; shape: BoxShape }[] = [];
  private blocksKey: string = "";
  private hoverCount: number = 0;
  private open: boolean = false;
  private beamT: number = 0;
  private tallest: number = 0;
  private destroyed: boolean = false;

  constructor(parent: SceneObject, district: DistrictState, material: Material, plan: StreetsPlan) {
    this.material = material;
    this.plan = plan;
    this.lot = district.lot;
    this.root = makeChild(parent, districtName(district.id));

    this.marker = makeChild(this.root, RuntimeNames.districtFocusMarker);
    this.marker.enabled = false;

    this.beam = makeChild(this.root, RuntimeNames.districtBeam);
    const beamPart = new MeshPart();
    beamPart.shade = false;
    beamPart.box(0, 0.5, 0, 0.5, 0.5, 0.5, Palette.amberGlow);
    beamPart.attachTo(this.beam, material);
    this.beam.enabled = false;

    this.setDistrict(district, false);
  }

  setDistrict(d: DistrictState, pulse: boolean): void {
    if (this.destroyed) return;
    if (this.meshObject && !isNull(this.meshObject)) this.meshObject.destroy();
    this.meshObject = makeChild(this.root, RuntimeNames.districtMesh);
    const part = new MeshPart();
    this.tallest = addStreetsDistrict(part, this.plan, d, true);
    part.attachTo(this.meshObject, this.material);

    const blocks = this.plan.getBlocks(d.id);
    const key = blocks.join(",");
    if (key !== this.blocksKey) {
      this.blocksKey = key;
      this.rebuildPicks(blocks);
      this.rebuildFrame(d.id);
    }
    // Each block's pinch target is as tall as that block's own skyline.
    const perBlock: { [block: number]: number } = {};
    for (let i = 0; i < d.files.length; i++) {
      const f = d.files[i];
      const cell = this.plan.getCell(d.id, f.path);
      if (!cell) continue;
      const block = parseInt(this.plan.getAddress(d.id, f.path).split(":")[0]);
      const h = streetShape(f.path, f.tier, f.lines, cell.cellW, cell.cellD).roofY;
      perBlock[block] = Math.max(perBlock[block] || 0, h);
    }
    for (let i = 0; i < this.picks.length; i++) {
      const p = this.picks[i];
      const b = STREET_BLOCKS[p.block];
      const h = Math.max(PICK_MIN_HEIGHT_CM, Math.min(SKYLINE_MAX_CM, (perBlock[p.block] || 0) + 0.3));
      p.shape.size = new vec3(b.w, h, b.d);
      p.object.getTransform().setLocalPosition(new vec3(b.x, h / 2, b.z));
    }

    const active = d.activeFile ? this.plan.getCell(d.id, d.activeFile) : null;
    if (active && pulse) {
      let file = null;
      for (let i = 0; i < d.files.length; i++) if (d.files[i].path === d.activeFile) file = d.files[i];
      const shape = file ? streetShape(file.path, file.tier, file.lines, active.cellW, active.cellD) : null;
      if (shape) {
        const w = Math.max(0.45, shape.levels[0].hw * 1.2);
        const t = this.beam.getTransform();
        t.setLocalPosition(new vec3(active.x, PAD_TOP + shape.roofY, active.z));
        t.setLocalScale(new vec3(w, BEAM_HEIGHT_CM, w));
        this.beam.enabled = true;
        this.beamT = 1;
      }
    } else if (!active) {
      this.beam.enabled = false;
      this.beamT = 0;
    }
  }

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

  private rebuildPicks(blocks: number[]): void {
    for (let i = 0; i < this.picks.length; i++) if (!isNull(this.picks[i].object)) this.picks[i].object.destroy();
    this.picks = [];
    this.hoverCount = 0;
    for (let i = 0; i < blocks.length; i++) {
      // Every block's target is named "Pick" like the classic district's single one.
      const object = makeChild(this.root, RuntimeNames.districtPick);
      const collider = object.createComponent("Physics.ColliderComponent") as ColliderComponent;
      const shape = Shape.createBoxShape();
      collider.shape = shape;
      const interactable = object.createComponent(Interactable.getTypeName()) as Interactable;
      interactable.onHoverEnter.add(() => this.setHovered(true));
      interactable.onHoverExit.add(() => this.setHovered(false));
      interactable.onTriggerEnd.add(() => {
        if (!this.destroyed && this.onPinched) this.onPinched();
      });
      this.picks.push({ block: blocks[i], object: object, shape: shape });
    }
  }

  private rebuildFrame(districtId: string): void {
    if (this.frame && !isNull(this.frame)) this.frame.destroy();
    this.frame = makeChild(this.root, RuntimeNames.districtFrame);
    const part = new MeshPart();
    part.shade = false;
    addDistrictFrame(part, this.plan, districtId, 0, 0);
    if (part.vertexCount > 0) part.attachTo(this.frame, this.material);
    this.applyFrame();
  }

  private setHovered(hovered: boolean): void {
    if (this.destroyed) return;
    const was = this.hoverCount > 0;
    this.hoverCount = Math.max(0, this.hoverCount + (hovered ? 1 : -1));
    const now = this.hoverCount > 0;
    if (was === now) return;
    this.applyFrame();
    if (this.onHover) this.onHover(now);
  }

  private applyFrame(): void {
    if (this.frame && !isNull(this.frame)) this.frame.enabled = this.hoverCount > 0 || this.open;
  }
}
