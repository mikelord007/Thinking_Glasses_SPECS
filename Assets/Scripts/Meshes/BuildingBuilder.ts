/**
 * BuildingBuilder - articulated miniature building (code-authored MeshBuilder).
 *
 * Hollow open-top box body with window strips, a flat roof lid on a hinge
 * along the back top edge, and an interior of module blocks carrying small
 * file tiles that can be highlighted.
 *
 * Local space: origin at the center of the footprint on the ground, +Y up,
 * front (door, the side the user sees) toward +Z. Units are centimeters.
 *
 * Hierarchy created by buildBuilding():
 *   <name>                 root (origin on the ground)
 *   ├─ Body                walls, floor, windows, door     (1 mesh)
 *   ├─ RoofHinge           pivot on the back top edge - rotate about X to open
 *   │  └─ RoofLid          lid slab                        (1 mesh)
 *   └─ Interior            disable while the roof is closed if desired
 *      ├─ Modules          module blocks                   (1 mesh)
 *      └─ Files            file tiles, recolored in place  (1 mesh)
 *
 * Usage:
 *   const api = buildBuildingPreset("Api", cityRoot, vertexColorMaterial);
 *   api.root.getTransform().setLocalPosition(new vec3(0, 1, -6));
 *   api.setRoofOpen(1);            // 0 = closed, 1 = fully open
 *   api.setFileHighlight(1, 0, true);
 */

import { MeshPart, Palette, RGBA, makeChild } from "./MeshKit";

export interface BuildingOptions {
  name?: string;
  /** Overall size in cm, roof lid included. */
  width?: number;
  height?: number;
  depth?: number;
  wallColor?: RGBA;
  trimColor?: RGBA;
  moduleColor?: RGBA;
  fileColor?: RGBA;
  highlightColor?: RGBA;
  /** Module blocks in a row along X (default 3). */
  moduleCount?: number;
  /**
   * File blocks on top of each module (default 1, so there is one file block
   * per module and the flat file index equals the module index).
   */
  filesPerModule?: number;
  /** Roof angle (degrees) at setRoofOpen(1). Past 90 so the lid leans back. */
  openAngleDeg?: number;
}

export type BuildingPresetName = "Web" | "Api" | "Tests";

export const BUILDING_PRESETS: { [key: string]: BuildingOptions } = {
  Web: { name: "BuildingWeb", width: 8, height: 7, depth: 7, wallColor: Palette.skyBlue, moduleCount: 3, filesPerModule: 1 },
  Api: { name: "BuildingApi", width: 8, height: 9, depth: 7, wallColor: Palette.mint, moduleCount: 3, filesPerModule: 1 },
  Tests: { name: "BuildingTests", width: 8, height: 6, depth: 7, wallColor: Palette.coral, moduleCount: 3, filesPerModule: 1 },
};

const LID_THICKNESS = 0.4;
const LID_OVERHANG = 0.2;
const WALL = 0.3;
const FLOOR = 0.25;
const FILE_TILE_H = 0.5;
/** Largest depth (cm) of one file block, so a single file per module stays a small block. */
const FILE_TILE_MAX_D = 1.8;
/** Most file blocks one building may carry (moduleCount * filesPerModule). */
export const BUILDING_MAX_FILES = 4;
const VERTS_PER_BOX = 24;

/** Pure geometry + layout numbers for one building (no scene access). */
export interface BuildingGeometry {
  body: MeshPart;
  /** In hinge-local space: hinge line is the X axis, lid extends toward +Z. */
  lid: MeshPart;
  modules: MeshPart;
  files: MeshPart;
  /** Root-local position of the hinge pivot. */
  hinge: number[];
  /** Lid box in hinge-local space (use for the roof collider). */
  lidCenter: number[];
  lidSize: number[];
  /** Root-local centers of each file tile: fileCenters[module][file]. */
  fileCenters: number[][][];
  /** Root-local top-center of each module block. */
  moduleTops: number[][];
  /** First vertex of each file tile in `files`: fileFirstVertex[module][file]. */
  fileFirstVertex: number[][];
  size: number[];
  bodyHeight: number;
}

