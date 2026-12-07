/**
 * ThinkingGlassesStreetsLayout - the city plan, in CityRoot-local centimeters.
 *
 * Owns: the fixed street network (a green verge and a ring
 * road at the edge, a wide main avenue running back from the town square, a
 * planted cross boulevard, narrower side streets), the 22 city blocks between
 * them, and the StreetsPlan that decides which blocks each district gets, where
 * every file building stands and which blocks are left as open land.
 *
 * Rules the plan keeps:
 *  - districts and their buildings get land first; whole blocks left over are
 *    open land (lawn, one park, one playground, one patch of bushes);
 *  - a district grows into an open block only when its own blocks are full;
 *  - an address (block + cell) never changes once given in a session, so no
 *    building ever moves; a removed file frees its cell;
 *  - the same districts and files in the same order give the same addresses.
 *
 * Footprint CITY_W x CITY_D, +Z toward the viewer; the parent stands on the town
 * square at the front.
 *
 * Expects: nothing (plain TypeScript, no @input, pure math).
 * Must not: read or write the scene, or know about meshes.
 */

import { hashString } from "./ThinkingGlassesProtocol";
import { BuildingLevel, BuildingShape, CITY_D, CITY_W, PlotRect, SPIRE_CM } from "./ThinkingGlassesCityLayout";

// ---- Street network ------------------------------------------------------------

/** Green verge at the very edge of the city. */
export const VERGE_W = 0.7;
/** Ring road just inside the verge. */
export const RING_W = 0.9;
export const AVENUE_W = 1.8;
export const BOULEVARD_W = 1.4;
export const SIDE_W = 1.0;
/** Free rim of a block around its cells (the pavement buildings stand back from). */
export const BLOCK_RIM = 0.32;

const COLS = 6;
const ROWS = 4;
const INNER_X0 = -CITY_W / 2 + VERGE_W + RING_W;
const INNER_Z0 = -CITY_D / 2 + VERGE_W + RING_W;
const INNER_W = CITY_W - 2 * (VERGE_W + RING_W);
const INNER_D = CITY_D - 2 * (VERGE_W + RING_W);
/** Gaps between columns: side, side, AVENUE, side, side. */
const COL_GAPS = [SIDE_W, SIDE_W, AVENUE_W, SIDE_W, SIDE_W];
/** Gaps between rows (back to front): side, BOULEVARD, side. */
const ROW_GAPS = [SIDE_W, BOULEVARD_W, SIDE_W];
const BLOCK_W = (INNER_W - sum(COL_GAPS)) / COLS;
const BLOCK_D = (INNER_D - sum(ROW_GAPS)) / ROWS;

function sum(a: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s;
}

/** Left edge of column c. */
function colX0(c: number): number {
  let x = INNER_X0;
  for (let i = 0; i < c; i++) x += BLOCK_W + COL_GAPS[i];
  return x;
}
/** Back edge of row r (row 0 is the back row, row 3 the front row). */
function rowZ0(r: number): number {
  let z = INNER_Z0;
  for (let i = 0; i < r; i++) z += BLOCK_D + ROW_GAPS[i];
  return z;
}

export interface StreetRect {
  x: number;
  z: number;
  w: number;
  d: number;
}

export interface StreetBlock extends StreetRect {
  index: number;
  col: number;
  row: number;
}

/** The town square: the two front-centre cells and the avenue between them. */
export const STREETS_SQUARE: StreetRect = (() => {
  const x0 = colX0(2), x1 = colX0(3) + BLOCK_W;
  const z0 = rowZ0(3);
  return { x: (x0 + x1) / 2, z: z0 + BLOCK_D / 2, w: x1 - x0, d: BLOCK_D };
})();

/** Every block of the city (the square's two cells excluded), indexed 0..21. */
export const STREET_BLOCKS: StreetBlock[] = (() => {
  const out: StreetBlock[] = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (r === ROWS - 1 && (c === 2 || c === 3)) continue;
      out.push({ index: out.length, col: c, row: r, x: colX0(c) + BLOCK_W / 2, z: rowZ0(r) + BLOCK_D / 2, w: BLOCK_W, d: BLOCK_D });
    }
  }
  return out;
})();

