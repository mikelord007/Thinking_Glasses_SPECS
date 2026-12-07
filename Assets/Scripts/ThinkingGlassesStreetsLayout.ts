/**
 * ThinkingGlassesStreetsLayout - the city plan, in CityRoot-local centimeters.
 *
 * Owns: the street grid (StreetsGrid: a green verge and a ring road at the edge,
 * a wide main avenue running back from the town square, a planted cross
 * boulevard, narrower side streets, the city blocks between them) for each city
 * size, and the StreetsPlan that decides which blocks each district gets, where
 * every file building stands and which blocks are left as open land.
 *
 * Two sizes share this one plan (parameterised, not forked):
 *  - Compact: the desk city, a fixed 6 x 4 grid on 35 x 25 cm.
 *  - Enlarged: the floor city, a larger grid (8 x 6, growing to 10 x 7 or 12 x 8
 *    for a large repo) with bigger blocks, wider streets, a wide green margin and
 *    a larger share of blocks kept open, spread across the whole map.
 *
 * Rules the plan keeps:
 *  - districts and their buildings get land first; whole blocks left over are
 *    open land (mostly plain lawn, a few parks, groves, a playground, a pitch);
 *  - when the repo allows it, a share of blocks stays open at layout time
 *    (Compact 20 %, Enlarged 40 %); a large repo takes them (no fixed park quota);
 *    Enlarged grows its grid before it packs buildings tighter;
 *  - districts are seeded spread across the map (front, middle and back) with
 *    open blocks between them, so no side is clumped; a very small Compact city
 *    keeps its fixed seeds along the avenue and the boulevard;
 *  - a district grows into an open block only when its own blocks are full;
 *  - an address (block + cell) never changes once given in a plan, so no
 *    building ever moves; a removed file frees its cell;
 *  - the same districts and files in the same order give the same addresses.
 *
 * Footprint grid.cityW x grid.cityD, +Z toward the viewer; the parent stands on
 * the town square at the front.
 *
 * Expects: nothing (plain TypeScript, no @input, pure math; vec3 only in
 * parentSpotLocal()).
 * Must not: read or write the scene, or know about meshes.
 */

import { hashString } from "./ThinkingGlassesProtocol";
import { BuildingLevel, BuildingShape, PlotRect, SPIRE_CM, setCityFootprint } from "./ThinkingGlassesCityLayout";

// ---- Sizes and grid specs ------------------------------------------------------

export type CitySize = "compact" | "enlarged";

export function isCitySize(v: any): v is CitySize {
  return v === "compact" || v === "enlarged";
}

export interface GridSpec {
  id: string;
  cols: number;
  rows: number;
  cityW: number;
  cityD: number;
  /** Green verge at the very edge of the city. */
  vergeW: number;
  /** Ring road just inside the verge. */
  ringW: number;
  avenueW: number;
  boulevardW: number;
  sideW: number;
  /** Free rim of a block around its cells (the pavement buildings stand back from). */
  blockRim: number;
  /** Buildings' footprint cap and height, relative to Compact. */
  buildingScale: number;
}

/** The desk city: exactly the layout the Lens has always had. */
export const COMPACT_SPEC: GridSpec = {
  id: "compact", cols: 6, rows: 4, cityW: 35, cityD: 25,
  vergeW: 0.7, ringW: 0.9, avenueW: 1.8, boulevardW: 1.4, sideW: 1.0, blockRim: 0.32, buildingScale: 1,
};

/** Enlarged measures (CityRoot-local cm; the floor city is drawn at ENLARGED_WORLD_SCALE). */
const EN = {
  vergeW: 3.0, ringW: 1.0, avenueW: 2.0, boulevardW: 1.6, sideW: 1.2, blockRim: 0.4,
  blockW: 5.0, blockD: 4.6, buildingScale: 1.12,
};

