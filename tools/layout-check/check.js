// Pure-layout check for the Thinking Glasses street plan (Compact and Enlarged) and the
// Enlarged size maths, under Node - no Lens Studio.
//
//   cd tools/layout-check
//   npx -y -p typescript@5.4 tsc -p tsconfig.json   (Lens-only vec3/quat errors are expected; JS is emitted)
//   node check.js [maps]
//
// Checks, for several repo sizes in both sizes: every file has a plot inside one of its own
// district's blocks, off every road, overlapping no other building; the same repo gets the
// same addresses twice; growth moves no existing building. Prints open land back/front and
// the mean gap between district clusters. Exit code 1 on any problem.
global.vec3 = class { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } };
global.quat = class {};
global.print = () => {};
const path = require("path");
const OUT = path.resolve(__dirname, "out");
const L = require(path.join(OUT, "ThinkingGlassesStreetsLayout.js"));
const Z = require(path.join(OUT, "ThinkingGlassesCitySize.js"));

const WORLD_SCALE = { compact: Z.sizeProfile("compact").worldScale, enlarged: Z.sizeProfile("enlarged").worldScale };
const LINES = [12, 60, 140, 300, 620];
function filesFor(dir, n, salt) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const tier = 1 + ((i * 3 + salt) % 5);
    out.push({ path: dir + "/f" + i + (i % 2 ? ".ts" : ".md"), tier: tier, lines: LINES[tier - 1] + i });
  }
  return out;
}
function repo(counts) {
  return counts.map((n, i) => ({ id: "d" + i, lot: i, files: filesFor("d" + i, n, i) }));
}
const REPOS = {
  replay: [
    { id: "web", lot: 0, files: filesFor("web", 3, 0) },
    { id: "api", lot: 1, files: filesFor("api", 3, 1) },
    { id: "tests", lot: 2, files: filesFor("tests", 2, 2) },
  ],
  small: repo([5, 4, 3]),
  medium: repo([22, 15, 12, 9, 8, 6, 5, 3]),
  large: repo([60, 45, 40, 30, 28, 25, 22, 20, 18, 15, 14, 12, 10, 9, 8, 7, 6, 5, 4, 3]),
  huge: repo(Array.from({ length: 40 }, (_, i) => 10 + ((i * 37) % 60))),
};

function overlaps(a, b) {
  return Math.abs(a.x - b.x) * 2 < a.w + b.w - 1e-4 && Math.abs(a.z - b.z) * 2 < a.d + b.d - 1e-4;
}

