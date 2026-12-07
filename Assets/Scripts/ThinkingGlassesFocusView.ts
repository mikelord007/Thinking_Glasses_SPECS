/**
 * ThinkingGlassesFocusView - the enlarged neighbourhood of one district.
 *
 * Owns: FocusRoot under CityRoot (floating above and behind the city, tilted
 * toward the user, scaled up), its platform and one FocusFile_<plot> object per
 * file: a building mesh with its own box collider + IK Interactable, so every
 * file can be pointed at and pinched.
 *
 * Expects: show(district) / hide() from the city controller, which also calls
 * update(dt). Buildings use the same plot grid and shapes as the overview, so
 * the neighbourhood is the district, only larger.
 *
 * Must not: hold domain state, create text (hover and selection are reported
 * upward and shown by the labels module), or exist while hidden.
 */

import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import { MeshPart, makeChild } from "./Meshes/MeshKit";
import { addBuilding, addLotFrame, addPad, addPlotMarker, roofColor } from "./Meshes/CityBuilder";
import { DistrictState, FileState } from "./ThinkingGlassesCityState";
import { FOCUS, PAD_TOP, buildingShape, plotRect } from "./ThinkingGlassesCityLayout";
import { RuntimeNames, focusFileName } from "./ThinkingGlassesSceneContracts";

const HOVER_SCALE = 1.12;
const POP_SPEED = 14;
const RISE_SEC = 0.28;

interface FocusFile {
  path: string;
  name: string;
  tier: number;
  plot: number;
  meshY: number;
  object: SceneObject;
  mesh: SceneObject | null;
  hovered: boolean;
  pop: number;
}

export class ThinkingGlassesFocusView {
  onFilePinched: ((path: string) => void) | null = null;
  onFileHover: ((path: string, hovered: boolean) => void) | null = null;

  private cityRoot: SceneObject;
  private material: Material;
  private root: SceneObject | null = null;
  private files: FocusFile[] = [];
  private districtId: string = "";
  private key: string = "";
  private lookKey: string = "";
  private platform: SceneObject | null = null;
  private selected: string = "";
  private rise: number = 1;
  private pending: { d: DistrictState; selectedPath: string } | null = null;

  constructor(cityRoot: SceneObject, material: Material) {
    this.cityRoot = cityRoot;
    this.material = material;
  }

  isOpen(): boolean {
    return this.root !== null && !isNull(this.root);
  }

  getDistrictId(): string {
    return this.isOpen() ? this.districtId : "";
  }

  getSelectedPath(): string {
    return this.selected;
  }

  /**
   * Show (or refresh) the neighbourhood of `d`. A change of highlight or
   * selection only repaints: the file objects (and the Interactable a pinch is
   * still running on) stay. A change of the buildings themselves rebuilds on
   * the next update().
   */
  show(d: DistrictState, selectedPath: string): void {
    if (this.isOpen() && this.districtId === d.id && this.structureKey(d) === this.key) {
      this.pending = null;
      this.repaint(d, selectedPath);
      return;
    }
    if (this.isOpen()) {
      this.pending = { d: d, selectedPath: selectedPath };
      return;
    }
    this.build(d, selectedPath);
  }

  /** The theme changed: rebuild the open neighbourhood's meshes in place (no rise animation). */
  rebuildLook(d: DistrictState): void {
    if (!this.isOpen() || this.districtId !== d.id) return;
    this.pending = null;
    this.build(d, this.selected);
  }

  private build(d: DistrictState, selectedPath: string): void {
    const key = this.structureKey(d);
    const sameDistrict = this.isOpen() && this.districtId === d.id;
    this.clear();
    this.key = key;
    this.districtId = d.id;
    this.selected = selectedPath;
    this.lookKey = d.activeFile + "|" + selectedPath;

    const root = makeChild(this.cityRoot, RuntimeNames.focusRoot);
    const tr = root.getTransform();
    tr.setLocalPosition(new vec3(FOCUS.center.x, FOCUS.center.y, FOCUS.center.z));
    const yaw = quat.angleAxis((FOCUS.yawDeg * Math.PI) / 180, vec3.up());
    const pitch = quat.angleAxis((FOCUS.pitchDeg * Math.PI) / 180, vec3.right());
    tr.setLocalRotation(yaw.multiply(pitch));
    this.root = root;
    this.rise = sameDistrict ? 1 : 0;
    this.applyRise();

    this.buildPlatform(d);
    for (let i = 0; i < d.files.length; i++) this.addFile(root, d, d.files[i]);
  }

  private structureKey(d: DistrictState): string {
    let key = d.id + "|" + d.side;
    for (let i = 0; i < d.files.length; i++) key += "|" + d.files[i].path + ":" + d.files[i].plot + ":" + d.files[i].tier;
    return key;
  }

  /** The pad with an amber plate under the active and the selected file. */
  private buildPlatform(d: DistrictState): void {
    if (!this.root || isNull(this.root)) return;
    if (this.platform && !isNull(this.platform)) this.platform.destroy();
    this.platform = makeChild(this.root, RuntimeNames.focusPlatform);
    const part = new MeshPart();
    addPad(part, d.lot);
    addLotFrame(part);
    for (let i = 0; i < d.files.length; i++) {
      const f = d.files[i];
      if (f.path !== d.activeFile && f.path !== this.selected) continue;
      const rect = plotRect(d.side, f.plot);
      addPlotMarker(part, rect.x, rect.z, rect.cellW, rect.cellD);
    }
    part.attachTo(this.platform, this.material);
  }