function enlargedSpec(cols: number, rows: number): GridSpec {
  const edge = 2 * (EN.vergeW + EN.ringW);
  return {
    id: "enlarged-" + cols + "x" + rows, cols: cols, rows: rows,
    cityW: edge + cols * EN.blockW + (cols - 2) * EN.sideW + EN.avenueW,
    cityD: edge + rows * EN.blockD + (rows - 2) * EN.sideW + EN.boulevardW,
    vergeW: EN.vergeW, ringW: EN.ringW, avenueW: EN.avenueW, boulevardW: EN.boulevardW, sideW: EN.sideW,
    blockRim: EN.blockRim, buildingScale: EN.buildingScale,
  };
}

/** Enlarged grids, smallest first: 57.2 x 42, 69.6 x 47.8, 82 x 53.6 (local cm). */
export const ENLARGED_SPECS: GridSpec[] = [enlargedSpec(8, 6), enlargedSpec(10, 7), enlargedSpec(12, 8)];

// ---- The grid ------------------------------------------------------------------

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

export interface Cell {
  /** City-local centre and size of the cell. */
  x: number;
  z: number;
  cellW: number;
  cellD: number;
  /** True for the cells not on a street-facing edge of the block. */
  interior: boolean;
}

/** Worker spots on the square, relative to its centre. */
const SQUARE_SPOTS: number[][] = [
  [-3.6, 1.2], [3.6, 1.2], [-4.4, -0.9], [4.4, -0.9], [-2.4, -1.6], [2.4, -1.6],
];

function sum(a: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s;
}

/**
 * The street network of one grid spec. Columns run left to right, rows back
 * (row 0) to front; the avenue runs between the two middle columns, the
 * boulevard crosses between the back half and the front half, and the town
 * square takes the two front-centre cells.
 */
export class StreetsGrid {
  readonly spec: GridSpec;
  readonly id: string;
  readonly cols: number;
  readonly rows: number;
  readonly cityW: number;
  readonly cityD: number;
  readonly vergeW: number;
  readonly ringW: number;
  readonly avenueW: number;
  readonly boulevardW: number;
  readonly sideW: number;
  readonly blockRim: number;
  readonly buildingScale: number;
  readonly blockW: number;
  readonly blockD: number;
  /** Column gap index of the avenue, row gap index of the boulevard. */
  readonly avenueGap: number;
  readonly boulevardGap: number;
  readonly innerX0: number;
  readonly innerZ0: number;
  readonly innerW: number;
  readonly innerD: number;
  readonly colGaps: number[];
  readonly rowGaps: number[];
  /** Every block (the square's two cells excluded), indexed 0..n-1, row by row from the back. */
  readonly blocks: StreetBlock[];
  /** The town square: the two front-centre cells and the avenue between them. */
  readonly square: StreetRect;
  /** x of the main avenue's centre line, z of the boulevard's centre line. */
  readonly avenueX: number;
  readonly boulevardZ: number;

