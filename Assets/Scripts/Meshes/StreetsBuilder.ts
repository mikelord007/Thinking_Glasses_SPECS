/**
 * StreetsBuilder - code-authored geometry for the Streets layout (MeshBuilder).
 *
 * Draws into MeshParts only: the ground (verge, hedge, ring road, avenue with lane
 * dashes and crossings, the planted boulevard, street lights, the town square and
 * the open blocks: lawns, a park, a playground, a patch of bushes) and one
 * district's blocks with its file buildings. All of the ground is one mesh and
 * each district one mesh, so a city of a hundred files stays at about a dozen
 * draw calls. Where things stand comes from ThinkingGlassesStreetsLayout; colours
 * and tree style from the active theme.
 *
 * Local space: CityRoot-local, +Y up, front toward +Z, centimeters.
 * Must not: create SceneObjects, hold state, or read the scene.
 */

import { MeshPart, Palette, RGBA, mixColor, roundedCylinderProfile, sphereProfile } from "./MeshKit";
import { addBuilding, addCentrepiece, addPlotMarker, addTree, roofColor } from "./CityBuilder";
import { PAD_TOP } from "../ThinkingGlassesCityLayout";
import { OpenKind, StreetRect, StreetsGrid, StreetsPlan, streetShape } from "../ThinkingGlassesStreetsLayout";
import { DistrictState } from "../ThinkingGlassesCityState";
import { activeTheme } from "../ThinkingGlassesTheme";

/** One hue per district (by lot), strong enough to tell neighbourhoods apart without labels. */
const DISTRICT_HUES: RGBA[] = [
  [0.45, 0.68, 1.0, 1],  // blue
  [1.0, 0.62, 0.45, 1],  // coral
  [0.72, 0.58, 1.0, 1],  // violet
  [1.0, 0.84, 0.36, 1],  // yellow
  [0.4, 0.88, 0.92, 1],  // cyan
  [1.0, 0.56, 0.78, 1],  // pink
  [0.86, 0.7, 0.52, 1],  // tan
  [0.62, 0.74, 0.88, 1], // slate
  [1.0, 0.7, 0.3, 1],    // orange
  [0.82, 0.92, 0.5, 1],  // lime
];

export function districtHue(lot: number): RGBA {
  const g = activeTheme().ground;
  const base = DISTRICT_HUES[((lot % DISTRICT_HUES.length) + DISTRICT_HUES.length) % DISTRICT_HUES.length];
  return g.padMixAmount > 0 ? mixColor(base, g.padMix, g.padMixAmount * 0.6) : base;
}

/** Top of an open block's lawn. */
const LAWN_TOP = 0.12;
const TREE_R = 0.42;
const LIGHT_H = 1.7;

// ---- Ground ----------------------------------------------------------------------

