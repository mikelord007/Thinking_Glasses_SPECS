/**
 * ThinkingGlassesCityLayout - city-local layout numbers and slot allocation.
 *
 * Owns: where things stand on the city, in CityRoot-local centimeters.
 * CityRoot's origin is on the paving top face; local +Z is the front (toward
 * the user), local Y is height above the paving.
 *
 * Expects: nothing (plain TypeScript, no @input, pure math).
 * Must not: read or write the scene, or hold domain state.
 */

export interface BuildingSlotSpec {
  /** City-local centre of the footprint. */
  x: number;
  z: number;
  /** Overall size in cm (matches the frozen BuildingWeb / Api / Tests specs). */
  width: number;
  height: number;
  depth: number;
  /** Preset name in Meshes/BuildingBuilder. */
  preset: "Web" | "Api" | "Tests";
}

/** Slot order is stable for the session: slot i shows session_start.buildings[i]. */
export const BUILDING_SLOTS: BuildingSlotSpec[] = [
  { x: -11.5, z: -6.5, width: 8, height: 7, depth: 7, preset: "Web" },
  { x: 0, z: -8.5, width: 8, height: 9, depth: 7, preset: "Api" },
  { x: 11.5, z: -6.5, width: 8, height: 6, depth: 7, preset: "Tests" },
];

/** Slot index used for the town square (anything without a building). */
export const SQUARE_SLOT = -1;

export const MAX_WORKERS = 6;

/** The parent stands here (TownSquare anchor). */
export const PARENT_SPOT = { x: 0, z: 7 };

/** Worker standing spots relative to (building x, building front face z). */
const BUILDING_WORKER_OFFSETS: number[][] = [
  [0, 2.2], [-2.6, 2.2], [2.6, 2.2],
  [-1.3, 4.4], [1.3, 4.4], [3.9, 4.4],
];

/** Worker standing spots at the town square (city-local x, z). */
const SQUARE_WORKER_SPOTS: number[][] = [
  [-4.5, 8.5], [4.5, 8.5], [-7.5, 6.5], [7.5, 6.5], [-3.2, 4.2], [3.2, 4.2],
];

/** Gap between the top of a figure and the base of its "?" bubble (the connector length). */
export const BUBBLE_GAP_CM = 3;
/** QuestionBubble.glb is 7 x 6.5 x 2 cm, grounded (origin at its base), front on -Z. */
export const BUBBLE_SIZE_CM = { x: 7, y: 6.5, z: 2 };
/** Card bottom edge above the paving (3 cm above the tallest roof). */
export const CARD_BOTTOM_Y_CM = 12;
/** Interior tag centre above the roof top of its building. */
export const TAG_ABOVE_ROOF_CM = 5.5;
/** Roof pinch target (a little taller than the lid so it is easy to hit). */
export const ROOF_COLLIDER_CM = { x: 8, y: 1.5, z: 7 };

export function buildingFrontZ(slot: number): number {
  const s = BUILDING_SLOTS[slot];
  return s.z + s.depth / 2;
}

/** City-local centre of a building footprint, or the town square for SQUARE_SLOT / unknown. */
export function placeCenterLocal(slot: number): vec3 {
  if (slot >= 0 && slot < BUILDING_SLOTS.length) {
    return new vec3(BUILDING_SLOTS[slot].x, 0, BUILDING_SLOTS[slot].z);
  }
  return new vec3(PARENT_SPOT.x, 0, PARENT_SPOT.z);
}

/** Roof-top height of a building slot (0 for the square). */
export function placeTopY(slot: number): number {
  return slot >= 0 && slot < BUILDING_SLOTS.length ? BUILDING_SLOTS[slot].height : 0;
}

/** City-local position where the question card's bottom edge sits for a place. */
export function cardBottomLocal(slot: number): vec3 {
  const c = placeCenterLocal(slot);
  return new vec3(c.x, CARD_BOTTOM_Y_CM, c.z);
}

/** City-local centre of the interior tag for a building slot. */
export function tagCenterLocal(slot: number): vec3 {
  const c = placeCenterLocal(slot);
  return new vec3(c.x, placeTopY(slot) + TAG_ABOVE_ROOF_CM, c.z);
}

export function parentSpotLocal(): vec3 {
  return new vec3(PARENT_SPOT.x, 0, PARENT_SPOT.z);
}

function spotLocal(slot: number, index: number): vec3 {
  // Past six at one place: start a further row toward the front, never overlap.
  const row = Math.floor(index / 6);
  const i = index % 6;
  if (slot >= 0 && slot < BUILDING_SLOTS.length) {
    const o = BUILDING_WORKER_OFFSETS[i];
    return new vec3(BUILDING_SLOTS[slot].x + o[0], 0, buildingFrontZ(slot) + o[1] + row * 2.2);
  }
  const s = SQUARE_WORKER_SPOTS[i];
  return new vec3(s[0], 0, s[1] + row * 2.2);
}

/**
 * Hands out standing spots. A worker keeps its spot while it stays at a place
 * and frees it when it moves; the lowest free spot is always taken first.
 */
export class SlotAllocator {
  /** agentId -> { slot, index } */
  private taken: { [agentId: string]: { slot: number; index: number } } = {};

  /** City-local standing position (y = 0) for `agentId` at building `slot` (SQUARE_SLOT = square). */
  assign(agentId: string, slot: number): vec3 {
    const place = slot >= 0 && slot < BUILDING_SLOTS.length ? slot : SQUARE_SLOT;
    const cur = this.taken[agentId];
    if (cur && cur.slot === place) return spotLocal(place, cur.index);

    const used: { [index: number]: boolean } = {};
    for (const id in this.taken) {
      if (id !== agentId && this.taken[id].slot === place) used[this.taken[id].index] = true;
    }
    let index = 0;
    while (used[index]) index++;
    this.taken[agentId] = { slot: place, index };
    return spotLocal(place, index);
  }

  release(agentId: string): void {
    delete this.taken[agentId];
  }

  reset(): void {
    this.taken = {};
  }
}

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