function blockAt(col: number, row: number): number {
  for (let i = 0; i < STREET_BLOCKS.length; i++) {
    if (STREET_BLOCKS[i].col === col && STREET_BLOCKS[i].row === row) return i;
  }
  return -1;
}

/** x of the main avenue's centre line, z of the boulevard's centre line. */
export const AVENUE_X = colX0(3) - AVENUE_W / 2;
export const BOULEVARD_Z = rowZ0(2) - BOULEVARD_W / 2;

/** Every paved road strip (city-local rects); the square is not a road. */
export function streetRoads(): StreetRect[] {
  const roads: StreetRect[] = [];
  const x0 = -CITY_W / 2 + VERGE_W, x1 = CITY_W / 2 - VERGE_W;
  const z0 = -CITY_D / 2 + VERGE_W, z1 = CITY_D / 2 - VERGE_W;
  // Ring road.
  roads.push({ x: 0, z: z0 + RING_W / 2, w: x1 - x0, d: RING_W });
  roads.push({ x: 0, z: z1 - RING_W / 2, w: x1 - x0, d: RING_W });
  roads.push({ x: x0 + RING_W / 2, z: 0, w: RING_W, d: z1 - z0 });
  roads.push({ x: x1 - RING_W / 2, z: 0, w: RING_W, d: z1 - z0 });
  // Streets between columns, running front to back (the avenue stops at the square).
  for (let c = 0; c < COLS - 1; c++) {
    const gx0 = colX0(c) + BLOCK_W, gw = COL_GAPS[c];
    const zEnd = c === 2 ? STREETS_SQUARE.z - STREETS_SQUARE.d / 2 : INNER_Z0 + INNER_D;
    roads.push({ x: gx0 + gw / 2, z: (INNER_Z0 + zEnd) / 2, w: gw, d: zEnd - INNER_Z0 });
  }
  // Streets between rows, running left to right.
  for (let r = 0; r < ROWS - 1; r++) {
    const gz0 = rowZ0(r) + BLOCK_D, gd = ROW_GAPS[r];
    roads.push({ x: 0, z: gz0 + gd / 2, w: INNER_W, d: gd });
  }
  return roads;
}

/** City-local (x, z) of the parent, on the town square. */
export const STREETS_PARENT = { x: 0, z: STREETS_SQUARE.z + 0.3 };

/** Where the parent stands (y = 0). */
export function parentSpotLocal(): vec3 {
  return new vec3(STREETS_PARENT.x, 0, STREETS_PARENT.z);
}

/** Worker spots on the square, relative to its centre. */
const SQUARE_SPOTS: number[][] = [
  [-3.6, 1.2], [3.6, 1.2], [-4.4, -0.9], [4.4, -0.9], [-2.4, -1.6], [2.4, -1.6],
];

export function streetsSquareSpot(index: number): { x: number; z: number } {
  const row = Math.floor(index / 6);
  const s = SQUARE_SPOTS[index % 6];
  return { x: STREETS_SQUARE.x + s[0], z: Math.min(STREETS_SQUARE.z + s[1] + row * 0.8, CITY_D / 2 - VERGE_W - 0.2) };
}

/** Halloween lanterns: square corners, two crossings on the avenue, front corners. */
export function streetsLanternSpots(): number[][] {
  const s = STREETS_SQUARE;
  return [
    [s.x - s.w / 2 + 0.6, s.z + s.d / 2 - 0.6],
    [s.x + s.w / 2 - 0.6, s.z + s.d / 2 - 0.6],
    [s.x - s.w / 2 + 0.6, s.z - s.d / 2 + 0.7],
    [s.x + s.w / 2 - 0.6, s.z - s.d / 2 + 0.7],
    [AVENUE_X - AVENUE_W / 2 - 0.35, BOULEVARD_Z],
    [AVENUE_X + AVENUE_W / 2 + 0.35, BOULEVARD_Z],
    [-CITY_W / 2 + VERGE_W / 2, CITY_D / 2 - VERGE_W / 2],
    [CITY_W / 2 - VERGE_W / 2, CITY_D / 2 - VERGE_W / 2],
  ];
}

