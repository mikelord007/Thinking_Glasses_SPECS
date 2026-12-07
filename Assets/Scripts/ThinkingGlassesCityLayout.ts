/**
 * ThinkingGlassesCityLayout - shared city measures, in CityRoot-local centimeters.
 *
 * Owns: the city's footprint, the shape types every building uses, the spot
 * allocator for figures that are not on a roof, the bubble / card / focus
 * measures and the yaw helpers. Where blocks, streets and buildings stand is
 * ThinkingGlassesStreetsLayout. CityRoot's origin is on the paving top face;
 * local +Z is the front (toward the user), local Y is height above the paving.
 *
 * Expects: nothing (plain TypeScript, no @input, pure math).
 * Must not: read or write the scene, or hold domain state.
 */

/** Footprint of the Compact (desk) city. The Enlarged (floor) city is larger: use cityFootprint(). */
export const CITY_W = 35;
export const CITY_D = 25;

let footprintW = CITY_W;
let footprintD = CITY_D;

/**
 * CityRoot-local footprint of the city as it is laid out now (Compact: 35 x 25;
 * Enlarged: the chosen floor grid). Kept in step by the streets layout
 * (setActiveStreetsGrid); things standing beside the city read it.
 */
export function cityFootprint(): { w: number; d: number } {
  return { w: footprintW, d: footprintD };
}

export function setCityFootprint(w: number, d: number): void {
  footprintW = w;
  footprintD = d;
}
/** Top of a district's pad above the paving; buildings stand on it. */
export const PAD_TOP = 0.2;

/** Slot index used for the town square (anything without a district). */
export const SQUARE_SLOT = -1;
export const MAX_WORKERS = 6;

/** Size of the cell a building stands in, and its centre (in whatever space the caller uses). */
export interface PlotRect {
  x: number;
  z: number;
  cellW: number;
  cellD: number;
}

// ---- Buildings -------------------------------------------------------------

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

// ---- Standing spots --------------------------------------------------------

/**
 * Hands out street / square spots for workers that are not on a roof. A worker
 * keeps its spot while it stays at a place and frees it when it moves; the
 * lowest free spot is always taken first.
 */
export class SlotAllocator {
  private taken: { [agentId: string]: { slot: number; index: number } } = {};

  /** A spot at a keyed place (a block, or SQUARE_SLOT); `spot` turns a spot index into a position. */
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
