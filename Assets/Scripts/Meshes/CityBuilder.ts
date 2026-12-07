/**
 * CityBuilder - code-authored geometry for the repository city (MeshBuilder).
 *
 * Draws into MeshParts only: the ground (paving, streets with lane dashes, the
 * town square, parks on empty lots), a district pad, and lightweight file
 * buildings whose silhouette comes from ThinkingGlassesCityLayout.buildingShape.
 * A whole district is one mesh, so a city of hundreds of files stays at about
 * a dozen draw calls.
 *
 * Local space: +Y up, front toward +Z, centimeters.
 * Must not: create SceneObjects, hold state, or read the scene.
 */

import { MeshPart, Palette, RGBA, mixColor, sphereProfile } from "./MeshKit";
import {
  BuildingShape, CITY_D, CITY_W, LOT_COUNT, LOT_D, LOT_W, PAD_TOP, SPIRE_CM, SQUARE, STREET_W, lotCenter,
} from "../ThinkingGlassesCityLayout";

const STREET: RGBA = [0.5, 0.6, 0.76, 1];
const DASH: RGBA = [0.92, 0.95, 1.0, 1];
const KERB: RGBA = [0.74, 0.8, 0.9, 1];
const PLAZA: RGBA = [1.0, 0.84, 0.5, 1];
const PLAZA_INLAY: RGBA = [1.0, 0.93, 0.74, 1];
const PARK: RGBA = [0.55, 0.9, 0.7, 1];
const TREE: RGBA = [0.4, 0.86, 0.6, 1];
const TRUNK: RGBA = [0.86, 0.78, 0.66, 1];
const WINDOW: RGBA = [0.5, 0.78, 1.0, 1];
const WINDOW_LIT: RGBA = [1.0, 0.95, 0.7, 1];
const BODY_A: RGBA = [0.97, 0.98, 1.0, 1];
const BODY_B: RGBA = [0.86, 0.9, 0.97, 1];

/** Pad tints, one per lot, so neighbouring districts read as different blocks. */
const PAD_TINTS: RGBA[] = [
  [0.8, 0.88, 1.0, 1], [0.82, 0.96, 0.9, 1], [1.0, 0.9, 0.86, 1], [0.9, 0.86, 1.0, 1], [0.84, 0.94, 1.0, 1],
  [1.0, 0.94, 0.82, 1], [0.86, 0.98, 0.94, 1], [0.94, 0.9, 1.0, 1], [0.88, 0.92, 1.0, 1], [1.0, 0.9, 0.92, 1],
];

export function padTint(lot: number): RGBA {
  return PAD_TINTS[((lot % PAD_TINTS.length) + PAD_TINTS.length) % PAD_TINTS.length];
}

/** Roof colour by file kind, so a district's mix of files shows in its roofs. */
export function roofColor(name: string): RGBA {
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.substring(dot + 1).toLowerCase() : "";
  switch (ext) {
    case "ts": case "tsx": return Palette.skyBlue;
    case "js": case "jsx": case "mjs": case "cjs": return Palette.amber;
    case "md": return Palette.mint;
    case "json": case "yaml": case "yml": case "toml": return [0.76, 0.7, 1.0, 1];
    case "py": case "rs": case "go": case "java": case "kt": case "cs": case "rb": case "swift": return Palette.coral;
    default: return [1.0, 0.76, 0.88, 1];
  }
}

// ---- Ground ----------------------------------------------------------------

/** Paving slab (top at y = 0), lane dashes, the town square, parks on the given empty lots. */
export function buildGround(part: MeshPart, occupied: boolean[]): void {
  part.box(0, -0.5, 0, CITY_W / 2, 0.5, CITY_D / 2, STREET);

  // Lane dashes along the three inner cross streets and the three inner avenues.
  const dashH = 0.012;
  for (let r = 0; r < 2; r++) {
    const z = -CITY_D / 2 + 0.6 + (r + 1) * LOT_D + (r + 0.5) * STREET_W;
    for (let x = -CITY_W / 2 + 1.2; x < CITY_W / 2 - 1; x += 1.5) {
      // The front cross street ends at the square.
      part.box(x + 0.35, dashH, z, 0.35, dashH, 0.06, DASH);
    }
  }
  for (let c = 0; c < 3; c++) {
    const x = -CITY_W / 2 + 0.6 + (c + 1) * LOT_W + (c + 0.5) * STREET_W;
    for (let z = -CITY_D / 2 + 1.2; z < CITY_D / 2 - 1; z += 1.5) {
      // The middle avenue stops where the square begins.
      if (c === 1 && z + 0.7 > SQUARE.z - SQUARE.d / 2) continue;
      part.box(x, dashH, z + 0.35, 0.06, dashH, 0.35, DASH);
    }
  }

  // Town square: a warm plaza with a pale inlay and a small monument.
  part.box(SQUARE.x, 0.06, SQUARE.z, SQUARE.w / 2, 0.06, SQUARE.d / 2, PLAZA);
  part.box(SQUARE.x, 0.13, SQUARE.z, SQUARE.w / 2 - 1.1, 0.01, SQUARE.d / 2 - 1.1, PLAZA_INLAY);
  const mx = SQUARE.x, mz = SQUARE.z - SQUARE.d / 2 + 1.5;
  part.box(mx, 0.3, mz, 0.7, 0.18, 0.7, KERB);
  part.box(mx, 0.95, mz, 0.16, 0.5, 0.16, Palette.white);
  part.lathe(sphereProfile(0.34, 5), 8, Palette.amberGlow, mx, 1.75, mz);

  // Parks keep an empty lot from reading as a hole.
  for (let lot = 0; lot < LOT_COUNT; lot++) {
    if (occupied[lot]) continue;
    const c = lotCenter(lot);
    part.box(c.x, PAD_TOP / 2, c.z, LOT_W / 2, PAD_TOP / 2, LOT_D / 2, PARK);
    const spots: number[][] = [[-2.3, -1.9], [1.9, -2.2], [-0.4, 0.3], [2.4, 1.6], [-2.2, 2.1]];
    for (let i = 0; i < spots.length; i++) addTree(part, c.x + spots[i][0], c.z + spots[i][1], 0.42 + 0.08 * (i % 3));
  }
}