  constructor(spec: GridSpec) {
    this.spec = spec;
    this.id = spec.id;
    this.cols = spec.cols;
    this.rows = spec.rows;
    this.cityW = spec.cityW;
    this.cityD = spec.cityD;
    this.vergeW = spec.vergeW;
    this.ringW = spec.ringW;
    this.avenueW = spec.avenueW;
    this.boulevardW = spec.boulevardW;
    this.sideW = spec.sideW;
    this.blockRim = spec.blockRim;
    this.buildingScale = spec.buildingScale;
    this.avenueGap = spec.cols / 2 - 1;
    this.boulevardGap = Math.floor((spec.rows - 1) / 2);
    this.innerX0 = -spec.cityW / 2 + spec.vergeW + spec.ringW;
    this.innerZ0 = -spec.cityD / 2 + spec.vergeW + spec.ringW;
    this.innerW = spec.cityW - 2 * (spec.vergeW + spec.ringW);
    this.innerD = spec.cityD - 2 * (spec.vergeW + spec.ringW);
    this.colGaps = [];
    for (let c = 0; c < spec.cols - 1; c++) this.colGaps.push(c === this.avenueGap ? spec.avenueW : spec.sideW);
    this.rowGaps = [];
    for (let r = 0; r < spec.rows - 1; r++) this.rowGaps.push(r === this.boulevardGap ? spec.boulevardW : spec.sideW);
    this.blockW = (this.innerW - sum(this.colGaps)) / spec.cols;
    this.blockD = (this.innerD - sum(this.rowGaps)) / spec.rows;

    const sq0 = this.avenueGap, sq1 = this.avenueGap + 1;
    const out: StreetBlock[] = [];
    for (let r = 0; r < spec.rows; r++) {
      for (let c = 0; c < spec.cols; c++) {
        if (r === spec.rows - 1 && (c === sq0 || c === sq1)) continue;
        out.push({ index: out.length, col: c, row: r, x: this.colX0(c) + this.blockW / 2, z: this.rowZ0(r) + this.blockD / 2, w: this.blockW, d: this.blockD });
      }
    }
    this.blocks = out;
    const x0 = this.colX0(sq0), x1 = this.colX0(sq1) + this.blockW;
    const z0 = this.rowZ0(spec.rows - 1);
    this.square = { x: (x0 + x1) / 2, z: z0 + this.blockD / 2, w: x1 - x0, d: this.blockD };
    this.avenueX = this.colX0(sq1) - spec.avenueW / 2;
    this.boulevardZ = this.rowZ0(this.boulevardGap + 1) - spec.boulevardW / 2;
  }

  /** Left edge of column c. */
  colX0(c: number): number {
    let x = this.innerX0;
    for (let i = 0; i < c; i++) x += this.blockW + this.colGaps[i];
    return x;
  }

  /** Back edge of row r (row 0 is the back row). */
  rowZ0(r: number): number {
    let z = this.innerZ0;
    for (let i = 0; i < r; i++) z += this.blockD + this.rowGaps[i];
    return z;
  }

  blockAt(col: number, row: number): number {
    for (let i = 0; i < this.blocks.length; i++) {
      if (this.blocks[i].col === col && this.blocks[i].row === row) return i;
    }
    return -1;
  }

  adjacent(a: number, b: number): boolean {
    const p = this.blocks[a], q = this.blocks[b];
    return Math.abs(p.col - q.col) + Math.abs(p.row - q.row) === 1;
  }

  touching(a: number, b: number): boolean {
    const p = this.blocks[a], q = this.blocks[b];
    return Math.max(Math.abs(p.col - q.col), Math.abs(p.row - q.row)) <= 1;
  }

  /** Distance between two blocks in block steps (column / row units). */
  gridDistance(a: number, b: number): number {
    const p = this.blocks[a], q = this.blocks[b];
    return Math.hypot(p.col - q.col, p.row - q.row);
  }

  /** Distance of a block from the middle of the grid, in block steps. */
  centreDistance(a: number): number {
    const p = this.blocks[a];
    return Math.hypot(p.col - (this.cols - 1) / 2, p.row - (this.rows - 1) / 2);
  }

  /** Every paved road strip (city-local rects); the square is not a road. */
  roads(): StreetRect[] {
    const roads: StreetRect[] = [];
    const x0 = -this.cityW / 2 + this.vergeW, x1 = this.cityW / 2 - this.vergeW;
    const z0 = -this.cityD / 2 + this.vergeW, z1 = this.cityD / 2 - this.vergeW;
    // Ring road.
    roads.push({ x: 0, z: z0 + this.ringW / 2, w: x1 - x0, d: this.ringW });
    roads.push({ x: 0, z: z1 - this.ringW / 2, w: x1 - x0, d: this.ringW });
    roads.push({ x: x0 + this.ringW / 2, z: 0, w: this.ringW, d: z1 - z0 });
    roads.push({ x: x1 - this.ringW / 2, z: 0, w: this.ringW, d: z1 - z0 });
    // Streets between columns, running front to back (the avenue stops at the square).
    for (let c = 0; c < this.cols - 1; c++) {
      const gx0 = this.colX0(c) + this.blockW, gw = this.colGaps[c];
      const zEnd = c === this.avenueGap ? this.square.z - this.square.d / 2 : this.innerZ0 + this.innerD;
      roads.push({ x: gx0 + gw / 2, z: (this.innerZ0 + zEnd) / 2, w: gw, d: zEnd - this.innerZ0 });
    }
    // Streets between rows, running left to right.
    for (let r = 0; r < this.rows - 1; r++) {
      const gz0 = this.rowZ0(r) + this.blockD, gd = this.rowGaps[r];
      roads.push({ x: 0, z: gz0 + gd / 2, w: this.innerW, d: gd });
    }
    return roads;
  }