// ---- Cells inside a block ------------------------------------------------------

export interface Cell {
  /** City-local centre and size of the cell. */
  x: number;
  z: number;
  cellW: number;
  cellD: number;
  /** True for the cells not on a street-facing edge of the block. */
  interior: boolean;
}

/** Cell `cell` (cx + cz * density, cz = 0 at the back) of a block at a density. */
export function blockCell(block: number, density: number, cell: number): Cell {
  const b = STREET_BLOCKS[block];
  const iw = b.w - 2 * BLOCK_RIM, id = b.d - 2 * BLOCK_RIM;
  const cw = iw / density, cd = id / density;
  const cx = cell % density, cz = Math.floor(cell / density);
  return {
    x: b.x - iw / 2 + (cx + 0.5) * cw,
    z: b.z - id / 2 + (cz + 0.5) * cd,
    cellW: cw,
    cellD: cd,
    interior: cx > 0 && cx < density - 1 && cz > 0 && cz < density - 1,
  };
}

// ---- Building shape ------------------------------------------------------------

const TIER_HEIGHT: number[] = [0, 1.3, 2.2, 3.3, 4.6, 6.0];
const MAX_HEIGHT_CM = 6.5;
const MAX_FOOTPRINT_CM = 1.2;

/**
 * Height of a file building from its real line count (or its size tier when the
 * count is unknown): about 1.4 cm for a 10-line file, 3.8 cm for 120 lines,
 * 6 cm for 450 lines, capped at 6.5 cm (+ a spire still clears SKYLINE_MAX_CM).
 */
export function streetHeight(tier: number, lines: number): number {
  if (lines > 0) return Math.max(1.0, Math.min(MAX_HEIGHT_CM, 0.9 + 1.35 * Math.log(1 + lines / 35) / Math.LN2));
  const t = tier < 1 ? 1 : tier > 5 ? 5 : Math.floor(tier);
  return TIER_HEIGHT[t];
}

/** The silhouette of one file building on a cell of the Streets layout. */
export function streetShape(path: string, tier: number, lines: number, cellW: number, cellD: number): BuildingShape {
  const variant = (hashString(path) % 1000) / 1000;
  const h = Math.min(MAX_HEIGHT_CM, streetHeight(tier, lines) * (0.94 + 0.12 * variant));
  // Larger files stand on a slightly larger footprint.
  const fill = 0.6 + 0.16 * Math.min(1, Math.max(0, lines) / 400) + (lines > 0 ? 0 : 0.08);
  const hw = Math.min(cellW * fill, MAX_FOOTPRINT_CM) / 2;
  const hd = Math.min(cellD * fill, MAX_FOOTPRINT_CM) / 2;
  const t = h < 1.8 ? 1 : h < 3.0 ? 2 : h < 4.2 ? 3 : h < 5.4 ? 4 : 5;
  const cuts: number[][] =
    t <= 2 ? [[1, 1]]
    : t === 3 ? [[0.62, 1], [1, 0.72]]
    : t === 4 ? [[0.45, 1], [0.78, 0.8], [1, 0.58]]
    : [[0.5, 1], [0.85, 0.74], [1, 0.5]];
  const levels: BuildingLevel[] = [];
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
    spire: t === 5 && h + SPIRE_CM < 7.75,
    variant: variant,
  };
}

// ---- The plan ------------------------------------------------------------------

export type OpenKind = "lawn" | "park" | "playground" | "bushes" | "pitch" | "grove";

export interface PlanFile {
  path: string;
  tier: number;
  lines: number;
}
export interface PlanDistrict {
  id: string;
  lot: number;
  files: PlanFile[];
}

/**
 * Blocks in the order a district seed prefers them: the back of the avenue first,
 * then the outer front corners; the band between the square and the boulevard
 * comes last, so whatever land is spare lies along the avenue in plain view.
 */