export function buildStreetsGround(part: MeshPart, grid: StreetsGrid, open: { block: number; kind: OpenKind }[]): void {
  const theme = activeTheme();
  const g = theme.ground;
  const W = grid.cityW / 2, D = grid.cityD / 2;
  const VERGE_W = grid.vergeW, RING_W = grid.ringW;
  const AVENUE_X = grid.avenueX, AVENUE_W = grid.avenueW;
  const BOULEVARD_Z = grid.boulevardZ, BOULEVARD_W = grid.boulevardW;
  const enlarged = grid.buildingScale > 1;

  // Paving slab: every road is the slab showing between blocks.
  part.box(0, -0.5, 0, W, 0.5, D, g.street);

  // The green verge around the city with a pale kerb where it meets the desk (or floor).
  const vh = 0.07;
  part.box(0, vh, -D + VERGE_W / 2, W, vh, VERGE_W / 2, g.park);
  part.box(0, vh, D - VERGE_W / 2, W, vh, VERGE_W / 2, g.park);
  part.box(-W + VERGE_W / 2, vh, 0, VERGE_W / 2, vh, D - VERGE_W, g.park);
  part.box(W - VERGE_W / 2, vh, 0, VERGE_W / 2, vh, D - VERGE_W, g.park);
  const k = 0.06;
  part.box(0, 0.1, -D + k, W, 0.1, k, g.kerb);
  part.box(0, 0.1, D - k, W, 0.1, k, g.kerb);
  part.box(-W + k, 0.1, 0, k, 0.1, D, g.kerb);
  part.box(W - k, 0.1, 0, k, 0.1, D, g.kerb);
  // A low hedge along the back and the sides (the front stays open toward the viewer).
  // On the wide Enlarged verge it runs along the outer edge, leaving a strip of open grass.
  const hedge = mixColor(g.tree, g.park, 0.3);
  const hedgeIn = enlarged ? 0.55 : VERGE_W / 2;
  for (let x = -W + 0.9; x <= W - 0.9; x += 1.45) part.lathe(sphereProfile(0.24, 3), 6, hedge, x, 0.2, -D + hedgeIn);
  for (let z = -D + 2.2; z <= D - 1.6; z += 1.45) {
    part.lathe(sphereProfile(0.24, 3), 6, hedge, -W + hedgeIn, 0.2, z);
    part.lathe(sphereProfile(0.24, 3), 6, hedge, W - hedgeIn, 0.2, z);
  }
  if (enlarged) {
    // A few small clumps of trees on the wide margin (back corners, one front side), not a row.
    const clumps = [[-W + VERGE_W * 0.6, -D + VERGE_W * 0.6], [W - VERGE_W * 0.6, -D + VERGE_W * 0.6], [W - VERGE_W * 0.6, D * 0.35]];
    for (let i = 0; i < clumps.length; i++) {
      const cx = clumps[i][0], cz = clumps[i][1];
      addTreeAt(part, cx, cz, 0.14);
      addTreeAt(part, cx + 0.75, cz + 0.35, 0.14);
      addTreeAt(part, cx + 0.2, cz + 0.95, 0.14);
    }
  }

  // Lane dashes: the ring road and the main avenue.
  const dashH = 0.012;
  const ringZ0 = -D + VERGE_W + RING_W / 2, ringZ1 = D - VERGE_W - RING_W / 2;
  const ringX0 = -W + VERGE_W + RING_W / 2, ringX1 = W - VERGE_W - RING_W / 2;
  for (let x = ringX0 + 0.8; x < ringX1 - 0.6; x += 1.4) {
    part.box(x, dashH, ringZ0, 0.3, dashH, 0.04, g.dash);
    if (Math.abs(x) > grid.square.w / 2 + 0.3) part.box(x, dashH, ringZ1, 0.3, dashH, 0.04, g.dash);
  }
  for (let z = ringZ0 + 0.8; z < ringZ1 - 0.6; z += 1.4) {
    part.box(ringX0, dashH, z, 0.04, dashH, 0.3, g.dash);
    part.box(ringX1, dashH, z, 0.04, dashH, 0.3, g.dash);
  }
  const squareBack = grid.square.z - grid.square.d / 2;
  for (let z = ringZ0 + 0.9; z < squareBack - 1.2; z += 1.2) {
    if (Math.abs(z - BOULEVARD_Z) < BOULEVARD_W / 2 + 0.2) continue;
    part.box(AVENUE_X, dashH, z, 0.06, dashH, 0.34, g.dash);
  }
  // Zebra crossings where the avenue leaves the square and crosses the boulevard.
  addZebra(part, AVENUE_X, squareBack - 0.4, AVENUE_W, g.dash);
  addZebra(part, AVENUE_X, BOULEVARD_Z - BOULEVARD_W / 2 - 0.3, AVENUE_W, g.dash);
  addZebra(part, AVENUE_X, BOULEVARD_Z + BOULEVARD_W / 2 + 0.3, AVENUE_W, g.dash);

  // The boulevard's planted median: a strip of grass; Compact has evenly spaced trees,
  // Enlarged only a clump of three near each end (sparse, not one per gap).
  for (let c = 0; c < grid.cols; c++) {
    const b = grid.blocks[grid.blockAt(c, 0)];
    part.box(b.x, 0.06, BOULEVARD_Z, b.w / 2, 0.06, 0.2, g.park);
    if (!enlarged) {
      for (let t = -1; t <= 1; t += 2) addTreeAt(part, b.x + t * 1.1, BOULEVARD_Z, 0.06);
    } else if (c === 1 || c === grid.cols - 2) {
      for (let t = -1; t <= 1; t++) addTreeAt(part, b.x + t * 0.9, BOULEVARD_Z, 0.06);
    }
  }

  // Street lights along both sides of the avenue, all the same size.
  for (let r = 0; r < grid.rows - 1; r++) {
    const z = grid.blocks[grid.blockAt(grid.avenueGap, r)].z;
    for (let side = -1; side <= 1; side += 2) {
      const x = AVENUE_X + side * (AVENUE_W / 2 + 0.14);
      addStreetLight(part, x, z - 1.3, -side);
      addStreetLight(part, x, z + 1.3, -side);
    }
  }

  // Town square: a plaza with an inlay, the centrepiece and a light at each corner.
  const s = grid.square;
  part.box(s.x, 0.06, s.z, s.w / 2, 0.06, s.d / 2, g.plaza);
  part.box(s.x, 0.13, s.z, s.w / 2 - 0.9, 0.01, s.d / 2 - 0.8, g.plazaInlay);
  addCentrepiece(part, s.x, s.z - s.d / 2 + 1.15);
  addStreetLight(part, s.x - s.w / 2 + 0.25, s.z - s.d / 2 + 0.25, 1);
  addStreetLight(part, s.x + s.w / 2 - 0.25, s.z - s.d / 2 + 0.25, -1);

  for (let i = 0; i < open.length; i++) addOpenBlock(part, grid.blocks[open[i].block], open[i].kind);
}