function analyse(name, size, districts) {
  const p = new L.StreetsPlan(size);
  p.sync(districts);
  const g = p.getGrid();
  L.setActiveStreetsGrid(g);
  const problems = [];
  const roads = g.roads();
  const feet = [];
  let files = 0;
  for (const d of districts) {
    for (const f of d.files) {
      files++;
      const cell = p.getCell(d.id, f.path);
      // A repo larger than the whole city (huge / compact: 1540 files > 22 x 49 cells) overflows by design.
      if (!cell) { if (p.getUnplacedCount() === 0) problems.push("no cell " + f.path); continue; }
      const s = L.streetShape(f.path, f.tier, f.lines, cell.cellW, cell.cellD, g.buildingScale);
      const r = { x: cell.x, z: cell.z, w: 2 * s.levels[0].hw, d: 2 * s.levels[0].hd };
      for (const road of roads) if (overlaps(r, road)) problems.push("on road " + f.path);
      const block = g.blocks[parseInt(p.getAddress(d.id, f.path).split(":")[0])];
      if (p.getBlocks(d.id).indexOf(block.index) < 0) problems.push("not own block " + f.path);
      if (!(Math.abs(r.x - block.x) * 2 <= block.w - r.w && Math.abs(r.z - block.z) * 2 <= block.d - r.d)) problems.push("outside block " + f.path);
      feet.push({ r, who: f.path });
    }
  }
  for (let i = 0; i < feet.length; i++) for (let j = i + 1; j < feet.length; j++) if (overlaps(feet[i].r, feet[j].r)) problems.push("overlap " + feet[i].who + " " + feet[j].who);
  // Squares are not blocks: no block overlaps a road.
  for (const b of g.blocks) for (const road of roads) if (overlaps(b, road)) problems.push("block " + b.index + " on a road");

  const owners = p.getOwners();
  const open = p.getOpenBlocks();
  const half = g.rows / 2;
  const backBlocks = g.blocks.filter((b) => b.row < half).length;
  const openBack = open.filter((o) => g.blocks[o.block].row < half).length;
  const openFront = open.length - openBack;
  const builtBack = owners.filter((o, i) => o !== "" && g.blocks[i].row < half).length;
  const builtFront = owners.filter((o, i) => o !== "" && g.blocks[i].row >= half).length;
  // Gaps between clusters: for each district, the nearest other district (block steps / world cm).
  const ids = districts.map((d) => d.id);
  let gapSteps = 0, gapWorld = 0, n = 0;
  for (const a of ids) {
    let best = Infinity, bestW = Infinity;
    for (const b of ids) {
      if (a === b) continue;
      for (const x of p.getBlocks(a)) for (const y of p.getBlocks(b)) {
        best = Math.min(best, g.gridDistance(x, y));
        const bx = g.blocks[x], by = g.blocks[y];
        // Edge-to-edge world distance between the two blocks.
        const dx = Math.max(0, Math.abs(bx.x - by.x) - bx.w), dz = Math.max(0, Math.abs(bx.z - by.z) - bx.d);
        bestW = Math.min(bestW, Math.hypot(dx, dz) * WORLD_SCALE[size]);
      }
    }
    if (best < Infinity) { gapSteps += best; gapWorld += bestW; n++; }
  }
  const kinds = {};
  for (const o of open) kinds[o.kind] = (kinds[o.kind] || 0) + 1;
  // Stability: same repo -> same addresses; growth moves nobody.
  const p2 = new L.StreetsPlan(size);
  p2.sync(districts);
  const a1 = [], a2 = [];
  for (const d of districts) for (const f of d.files) { a1.push(p.getAddress(d.id, f.path)); a2.push(p2.getAddress(d.id, f.path)); }
  if (a1.join() !== a2.join()) problems.push("addresses differ between two layouts");
  const grown = districts.map((d) => ({ id: d.id, lot: d.lot, files: d.files.slice() }));
  for (let i = 0; i < 30; i++) grown[0].files.push({ path: grown[0].id + "/new" + i + ".ts", tier: 2, lines: 70 + i });
  grown.push({ id: "late", lot: 99, files: filesFor("late", 6, 3) });
  p2.sync(grown);
  const a3 = [];
  for (const d of districts) for (const f of d.files) a3.push(p2.getAddress(d.id, f.path));
  if (a3.join() !== a1.join()) problems.push("growth moved an existing building");
  for (const d of grown) for (const f of d.files) if (!p2.getCell(d.id, f.path) && p2.getUnplacedCount() === 0) problems.push("grown file without cell " + f.path);

  const row = {
    repo: name, size, grid: g.id, worldCm: (g.cityW * WORLD_SCALE[size]).toFixed(0) + "x" + (g.cityD * WORLD_SCALE[size]).toFixed(0),
    files, districts: districts.length, density: p.getDensity(), blocks: g.blocks.length, built: owners.filter((o) => o !== "").length,
    open: open.length, openShare: (open.length / g.blocks.length).toFixed(2),
    openBackFront: openBack + "/" + openFront, builtBackFront: builtBack + "/" + builtFront,
    backBuiltShare: (builtBack / backBlocks).toFixed(2),
    gapSteps: n ? (gapSteps / n).toFixed(2) : "-", gapWorldCm: n ? (gapWorld / n).toFixed(1) : "-",
    kinds: Object.keys(kinds).sort().map((k) => k + ":" + kinds[k]).join(" "),
    unplaced: p.getUnplacedCount(), problems: problems.length,
  };
  if (problems.length) row.firstProblems = problems.slice(0, 3).join(" | ");
  return { row, plan: p };
}

function map(plan) {
  const g = plan.getGrid();
  const owners = plan.getOwners();
  const open = {};
  for (const o of plan.getOpenBlocks()) open[o.block] = o.kind;
  const ids = [...new Set(owners.filter((o) => o))];
  const lines = [];
  for (let r = 0; r < g.rows; r++) {
    let s = "";
    for (let c = 0; c < g.cols; c++) {
      const b = g.blockAt(c, r);
      if (b < 0) { s += " SQ"; continue; }
      if (owners[b]) s += " " + String.fromCharCode(65 + ids.indexOf(owners[b])).padStart(2);
      else s += " " + ({ lawn: " .", park: " p", playground: " y", bushes: " b", pitch: " f", grove: " t" })[open[b]];
    }
    lines.push(s);
  }
  return lines.join("\n");
}