  private buildFileMesh(d: DistrictState, entry: FocusFile): void {
    if (isNull(entry.object)) return;
    if (entry.mesh && !isNull(entry.mesh)) entry.mesh.destroy();
    const rect = plotRect(d.side, entry.plot);
    const shape = buildingShape(entry.path, entry.tier, rect);
    const mesh = makeChild(entry.object, RuntimeNames.districtMesh);
    const part = new MeshPart();
    addBuilding(part, 0, 0, shape, roofColor(entry.name), entry.path === d.activeFile || entry.path === this.selected);
    part.attachTo(mesh, this.material);
    mesh.getTransform().setLocalPosition(new vec3(0, entry.meshY, 0));
    entry.mesh = mesh;
  }

  private repaint(d: DistrictState, selectedPath: string): void {
    const lookKey = d.activeFile + "|" + selectedPath;
    if (lookKey === this.lookKey) return;
    const before = this.lookKey.split("|");
    this.lookKey = lookKey;
    this.selected = selectedPath;
    this.buildPlatform(d);
    // Only the buildings whose glow changed are repainted.
    const changed = [before[0], before[1], d.activeFile, selectedPath];
    for (let i = 0; i < this.files.length; i++) {
      if (changed.indexOf(this.files[i].path) >= 0) this.buildFileMesh(d, this.files[i]);
    }
  }

  hide(): void {
    this.pending = null;
    this.clear();
    this.key = "";
    this.districtId = "";
    this.selected = "";
  }

  /** World position just above a file's roof, or null when it is not shown. */
  getFileTopWorld(path: string): vec3 | null {
    for (let i = 0; i < this.files.length; i++) {
      if (this.files[i].path === path && !isNull(this.files[i].object)) {
        return this.files[i].object.getTransform().getWorldPosition();
      }
    }
    return null;
  }

  update(dt: number): void {
    if (!this.isOpen()) return;
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      this.build(p.d, p.selectedPath);
    }
    const step = Math.max(0, dt);
    if (this.rise < 1) {
      this.rise = Math.min(1, this.rise + step / RISE_SEC);
      this.applyRise();
    }
    const k = Math.min(1, step * POP_SPEED);
    for (let i = 0; i < this.files.length; i++) {
      const f = this.files[i];
      const target = f.hovered ? 1 : 0;
      if (f.pop === target || isNull(f.object)) continue;
      f.pop += (target - f.pop) * k;
      if (Math.abs(target - f.pop) < 0.01) f.pop = target;
      const s = 1 + (HOVER_SCALE - 1) * f.pop;
      f.object.getTransform().setLocalScale(new vec3(s, s, s));
    }
  }

  // ---------------------------------------------------------------- private

  private applyRise(): void {
    if (!this.root || isNull(this.root)) return;
    const e = this.rise * this.rise * (3 - 2 * this.rise);
    const s = FOCUS.scale * (0.55 + 0.45 * e);
    this.root.getTransform().setLocalScale(new vec3(s, s, s));
  }

  private addFile(root: SceneObject, d: DistrictState, f: FileState): void {
    const rect = plotRect(d.side, f.plot);
    const shape = buildingShape(f.path, f.tier, rect);
    const object = makeChild(root, focusFileName(f.plot));

    // The pinch target is the whole plot cell, not just the slim tower.
    const h = shape.roofY + 0.8;
    const collider = object.createComponent("Physics.ColliderComponent") as ColliderComponent;
    const box = Shape.createBoxShape();
    box.size = new vec3(rect.cellW * 0.94, h, rect.cellD * 0.94);
    collider.shape = box;
    // A collider is centred on its object: lift the object, lower the mesh.
    object.getTransform().setLocalPosition(new vec3(rect.x, PAD_TOP + h / 2, rect.z));

    const entry: FocusFile = {
      path: f.path, name: f.name, tier: f.tier, plot: f.plot, meshY: -(PAD_TOP + h / 2),
      object: object, mesh: null, hovered: false, pop: 0,
    };
    this.buildFileMesh(d, entry);
    const interactable = object.createComponent(Interactable.getTypeName()) as Interactable;
    interactable.onHoverEnter.add(() => this.setHovered(entry, true));
    interactable.onHoverExit.add(() => this.setHovered(entry, false));
    interactable.onTriggerEnd.add(() => {
      if (this.files.indexOf(entry) >= 0 && this.onFilePinched) this.onFilePinched(entry.path);
    });
    this.files.push(entry);
  }

  private setHovered(entry: FocusFile, hovered: boolean): void {
    if (this.files.indexOf(entry) < 0 || entry.hovered === hovered) return;
    entry.hovered = hovered;
    if (this.onFileHover) this.onFileHover(entry.path, hovered);
  }

  private clear(): void {
    const old = this.files;
    this.files = [];
    for (let i = 0; i < old.length; i++) {
      if (old[i].hovered && this.onFileHover) this.onFileHover(old[i].path, false);
    }
    if (this.root && !isNull(this.root)) this.root.destroy();
    this.root = null;
    this.platform = null;
  }
}