function addZebra(part: MeshPart, x: number, z: number, width: number, c: RGBA): void {
  const n = 5;
  const step = (width - 0.2) / n;
  for (let i = 0; i < n; i++) part.box(x - width / 2 + 0.1 + (i + 0.5) * step, 0.014, z, step * 0.28, 0.014, 0.22, c);
}

/** A tree of the standard size whose base stands at height `y`. */
function addTreeAt(part: MeshPart, x: number, z: number, y: number): void {
  // addTree stands on the pad top: shift by the difference.
  const first = part.vertexCount;
  addTree(part, x, z, TREE_R);
  const dy = y - PAD_TOP;
  if (Math.abs(dy) > 1e-6) for (let v = first; v < part.vertexCount; v++) part.data[v * 10 + 1] += dy;
}

/** A street light: pole, an arm reaching over the road (direction `dir` in x), a glowing head. */
function addStreetLight(part: MeshPart, x: number, z: number, dir: number): void {
  const pole: RGBA = [0.82, 0.86, 0.94, 1];
  part.box(x, LIGHT_H / 2, z, 0.04, LIGHT_H / 2, 0.04, pole);
  part.box(x + dir * 0.18, LIGHT_H, z, 0.2, 0.03, 0.03, pole);
  part.box(x + dir * 0.34, LIGHT_H - 0.06, z, 0.08, 0.05, 0.07, Palette.amberGlow);
}

function addLawnBase(part: MeshPart, b: StreetRect): void {
  const g = activeTheme().ground;
  part.box(b.x, 0.04, b.z, b.w / 2, 0.04, b.d / 2, g.kerb);
  part.box(b.x, LAWN_TOP / 2, b.z, b.w / 2 - 0.14, LAWN_TOP / 2, b.d / 2 - 0.14, g.park);
}

