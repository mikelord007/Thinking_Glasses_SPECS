/**
 * CityBuilder - code-authored geometry for the repository city (MeshBuilder).
 *
 * Draws into MeshParts only: the ground (paving, streets with lane dashes, the
 * town square, parks on empty lots), a district pad, and lightweight file
 * buildings whose silhouette comes from ThinkingGlassesCityLayout.buildingShape.
 * A whole district is one mesh, so a city of hundreds of files stays at about
 * a dozen draw calls.
 *
 * Colours, roof finish, trees and the square's centrepiece come from the active
 * theme (ThinkingGlassesTheme); nothing here branches on a theme's name.
 *
 * Local space: +Y up, front toward +Z, centimeters.
 * Must not: create SceneObjects, hold state, or read the scene.
 */

import { LathePoint, MeshPart, Palette, RGBA, mixColor, sphereProfile } from "./MeshKit";
import {
  BuildingShape, CITY_D, CITY_W, LOT_COUNT, LOT_D, LOT_W, PAD_TOP, SPIRE_CM, SQUARE, STREET_W, lotCenter,
} from "../ThinkingGlassesCityLayout";
import { activeTheme } from "../ThinkingGlassesTheme";

/** Pad tints, one per lot, so neighbouring districts read as different blocks. */
const PAD_TINTS: RGBA[] = [
  [0.8, 0.88, 1.0, 1], [0.82, 0.96, 0.9, 1], [1.0, 0.9, 0.86, 1], [0.9, 0.86, 1.0, 1], [0.84, 0.94, 1.0, 1],
  [1.0, 0.94, 0.82, 1], [0.86, 0.98, 0.94, 1], [0.94, 0.9, 1.0, 1], [0.88, 0.92, 1.0, 1], [1.0, 0.9, 0.92, 1],
];

export function padTint(lot: number): RGBA {
  const g = activeTheme().ground;
  const base = PAD_TINTS[((lot % PAD_TINTS.length) + PAD_TINTS.length) % PAD_TINTS.length];
  return g.padMixAmount > 0 ? mixColor(base, g.padMix, g.padMixAmount) : base;
}

/** Roof colour by file kind, so a district's mix of files shows in its roofs. */
export function roofColor(name: string): RGBA {
  const b = activeTheme().buildings;
  const base = baseRoofColor(name);
  return b.roofMixAmount > 0 ? mixColor(base, b.roofMix, b.roofMixAmount) : base;
}

function baseRoofColor(name: string): RGBA {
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
  const theme = activeTheme();
  const g = theme.ground;
  part.box(0, -0.5, 0, CITY_W / 2, 0.5, CITY_D / 2, g.street);

  // Lane dashes along the three inner cross streets and the three inner avenues.
  const dashH = 0.012;
  for (let r = 0; r < 2; r++) {
    const z = -CITY_D / 2 + 0.6 + (r + 1) * LOT_D + (r + 0.5) * STREET_W;
    for (let x = -CITY_W / 2 + 1.2; x < CITY_W / 2 - 1; x += 1.5) {
      // The front cross street ends at the square.
      part.box(x + 0.35, dashH, z, 0.35, dashH, 0.06, g.dash);
    }
  }
  for (let c = 0; c < 3; c++) {
    const x = -CITY_W / 2 + 0.6 + (c + 1) * LOT_W + (c + 0.5) * STREET_W;
    for (let z = -CITY_D / 2 + 1.2; z < CITY_D / 2 - 1; z += 1.5) {
      // The middle avenue stops where the square begins.
      if (c === 1 && z + 0.7 > SQUARE.z - SQUARE.d / 2) continue;
      part.box(x, dashH, z + 0.35, 0.06, dashH, 0.35, g.dash);
    }
  }

  // Town square: a plaza with an inlay and a centrepiece.
  part.box(SQUARE.x, 0.06, SQUARE.z, SQUARE.w / 2, 0.06, SQUARE.d / 2, g.plaza);
  part.box(SQUARE.x, 0.13, SQUARE.z, SQUARE.w / 2 - 1.1, 0.01, SQUARE.d / 2 - 1.1, g.plazaInlay);
  addCentrepiece(part, SQUARE.x, SQUARE.z - SQUARE.d / 2 + 1.5);

  // Parks keep an empty lot from reading as a hole.
  for (let lot = 0; lot < LOT_COUNT; lot++) {
    if (occupied[lot]) continue;
    const c = lotCenter(lot);
    part.box(c.x, PAD_TOP / 2, c.z, LOT_W / 2, PAD_TOP / 2, LOT_D / 2, g.park);
    const spots: number[][] = [[-2.3, -1.9], [1.9, -2.2], [-0.4, 0.3], [2.4, 1.6], [-2.2, 2.1]];
    for (let i = 0; i < spots.length; i++) addTree(part, c.x + spots[i][0], c.z + spots[i][1], 0.42 + 0.08 * (i % 3));
  }
}