export function buildBuildingGeometry(opts: BuildingOptions = {}): BuildingGeometry {
  const W = opts.width ?? 8;
  const H = opts.height ?? 7;
  const D = opts.depth ?? 7;
  const wallColor = opts.wallColor ?? Palette.skyBlue;
  const trim = opts.trimColor ?? Palette.white;
  const moduleColor = opts.moduleColor ?? Palette.module;
  const fileColor = opts.fileColor ?? Palette.file;
  const moduleCount = Math.max(1, opts.moduleCount ?? 3);
  const filesPerModule = Math.max(1, opts.filesPerModule ?? 1);

  // Body: the lid overhangs it on the front and both sides, flush at the back
  // (so the hinged lid never swings through the back wall).
  const bw = W - 2 * LID_OVERHANG;
  const bodyH = H - LID_THICKNESS;
  const zBack = -D / 2;
  const zFront = D / 2 - LID_OVERHANG;
  const bd = zFront - zBack;
  const cz = (zFront + zBack) / 2;
  const hx = bw / 2;

  // ---- Body: four walls + floor -------------------------------------------
  const body = new MeshPart();
  body.box(0, bodyH / 2, zFront - WALL / 2, hx, bodyH / 2, WALL / 2, wallColor);           // front
  body.box(0, bodyH / 2, zBack + WALL / 2, hx, bodyH / 2, WALL / 2, wallColor);            // back
  body.box(hx - WALL / 2, bodyH / 2, cz, WALL / 2, bodyH / 2, bd / 2 - WALL, wallColor);   // +X side
  body.box(-hx + WALL / 2, bodyH / 2, cz, WALL / 2, bodyH / 2, bd / 2 - WALL, wallColor);  // -X side
  body.box(0, FLOOR / 2, cz, hx - WALL, FLOOR / 2, bd / 2 - WALL, Palette.paleGrey);       // floor

  // ---- Window strips (slightly proud of the walls) and door ---------------
  const stripHH = 0.3;
  const proud = 0.05;
  const doorH = 1.2;
  for (let y = 2.0; y + stripHH <= bodyH - 0.45; y += 1.4) {
    body.box(0, y, zFront, hx - 0.7, stripHH, proud, trim);        // front
    // No strip on the back wall: it is flush with the lid's hinge edge, and a
    // proud strip there would push the footprint past the target depth.
    body.box(hx, y, cz, proud, stripHH, bd / 2 - 0.7, trim);       // +X side
    body.box(-hx, y, cz, proud, stripHH, bd / 2 - 0.7, trim);      // -X side
  }
  body.box(0, doorH / 2, zFront, 0.6, doorH / 2, proud, trim);     // door

  // ---- Roof lid (hinge-local: hinge line = X axis at the back top edge) ----
  const lid = new MeshPart();
  const lidDepth = bd + LID_OVERHANG;
  const lidCenter = [0, LID_THICKNESS / 2, lidDepth / 2];
  const lidSize = [W, LID_THICKNESS, lidDepth];
  lid.box(lidCenter[0], lidCenter[1], lidCenter[2], W / 2, LID_THICKNESS / 2, lidDepth / 2, trim);
  // Underside inlay in the wall color, visible when the lid is open.
  lid.box(0, -0.03, lidDepth / 2 - LID_OVERHANG / 2, hx - WALL - 0.15, 0.03, bd / 2 - WALL - 0.15, wallColor);

  // ---- Interior: module blocks in a row along X, file tiles on top --------
  const modules = new MeshPart();
  const files = new MeshPart();
  const innerW = bw - 2 * WALL;
  const innerD = bd - 2 * WALL;
  const gap = 0.35;
  const mw = (innerW - gap * (moduleCount + 1)) / moduleCount;
  const md = innerD - 2 * gap;
  const interiorH = bodyH - FLOOR;
  const mh = Math.max(0.8, interiorH * 0.5);
  const tileGap = 0.25;
  const tileD = Math.min(FILE_TILE_MAX_D, (md - tileGap * (filesPerModule + 1)) / filesPerModule);
  const tileW = mw - 0.4;

  const fileCenters: number[][][] = [];
  const fileFirstVertex: number[][] = [];
  const moduleTops: number[][] = [];
  for (let m = 0; m < moduleCount; m++) {
    const mx = -innerW / 2 + gap + mw / 2 + m * (mw + gap);
    modules.box(mx, FLOOR + mh / 2, cz, mw / 2, mh / 2, md / 2, moduleColor);
    moduleTops.push([mx, FLOOR + mh, cz]);

    const centers: number[][] = [];
    const firsts: number[] = [];
    for (let f = 0; f < filesPerModule; f++) {
      // File 0 is nearest the front (+Z) so it is the easiest to see.
      const fz = cz + md / 2 - tileGap - tileD / 2 - f * (tileD + tileGap);
      const fy = FLOOR + mh + FILE_TILE_H / 2;
      firsts.push(files.box(mx, fy, fz, tileW / 2, FILE_TILE_H / 2, tileD / 2, fileColor));
      centers.push([mx, fy, fz]);
    }
    fileCenters.push(centers);
    fileFirstVertex.push(firsts);
  }

  return {
    body, lid, modules, files,
    hinge: [0, bodyH, zBack],
    lidCenter, lidSize,
    fileCenters, moduleTops, fileFirstVertex,
    size: [W, H, D],
    bodyHeight: bodyH,
  };
}

/** Scene handles and pose controls for one built building. */
export class BuildingRig {
  readonly root: SceneObject;
  readonly body: SceneObject;
  /** Pivot on the back top edge. Driven by setRoofOpen(). */
  readonly roofHinge: SceneObject;
  /** Carries the lid mesh - put the roof's pinch collider here. */
  readonly roofLid: SceneObject;
  readonly interior: SceneObject;
  /** Overall size in cm (x, y, z), lid closed. */
  readonly sizeCm: vec3;
  /** Lid box in RoofLid local space - collider center and size. */
  readonly lidCenter: vec3;
  readonly lidSize: vec3;
  readonly moduleCount: number;
  readonly filesPerModule: number;
  readonly openAngleDeg: number;

