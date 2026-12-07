/**
 * ThinkingGlassesCityLayout - where everything stands, in CityRoot-local centimeters.
 *
 * Owns: the fixed street grid (4 x 3 blocks, the two front-centre blocks are
 * the town square, the other ten are district lots), the plot grid inside a
 * lot, the shape of a file building from its tier, and the standing spots.
 * CityRoot's origin is on the paving top face; local +Z is the front (toward
 * the user), local Y is height above the paving.
 *
 * Stability rules encoded here:
 *  - a lot index always means the same block;
 *  - a plot index always means the same grid cell (shell ordering), so a
 *    district that grows from side n to n+1 keeps every existing building in
 *    the same row/column order and only adds a new outer row and column.
 *
 * Expects: nothing (plain TypeScript, no @input, pure math).
 * Must not: read or write the scene, or hold domain state.
 */

import { hashString } from "./ThinkingGlassesProtocol";

/**
 * How districts are laid out: "classic" (one fixed lot per district) or
 * "streets" (ThinkingGlassesStreetsLayout: blocks along an avenue and streets).
 */
export type LayoutId = "classic" | "streets";
export const LAYOUTS: { id: LayoutId; label: string }[] = [
  { id: "classic", label: "Classic" },
  { id: "streets", label: "Streets" },
];
export function isLayoutId(id: string): id is LayoutId {
  return id === "classic" || id === "streets";
}

export const CITY_W = 35;
export const CITY_D = 25;
export const STREET_W = 1.2;
const EDGE_MARGIN = 0.6;
const COLS = 4;
const ROWS = 3;
export const LOT_W = (CITY_W - 2 * EDGE_MARGIN - (COLS - 1) * STREET_W) / COLS; // 7.55
export const LOT_D = (CITY_D - 2 * EDGE_MARGIN - (ROWS - 1) * STREET_W) / ROWS; // 7.13
export const LOT_COUNT = 10;
/** Top of a lot's pad above the paving; buildings stand on it. */
export const PAD_TOP = 0.2;
/** Free rim of the pad around the plot grid. */
const PAD_RIM = 0.3;

/** Slot index used for the town square (anything without a district). */
export const SQUARE_SLOT = -1;
export const MAX_WORKERS = 6;

function colX(c: number): number {
  return -CITY_W / 2 + EDGE_MARGIN + LOT_W / 2 + c * (LOT_W + STREET_W);
}
/** Row 0 is the back row, row 2 the front row. */
function rowZ(r: number): number {
  return -CITY_D / 2 + EDGE_MARGIN + LOT_D / 2 + r * (LOT_D + STREET_W);
}

/** Lot index -> [column, row]. Low indices are the central blocks. */
const LOT_CELLS: number[][] = [
  [1, 0], [2, 0], [1, 1], [2, 1], [0, 0], [3, 0], [0, 1], [3, 1], [0, 2], [3, 2],
];

export function isLot(lot: number): boolean {
  return lot >= 0 && lot < LOT_COUNT;
}

/** City-local centre of a lot (y = 0), or of the town square for anything else. */
export function lotCenter(lot: number): vec3 {
  if (!isLot(lot)) return new vec3(SQUARE.x, 0, SQUARE.z);
  return new vec3(colX(LOT_CELLS[lot][0]), 0, rowZ(LOT_CELLS[lot][1]));
}

/** The town square: the two front-centre blocks and the street between them. */
export const SQUARE = { x: 0, z: rowZ(2), w: 2 * LOT_W + STREET_W, d: LOT_D };

/** The parent stands here. */
export const PARENT_SPOT = { x: 0, z: rowZ(2) + 0.6 };

// ---- Plots -----------------------------------------------------------------

/**
 * Plot index -> grid cell, in expanding square shells: 0 -> (0,0); 1,2,3 ->
 * the shell around it; 4..8 -> the next shell. A cell never changes when the
 * grid grows.
 */
export function plotCell(plot: number): { cx: number; cy: number } {
  const k = Math.floor(Math.sqrt(Math.max(0, plot)));
  const r = plot - k * k;
  return r < k ? { cx: k, cy: r } : { cx: 2 * k - r, cy: k };
}