/** The theme's centrepiece of the town square, standing on the plaza at (x, z). */
export function addCentrepiece(part: MeshPart, mx: number, mz: number): void {
  const theme = activeTheme();
  const g = theme.ground;
  const centrepiece = theme.decor.centrepiece;
  if (centrepiece === "tree") addFestiveTree(part, mx, 0.12, mz);
  else if (centrepiece === "pumpkin") addPumpkin(part, mx, 0.12, mz, 0.85);
  else {
    part.box(mx, 0.3, mz, 0.7, 0.18, 0.7, g.kerb);
    part.box(mx, 0.95, mz, 0.16, 0.5, 0.16, Palette.white);
    part.lathe(sphereProfile(0.34, 5), 8, Palette.amberGlow, mx, 1.75, mz);
  }
}

/** A tree in the theme's style standing on a pad (base y = PAD_TOP). Exported for the Streets ground. */
export function addTree(part: MeshPart, x: number, z: number, r: number): void {
  const theme = activeTheme();
  const g = theme.ground;
  const style = theme.decor.trees;
  if (style === "pine") {
    part.box(x, PAD_TOP + 0.15, z, 0.07, 0.15, 0.07, g.trunk);
    part.lathe(coneProfile(r * 1.25, r * 1.5), 8, g.tree, x, PAD_TOP + 0.25, z);
    part.lathe(coneProfile(r * 0.95, r * 1.3), 8, g.tree, x, PAD_TOP + 0.25 + r * 0.8, z);
    // Snow on the tip.
    part.lathe(coneProfile(r * 0.45, r * 0.55), 8, Palette.white, x, PAD_TOP + 0.25 + r * 1.6, z);
  } else if (style === "bare") {
    // A crooked dead tree: trunk, two bent branches.
    const t = 0.07;
    const h = 0.75 + r * 0.6;
    part.box(x, PAD_TOP + h / 2, z, t, h / 2, t, g.trunk);
    part.box(x - 0.22, PAD_TOP + h * 0.62, z, 0.22, t * 0.8, t * 0.8, g.trunk);
    part.box(x - 0.42, PAD_TOP + h * 0.62 + 0.16, z, t * 0.8, 0.16, t * 0.8, g.trunk);
    part.box(x + 0.18, PAD_TOP + h * 0.82, z, 0.18, t * 0.8, t * 0.8, g.trunk);
    part.box(x + 0.34, PAD_TOP + h * 0.82 + 0.12, z, t * 0.8, 0.12, t * 0.8, g.trunk);
    part.lathe(sphereProfile(r * 0.45, 4), 7, g.tree, x, PAD_TOP + h + r * 0.2, z);
  } else {
    part.box(x, PAD_TOP + 0.3, z, 0.07, 0.3, 0.07, g.trunk);
    part.lathe(sphereProfile(r, 4), 7, g.tree, x, PAD_TOP + 0.6 + r * 0.8, z);
  }
}

/** Solid cone of radius `r` and height `h` standing on y = 0. */
function coneProfile(r: number, h: number): LathePoint[] {
  const len = Math.sqrt(r * r + h * h);
  const nr = h / len, ny = r / len;
  return [
    { r: 0, y: 0, nr: 0, ny: -1 },
    { r: r, y: 0, nr: 0, ny: -1 },
    { r: r, y: 0, nr: nr, ny: ny },
    { r: 0, y: h, nr: nr, ny: ny },
  ];
}