const SEED_PREF: number[][] = [
  [2, 0], [3, 0], [2, 1], [3, 1], [1, 0], [4, 0], [1, 1], [4, 1], [0, 0], [5, 0], [0, 1], [5, 1],
  [0, 2], [5, 2], [0, 3], [5, 3], [1, 3], [4, 3], [1, 2], [4, 2], [2, 2], [3, 2],
];
/**
 * For a small city: seeds along the avenue and the boulevard, never touching, so
 * an open block lies between neighbourhoods and the route between them is short.
 */
const SPARSE_SEEDS: number[][] = [[2, 0], [4, 2], [1, 2], [4, 0], [0, 0], [5, 1]];
/** Open blocks that become the park, then the playground, then the bushes: along the route from the square. */
const OPEN_PREF: number[][] = [
  [2, 2], [3, 2], [1, 2], [4, 2], [1, 3], [4, 3], [2, 1], [3, 1], [1, 1], [4, 1], [0, 2], [5, 2],
];
/** A city using at most this many blocks spreads its districts apart. */
const SPARSE_BLOCKS = 8;
const DENSITIES = [3, 4, 5, 6, 7];

function rankOf(pref: number[][], block: number): number {
  const b = STREET_BLOCKS[block];
  for (let i = 0; i < pref.length; i++) if (pref[i][0] === b.col && pref[i][1] === b.row) return i;
  return pref.length;
}

function adjacent(a: number, b: number): boolean {
  const p = STREET_BLOCKS[a], q = STREET_BLOCKS[b];
  return Math.abs(p.col - q.col) + Math.abs(p.row - q.row) === 1;
}

function touching(a: number, b: number): boolean {
  const p = STREET_BLOCKS[a], q = STREET_BLOCKS[b];
  return Math.max(Math.abs(p.col - q.col), Math.abs(p.row - q.row)) <= 1;
}

/** An address: block * 100 + cell. */
function addr(block: number, cell: number): number {
  return block * 100 + cell;
}

export class StreetsPlan {
  /** Cells per block side; 0 until the first districts arrive. */
  private density: number = 0;
  private owner: string[] = [];
  private blocksOf: { [districtId: string]: number[] } = {};
  private fileAddr: { [districtId: string]: { [path: string]: number } } = {};
  private taken: { [address: number]: string } = {};
  private unplaced: number = 0;

  constructor() {
    for (let i = 0; i < STREET_BLOCKS.length; i++) this.owner.push("");
  }

  /**
   * Bring the plan in line with the districts. Returns the ids whose geometry
   * changed (new blocks or new / removed buildings) and whether the open land
   * changed. Nothing that already has an address moves.
   */
  sync(districts: PlanDistrict[]): { changed: string[]; groundChanged: boolean } {
    const changed: string[] = [];
    let ground = false;
    if (this.density === 0) {
      if (districts.length === 0) return { changed: changed, groundChanged: false };
      this.allocate(districts);
      for (let i = 0; i < districts.length; i++) changed.push(districts[i].id);
      return { changed: changed, groundChanged: true };
    }

    // Districts that left give their blocks back.
    const present: { [id: string]: boolean } = {};
    for (let i = 0; i < districts.length; i++) present[districts[i].id] = true;
    for (const id in this.blocksOf) {
      if (present[id]) continue;
      for (let i = 0; i < this.owner.length; i++) if (this.owner[i] === id) this.owner[i] = "";
      const addrs = this.fileAddr[id] || {};
      for (const p in addrs) delete this.taken[addrs[p]];
      delete this.blocksOf[id];
      delete this.fileAddr[id];
      ground = true;
    }

    for (let i = 0; i < districts.length; i++) {
      const d = districts[i];
      let dirty = false;
      if (!this.blocksOf[d.id]) {
        const seed = this.pickSeed(this.needFor(d.files.length, this.density), this.usedBlockCount() + 1 <= SPARSE_BLOCKS);
        this.blocksOf[d.id] = [];
        this.fileAddr[d.id] = {};
        if (seed >= 0) this.claim(d.id, seed);
        dirty = true;
        ground = true;
      }
      // Removed files free their cell.
      const addrs = this.fileAddr[d.id];
      const wanted: { [path: string]: boolean } = {};
      for (let j = 0; j < d.files.length; j++) wanted[d.files[j].path] = true;
      for (const p in addrs) {
        if (wanted[p]) continue;
        delete this.taken[addrs[p]];
        delete addrs[p];
        dirty = true;
      }
      // New files take the next free cell; a full district takes an open block.
      for (let j = 0; j < d.files.length; j++) {
        const f = d.files[j];
        if (addrs[f.path] !== undefined) continue;
        const before = this.blocksOf[d.id].length;
        if (this.place(d.id, f.path)) dirty = true;
        if (this.blocksOf[d.id].length !== before) ground = true;
      }
      if (dirty) changed.push(d.id);
    }
    return { changed: changed, groundChanged: ground };
  }