  /** City-local (x, z) of the parent, on the town square. */
  parentSpot(): { x: number; z: number } {
    return { x: 0, z: this.square.z + 0.3 };
  }

  squareSpot(index: number): { x: number; z: number } {
    const row = Math.floor(index / 6);
    const s = SQUARE_SPOTS[index % 6];
    return { x: this.square.x + s[0], z: Math.min(this.square.z + s[1] + row * 0.8, this.cityD / 2 - this.vergeW - 0.2) };
  }

  /** Halloween lanterns: square corners, two crossings on the avenue, front corners. */
  lanternSpots(): number[][] {
    const s = this.square;
    return [
      [s.x - s.w / 2 + 0.6, s.z + s.d / 2 - 0.6],
      [s.x + s.w / 2 - 0.6, s.z + s.d / 2 - 0.6],
      [s.x - s.w / 2 + 0.6, s.z - s.d / 2 + 0.7],
      [s.x + s.w / 2 - 0.6, s.z - s.d / 2 + 0.7],
      [this.avenueX - this.avenueW / 2 - 0.35, this.boulevardZ],
      [this.avenueX + this.avenueW / 2 + 0.35, this.boulevardZ],
      [-this.cityW / 2 + this.vergeW / 2, this.cityD / 2 - this.vergeW / 2],
      [this.cityW / 2 - this.vergeW / 2, this.cityD / 2 - this.vergeW / 2],
    ];
  }