/** The square's Christmas tree: tiers of pine, baubles and a glowing star. */
function addFestiveTree(part: MeshPart, x: number, y: number, z: number): void {
  const g = activeTheme().ground;
  part.box(x, y + 0.2, z, 0.5, 0.2, 0.5, [0.95, 0.3, 0.32, 1]);
  part.box(x, y + 0.55, z, 0.14, 0.2, 0.14, g.trunk);
  part.lathe(coneProfile(1.15, 1.4), 12, g.tree, x, y + 0.6, z);
  part.lathe(coneProfile(0.9, 1.2), 12, g.tree, x, y + 1.3, z);
  part.lathe(coneProfile(0.6, 1.0), 12, g.tree, x, y + 1.95, z);
  const baubles: number[][] = [[0.8, 0.95, 0.4], [-0.75, 1.0, 0.45], [0.1, 1.1, 0.9], [0.55, 1.65, 0.35], [-0.4, 1.7, 0.5], [0.15, 2.3, 0.4]];
  const colors: RGBA[] = [[1.0, 0.3, 0.3, 1], [1.0, 0.85, 0.3, 1], [0.5, 0.8, 1.0, 1]];
  for (let i = 0; i < baubles.length; i++) {
    const b = baubles[i];
    part.lathe(sphereProfile(0.12, 4), 6, colors[i % colors.length], x + b[0], y + b[1], z + b[2]);
  }
  part.lathe(sphereProfile(0.24, 5), 8, Palette.amberGlow, x, y + 3.05, z);
}

/**
 * A pumpkin lantern with a glowing face (front +Z), its base on y.
 * Exported for the theme decor's lanterns.
 */
export function addPumpkin(part: MeshPart, x: number, y: number, z: number, r: number): void {
  const orange: RGBA = [1.0, 0.55, 0.15, 1];
  const rib: RGBA = [0.92, 0.45, 0.1, 1];
  const glow: RGBA = [1.0, 0.95, 0.55, 1];
  const h = r * 0.8;
  // Squashed sphere with darker ribs.
  const first = part.lathe(sphereProfile(r, 6), 12, orange, x, y + h, z, (vx, _vy, vz) => {
    const a = Math.atan2(vz, vx);
    return Math.cos(a * 6) > 0.75 ? rib : null;
  });
  for (let v = first; v < part.vertexCount; v++) {
    const o = v * 10 + 1;
    part.data[o] = y + h + (part.data[o] - (y + h)) * 0.8;
  }
  // Stem.
  part.box(x, y + h + r * 0.8 + 0.08, z, r * 0.1, 0.1, r * 0.1, [0.55, 0.85, 0.4, 1]);
  // Face: two eyes and a mouth, glowing, just proud of the front.
  const fz = z + r * 0.97;
  const s = r * 0.13;
  part.box(x - r * 0.35, y + h + r * 0.18, fz, s, s, 0.02, glow);
  part.box(x + r * 0.35, y + h + r * 0.18, fz, s, s, 0.02, glow);
  part.box(x, y + h - r * 0.25, fz, r * 0.42, s * 0.6, 0.02, glow);
}

// ---- District --------------------------------------------------------------

/** The raised pad of a district, in lot-local space. */
export function addPad(part: MeshPart, lot: number): void {
  part.box(0, PAD_TOP / 2, 0, LOT_W / 2, PAD_TOP / 2, LOT_D / 2, padTint(lot));
  // A slightly darker kerb line along the front edge anchors the block.
  part.box(0, PAD_TOP + 0.005, LOT_D / 2 - 0.09, LOT_W / 2, 0.005, 0.09, activeTheme().ground.kerb);
}

/**
 * One file building at (x, z) on the pad. `glow` paints it amber (the file
 * being worked on). Returns nothing; the shape already says how tall it is.
 */
export interface BuildingLook {
  /** Blend the walls toward this colour (a district's hue in the Streets layout). */
  tint?: RGBA;
  tintAmount?: number;
  /** Overview detail: fewer, wider-spaced window bands. */
  simple?: boolean;
}