function addTree(part: MeshPart, x: number, z: number, r: number): void {
  part.box(x, PAD_TOP + 0.3, z, 0.07, 0.3, 0.07, TRUNK);
  part.lathe(sphereProfile(r, 4), 7, TREE, x, PAD_TOP + 0.6 + r * 0.8, z);
}

// ---- District --------------------------------------------------------------

/** The raised pad of a district, in lot-local space. */
export function addPad(part: MeshPart, lot: number): void {
  part.box(0, PAD_TOP / 2, 0, LOT_W / 2, PAD_TOP / 2, LOT_D / 2, padTint(lot));
  // A slightly darker kerb line along the front edge anchors the block.
  part.box(0, PAD_TOP + 0.005, LOT_D / 2 - 0.09, LOT_W / 2, 0.005, 0.09, KERB);
}

/**
 * One file building at (x, z) on the pad. `glow` paints it amber (the file
 * being worked on). Returns nothing; the shape already says how tall it is.
 */
export function addBuilding(part: MeshPart, x: number, z: number, shape: BuildingShape, roof: RGBA, glow: boolean): void {
  const body = glow ? Palette.amberGlow : mixColor(BODY_A, BODY_B, shape.variant);
  const band = glow ? Palette.white : shape.variant > 0.82 ? WINDOW_LIT : WINDOW;
  const cap = glow ? Palette.amber : roof;
  const base = PAD_TOP;

  for (let i = 0; i < shape.levels.length; i++) {
    const l = shape.levels[i];
    const h = l.y1 - l.y0;
    part.box(x, base + (l.y0 + l.y1) / 2, z, l.hw, h / 2, l.hd, body);
    // Window bands: thin rings a hair proud of the walls.
    const floors = Math.floor(h / 0.62);
    for (let f = 0; f < floors; f++) {
      const y = base + l.y0 + (f + 0.62) * (h / Math.max(1, floors));
      part.box(x, y, z, l.hw + 0.012, 0.085, l.hd + 0.012, band);
    }
    // Every level ends in a coloured roof slab (the setbacks read as terraces).
    part.box(x, base + l.y1 + 0.03, z, l.hw + 0.02, 0.03, l.hd + 0.02, cap);
  }

  const top = shape.levels[shape.levels.length - 1];
  const topY = base + shape.roofY + 0.06;
  if (shape.pitched) {
    addPitchedRoof(part, x, topY, z, top.hw + 0.05, top.hd + 0.05, Math.min(0.55, top.hw * 0.9), cap);
  } else if (shape.roofUnit) {
    part.box(x + top.hw * 0.3, topY + 0.14, z - top.hd * 0.25, top.hw * 0.35, 0.14, top.hd * 0.3, cap);
  } else if (shape.spire) {
    part.box(x, topY + SPIRE_CM / 2, z, 0.06, SPIRE_CM / 2, 0.06, cap);
    part.box(x, topY + 0.12, z, top.hw * 0.45, 0.12, top.hd * 0.45, body);
  }
}

/** Gabled roof with its ridge along X. */
function addPitchedRoof(part: MeshPart, x: number, y: number, z: number, hw: number, hd: number, rise: number, c: RGBA): void {
  const x0 = x - hw, x1 = x + hw, z0 = z - hd, z1 = z + hd, yr = y + rise;
  const len = Math.sqrt(rise * rise + hd * hd);
  const ny = hd / len, nz = rise / len;
  part.quad([x0, y, z1], [x1, y, z1], [x1, yr, z], [x0, yr, z], [0, ny, nz], c);    // front slope
  part.quad([x1, y, z0], [x0, y, z0], [x0, yr, z], [x1, yr, z], [0, ny, -nz], c);   // back slope
  part.quad([x1, y, z1], [x1, y, z0], [x1, yr, z], [x1, yr, z], [1, 0, 0], c);      // right gable
  part.quad([x0, y, z0], [x0, y, z1], [x0, yr, z], [x0, yr, z], [-1, 0, 0], c);     // left gable
}

/** A flat amber plate marking one plot (the file being worked on). */
export function addPlotMarker(part: MeshPart, x: number, z: number, cellW: number, cellD: number): void {
  part.box(x, PAD_TOP + 0.02, z, cellW / 2 - 0.03, 0.02, cellD / 2 - 0.03, Palette.amber);
}

/** A thin amber frame around a lot (hover / open state). */
export function addLotFrame(part: MeshPart): void {
  const t = 0.16, y = PAD_TOP + 0.05, hy = 0.05;
  part.box(0, y, LOT_D / 2 - t / 2, LOT_W / 2, hy, t / 2, Palette.amberGlow);
  part.box(0, y, -LOT_D / 2 + t / 2, LOT_W / 2, hy, t / 2, Palette.amberGlow);
  part.box(LOT_W / 2 - t / 2, y, 0, t / 2, hy, LOT_D / 2, Palette.amberGlow);
  part.box(-LOT_W / 2 + t / 2, y, 0, t / 2, hy, LOT_D / 2, Palette.amberGlow);
}