  /** Cell `cell` (cx + cz * density, cz = 0 at the back) of a block at a density. */
  cell(block: number, density: number, cell: number): Cell {
    const b = this.blocks[block];
    const iw = b.w - 2 * this.blockRim, id = b.d - 2 * this.blockRim;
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
}

export const COMPACT_GRID = new StreetsGrid(COMPACT_SPEC);
const ENLARGED_GRIDS: StreetsGrid[] = ENLARGED_SPECS.map((s) => new StreetsGrid(s));

/** The grids a size can use, smallest first. */
export function gridsFor(size: CitySize): StreetsGrid[] {
  return size === "enlarged" ? ENLARGED_GRIDS : [COMPACT_GRID];
}

// ---- The active grid -------------------------------------------------------------
// There is one city in the Lens. The city controller tells this module which grid
// its plan uses, so the few helpers below that have no plan at hand (the parent's
// spot, the lanterns, the roads, a building's scale) follow the city's size.

let ACTIVE: StreetsGrid = COMPACT_GRID;

export function activeStreetsGrid(): StreetsGrid {
  return ACTIVE;
}

export function setActiveStreetsGrid(grid: StreetsGrid): void {
  ACTIVE = grid;
  setCityFootprint(grid.cityW, grid.cityD);
}

/** Every paved road strip of the active grid. */
export function streetRoads(): StreetRect[] {
  return ACTIVE.roads();
}

/** Where the parent stands (y = 0), on the active grid's square. */
export function parentSpotLocal(): vec3 {
  const p = ACTIVE.parentSpot();
  return new vec3(p.x, 0, p.z);
}

export function streetsSquareSpot(index: number): { x: number; z: number } {
  return ACTIVE.squareSpot(index);
}

export function streetsLanternSpots(): number[][] {
  return ACTIVE.lanternSpots();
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

/**
 * The silhouette of one file building on a cell. `scale` (default: the active
 * grid's buildingScale, 1 in Compact) makes buildings a little bigger in Enlarged;
 * the footprint never leaves the cell and the skyline cap scales with it.
 */
export function streetShape(path: string, tier: number, lines: number, cellW: number, cellD: number, scale?: number): BuildingShape {
  const k = scale !== undefined ? scale : ACTIVE.buildingScale;
  const variant = (hashString(path) % 1000) / 1000;
  const h = Math.min(MAX_HEIGHT_CM, streetHeight(tier, lines) * (0.94 + 0.12 * variant)) * k;
  // Larger files stand on a slightly larger footprint.
  const fill = 0.6 + 0.16 * Math.min(1, Math.max(0, lines) / 400) + (lines > 0 ? 0 : 0.08);
  const hw = Math.min(cellW * Math.min(0.92, fill * k), MAX_FOOTPRINT_CM * k) / 2;
  const hd = Math.min(cellD * Math.min(0.92, fill * k), MAX_FOOTPRINT_CM * k) / 2;
  const hu = h / k; // tier thresholds in Compact units
  const t = hu < 1.8 ? 1 : hu < 3.0 ? 2 : hu < 4.2 ? 3 : hu < 5.4 ? 4 : 5;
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
    spire: t === 5 && h + SPIRE_CM * k < 7.75 * k,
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

interface PlanPolicy {
  densities: number[];
  /** Share of blocks kept open at layout time when the repo allows it. */
  openShare: number;
  /** A small Compact city uses the fixed SPARSE_SEEDS. */
  sparseSeeds: boolean;
}

const POLICIES: { [size: string]: PlanPolicy } = {
  compact: { densities: [3, 4, 5, 6, 7], openShare: 0.2, sparseSeeds: true },
  enlarged: { densities: [3, 4, 5, 6, 7], openShare: 0.4, sparseSeeds: false },
};

/**
 * Compact: blocks in the order a district seed prefers them when the fixed
 * sparse seeds are used, and the order a sparse district grows in: the back of
 * the avenue first, then the outer front corners.
 */
const SEED_PREF: number[][] = [
  [2, 0], [3, 0], [2, 1], [3, 1], [1, 0], [4, 0], [1, 1], [4, 1], [0, 0], [5, 0], [0, 1], [5, 1],
  [0, 2], [5, 2], [0, 3], [5, 3], [1, 3], [4, 3], [1, 2], [4, 2], [2, 2], [3, 2],
];
/**
 * Compact, small city: seeds along the avenue and the boulevard, never touching, so
 * an open block lies between neighbourhoods and the route between them is short.
 */
const SPARSE_SEEDS: number[][] = [[2, 0], [4, 2], [1, 2], [4, 0], [0, 0], [5, 1]];
/** Compact: open blocks that become the park, then the playground, then the bushes: along the route from the square. */
const OPEN_PREF: number[][] = [
  [2, 2], [3, 2], [1, 2], [4, 2], [1, 3], [4, 3], [2, 1], [3, 1], [1, 1], [4, 1], [0, 2], [5, 2],
];
/** A Compact city using at most this many blocks spreads its districts with SPARSE_SEEDS. */
const SPARSE_BLOCKS = 8;
/** Enlarged: what the open blocks show, in the order they are handed out (the rest is lawn). */
const ENLARGED_SPECIALS: OpenKind[] = ["park", "grove", "playground", "grove", "pitch", "bushes", "grove", "park", "grove"];
/** Enlarged: at most one special per this many open blocks, so most open land is plain grass. */
const ENLARGED_LAWNS_PER_SPECIAL = 4;

/** An address: block * 100 + cell. */
function addr(block: number, cell: number): number {
  return block * 100 + cell;
}

export class StreetsPlan {
  private size: CitySize;
  private policy: PlanPolicy;
  private grid: StreetsGrid;
  /** Cells per block side; 0 until the first districts arrive. */
  private density: number = 0;
  /** True when districts are seeded spread over the whole map (everything but a small Compact city). */
  private spread: boolean = false;
  /** Seeds aim to stand at least this many block steps apart. */
  private spreadR: number = 2;
  private owner: string[] = [];
  private blocksOf: { [districtId: string]: number[] } = {};
  private fileAddr: { [districtId: string]: { [path: string]: number } } = {};
  private taken: { [address: number]: string } = {};
  private unplaced: number = 0;

  constructor(size?: CitySize) {
    this.size = size === "enlarged" ? "enlarged" : "compact";
    this.policy = POLICIES[this.size];
    this.grid = gridsFor(this.size)[0];
    this.resetOwners();
  }

  private resetOwners(): void {
    this.owner = [];
    for (let i = 0; i < this.grid.blocks.length; i++) this.owner.push("");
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
        const need = this.needFor(d.files.length, this.density);
        const sparse = !this.spread && this.usedBlockCount() + 1 <= SPARSE_BLOCKS;
        const seed = this.pickSeed(need, sparse);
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

  getSize(): CitySize {
    return this.size;
  }

  /** The street grid this plan lays its districts on (Enlarged: chosen at the first layout). */
  getGrid(): StreetsGrid {
    return this.grid;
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
    return this.grid.cell(Math.floor(a / 100), this.density, a % 100);
  }

  /** Free cells of a district's own blocks (its courtyards and spare plots). */
  getFreeCells(districtId: string): Cell[] {
    const out: Cell[] = [];
    const blocks = this.blocksOf[districtId] || [];
    const n = this.density * this.density;
    for (let i = 0; i < blocks.length; i++) {
      for (let c = 0; c < n; c++) if (this.taken[addr(blocks[i], c)] === undefined) out.push(this.grid.cell(blocks[i], this.density, c));
    }
    return out;
  }

  /** Open blocks and what each one shows. */
  getOpenBlocks(): { block: number; kind: OpenKind }[] {
    const open: number[] = [];
    for (let i = 0; i < this.owner.length; i++) if (this.owner[i] === "") open.push(i);
    const out: { block: number; kind: OpenKind }[] = [];
    if (this.size === "compact") {
      open.sort((a, b) => this.rankOf(OPEN_PREF, a) - this.rankOf(OPEN_PREF, b) || a - b);
      const kinds: OpenKind[] = ["park", "playground", "bushes", "pitch", "grove"];
      for (let i = 0; i < open.length; i++) {
        // A park only where a few open blocks remain; a full city keeps its last lawns plain.
        const kind: OpenKind = i < kinds.length && (open.length >= 2 || i === 0) ? kinds[i] : "lawn";
        out.push({ block: open[i], kind: kind });
      }
    } else {
      // Mostly plain grass; a few specials spread far apart (the first one nearest the square).
      const specials = Math.min(ENLARGED_SPECIALS.length, Math.floor(open.length / ENLARGED_LAWNS_PER_SPECIAL));
      const chosen: number[] = [];
      const sq = this.grid.square;
      for (let k = 0; k < specials; k++) {
        let best = -1, bestScore = -Infinity;
        for (let i = 0; i < open.length; i++) {
          if (chosen.indexOf(open[i]) >= 0) continue;
          const b = this.grid.blocks[open[i]];
          let score: number;
          if (chosen.length === 0) score = -Math.hypot(b.x - sq.x, b.z - sq.z);
          else {
            score = Infinity;
            for (let j = 0; j < chosen.length; j++) score = Math.min(score, this.grid.gridDistance(open[i], chosen[j]));
          }
          if (score > bestScore + 1e-6) {
            bestScore = score;
            best = open[i];
          }
        }
        if (best < 0) break;
        chosen.push(best);
      }
      for (let i = 0; i < open.length; i++) {
        const k = chosen.indexOf(open[i]);
        out.push({ block: open[i], kind: k >= 0 ? ENLARGED_SPECIALS[k] : "lawn" });
      }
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
      const b = this.grid.blocks[blocks[i]];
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
      const b = this.grid.blocks[blocks[i]];
      if (best < 0) { best = blocks[i]; continue; }
      const c = this.grid.blocks[best];
      if (b.z > c.z + 0.01 || (Math.abs(b.z - c.z) < 0.01 && Math.abs(b.x) < Math.abs(c.x))) best = blocks[i];
    }
    return best;
  }

  /** A key that changes whenever the open land (or the grid) changes. */
  getGroundKey(): string {
    return this.grid.id + "|" + this.density + "|" + this.owner.join(",");
  }

  // ------------------------------------------------------------ allocation

  private rankOf(pref: number[][], block: number): number {
    const b = this.grid.blocks[block];
    for (let i = 0; i < pref.length; i++) if (pref[i][0] === b.col && pref[i][1] === b.row) return i;
    return pref.length;
  }

  private usedBlockCount(): number {
    let n = 0;
    for (let i = 0; i < this.owner.length; i++) if (this.owner[i] !== "") n++;
    return n;
  }

  /** Blocks a district of n files wants at a density (no spare). */
  private needFor(n: number, density: number): number {
    return Math.max(1, Math.ceil(n / (density * density)));
  }

  /** Blocks every district wants at a density, each with a fifth to spare. */
  private needWithSpare(districts: PlanDistrict[], density: number): number {
    let blocks = 0;
    for (let i = 0; i < districts.length; i++) {
      const n = districts[i].files.length;
      blocks += this.needFor(n + Math.max(1, Math.ceil(n / 5)), density);
    }
    return blocks;
  }

  /**
   * Grid and density for a first layout. The sparsest density first, and for each
   * density the smallest grid that leaves the open share free (so Enlarged grows
   * its grid before it packs tighter); if none does, open land gives way; if even
   * that fails, the largest grid at the densest density.
   */
  private chooseGridAndDensity(districts: PlanDistrict[]): { grid: StreetsGrid; density: number } {
    const grids = gridsFor(this.size);
    const dens = this.policy.densities;
    for (let k = 0; k < dens.length; k++) {
      const need = this.needWithSpare(districts, dens[k]);
      for (let g = 0; g < grids.length; g++) {
        if (need <= Math.floor(grids[g].blocks.length * (1 - this.policy.openShare))) return { grid: grids[g], density: dens[k] };
      }
    }
    for (let k = 0; k < dens.length; k++) {
      const need = this.needWithSpare(districts, dens[k]);
      for (let g = 0; g < grids.length; g++) {
        if (need <= grids[g].blocks.length) return { grid: grids[g], density: dens[k] };
      }
    }
    return { grid: grids[grids.length - 1], density: dens[dens.length - 1] };
  }

  private allocate(districts: PlanDistrict[]): void {
    const choice = this.chooseGridAndDensity(districts);
    if (choice.grid !== this.grid) {
      this.grid = choice.grid;
      this.resetOwners();
    }
    const density = choice.density;
    this.density = density;

    // Larger districts first, then the taller ones, then lot order.
    const order = districts.slice();
    const tall: { [id: string]: number } = {};
    for (let i = 0; i < order.length; i++) tall[order[i].id] = tallness(order[i].files);
    order.sort((a, b) =>
      this.needFor(b.files.length, density) - this.needFor(a.files.length, density) ||
      tall[b.id] - tall[a.id] || a.lot - b.lot || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let total = 0;
    for (let i = 0; i < order.length; i++) total += this.needFor(order[i].files.length, density);
    const sparse = this.policy.sparseSeeds && total <= SPARSE_BLOCKS;
    this.spread = !sparse;
    // Seeds aim to stand about this far apart so the districts cover the whole map.
    this.spreadR = Math.max(1.5, Math.min(4, Math.sqrt(this.grid.blocks.length / Math.max(1, order.length))));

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
    for (let i = 0; i < this.owner.length; i++) if (this.owner[i] === "" && this.grid.adjacent(block, i)) n++;
    return n;
  }

  private pickSeed(need: number, sparse: boolean): number {
    if (sparse && this.size === "compact") {
      for (let i = 0; i < SPARSE_SEEDS.length; i++) {
        const b = this.grid.blockAt(SPARSE_SEEDS[i][0], SPARSE_SEEDS[i][1]);
        if (b < 0 || this.owner[b] !== "") continue;
        let crowded = false;
        for (let j = 0; j < this.owner.length && !crowded; j++) if (this.owner[j] !== "" && this.grid.touching(b, j)) crowded = true;
        if (!crowded) return b;
      }
    }
    if (this.spread) return this.pickSpreadSeed(need);
    let fallback = -1;
    for (let i = 0; i < SEED_PREF.length; i++) {
      const b = this.grid.blockAt(SEED_PREF[i][0], SEED_PREF[i][1]);
      if (b < 0 || this.owner[b] !== "") continue;
      if (fallback < 0) fallback = b;
      if (this.freeAdjacentCount(b) + 1 >= need) return b;
    }
    return fallback;
  }

  /**
   * The open block farthest from every claimed block (up to spreadR block steps,
   * beyond which nearer the middle wins), with room to grow to `need` blocks.
   * The first seed takes the middle; later ones ring out from it, so districts
   * and the open land between them reach the back rows as well as the front.
   */
  private pickSpreadSeed(need: number): number {
    let best = -1, bestScore = -Infinity;
    let fallback = -1, fallbackScore = -Infinity;
    for (let i = 0; i < this.owner.length; i++) {
      if (this.owner[i] !== "") continue;
      let dmin = Infinity;
      for (let j = 0; j < this.owner.length; j++) if (this.owner[j] !== "") dmin = Math.min(dmin, this.grid.gridDistance(i, j));
      const score = Math.min(dmin, this.spreadR) - 0.08 * this.grid.centreDistance(i);
      if (score > fallbackScore + 1e-9) {
        fallbackScore = score;
        fallback = i;
      }
      if (this.freeAdjacentCount(i) + 1 < need) continue;
      if (score > bestScore + 1e-9) {
        bestScore = score;
        best = i;
      }
    }
    return best >= 0 ? best : fallback;
  }

  /** An open block next to the district, else the nearest open one. */
  private nextBlockFor(districtId: string): number {
    const mine = this.blocksOf[districtId] || [];
    let best = -1;
    let bestScore = -Infinity;
    let cx = 0, cz = 0;
    for (let j = 0; j < mine.length; j++) {
      cx += this.grid.blocks[mine[j]].col;
      cz += this.grid.blocks[mine[j]].row;
    }
    if (mine.length > 0) {
      cx /= mine.length;
      cz /= mine.length;
    }
    for (let i = 0; i < this.owner.length; i++) {
      if (this.owner[i] !== "") continue;
      let adj = false;
      for (let j = 0; j < mine.length && !adj; j++) if (this.grid.adjacent(i, mine[j])) adj = true;
      if (!adj) continue;
      let score: number;
      if (this.spread) {
        // Compact clusters that keep clear of the neighbours (their open land stays open).
        let others = 0;
        for (let j = 0; j < this.owner.length; j++) {
          if (this.owner[j] !== "" && this.owner[j] !== districtId && this.grid.touching(i, j)) others++;
        }
        const b = this.grid.blocks[i];
        score = -2 * others - 0.5 * Math.hypot(b.col - cx, b.row - cz) - 0.05 * this.grid.centreDistance(i);
      } else {
        score = -this.rankOf(SEED_PREF, i);
      }
      if (score > bestScore + 1e-9) {
        bestScore = score;
        best = i;
      }
    }
    if (best >= 0) return best;
    if (mine.length === 0) return this.pickSeed(1, false);
    // Not touching: the open block nearest the district's middle.
    let mx = 0, mz = 0;
    for (let j = 0; j < mine.length; j++) {
      mx += this.grid.blocks[mine[j]].x;
      mz += this.grid.blocks[mine[j]].z;
    }
    mx /= mine.length;
    mz /= mine.length;
    let bestD = Infinity;
    for (let i = 0; i < this.owner.length; i++) {
      if (this.owner[i] !== "") continue;
      const b = this.grid.blocks[i];
      const dist = Math.hypot(b.x - mx, b.z - mz);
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
        const cell = this.grid.cell(blocks[i], this.density, c);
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