function addOpenBlock(part: MeshPart, b: StreetRect, kind: OpenKind): void {
  const g = activeTheme().ground;
  addLawnBase(part, b);
  const y = LAWN_TOP;
  if (kind === "park") {
    // Two crossing paths, a pond, a bench, and a grove at the back.
    const path = mixColor(g.plaza, Palette.white, 0.4);
    part.box(b.x, y + 0.01, b.z, 0.16, 0.01, b.d / 2 - 0.14, path);
    part.box(b.x, y + 0.01, b.z + 0.6, b.w / 2 - 0.14, 0.01, 0.16, path);
    part.lathe(roundedCylinderProfile(0.62, 0.03, 0, 0.02, 2), 14, [0.55, 0.82, 1.0, 1], b.x + 1.05, y, b.z + 1.35);
    part.box(b.x - 1.0, y + 0.12, b.z + 1.05, 0.35, 0.04, 0.12, [0.95, 0.8, 0.6, 1]);
    const grove = [[-1.35, -1.4], [-0.55, -1.65], [0.6, -1.45], [1.4, -1.6], [1.1, -0.65]];
    for (let i = 0; i < grove.length; i++) addTreeAt(part, b.x + grove[i][0], b.z + grove[i][1], y);
  } else if (kind === "playground") {
    // A sand patch at the front end of the lawn with a slide, swings and a seesaw.
    const sand: RGBA = [1.0, 0.9, 0.68, 1];
    const pz = b.z + b.d / 2 - 1.15;
    part.box(b.x, y + 0.01, pz, b.w / 2 - 0.45, 0.01, 0.85, sand);
    // Slide: a ladder tower and a ramp.
    const sx = b.x - 1.1;
    part.box(sx, y + 0.35, pz, 0.14, 0.35, 0.14, Palette.coral);
    part.box(sx, y + 0.74, pz, 0.2, 0.04, 0.2, Palette.amber);
    part.quad([sx + 0.12, y + 0.72, pz - 0.12], [sx + 0.12, y + 0.72, pz + 0.12], [sx + 0.95, y + 0.03, pz + 0.12], [sx + 0.95, y + 0.03, pz - 0.12], [0.64, 0.77, 0], Palette.skyBlue);
    part.quad([sx + 0.95, y + 0.03, pz - 0.12], [sx + 0.95, y + 0.03, pz + 0.12], [sx + 0.12, y + 0.72, pz + 0.12], [sx + 0.12, y + 0.72, pz - 0.12], [0.64, 0.77, 0], Palette.skyBlue);
    // Swings.
    const wx = b.x + 0.9;
    part.box(wx - 0.5, y + 0.4, pz, 0.03, 0.4, 0.03, Palette.skyBlue);
    part.box(wx + 0.5, y + 0.4, pz, 0.03, 0.4, 0.03, Palette.skyBlue);
    part.box(wx, y + 0.8, pz, 0.53, 0.03, 0.03, Palette.skyBlue);
    part.box(wx - 0.22, y + 0.25, pz, 0.1, 0.02, 0.06, Palette.coral);
    part.box(wx + 0.22, y + 0.25, pz, 0.1, 0.02, 0.06, Palette.coral);
    // Seesaw.
    part.box(b.x, y + 0.1, pz + 0.45, 0.05, 0.08, 0.05, Palette.amber);
    part.box(b.x, y + 0.19, pz + 0.45, 0.45, 0.025, 0.06, Palette.mint);
    // One tree at the far end for shade.
    addTreeAt(part, b.x + 1.3, b.z - b.d / 2 + 0.9, y);
  } else if (kind === "bushes") {
    const bush = mixColor(g.tree, g.park, 0.2);
    for (let i = 0; i < 6; i++) {
      const bx = b.x - b.w / 2 + 0.55 + i * ((b.w - 1.1) / 5);
      const first = part.lathe(sphereProfile(0.3, 3), 7, bush, bx, y + 0.18, b.z - b.d / 2 + 0.6);
      for (let v = first; v < part.vertexCount; v++) part.data[v * 10 + 1] = y + 0.18 + (part.data[v * 10 + 1] - (y + 0.18)) * 0.7;
    }
  } else if (kind === "pitch") {
    // A sports pitch: a paler field with white lines and two small goals.
    const field = mixColor(g.park, Palette.white, 0.18);
    const fw = b.w / 2 - 0.55, fd = b.d / 2 - 0.6;
    part.box(b.x, y + 0.006, b.z, fw, 0.006, fd, field);
    const line = Palette.white, t = 0.035;
    part.box(b.x, y + 0.014, b.z - fd, fw, 0.004, t, line);
    part.box(b.x, y + 0.014, b.z + fd, fw, 0.004, t, line);
    part.box(b.x - fw, y + 0.014, b.z, t, 0.004, fd, line);
    part.box(b.x + fw, y + 0.014, b.z, t, 0.004, fd, line);
    part.box(b.x, y + 0.014, b.z, fw, 0.004, t, line);
    for (let s = -1; s <= 1; s += 2) {
      const gz = b.z + s * fd;
      part.box(b.x - 0.4, y + 0.16, gz, 0.025, 0.16, 0.025, line);
      part.box(b.x + 0.4, y + 0.16, gz, 0.025, 0.16, 0.025, line);
      part.box(b.x, y + 0.32, gz, 0.42, 0.025, 0.025, line);
    }
  } else if (kind === "grove") {
    // Three trees together in the back corner; the rest stays open grass.
    const cx = b.x - b.w / 2 + 1.0, cz = b.z - b.d / 2 + 1.0;
    addTreeAt(part, cx, cz, y);
    addTreeAt(part, cx + 0.9, cz + 0.2, y);
    addTreeAt(part, cx + 0.3, cz + 0.85, y);
  }
  // "lawn": open grass, nothing on it.
}