  /** Cells per block side (0 before any district). */
  getDensity(): number {
    return this.density;
  }

  /** Blocks of a district, in the order it claimed them. */
  getBlocks(districtId: string): number[] {
    const b = this.blocksOf[districtId];
    return b ? b.slice() : [];
  }

  /** Owner of every block, "" for open land. */
  getOwners(): string[] {
    return this.owner.slice();
  }

  /** Files that found no cell because the whole city was full. */
  getUnplacedCount(): number {
    return this.unplaced;
  }

  /** "block:cell" of a file, "" when it has none. */
  getAddress(districtId: string, path: string): string {
    const a = this.fileAddr[districtId] ? this.fileAddr[districtId][path] : undefined;
    return a === undefined ? "" : Math.floor(a / 100) + ":" + (a % 100);
  }

  /** City-local cell of a file, or null when it has none. */
  getCell(districtId: string, path: string): Cell | null {
    const a = this.fileAddr[districtId] ? this.fileAddr[districtId][path] : undefined;
    if (a === undefined) return null;
    return blockCell(Math.floor(a / 100), this.density, a % 100);
  }

  /** Free cells of a district's own blocks (its courtyards and spare plots). */
  getFreeCells(districtId: string): Cell[] {
    const out: Cell[] = [];
    const blocks = this.blocksOf[districtId] || [];
    const n = this.density * this.density;
    for (let i = 0; i < blocks.length; i++) {
      for (let c = 0; c < n; c++) if (this.taken[addr(blocks[i], c)] === undefined) out.push(blockCell(blocks[i], this.density, c));
    }
    return out;
  }

  /** Open blocks and what each one shows. */
  getOpenBlocks(): { block: number; kind: OpenKind }[] {
    const open: number[] = [];
    for (let i = 0; i < this.owner.length; i++) if (this.owner[i] === "") open.push(i);
    open.sort((a, b) => rankOf(OPEN_PREF, a) - rankOf(OPEN_PREF, b) || a - b);
    const kinds: OpenKind[] = ["park", "playground", "bushes", "pitch", "grove"];
    const out: { block: number; kind: OpenKind }[] = [];
    for (let i = 0; i < open.length; i++) {
      // A park only where a few open blocks remain; a full city keeps its last lawns plain.
      const kind: OpenKind = i < kinds.length && (open.length >= 2 || i === 0) ? kinds[i] : "lawn";
      out.push({ block: open[i], kind: kind });
    }
    out.sort((a, b) => a.block - b.block);
    return out;
  }