export interface PlotRect {
  /** Lot-local centre. */
  x: number;
  z: number;
  /** Size of the whole cell. */
  cellW: number;
  cellD: number;
}

/** Lot-local rectangle of a plot. Cell (0,0) is the back-left corner. */
export function plotRect(side: number, plot: number): PlotRect {
  const s = Math.max(2, side);
  const cellW = (LOT_W - 2 * PAD_RIM) / s;
  const cellD = (LOT_D - 2 * PAD_RIM) / s;
  const c = plotCell(plot);
  return {
    x: -LOT_W / 2 + PAD_RIM + (c.cx + 0.5) * cellW,
    z: -LOT_D / 2 + PAD_RIM + (c.cy + 0.5) * cellD,
    cellW: cellW,
    cellD: cellD,
  };
}

// ---- Buildings -------------------------------------------------------------

const TIER_HEIGHT: number[] = [0, 1.3, 2.2, 3.3, 4.6, 6.0];
const MAX_FOOTPRINT = 2.0;
const FOOTPRINT_FILL = 0.72;
export const SPIRE_CM = 1.1;
/** Nothing in the skyline is taller than this (tier 5 + jitter + spire). */
export const SKYLINE_MAX_CM = 7.8;

export interface BuildingLevel {
  /** Half extents of this level's box. */
  hw: number;
  hd: number;
  /** Bottom and top above the pad. */
  y0: number;
  y1: number;
}

export interface BuildingShape {
  levels: BuildingLevel[];
  /** Top of the highest solid level above the pad: where a worker stands. */
  roofY: number;
  pitched: boolean;
  roofUnit: boolean;
  spire: boolean;
  /** 0..1, stable per file. */
  variant: number;
}

/**
 * The silhouette of one file building. Height and outline come from the tier;
 * a stable per-file variant adds a little height jitter so equal tiers do not
 * line up.
 */
export function buildingShape(path: string, tier: number, rect: PlotRect): BuildingShape {
  const t = tier < 1 ? 1 : tier > 5 ? 5 : Math.floor(tier);
  const variant = (hashString(path) % 1000) / 1000;
  const h = TIER_HEIGHT[t] * (0.9 + 0.2 * variant);
  const hw = Math.min(rect.cellW * FOOTPRINT_FILL, MAX_FOOTPRINT) / 2;
  const hd = Math.min(rect.cellD * FOOTPRINT_FILL, MAX_FOOTPRINT) / 2;
  const levels: BuildingLevel[] = [];
  const cuts: number[][] =
    t <= 2 ? [[1, 1]]
    : t === 3 ? [[0.62, 1], [1, 0.72]]
    : t === 4 ? [[0.45, 1], [0.78, 0.8], [1, 0.58]]
    : [[0.5, 1], [0.85, 0.74], [1, 0.5]];
  let y = 0;
  for (let i = 0; i < cuts.length; i++) {
    levels.push({ hw: hw * cuts[i][1], hd: hd * cuts[i][1], y0: y, y1: h * cuts[i][0] });
    y = h * cuts[i][0];
  }
  return {
    levels: levels,
    roofY: h,
    pitched: t === 1 && variant < 0.6,
    roofUnit: t === 2,
    spire: t === 5,
    variant: variant,
  };
}

// ---- Standing spots --------------------------------------------------------

export function parentSpotLocal(): vec3 {
  return new vec3(PARENT_SPOT.x, 0, PARENT_SPOT.z);
}

/** Spots on the street in front of a lot, relative to (lot x, lot front edge z). */
const STREET_OFFSETS: number[][] = [
  [0, 0.6], [-2.4, 0.6], [2.4, 0.6], [-1.2, 0.6], [1.2, 0.6], [3.4, 0.6],
];

/** Worker spots on the town square (city-local x, z). */
const SQUARE_SPOTS: number[][] = [
  [-4.6, 1.6], [4.6, 1.6], [-6.4, -0.6], [6.4, -0.6], [-3.0, -1.8], [3.0, -1.8],
];