// ---- District -----------------------------------------------------------------------

/**
 * One district's blocks and buildings, CityRoot-local. Returns the height of its
 * tallest roof above the pad.
 */
export function addStreetsDistrict(part: MeshPart, plan: StreetsPlan, d: DistrictState, simple: boolean): number {
  const hue = districtHue(d.lot);
  addDistrictPads(part, plan, d.id, hue, 0, 0);
  let tallest = 0;
  for (let i = 0; i < d.files.length; i++) {
    const f = d.files[i];
    const cell = plan.getCell(d.id, f.path);
    if (!cell) continue;
    const shape = streetShape(f.path, f.tier, f.lines, cell.cellW, cell.cellD, plan.getGrid().buildingScale);
    const glow = d.activeFile !== "" && f.path === d.activeFile;
    if (glow) addPlotMarker(part, cell.x, cell.z, cell.cellW, cell.cellD);
    addBuilding(part, cell.x, cell.z, shape, roofColor(f.name), glow, { tint: hue, tintAmount: 0.38, simple: simple });
    if (shape.roofY > tallest) tallest = shape.roofY;
  }
  return tallest;
}

/**
 * The district's block pads, shifted by (-ox, -oz): a kerb, a pavement ring in the
 * district's hue and a paler yard of the same hue the buildings stand in.
 */
export function addDistrictPads(part: MeshPart, plan: StreetsPlan, districtId: string, hue: RGBA, ox: number, oz: number): void {
  const g = activeTheme().ground;
  const blocks = plan.getBlocks(districtId);
  const yard = mixColor(hue, Palette.white, 0.5);
  for (let i = 0; i < blocks.length; i++) {
    const b = plan.getGrid().blocks[blocks[i]];
    part.box(b.x - ox, 0.05, b.z - oz, b.w / 2, 0.05, b.d / 2, g.kerb);
    part.box(b.x - ox, PAD_TOP / 2, b.z - oz, b.w / 2 - 0.08, PAD_TOP / 2, b.d / 2 - 0.08, hue);
    part.box(b.x - ox, PAD_TOP + 0.006, b.z - oz, b.w / 2 - 0.3, 0.006, b.d / 2 - 0.3, yard);
  }
}

/** A thin amber frame around each of a district's blocks (hover / open state), shifted by (-ox, -oz). */
export function addDistrictFrame(part: MeshPart, plan: StreetsPlan, districtId: string, ox: number, oz: number): void {
  const blocks = plan.getBlocks(districtId);
  const t = 0.14, y = PAD_TOP + 0.05, hy = 0.05;
  for (let i = 0; i < blocks.length; i++) {
    const b = plan.getGrid().blocks[blocks[i]];
    const x = b.x - ox, z = b.z - oz, hw = b.w / 2, hd = b.d / 2;
    part.box(x, y, z + hd - t / 2, hw, hy, t / 2, Palette.amberGlow);
    part.box(x, y, z - hd + t / 2, hw, hy, t / 2, Palette.amberGlow);
    part.box(x + hw - t / 2, y, z, t / 2, hy, hd, Palette.amberGlow);
    part.box(x - hw + t / 2, y, z, t / 2, hy, hd, Palette.amberGlow);
  }
}