  /** City-local box around a district's blocks. */
  getBounds(districtId: string): { x0: number; z0: number; x1: number; z1: number } | null {
    const blocks = this.blocksOf[districtId];
    if (!blocks || blocks.length === 0) return null;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < blocks.length; i++) {
      const b = STREET_BLOCKS[blocks[i]];
      x0 = Math.min(x0, b.x - b.w / 2);
      x1 = Math.max(x1, b.x + b.w / 2);
      z0 = Math.min(z0, b.z - b.d / 2);
      z1 = Math.max(z1, b.z + b.d / 2);
    }
    return { x0: x0, z0: z0, x1: x1, z1: z1 };
  }

  /** The block of a district nearest the viewer (largest z, then nearest the avenue). */
  getFrontBlock(districtId: string): number {
    const blocks = this.blocksOf[districtId] || [];
    let best = -1;
    for (let i = 0; i < blocks.length; i++) {
      const b = STREET_BLOCKS[blocks[i]];
      if (best < 0) { best = blocks[i]; continue; }
      const c = STREET_BLOCKS[best];
      if (b.z > c.z + 0.01 || (Math.abs(b.z - c.z) < 0.01 && Math.abs(b.x) < Math.abs(c.x))) best = blocks[i];
    }
    return best;
  }

  /** A key that changes whenever the open land changes. */
  getGroundKey(): string {
    return this.density + "|" + this.owner.join(",");
  }

  // ------------------------------------------------------------ allocation

  private usedBlockCount(): number {
    let n = 0;
    for (let i = 0; i < this.owner.length; i++) if (this.owner[i] !== "") n++;
    return n;
  }

  /** Blocks a district of n files wants at a density (no spare). */
  private needFor(n: number, density: number): number {
    return Math.max(1, Math.ceil(n / (density * density)));
  }

  private allocate(districts: PlanDistrict[]): void {
    // Densest needed so every district, with a fifth to spare, fits the city.
    let density = DENSITIES[DENSITIES.length - 1];
    for (let k = 0; k < DENSITIES.length; k++) {
      let blocks = 0;
      for (let i = 0; i < districts.length; i++) {
        const n = districts[i].files.length;
        blocks += this.needFor(n + Math.max(1, Math.ceil(n / 5)), DENSITIES[k]);
      }
      if (blocks <= STREET_BLOCKS.length) {
        density = DENSITIES[k];
        break;
      }
    }
    this.density = density;

    // Larger districts first, then the taller ones (they get the back), then lot order.
    const order = districts.slice();
    const tall: { [id: string]: number } = {};
    for (let i = 0; i < order.length; i++) tall[order[i].id] = tallness(order[i].files);
    order.sort((a, b) =>
      this.needFor(b.files.length, density) - this.needFor(a.files.length, density) ||
      tall[b.id] - tall[a.id] || a.lot - b.lot || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let total = 0;
    for (let i = 0; i < order.length; i++) total += this.needFor(order[i].files.length, density);
    const sparse = total <= SPARSE_BLOCKS;

    for (let i = 0; i < order.length; i++) {
      const d = order[i];
      this.blocksOf[d.id] = [];
      this.fileAddr[d.id] = {};
      const need = this.needFor(d.files.length, density);
      const seed = this.pickSeed(need, sparse);
      if (seed < 0) continue;
      this.claim(d.id, seed);
      while (this.blocksOf[d.id].length < need) {
        const next = this.nextBlockFor(d.id);
        if (next < 0) break;
        this.claim(d.id, next);
      }
    }

    // Shortest files at the front of each district, tallest at the back.
    for (let i = 0; i < order.length; i++) {
      const d = order[i];
      const files = d.files.slice();
      files.sort((a, b) => streetHeight(a.tier, a.lines) - streetHeight(b.tier, b.lines) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      for (let j = 0; j < files.length; j++) this.place(d.id, files[j].path);
    }
  }

  private freeAdjacentCount(block: number): number {
    let n = 0;
    for (let i = 0; i < this.owner.length; i++) if (this.owner[i] === "" && adjacent(block, i)) n++;
    return n;
  }

  private pickSeed(need: number, sparse: boolean): number {
    if (sparse) {
      for (let i = 0; i < SPARSE_SEEDS.length; i++) {
        const b = blockAt(SPARSE_SEEDS[i][0], SPARSE_SEEDS[i][1]);
        if (b < 0 || this.owner[b] !== "") continue;
        let crowded = false;
        for (let j = 0; j < this.owner.length && !crowded; j++) if (this.owner[j] !== "" && touching(b, j)) crowded = true;
        if (!crowded) return b;
      }
    }
    let fallback = -1;
    for (let i = 0; i < SEED_PREF.length; i++) {
      const b = blockAt(SEED_PREF[i][0], SEED_PREF[i][1]);
      if (b < 0 || this.owner[b] !== "") continue;
      if (fallback < 0) fallback = b;
      if (this.freeAdjacentCount(b) + 1 >= need) return b;
    }
    return fallback;
  }

  /** An open block next to the district (back first), else the nearest open one. */
  private nextBlockFor(districtId: string): number {
    const mine = this.blocksOf[districtId] || [];
    let best = -1;
    for (let i = 0; i < this.owner.length; i++) {
      if (this.owner[i] !== "") continue;
      let adj = false;
      for (let j = 0; j < mine.length && !adj; j++) if (adjacent(i, mine[j])) adj = true;
      if (adj && (best < 0 || rankOf(SEED_PREF, i) < rankOf(SEED_PREF, best))) best = i;
    }
    if (best >= 0 || mine.length === 0) return best >= 0 ? best : this.pickSeed(1, false);
    // Not touching: the open block nearest the district's middle.
    let cx = 0, cz = 0;
    for (let j = 0; j < mine.length; j++) {
      cx += STREET_BLOCKS[mine[j]].x;
      cz += STREET_BLOCKS[mine[j]].z;
    }
    cx /= mine.length;
    cz /= mine.length;
    let bestD = Infinity;
    for (let i = 0; i < this.owner.length; i++) {
      if (this.owner[i] !== "") continue;
      const b = STREET_BLOCKS[i];
      const dist = Math.hypot(b.x - cx, b.z - cz);
      if (dist < bestD - 1e-6) {
        bestD = dist;
        best = i;
      }
    }
    return best;
  }

  private claim(districtId: string, block: number): void {
    this.owner[block] = districtId;
    this.blocksOf[districtId].push(block);
  }

  /** The district's free cells in fill order: street-facing first, front first, then left to right. */
  private nextFreeAddress(districtId: string): number {
    const blocks = this.blocksOf[districtId] || [];
    const n = this.density * this.density;
    let best = -1;
    let bestCell: Cell | null = null;
    for (let i = 0; i < blocks.length; i++) {
      for (let c = 0; c < n; c++) {
        const a = addr(blocks[i], c);
        if (this.taken[a] !== undefined) continue;
        const cell = blockCell(blocks[i], this.density, c);
        if (!bestCell || before(cell, bestCell)) {
          best = a;
          bestCell = cell;
        }
      }
    }
    return best;
  }

  private place(districtId: string, path: string): boolean {
    let a = this.nextFreeAddress(districtId);
    if (a < 0) {
      const block = this.nextBlockFor(districtId);
      if (block >= 0) {
        this.claim(districtId, block);
        a = this.nextFreeAddress(districtId);
      }
    }
    if (a < 0) {
      this.unplaced++;
      print("[ThinkingGlassesStreetsLayout] no free cell left for " + path);
      return false;
    }
    this.taken[a] = path;
    this.fileAddr[districtId][path] = a;
    return true;
  }
}

/** True when cell a is filled before cell b. */
function before(a: Cell, b: Cell): boolean {
  if (a.interior !== b.interior) return !a.interior;
  if (Math.abs(a.z - b.z) > 0.01) return a.z > b.z;
  return a.x < b.x - 0.01;
}

/** Mean of a district's three tallest buildings. */
function tallness(files: PlanFile[]): number {
  const hs: number[] = [];
  for (let i = 0; i < files.length; i++) hs.push(streetHeight(files[i].tier, files[i].lines));
  hs.sort((a, b) => b - a);
  let s = 0;
  const k = Math.min(3, hs.length);
  for (let i = 0; i < k; i++) s += hs[i];
  return k > 0 ? s / k : 0;
}

/** Rect of a cell relative to a point (for the focus view, which centres the district). */
export function cellRectAround(cell: Cell, cx: number, cz: number): PlotRect {
  return { x: cell.x - cx, z: cell.z - cz, cellW: cell.cellW, cellD: cell.cellD };
}