function spotLocal(lot: number, index: number): vec3 {
  const row = Math.floor(index / 6);
  const i = index % 6;
  if (isLot(lot)) {
    const c = lotCenter(lot);
    const o = STREET_OFFSETS[i];
    // The front row's street is the city edge: stay on the paving.
    const z = Math.min(c.z + LOT_D / 2 + o[1] + row * 0.5, CITY_D / 2 - 0.3);
    return new vec3(c.x + o[0], 0, z);
  }
  const s = SQUARE_SPOTS[i];
  return new vec3(SQUARE.x + s[0], 0, SQUARE.z + s[1] + row * 1.2);
}

/**
 * Hands out street / square spots for workers that are not on a roof. A worker
 * keeps its spot while it stays at a place and frees it when it moves; the
 * lowest free spot is always taken first.
 */
export class SlotAllocator {
  private taken: { [agentId: string]: { slot: number; index: number } } = {};

  assign(agentId: string, lot: number): vec3 {
    const place = isLot(lot) ? lot : SQUARE_SLOT;
    return this.assignWith(agentId, place, (index) => spotLocal(place, index));
  }

  /** Same rules for any keyed place whose spots another layout computes. */
  assignWith(agentId: string, place: number, spot: (index: number) => vec3): vec3 {
    const cur = this.taken[agentId];
    if (cur && cur.slot === place) return spot(cur.index);

    const used: { [index: number]: boolean } = {};
    for (const id in this.taken) {
      if (id !== agentId && this.taken[id].slot === place) used[this.taken[id].index] = true;
    }
    let index = 0;
    while (used[index]) index++;
    this.taken[agentId] = { slot: place, index };
    return spot(index);
  }

  release(agentId: string): void {
    delete this.taken[agentId];
  }

  reset(): void {
    this.taken = {};
  }
}

// ---- Details ---------------------------------------------------------------

/** Gap between the top of a figure and the base of its "?" bubble (the connector length). */
export const BUBBLE_GAP_CM = 3;
/** QuestionBubble.glb is 7 x 6.5 x 2 cm, grounded (origin at its base), front on -Z. */
export const BUBBLE_SIZE_CM = { x: 7, y: 6.5, z: 2 };
/** Card bottom edge above the paving: clear of the tallest building. */
export const CARD_BOTTOM_Y_CM = 12;

/** City-local position where the question card's bottom edge sits for a lot (or the square). */
export function cardBottomLocal(lot: number): vec3 {
  const c = lotCenter(lot);
  return new vec3(c.x, CARD_BOTTOM_Y_CM, c.z);
}

/**
 * The enlarged neighbourhood floats above and behind the city so that it never
 * sits between the seated eye and a "?" bubble over the skyline.
 */
export const FOCUS = {
  center: { x: 0, y: 30, z: -12 },
  scale: 2.4,
  /** Tilt of the platform toward the user, degrees. */
  pitchDeg: 40,
  /** Turn toward the seat, which is to the left of the city. */
  yawDeg: -25,
};
/** The file tag sits beside the neighbourhood. */
export const FOCUS_TAG_LOCAL = { x: 19.5, y: 31, z: -9 };

/** Rotation about Y that turns an object's +Z toward `toWorld` (yaw only). */
export function yawToward(fromWorld: vec3, toWorld: vec3): quat {
  const dx = toWorld.x - fromWorld.x;
  const dz = toWorld.z - fromWorld.z;
  if (Math.abs(dx) < 1e-5 && Math.abs(dz) < 1e-5) return quat.quatIdentity();
  return quat.angleAxis(Math.atan2(dx, dz), vec3.up());
}

/** Same, for a mesh whose front is its -Z face (generated GLBs). */
export function yawTowardFrontMinusZ(fromWorld: vec3, toWorld: vec3): quat {
  const dx = toWorld.x - fromWorld.x;
  const dz = toWorld.z - fromWorld.z;
  if (Math.abs(dx) < 1e-5 && Math.abs(dz) < 1e-5) return quat.quatIdentity();
  return quat.angleAxis(Math.atan2(dx, dz) + Math.PI, vec3.up());
}