  private geo: BuildingGeometry;
  private fileColor: RGBA;
  private highlightColor: RGBA;
  private openAmount: number = 0;
  private highlighted: number = -1;

  constructor(parent: SceneObject, material: Material, opts: BuildingOptions = {}) {
    const geo = buildBuildingGeometry(opts);
    this.geo = geo;
    this.fileColor = opts.fileColor ?? Palette.file;
    this.highlightColor = opts.highlightColor ?? Palette.amberGlow;
    this.openAngleDeg = opts.openAngleDeg ?? 110;
    this.moduleCount = geo.fileCenters.length;
    this.filesPerModule = geo.fileCenters[0].length;
    this.sizeCm = new vec3(geo.size[0], geo.size[1], geo.size[2]);
    this.lidCenter = new vec3(geo.lidCenter[0], geo.lidCenter[1], geo.lidCenter[2]);
    this.lidSize = new vec3(geo.lidSize[0], geo.lidSize[1], geo.lidSize[2]);

    this.root = makeChild(parent, opts.name ?? "Building");

    this.body = makeChild(this.root, "Body");
    geo.body.attachTo(this.body, material);

    this.roofHinge = makeChild(this.root, "RoofHinge");
    this.roofHinge.getTransform().setLocalPosition(new vec3(geo.hinge[0], geo.hinge[1], geo.hinge[2]));
    this.roofLid = makeChild(this.roofHinge, "RoofLid");
    geo.lid.attachTo(this.roofLid, material);

    this.interior = makeChild(this.root, "Interior");
    geo.modules.attachTo(makeChild(this.interior, "Modules"), material);
    geo.files.attachTo(makeChild(this.interior, "Files"), material);
  }

  /** Total number of file blocks (moduleCount * filesPerModule). */
  get fileCount(): number {
    return this.moduleCount * this.filesPerModule;
  }

  /** Flat index of the amber file block, or -1 when none is highlighted. */
  get highlightIndex(): number {
    return this.highlighted;
  }

  /**
   * Highlight exactly one file block amber by flat index (0 .. fileCount - 1,
   * index = module * filesPerModule + file; modules run from -X to +X).
   * Any other block returns to its normal color. -1 or out of range clears.
   */
  setHighlight(index: number): void {
    this.clearHighlights();
    if (index < 0 || index >= this.fileCount || Math.floor(index) !== index) return;
    this.highlighted = index;
    this.setFileHighlight(Math.floor(index / this.filesPerModule), index % this.filesPerModule, true);
  }

  /** Center of a file block (flat index) in root-local space. */
  getFileLocalPositionByIndex(index: number): vec3 {
    const i = Math.max(0, Math.min(this.fileCount - 1, Math.floor(index)));
    return this.getFileLocalPosition(Math.floor(i / this.filesPerModule), i % this.filesPerModule);
  }

  /** 0 = closed, 1 = fully open (lid swung up and back by openAngleDeg). */
  setRoofOpen(amount: number): void {
    const t = Math.max(0, Math.min(1, amount));
    this.openAmount = t;
    const angle = -t * this.openAngleDeg * (Math.PI / 180);
    this.roofHinge.getTransform().setLocalRotation(quat.angleAxis(angle, vec3.right()));
  }

  getRoofOpen(): number {
    return this.openAmount;
  }

  /** Turn one file tile amber (on) or back to its normal color (off). */
  setFileHighlight(moduleIndex: number, fileIndex: number, on: boolean): void {
    this.setFileColor(moduleIndex, fileIndex, on ? this.highlightColor : this.fileColor);
  }

  /** Set a file tile to any color (e.g. to pulse the highlight). */
  setFileColor(moduleIndex: number, fileIndex: number, color: RGBA): void {
    const row = this.geo.fileFirstVertex[moduleIndex];
    if (!row || row[fileIndex] === undefined) return;
    this.geo.files.recolorRange(row[fileIndex], VERTS_PER_BOX, color);
  }

  clearHighlights(): void {
    this.highlighted = -1;
    for (let m = 0; m < this.moduleCount; m++) {
      for (let f = 0; f < this.filesPerModule; f++) {
        this.setFileColor(m, f, this.fileColor);
      }
    }
  }

  /** Center of a file tile in root-local space (e.g. to anchor a tag). */
  getFileLocalPosition(moduleIndex: number, fileIndex: number): vec3 {
    const c = this.geo.fileCenters[moduleIndex][fileIndex];
    return new vec3(c[0], c[1], c[2]);
  }

  /** Top-center of a module block in root-local space. */
  getModuleTopLocalPosition(moduleIndex: number): vec3 {
    const c = this.geo.moduleTops[moduleIndex];
    return new vec3(c[0], c[1], c[2]);
  }
}

export function buildBuilding(parent: SceneObject, material: Material, opts: BuildingOptions = {}): BuildingRig {
  return new BuildingRig(parent, material, opts);
}

export function buildBuildingPreset(
  preset: BuildingPresetName,
  parent: SceneObject,
  material: Material,
  overrides: BuildingOptions = {}
): BuildingRig {
  return new BuildingRig(parent, material, { ...BUILDING_PRESETS[preset], ...overrides });
}