const rows = [];
let bad = 0;
for (const name of Object.keys(REPOS)) {
  for (const size of ["compact", "enlarged"]) {
    const { row, plan } = analyse(name, size, REPOS[name]);
    rows.push(row);
    bad += row.problems;
    if (process.argv[2] === "maps") console.log("\n" + name + " / " + size + " (" + row.grid + ", density " + row.density + ")\n" + map(plan));
  }
}
console.table(rows.map((r) => { const o = Object.assign({}, r); delete o.firstProblems; return o; }));
for (const r of rows) if (r.firstProblems) console.log(r.repo, r.size, r.firstProblems);
// The acceptance checks the c20 LEAF scenario also makes.
for (const name of ["replay", "large"]) {
  const c = rows.find((r) => r.repo === name && r.size === "compact");
  const e = rows.find((r) => r.repo === name && r.size === "enlarged");
  const [eb, ef] = e.openBackFront.split("/").map(Number);
  console.log(name + ": enlarged open back/front " + eb + "/" + ef + (eb > 0 && ef > 0 ? " ok" : " FAIL") +
    "; mean cluster gap world cm compact " + c.gapWorldCm + " vs enlarged " + e.gapWorldCm +
    (parseFloat(e.gapWorldCm) > parseFloat(c.gapWorldCm) ? " ok" : " FAIL") +
    "; block steps " + c.gapSteps + " vs " + e.gapSteps);
}
// Enlarged size maths: the floor map in front of a wearer, UI anchors beside it.
{
  const p = Z.sizeProfile("enlarged");
  const fail = (m) => { bad++; console.log("SIZE FAIL " + m); };
  const near = (a, b, e) => Math.abs(a - b) <= (e || 1e-6);
  // Looking along -Z from the origin, an 8x6 map (42 cm deep, x2.8 = 117.6 cm): centre 45 + 58.8 cm ahead.
  const depth = 42 * p.worldScale;
  const c = Z.floorCentre({ x: 0, z: 0 }, { x: 0, z: -1 }, depth, -120);
  if (!(near(c.x, 0) && near(c.z, -(Z.FLOOR_NEAR_EDGE_CM + depth / 2)) && near(c.y, -120))) fail("floorCentre ahead " + JSON.stringify(c));
  if (!near(Z.floorYaw({ x: 0, z: -1 }), 0)) fail("floorYaw facing -Z should be 0");
  // Facing +X: the city's back (-Z local) must point along +X, i.e. yaw -90 deg.
  if (!near(Z.floorYaw({ x: 1, z: 0 }), -Math.PI / 2)) fail("floorYaw facing +X: " + Z.floorYaw({ x: 1, z: 0 }));
  // UI anchors: inside the footprint proportional; outside it the Compact edge gap in card-scaled world cm.
  const fp = { w: 57.2, d: 42 };
  const inside = Z.remapCompactXZ(-10, -2, fp, p);
  if (!(near(inside.x, -10 * 57.2 / 35) && near(inside.z, -2 * 42 / 25))) fail("remap inside " + JSON.stringify(inside));
  const stand = Z.remapCompactXZ(-(17.5 + 12), 3, fp, p); // the board stand, 12 cm left of the desk city
  const gapWorld = (-stand.x - fp.w / 2) * p.worldScale;
  if (!near(gapWorld, 12 * p.cardScale, 1e-6)) fail("stand gap " + gapWorld);
  const compact = Z.remapCompactXZ(-(17.5 + 12), 3, { w: 35, d: 25 }, Z.sizeProfile("compact"));
  if (!(near(compact.x, -29.5) && near(compact.z, 3))) fail("compact remap must be identity " + JSON.stringify(compact));
  if (!near(Z.uiHeightWorld(12, Z.sizeProfile("compact")), 12)) fail("compact card height");
  const cardY = Z.uiHeightWorld(12, p);
  console.log("enlarged: map " + (fp.w * p.worldScale).toFixed(0) + " x " + (fp.d * p.worldScale).toFixed(0) +
    " cm, near edge " + Z.FLOOR_NEAR_EDGE_CM + " cm ahead, far edge " + (Z.FLOOR_NEAR_EDGE_CM + depth).toFixed(0) +
    " cm; cards " + cardY.toFixed(0) + " cm over the floor at x" + p.cardScale + "; stand " + gapWorld.toFixed(1) + " cm left of the map");
}

console.log(bad === 0 ? "INVARIANTS OK" : "INVARIANT PROBLEMS: " + bad);
process.exit(bad === 0 ? 0 : 1);