export function addBuilding(part: MeshPart, x: number, z: number, shape: BuildingShape, roof: RGBA, glow: boolean, opts?: BuildingLook): void {
  const look = activeTheme().buildings;
  let body = glow ? Palette.amberGlow : mixColor(look.bodyA, look.bodyB, shape.variant);
  if (!glow && opts && opts.tint && opts.tintAmount) body = mixColor(body, opts.tint, opts.tintAmount);
  const band = glow ? Palette.white : shape.variant > 0.82 ? look.windowLit : look.window;
  const cap = glow ? Palette.amber : roof;
  const snow = look.roofStyle === "snow";
  const base = PAD_TOP;
  const floorCm = opts && opts.simple ? 1.25 : 0.62;

  for (let i = 0; i < shape.levels.length; i++) {
    const l = shape.levels[i];
    const h = l.y1 - l.y0;
    part.box(x, base + (l.y0 + l.y1) / 2, z, l.hw, h / 2, l.hd, body);
    // Window bands: thin rings a hair proud of the walls.
    const floors = Math.floor(h / floorCm);
    for (let f = 0; f < floors; f++) {
      const y = base + l.y0 + (f + 0.62) * (h / Math.max(1, floors));
      part.box(x, y, z, l.hw + 0.012, 0.085, l.hd + 0.012, band);
    }
    // Every level ends in a coloured roof slab (the setbacks read as terraces).
    part.box(x, base + l.y1 + 0.03, z, l.hw + 0.02, 0.03, l.hd + 0.02, cap);
    // Snow settles on every terrace, a little inside the edge.
    if (snow) part.box(x, base + l.y1 + 0.1, z, l.hw - 0.03, 0.045, l.hd - 0.03, look.roofAccent);
  }

  const top = shape.levels[shape.levels.length - 1];
  const topY = base + shape.roofY + 0.06;
  if (look.roofStyle === "crooked" && !glow) {
    // Haunted: a leaning, pointed roof with a glowing tip. The glowing building
    // (the file being worked on) keeps its flat roof: a worker stands on it.
    const rise = Math.max(0.7, Math.min(1.6, top.hw * 1.7)) + (shape.spire ? 0.5 : 0);
    const lean = (shape.variant - 0.5) * top.hw * 0.9;
    const apex = addCrookedRoof(part, x, topY, z, top.hw + 0.06, top.hd + 0.06, rise, lean, cap);
    part.box(apex[0], apex[1] + 0.05, apex[2], 0.06, 0.06, 0.06, look.roofAccent);
    return;
  }
  const slopes = snow ? look.roofAccent : cap;
  if (shape.pitched) {
    addPitchedRoof(part, x, topY, z, top.hw + 0.05, top.hd + 0.05, Math.min(0.55, top.hw * 0.9), slopes, cap);
  } else if (shape.roofUnit) {
    part.box(x + top.hw * 0.3, topY + 0.14, z - top.hd * 0.25, top.hw * 0.35, 0.14, top.hd * 0.3, cap);
    if (snow) part.box(x + top.hw * 0.3, topY + 0.3, z - top.hd * 0.25, top.hw * 0.33, 0.03, top.hd * 0.28, look.roofAccent);
  } else if (shape.spire) {
    part.box(x, topY + SPIRE_CM / 2, z, 0.06, SPIRE_CM / 2, 0.06, cap);
    part.box(x, topY + 0.12, z, top.hw * 0.45, 0.12, top.hd * 0.45, body);
  }
}

/** Gabled roof with its ridge along X. */
function addPitchedRoof(part: MeshPart, x: number, y: number, z: number, hw: number, hd: number, rise: number, c: RGBA, gable: RGBA): void {
  const x0 = x - hw, x1 = x + hw, z0 = z - hd, z1 = z + hd, yr = y + rise;
  const len = Math.sqrt(rise * rise + hd * hd);
  const ny = hd / len, nz = rise / len;
  part.quad([x0, y, z1], [x1, y, z1], [x1, yr, z], [x0, yr, z], [0, ny, nz], c);    // front slope
  part.quad([x1, y, z0], [x0, y, z0], [x0, yr, z], [x1, yr, z], [0, ny, -nz], c);   // back slope
  part.quad([x1, y, z1], [x1, y, z0], [x1, yr, z], [x1, yr, z], [1, 0, 0], gable);  // right gable
  part.quad([x0, y, z0], [x0, y, z1], [x0, yr, z], [x0, yr, z], [-1, 0, 0], gable); // left gable
}

/** Four-sided pointed roof whose apex leans sideways by `lean`. Returns the apex. */
function addCrookedRoof(part: MeshPart, x: number, y: number, z: number, hw: number, hd: number, rise: number, lean: number, c: RGBA): number[] {
  const x0 = x - hw, x1 = x + hw, z0 = z - hd, z1 = z + hd;
  const apex = [x + lean, y + rise, z + lean * 0.3];
  const tri = (a: number[], b: number[]) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = apex[0] - a[0], vy = apex[1] - a[1], vz = apex[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    nx /= l; ny /= l; nz /= l;
    part.quad(a, b, apex, apex, [nx, ny, nz], c);
  };
  tri([x0, y, z1], [x1, y, z1]); // front
  tri([x1, y, z1], [x1, y, z0]); // right
  tri([x1, y, z0], [x0, y, z0]); // back
  tri([x0, y, z0], [x0, y, z1]); // left
  return apex;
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
