/**
 * ThinkingGlassesCitySize - what changes between the Compact (desk) city and the
 * Enlarged (floor) city, besides the street plan: how big CityRoot is drawn,
 * how big the floating text and cards are, where cards float, and where the
 * floor city is put down in front of the wearer.
 *
 * Why these numbers (Enlarged):
 *  - worldScale 2.8: the 8 x 6 floor grid is 57.2 x 42 local cm, so the map is
 *    about 1.6 x 1.18 m - roughly a rug, several times the 35 x 25 cm desk city,
 *    and small enough that from standing height (eye ~1.6 m) its near edge is
 *    ~0.5 m ahead and its far edge ~1.7 m ahead, so the whole map fits in two or
 *    three glances and every part of it is in far-field pinch range. A 4 cm
 *    worker becomes ~11 cm and the 7 cm "?" ~20 cm: at 1.5-2.2 m they subtend
 *    about what the desk figures do at arm's length. A large repo grows the grid
 *    (up to 12 x 8: ~2.3 x 1.5 m) rather than packing it.
 *  - labelScale 2.2: district plates (6.4 x 1.3 cm, sized for ~90 cm) become
 *    ~14 x 3 cm, the same angular size at ~2 m.
 *  - cardScale 1.7 and cards floating ~70 cm above the floor (+ their usual
 *    offset): cards are read at ~1.2-1.6 m, closer than the map, around waist
 *    to chest height, so the user reads them without bending down.
 *
 * Expects: nothing (plain TypeScript, numbers only).
 * Must not: touch the scene.
 */

import { CitySize } from "./ThinkingGlassesStreetsLayout";
import { CITY_D, CITY_W } from "./ThinkingGlassesCityLayout";

export interface SizeProfile {
  size: CitySize;
  /** Uniform scale of CityRoot. */
  worldScale: number;
  /** District name plates and the interior tag. */
  labelScale: number;
  /** Floating cards (question, agent, settings, boards, plates) and the mode bar. */
  cardScale: number;
  /** Enlarged: cards and side panels float this many world cm above the city's ground before their own offset. */
  uiLiftCm: number;
  /** World size of the grab bar (cm): length along the front edge, depth, height. */
  handleCm: { w: number; d: number; h: number };
  /** World gap between the city's front edge and the grab bar (cm). */
  handleGapCm: number;
  /** Whether the map can be turned (two-hand / direct rotation about Y, and the turn tab). */
  canTurn: boolean;
}

export const SIZE_PROFILES: { [size: string]: SizeProfile } = {
  compact: {
    size: "compact", worldScale: 1, labelScale: 1, cardScale: 1, uiLiftCm: 0,
    handleCm: { w: 12, d: 1.6, h: 1.2 }, handleGapCm: 1.0, canTurn: false,
  },
  enlarged: {
    size: "enlarged", worldScale: 2.8, labelScale: 2.2, cardScale: 1.7, uiLiftCm: 70,
    handleCm: { w: 44, d: 6, h: 4 }, handleGapCm: 3, canTurn: true,
  },
};

export function sizeProfile(size: CitySize): SizeProfile {
  return SIZE_PROFILES[size] || SIZE_PROFILES.compact;
}

/**
 * Where a point given in Compact city-local cm (beside or over the desk city:
 * a board stand, the settings card, the pedestal) belongs on a city of footprint
 * w x d: inside the footprint proportionally, outside it the same distance past
 * the edge as in Compact, in world cm scaled like the cards (not like the city).
 */
export function remapCompactXZ(x: number, z: number, footprint: { w: number; d: number }, p: SizeProfile): { x: number; z: number } {
  return {
    x: remapAxis(x, CITY_W / 2, footprint.w / 2, p),
    z: remapAxis(z, CITY_D / 2, footprint.d / 2, p),
  };
}

function remapAxis(v: number, halfCompact: number, halfNow: number, p: SizeProfile): number {
  const a = Math.abs(v);
  const s = v < 0 ? -1 : 1;
  if (a <= halfCompact) return v * (halfNow / halfCompact);
  return s * (halfNow + ((a - halfCompact) * p.cardScale) / p.worldScale);
}

/**
 * Height above the city's ground, in world cm, for a UI point whose Compact
 * city-local height is `yCompact` (e.g. CARD_BOTTOM_Y_CM = 12). Compact: as
 * before. Enlarged: a fixed lift (cards float at reading height over the floor
 * map) plus the offset scaled like the cards.
 */
export function uiHeightWorld(yCompact: number, p: SizeProfile): number {
  if (p.size === "compact") return yCompact * p.worldScale;
  return p.uiLiftCm + yCompact * p.cardScale;
}

// ---- Floor placement ------------------------------------------------------------

/** Enlarged: the near edge of the map lies this far in front of the wearer (horizontal, cm). */
export const FLOOR_NEAR_EDGE_CM = 45;
/** Enlarged with the virtual desk: the map's near edge lies this far past the desk's far edge (cm). */
export const BEYOND_DESK_GAP_CM = 175;
/**
 * Enlarged, when no floor was found: the floor is taken to be this far below the
 * eye (a standing adult). In the Preview the virtual room's floor is used instead
 * (DeskRoot stands on it).
 */
export const FALLBACK_EYE_HEIGHT_CM = 150;

/**
 * Where the floor city's centre goes, given the eye position, the horizontal
 * forward direction (unit x, z) and the map's world depth: straight ahead of the
 * wearer, near edge FLOOR_NEAR_EDGE_CM away, at floor height `floorY`.
 */
export function floorCentre(eye: { x: number; z: number }, forwardXZ: { x: number; z: number }, worldDepthCm: number, floorY: number, nearEdgeCm: number = FLOOR_NEAR_EDGE_CM): { x: number; y: number; z: number } {
  const len = Math.hypot(forwardXZ.x, forwardXZ.z);
  const fx = len > 1e-6 ? forwardXZ.x / len : 0;
  const fz = len > 1e-6 ? forwardXZ.z / len : -1;
  const ahead = nearEdgeCm + worldDepthCm / 2;
  return { x: eye.x + fx * ahead, y: floorY, z: eye.z + fz * ahead };
}

/** Yaw (radians, about +Y) that turns the city's front (+Z) toward the wearer looking along forwardXZ. */
export function floorYaw(forwardXZ: { x: number; z: number }): number {
  // The city's -Z (its back) points along the wearer's forward.
  return Math.atan2(-forwardXZ.x, -forwardXZ.z);
}
