/* Thinking Glasses web preview: the desk, the laptop and the city, in three.js.
 *
 * A port of the Lens's own code-authored geometry (Assets/Scripts/Meshes/
 * StreetsBuilder.ts, CityBuilder.ts, ThinkingGlassesStreetsLayout.ts): the same
 * street plan in centimetres, the same building silhouettes from line counts,
 * the same palette and themes. Everything static is merged into a few meshes,
 * as in the Lens. Figures and effects are simplified.
 */
(function () {
  "use strict";
  var T = window.THREE;
  var TG = (window.TG = window.TG || {});

  // ---- Colours ------------------------------------------------------------
  var P = {
    white: [0.97, 0.98, 1.0], paleGrey: [0.84, 0.87, 0.92], skyBlue: [0.42, 0.76, 1.0], mint: [0.45, 0.93, 0.74],
    coral: [1.0, 0.56, 0.5], amber: [1.0, 0.72, 0.18], amberGlow: [1.0, 0.8, 0.3], skin: [1.0, 0.92, 0.84],
  };
  var DISTRICT_HUES = [[0.45, 0.68, 1.0], [1.0, 0.62, 0.45], [0.72, 0.58, 1.0], [1.0, 0.84, 0.36], [0.4, 0.88, 0.92],
    [1.0, 0.56, 0.78], [0.86, 0.7, 0.52], [0.62, 0.74, 0.88], [1.0, 0.7, 0.3], [0.82, 0.92, 0.5]];

  var THEMES = {
    classic: {
      label: "Classic",
      ground: { street: [0.5, 0.6, 0.76], dash: [0.92, 0.95, 1.0], kerb: [0.74, 0.8, 0.9], plaza: [1.0, 0.84, 0.5],
        plazaInlay: [1.0, 0.93, 0.74], park: [0.55, 0.9, 0.7], tree: [0.4, 0.86, 0.6], trunk: [0.86, 0.78, 0.66], padMix: null, padMixAmount: 0 },
      buildings: { bodyA: [0.97, 0.98, 1.0], bodyB: [0.86, 0.9, 0.97], window: [0.5, 0.78, 1.0], windowLit: [1.0, 0.95, 0.7],
        roofMix: null, roofMixAmount: 0, roofStyle: "classic", roofAccent: P.white },
      trees: "round", centrepiece: "monument", parent: "classic-parent", worker: "classic-worker",
    },
    christmas: {
      label: "Christmas",
      ground: { street: [0.72, 0.8, 0.93], dash: [1, 1, 1], kerb: [0.9, 0.94, 1.0], plaza: [0.93, 0.96, 1.0],
        plazaInlay: [1.0, 0.86, 0.6], park: [0.93, 0.96, 1.0], tree: [0.3, 0.78, 0.5], trunk: [0.8, 0.62, 0.45], padMix: [0.95, 0.97, 1.0], padMixAmount: 0.6 },
      buildings: { bodyA: [1.0, 0.95, 0.9], bodyB: [0.94, 0.86, 0.8], window: [1.0, 0.86, 0.45], windowLit: [1.0, 0.95, 0.7],
        roofMix: [0.95, 0.3, 0.32], roofMixAmount: 0.35, roofStyle: "snow", roofAccent: [0.97, 0.99, 1.0] },
      trees: "pine", centrepiece: "tree", parent: "santa", worker: "reindeer",
    },
    halloween: {
      label: "Halloween",
      ground: { street: [0.3, 0.25, 0.42], dash: [1.0, 0.62, 0.22], kerb: [0.46, 0.38, 0.58], plaza: [0.5, 0.36, 0.56],
        plazaInlay: [0.68, 0.52, 0.72], park: [0.32, 0.44, 0.36], tree: [0.5, 0.4, 0.6], trunk: [0.62, 0.52, 0.66], padMix: [0.4, 0.33, 0.52], padMixAmount: 0.65 },
      buildings: { bodyA: [0.74, 0.7, 0.84], bodyB: [0.62, 0.58, 0.74], window: [1.0, 0.66, 0.24], windowLit: [1.0, 0.84, 0.4],
        roofMix: [0.36, 0.22, 0.5], roofMixAmount: 0.55, roofStyle: "crooked", roofAccent: [1.0, 0.6, 0.2] },
      trees: "bare", centrepiece: "pumpkin", parent: "ghost", worker: "spectre",
    },
  };
  TG.THEME_ORDER = ["classic", "christmas", "halloween"];
  TG.THEMES = THEMES;
  TG.DEFAULT_THEME = "christmas";
  var theme = THEMES[TG.DEFAULT_THEME];

  function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
  function lin(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
  function hex(c) { return new T.Color().setRGB(c[0], c[1], c[2], T.SRGBColorSpace); }
  function hashString(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

  // ---- MeshPart: plain arrays in, one BufferGeometry out (like MeshKit) ----
  function Part() { this.p = []; this.n = []; this.c = []; }
  Part.prototype.tri = function (a, b, c, col) {
    var ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    var l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l < 1e-9) return;
    nx /= l; ny /= l; nz /= l;
    var r = lin(col[0]), g = lin(col[1]), bl = lin(col[2]);
    var pts = [a, b, c];
    for (var i = 0; i < 3; i++) {
      this.p.push(pts[i][0], pts[i][1], pts[i][2]);
      this.n.push(nx, ny, nz);
      this.c.push(r, g, bl);
    }
  };
  Part.prototype.quad = function (a, b, c, d, col) { this.tri(a, b, c, col); this.tri(a, c, d, col); };
  Part.prototype.box = function (cx, cy, cz, hx, hy, hz, col) {
    var x0 = cx - hx, x1 = cx + hx, y0 = cy - hy, y1 = cy + hy, z0 = cz - hz, z1 = cz + hz;
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], col);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col);
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], col);
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], col);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], col);
  };
  /** Solid of revolution; profile is [[r, y], ...] from bottom to top. */
  Part.prototype.lathe = function (profile, seg, col, x, y, z, sy) {
    sy = sy || 1;
    for (var j = 0; j < profile.length - 1; j++) {
      var r0 = profile[j][0], y0 = profile[j][1] * sy, r1 = profile[j + 1][0], y1 = profile[j + 1][1] * sy;
      for (var i = 0; i < seg; i++) {
        var a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
        var A = [x + r0 * Math.cos(a0), y + y0, z + r0 * Math.sin(a0)];
        var B = [x + r0 * Math.cos(a1), y + y0, z + r0 * Math.sin(a1)];
        var C = [x + r1 * Math.cos(a1), y + y1, z + r1 * Math.sin(a1)];
        var D = [x + r1 * Math.cos(a0), y + y1, z + r1 * Math.sin(a0)];
        this.tri(A, D, C, col); this.tri(A, C, B, col);
      }
    }
  };
  Part.prototype.geometry = function () {
    var g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(this.p, 3));
    g.setAttribute("normal", new T.Float32BufferAttribute(this.n, 3));
    g.setAttribute("color", new T.Float32BufferAttribute(this.c, 3));
    g.computeBoundingSphere();
    return g;
  };
  function sphereProfile(r, rings) {
    var out = [];
    for (var j = 0; j <= rings; j++) { var t = -Math.PI / 2 + (j / rings) * Math.PI; out.push([j === 0 || j === rings ? 0 : Math.cos(t) * r, Math.sin(t) * r]); }
    return out;
  }
  function coneProfile(r, h) { return [[0, 0], [r, 0], [0, h]]; }

  // ---- Street plan (ThinkingGlassesStreetsLayout.ts) ------------------------
  var CITY_W = 35, CITY_D = 25, PAD_TOP = 0.2;
  // Where the city sits on the desk (world x). Everything of the city hangs off cityRoot at this x,
  // so it, its figures, labels, railway, pedestal, effects and click targets all move together.
  // Far enough right that clear desk shows between the city and the laptop (laptop's right edge is near x = -15).
  var CITY_X = 17;
  var VERGE_W = 0.7, RING_W = 0.9, AVENUE_W = 1.8, BOULEVARD_W = 1.4, SIDE_W = 1.0, BLOCK_RIM = 0.32;
  var COLS = 6, ROWS = 4;
  var INNER_X0 = -CITY_W / 2 + VERGE_W + RING_W, INNER_Z0 = -CITY_D / 2 + VERGE_W + RING_W;
  var INNER_W = CITY_W - 2 * (VERGE_W + RING_W), INNER_D = CITY_D - 2 * (VERGE_W + RING_W);
  var COL_GAPS = [SIDE_W, SIDE_W, AVENUE_W, SIDE_W, SIDE_W], ROW_GAPS = [SIDE_W, BOULEVARD_W, SIDE_W];
  var BLOCK_W = (INNER_W - 5.8) / COLS, BLOCK_D = (INNER_D - 3.4) / ROWS;
  function colX0(c) { var x = INNER_X0; for (var i = 0; i < c; i++) x += BLOCK_W + COL_GAPS[i]; return x; }
  function rowZ0(r) { var z = INNER_Z0; for (var i = 0; i < r; i++) z += BLOCK_D + ROW_GAPS[i]; return z; }
  var SQUARE = (function () { var x0 = colX0(2), x1 = colX0(3) + BLOCK_W, z0 = rowZ0(3); return { x: (x0 + x1) / 2, z: z0 + BLOCK_D / 2, w: x1 - x0, d: BLOCK_D }; })();
  var BLOCKS = [];
  for (var r = 0; r < ROWS; r++) for (var c = 0; c < COLS; c++) {
    if (r === ROWS - 1 && (c === 2 || c === 3)) continue;
    BLOCKS.push({ index: BLOCKS.length, col: c, row: r, x: colX0(c) + BLOCK_W / 2, z: rowZ0(r) + BLOCK_D / 2, w: BLOCK_W, d: BLOCK_D });
  }
  var AVENUE_X = colX0(3) - AVENUE_W / 2;
  var BOULEVARD_Z = rowZ0(2) - BOULEVARD_W / 2;
  var PARENT_SPOT = { x: 0, z: SQUARE.z + 0.3 };
  /** z of the street in front of a block row. */
  function frontStreetZ(row) { return row === ROWS - 1 ? CITY_D / 2 - VERGE_W - RING_W / 2 : rowZ0(row) + BLOCK_D + ROW_GAPS[row] / 2; }
  var CELL_COLS = 3, CELL_ROWS = 3;

  function streetHeight(lines) { return Math.max(1.0, Math.min(6.5, 0.9 + 1.35 * Math.log(1 + lines / 35) / Math.LN2)); }
  function streetShape(path, lines, cellW, cellD) {
    var variant = (hashString(path) % 1000) / 1000;
    var h = Math.min(6.5, streetHeight(lines) * (0.94 + 0.12 * variant));
    var fill = 0.6 + 0.16 * Math.min(1, Math.max(0, lines) / 400);
    var hw = Math.min(cellW * fill, 1.2) / 2, hd = Math.min(cellD * fill, 1.2) / 2;
    var t = h < 1.8 ? 1 : h < 3.0 ? 2 : h < 4.2 ? 3 : h < 5.4 ? 4 : 5;
    var cuts = t <= 2 ? [[1, 1]] : t === 3 ? [[0.62, 1], [1, 0.72]] : t === 4 ? [[0.45, 1], [0.78, 0.8], [1, 0.58]] : [[0.5, 1], [0.85, 0.74], [1, 0.5]];
    var levels = [], y = 0;
    for (var i = 0; i < cuts.length; i++) { levels.push({ hw: hw * cuts[i][1], hd: hd * cuts[i][1], y0: y, y1: h * cuts[i][0] }); y = h * cuts[i][0]; }
    return { levels: levels, roofY: h, pitched: t === 1 && variant < 0.6, roofUnit: t === 2, spire: t === 5 && h + 1.1 < 7.75, variant: variant };
  }
  function roofColor(name) {
    var ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase(), base;
    if (ext === "ts" || ext === "tsx") base = P.skyBlue;
    else if (ext === "js" || ext === "jsx") base = P.amber;
    else if (ext === "md") base = P.mint;
    else if (ext === "json" || ext === "yaml" || ext === "yml") base = [0.76, 0.7, 1.0];
    else if (ext === "sql" || ext === "py") base = P.coral;
    else base = [1.0, 0.76, 0.88];
    var b = theme.buildings;
    return b.roofMixAmount > 0 ? mix(base, b.roofMix, b.roofMixAmount) : base;
  }
  function districtHue(lot) {
    var g = theme.ground, base = DISTRICT_HUES[lot % DISTRICT_HUES.length];
    return g.padMixAmount > 0 ? mix(base, g.padMix, g.padMixAmount * 0.6) : base;
  }

  // ---- Builders (CityBuilder.ts / StreetsBuilder.ts) ------------------------
  function addTree(part, x, z, r, y) {
    var g = theme.ground, base = y == null ? PAD_TOP : y;
    if (theme.trees === "pine") {
      part.box(x, base + 0.15, z, 0.07, 0.15, 0.07, g.trunk);
      part.lathe(coneProfile(r * 1.25, r * 1.5), 8, g.tree, x, base + 0.25, z);
      part.lathe(coneProfile(r * 0.95, r * 1.3), 8, g.tree, x, base + 0.25 + r * 0.8, z);
      part.lathe(coneProfile(r * 0.45, r * 0.55), 8, P.white, x, base + 0.25 + r * 1.6, z);
    } else if (theme.trees === "bare") {
      var t = 0.07, h = 0.75 + r * 0.6;
      part.box(x, base + h / 2, z, t, h / 2, t, g.trunk);
      part.box(x - 0.22, base + h * 0.62, z, 0.22, t * 0.8, t * 0.8, g.trunk);
      part.box(x - 0.42, base + h * 0.62 + 0.16, z, t * 0.8, 0.16, t * 0.8, g.trunk);
      part.box(x + 0.18, base + h * 0.82, z, 0.18, t * 0.8, t * 0.8, g.trunk);
      part.box(x + 0.34, base + h * 0.82 + 0.12, z, t * 0.8, 0.12, t * 0.8, g.trunk);
      part.lathe(sphereProfile(r * 0.45, 4), 7, g.tree, x, base + h + r * 0.2, z);
    } else {
      part.box(x, base + 0.3, z, 0.07, 0.3, 0.07, g.trunk);
      part.lathe(sphereProfile(r, 4), 7, g.tree, x, base + 0.6 + r * 0.8, z);
    }
  }
  function addPumpkin(part, x, y, z, r) {
    var h = r * 0.8;
    part.lathe(sphereProfile(r, 6), 12, [1.0, 0.55, 0.15], x, y + h, z, 0.8);
    part.box(x, y + h + r * 0.8 + 0.08, z, r * 0.1, 0.1, r * 0.1, [0.55, 0.85, 0.4]);
    var fz = z + r * 0.97, s = r * 0.13, glow = [1.0, 0.95, 0.55];
    part.box(x - r * 0.35, y + h + r * 0.18, fz, s, s, 0.02, glow);
    part.box(x + r * 0.35, y + h + r * 0.18, fz, s, s, 0.02, glow);
    part.box(x, y + h - r * 0.25, fz, r * 0.42, s * 0.6, 0.02, glow);
  }
  function addCentrepiece(part, mx, mz) {
    var g = theme.ground;
    if (theme.centrepiece === "tree") {
      var y = 0.12;
      part.box(mx, y + 0.2, mz, 0.5, 0.2, 0.5, [0.95, 0.3, 0.32]);
      part.box(mx, y + 0.55, mz, 0.14, 0.2, 0.14, g.trunk);
      part.lathe(coneProfile(1.15, 1.4), 12, g.tree, mx, y + 0.6, mz);
      part.lathe(coneProfile(0.9, 1.2), 12, g.tree, mx, y + 1.3, mz);
      part.lathe(coneProfile(0.6, 1.0), 12, g.tree, mx, y + 1.95, mz);
      var bb = [[0.8, 0.95, 0.4], [-0.75, 1.0, 0.45], [0.1, 1.1, 0.9], [0.55, 1.65, 0.35], [-0.4, 1.7, 0.5], [0.15, 2.3, 0.4]];
      var cols = [[1.0, 0.3, 0.3], [1.0, 0.85, 0.3], [0.5, 0.8, 1.0]];
      for (var i = 0; i < bb.length; i++) part.lathe(sphereProfile(0.12, 4), 6, cols[i % 3], mx + bb[i][0], y + bb[i][1], mz + bb[i][2]);
      part.lathe(sphereProfile(0.24, 5), 8, P.amberGlow, mx, y + 3.05, mz);
    } else if (theme.centrepiece === "pumpkin") {
      addPumpkin(part, mx, 0.12, mz, 0.85);
    } else {
      part.box(mx, 0.3, mz, 0.7, 0.18, 0.7, g.kerb);
      part.box(mx, 0.95, mz, 0.16, 0.5, 0.16, P.white);
      part.lathe(sphereProfile(0.34, 5), 8, P.amberGlow, mx, 1.75, mz);
    }
  }
  function addStreetLight(part, x, z, dir) {
    var pole = [0.82, 0.86, 0.94], H = 1.7;
    part.box(x, H / 2, z, 0.04, H / 2, 0.04, pole);
    part.box(x + dir * 0.18, H, z, 0.2, 0.03, 0.03, pole);
    part.box(x + dir * 0.34, H - 0.06, z, 0.08, 0.05, 0.07, P.amberGlow);
  }
  function addZebra(part, x, z, width, col) {
    var n = 5, step = (width - 0.2) / n;
    for (var i = 0; i < n; i++) part.box(x - width / 2 + 0.1 + (i + 0.5) * step, 0.014, z, step * 0.28, 0.014, 0.22, col);
  }
  var LAWN_TOP = 0.12;
  function addOpenBlock(part, b, kind) {
    var g = theme.ground, y = LAWN_TOP;
    part.box(b.x, 0.04, b.z, b.w / 2, 0.04, b.d / 2, g.kerb);
    part.box(b.x, y / 2, b.z, b.w / 2 - 0.14, y / 2, b.d / 2 - 0.14, g.park);
    if (kind === "park") {
      var path = mix(g.plaza, P.white, 0.4);
      part.box(b.x, y + 0.01, b.z, 0.16, 0.01, b.d / 2 - 0.14, path);
      part.box(b.x, y + 0.01, b.z + 0.6, b.w / 2 - 0.14, 0.01, 0.16, path);
      part.lathe([[0, 0], [0.62, 0], [0.62, 0.03], [0, 0.03]], 14, [0.55, 0.82, 1.0], b.x + 1.05, y, b.z + 1.35);
      part.box(b.x - 1.0, y + 0.12, b.z + 1.05, 0.35, 0.04, 0.12, [0.95, 0.8, 0.6]);
      [[-1.35, -1.4], [-0.55, -1.65], [0.6, -1.45], [1.4, -1.6], [1.1, -0.65]].forEach(function (q) { addTree(part, b.x + q[0], b.z + q[1], 0.42, y); });
    } else if (kind === "playground") {
      var pz = b.z + b.d / 2 - 1.15, sx = b.x - 1.1, wx = b.x + 0.9;
      part.box(b.x, y + 0.01, pz, b.w / 2 - 0.45, 0.01, 0.85, [1.0, 0.9, 0.68]);
      part.box(sx, y + 0.35, pz, 0.14, 0.35, 0.14, P.coral);
      part.box(sx, y + 0.74, pz, 0.2, 0.04, 0.2, P.amber);
      part.quad([sx + 0.12, y + 0.72, pz - 0.12], [sx + 0.12, y + 0.72, pz + 0.12], [sx + 0.95, y + 0.03, pz + 0.12], [sx + 0.95, y + 0.03, pz - 0.12], P.skyBlue);
      part.quad([sx + 0.95, y + 0.03, pz - 0.12], [sx + 0.95, y + 0.03, pz + 0.12], [sx + 0.12, y + 0.72, pz + 0.12], [sx + 0.12, y + 0.72, pz - 0.12], P.skyBlue);
      part.box(wx - 0.5, y + 0.4, pz, 0.03, 0.4, 0.03, P.skyBlue);
      part.box(wx + 0.5, y + 0.4, pz, 0.03, 0.4, 0.03, P.skyBlue);
      part.box(wx, y + 0.8, pz, 0.53, 0.03, 0.03, P.skyBlue);
      part.box(wx - 0.22, y + 0.25, pz, 0.1, 0.02, 0.06, P.coral);
      part.box(wx + 0.22, y + 0.25, pz, 0.1, 0.02, 0.06, P.coral);
      part.box(b.x, y + 0.1, pz + 0.45, 0.05, 0.08, 0.05, P.amber);
      part.box(b.x, y + 0.19, pz + 0.45, 0.45, 0.025, 0.06, P.mint);
      addTree(part, b.x + 1.3, b.z - b.d / 2 + 0.9, 0.42, y);
    } else if (kind === "bushes") {
      var bush = mix(g.tree, g.park, 0.2);
      for (var i = 0; i < 6; i++) part.lathe(sphereProfile(0.3, 3), 7, bush, b.x - b.w / 2 + 0.55 + i * ((b.w - 1.1) / 5), y + 0.18, b.z - b.d / 2 + 0.6, 0.7);
      addTree(part, b.x + 0.8, b.z + 0.8, 0.42, y);
    } else if (kind === "pitch") {
      var field = mix(g.park, P.white, 0.18), fw = b.w / 2 - 0.55, fd = b.d / 2 - 0.6, line = P.white, t = 0.035;
      part.box(b.x, y + 0.006, b.z, fw, 0.006, fd, field);
      part.box(b.x, y + 0.014, b.z - fd, fw, 0.004, t, line);
      part.box(b.x, y + 0.014, b.z + fd, fw, 0.004, t, line);
      part.box(b.x - fw, y + 0.014, b.z, t, 0.004, fd, line);
      part.box(b.x + fw, y + 0.014, b.z, t, 0.004, fd, line);
      part.box(b.x, y + 0.014, b.z, fw, 0.004, t, line);
      for (var s = -1; s <= 1; s += 2) {
        var gz = b.z + s * fd;
        part.box(b.x - 0.4, y + 0.16, gz, 0.025, 0.16, 0.025, line);
        part.box(b.x + 0.4, y + 0.16, gz, 0.025, 0.16, 0.025, line);
        part.box(b.x, y + 0.32, gz, 0.42, 0.025, 0.025, line);
      }
    } else if (kind === "grove") {
      var cx = b.x - b.w / 2 + 1.0, cz = b.z - b.d / 2 + 1.0;
      addTree(part, cx, cz, 0.42, y); addTree(part, cx + 0.9, cz + 0.2, 0.42, y); addTree(part, cx + 0.3, cz + 0.85, 0.42, y);
    } else {
      // Lawn: a few scattered trees, as in the Lens.
      var h = hashString("lawn" + b.index);
      for (var k = 0; k < 4; k++) {
        var fx = ((h >> (k * 4)) & 15) / 15 - 0.5, fz2 = ((h >> (k * 4 + 16)) & 15) / 15 - 0.5;
        addTree(part, b.x + fx * (b.w - 1.2), b.z + fz2 * (b.d - 1.2), 0.38, y);
      }
    }
  }

  function buildGround(part, openBlocks) {
    var g = theme.ground, W = CITY_W / 2, D = CITY_D / 2;
    part.box(0, -0.5, 0, W, 0.5, D, g.street);
    var vh = 0.07;
    part.box(0, vh, -D + VERGE_W / 2, W, vh, VERGE_W / 2, g.park);
    part.box(0, vh, D - VERGE_W / 2, W, vh, VERGE_W / 2, g.park);
    part.box(-W + VERGE_W / 2, vh, 0, VERGE_W / 2, vh, D - VERGE_W, g.park);
    part.box(W - VERGE_W / 2, vh, 0, VERGE_W / 2, vh, D - VERGE_W, g.park);
    var k = 0.06;
    part.box(0, 0.1, -D + k, W, 0.1, k, g.kerb);
    part.box(0, 0.1, D - k, W, 0.1, k, g.kerb);
    part.box(-W + k, 0.1, 0, k, 0.1, D, g.kerb);
    part.box(W - k, 0.1, 0, k, 0.1, D, g.kerb);
    var hedge = mix(g.tree, g.park, 0.3), x, z;
    for (x = -W + 0.9; x <= W - 0.9; x += 1.45) part.lathe(sphereProfile(0.24, 3), 6, hedge, x, 0.2, -D + VERGE_W / 2);
    for (z = -D + 2.2; z <= D - 1.6; z += 1.45) {
      part.lathe(sphereProfile(0.24, 3), 6, hedge, -W + VERGE_W / 2, 0.2, z);
      part.lathe(sphereProfile(0.24, 3), 6, hedge, W - VERGE_W / 2, 0.2, z);
    }
    var dashH = 0.012, ringZ0 = -D + VERGE_W + RING_W / 2, ringZ1 = D - VERGE_W - RING_W / 2;
    var ringX0 = -W + VERGE_W + RING_W / 2, ringX1 = W - VERGE_W - RING_W / 2;
    for (x = ringX0 + 0.8; x < ringX1 - 0.6; x += 1.4) {
      part.box(x, dashH, ringZ0, 0.3, dashH, 0.04, g.dash);
      if (Math.abs(x) > SQUARE.w / 2 + 0.3) part.box(x, dashH, ringZ1, 0.3, dashH, 0.04, g.dash);
    }
    for (z = ringZ0 + 0.8; z < ringZ1 - 0.6; z += 1.4) {
      part.box(ringX0, dashH, z, 0.04, dashH, 0.3, g.dash);
      part.box(ringX1, dashH, z, 0.04, dashH, 0.3, g.dash);
    }
    var squareBack = SQUARE.z - SQUARE.d / 2;
    for (z = ringZ0 + 0.9; z < squareBack - 1.2; z += 1.2) {
      if (Math.abs(z - BOULEVARD_Z) < BOULEVARD_W / 2 + 0.2) continue;
      part.box(AVENUE_X, dashH, z, 0.06, dashH, 0.34, g.dash);
    }
    addZebra(part, AVENUE_X, squareBack - 0.4, AVENUE_W, g.dash);
    addZebra(part, AVENUE_X, BOULEVARD_Z - BOULEVARD_W / 2 - 0.3, AVENUE_W, g.dash);
    addZebra(part, AVENUE_X, BOULEVARD_Z + BOULEVARD_W / 2 + 0.3, AVENUE_W, g.dash);
    for (var cc = 0; cc < 6; cc++) {
      var b = BLOCKS[cc];
      part.box(b.x, 0.06, BOULEVARD_Z, b.w / 2, 0.06, 0.2, g.park);
      addTree(part, b.x - 1.1, BOULEVARD_Z, 0.42, 0.06); addTree(part, b.x + 1.1, BOULEVARD_Z, 0.42, 0.06);
    }
    for (var rr = 0; rr < 3; rr++) {
      var lz = BLOCKS[rr * 6 + 2].z;
      for (var side = -1; side <= 1; side += 2) {
        var lx = AVENUE_X + side * (AVENUE_W / 2 + 0.14);
        addStreetLight(part, lx, lz - 1.3, -side); addStreetLight(part, lx, lz + 1.3, -side);
      }
    }
    part.box(SQUARE.x, 0.06, SQUARE.z, SQUARE.w / 2, 0.06, SQUARE.d / 2, g.plaza);
    part.box(SQUARE.x, 0.13, SQUARE.z, SQUARE.w / 2 - 0.9, 0.01, SQUARE.d / 2 - 0.8, g.plazaInlay);
    addCentrepiece(part, SQUARE.x, SQUARE.z - SQUARE.d / 2 + 1.15);
    addStreetLight(part, SQUARE.x - SQUARE.w / 2 + 0.25, SQUARE.z - SQUARE.d / 2 + 0.25, 1);
    addStreetLight(part, SQUARE.x + SQUARE.w / 2 - 0.25, SQUARE.z - SQUARE.d / 2 + 0.25, -1);
    for (var i = 0; i < openBlocks.length; i++) addOpenBlock(part, BLOCKS[openBlocks[i].block], openBlocks[i].kind);
    if (theme.centrepiece === "pumpkin") {
      var s = SQUARE;
      [[s.x - s.w / 2 + 0.6, s.z + s.d / 2 - 0.6], [s.x + s.w / 2 - 0.6, s.z + s.d / 2 - 0.6], [s.x - s.w / 2 + 0.6, s.z - s.d / 2 + 0.7],
        [s.x + s.w / 2 - 0.6, s.z - s.d / 2 + 0.7], [AVENUE_X - AVENUE_W / 2 - 0.35, BOULEVARD_Z], [AVENUE_X + AVENUE_W / 2 + 0.35, BOULEVARD_Z],
        [-CITY_W / 2 + VERGE_W / 2, CITY_D / 2 - VERGE_W / 2], [CITY_W / 2 - VERGE_W / 2, CITY_D / 2 - VERGE_W / 2]].forEach(function (q) { addPumpkin(part, q[0], 0.1, q[1], 0.32); });
    }
  }

  function addPitchedRoof(part, x, y, z, hw, hd, rise, c, gable) {
    var x0 = x - hw, x1 = x + hw, z0 = z - hd, z1 = z + hd, yr = y + rise;
    part.quad([x0, y, z1], [x1, y, z1], [x1, yr, z], [x0, yr, z], c);
    part.quad([x1, y, z0], [x0, y, z0], [x0, yr, z], [x1, yr, z], c);
    part.tri([x1, y, z1], [x1, y, z0], [x1, yr, z], gable);
    part.tri([x0, y, z0], [x0, y, z1], [x0, yr, z], gable);
  }
  function addCrookedRoof(part, x, y, z, hw, hd, rise, lean, c) {
    var x0 = x - hw, x1 = x + hw, z0 = z - hd, z1 = z + hd, apex = [x + lean, y + rise, z + lean * 0.3];
    part.tri([x0, y, z1], [x1, y, z1], apex, c); part.tri([x1, y, z1], [x1, y, z0], apex, c);
    part.tri([x1, y, z0], [x0, y, z0], apex, c); part.tri([x0, y, z0], [x0, y, z1], apex, c);
    return apex;
  }
  function addBuilding(part, x, z, shape, roof, glow, tint) {
    var look = theme.buildings;
    var body = glow ? P.amberGlow : mix(look.bodyA, look.bodyB, shape.variant);
    if (!glow && tint) body = mix(body, tint, 0.38);
    var band = glow ? P.white : shape.variant > 0.82 ? look.windowLit : look.window;
    var cap = glow ? P.amber : roof, snow = look.roofStyle === "snow", base = PAD_TOP, floorCm = 0.62;
    for (var i = 0; i < shape.levels.length; i++) {
      var l = shape.levels[i], h = l.y1 - l.y0;
      part.box(x, base + (l.y0 + l.y1) / 2, z, l.hw, h / 2, l.hd, body);
      var floors = Math.floor(h / floorCm);
      for (var f = 0; f < floors; f++) part.box(x, base + l.y0 + (f + 0.62) * (h / Math.max(1, floors)), z, l.hw + 0.012, 0.085, l.hd + 0.012, band);
      part.box(x, base + l.y1 + 0.03, z, l.hw + 0.02, 0.03, l.hd + 0.02, cap);
      if (snow) part.box(x, base + l.y1 + 0.1, z, l.hw - 0.03, 0.045, l.hd - 0.03, look.roofAccent);
    }
    var top = shape.levels[shape.levels.length - 1], topY = base + shape.roofY + 0.06;
    if (look.roofStyle === "crooked" && !glow) {
      var rise = Math.max(0.7, Math.min(1.6, top.hw * 1.7)) + (shape.spire ? 0.5 : 0);
      var apex = addCrookedRoof(part, x, topY, z, top.hw + 0.06, top.hd + 0.06, rise, (shape.variant - 0.5) * top.hw * 0.9, cap);
      part.box(apex[0], apex[1] + 0.05, apex[2], 0.06, 0.06, 0.06, look.roofAccent);
      return;
    }
    if (shape.pitched) addPitchedRoof(part, x, topY, z, top.hw + 0.05, top.hd + 0.05, Math.min(0.55, top.hw * 0.9), snow ? look.roofAccent : cap, cap);
    else if (shape.roofUnit) part.box(x + top.hw * 0.3, topY + 0.14, z - top.hd * 0.25, top.hw * 0.35, 0.14, top.hd * 0.3, cap);
    else if (shape.spire) { part.box(x, topY + 0.55, z, 0.06, 0.55, 0.06, cap); part.box(x, topY + 0.12, z, top.hw * 0.45, 0.12, top.hd * 0.45, body); }
  }

  // ---- Figures (simplified FigureBuilder) -----------------------------------
  var matCache = {};
  function mat(c, opts) {
    var key = c.join(",") + (opts ? JSON.stringify(opts) : "");
    if (!matCache[key]) matCache[key] = new T.MeshLambertMaterial(Object.assign({ color: hex(c) }, opts || {}));
    return matCache[key];
  }
  function mesh(geo, c, x, y, z, opts) { var m = new T.Mesh(geo, mat(c, opts)); m.position.set(x, y, z); m.castShadow = true; return m; }

  var FIG = 1.4;
  function makeFigure(kind) {
    var g = new T.Group(), parts = { root: g };
    var inner = new T.Group(); g.add(inner); parts.inner = inner;
    inner.scale.setScalar(FIG);
    var legL = new T.Group(), legR = new T.Group(), armL = new T.Group(), armR = new T.Group();
    parts.legL = legL; parts.legR = legR; parts.armL = armL; parts.armR = armR;
    var legGeo = new T.BoxGeometry(0.2, 0.55, 0.22), armGeo = new T.BoxGeometry(0.17, 0.6, 0.17);
    function limbs(bodyC, legC, armC, shoulderY, hipY, spread) {
      legL.position.set(-0.17, hipY, 0); legR.position.set(0.17, hipY, 0);
      legL.add(mesh(legGeo, legC, 0, -0.27, 0)); legR.add(mesh(legGeo, legC, 0, -0.27, 0));
      armL.position.set(-spread, shoulderY, 0); armR.position.set(spread, shoulderY, 0);
      armL.add(mesh(armGeo, armC, 0, -0.28, 0)); armR.add(mesh(armGeo, armC, 0, -0.28, 0));
      armL.rotation.z = -0.18; armR.rotation.z = 0.18;
      inner.add(legL, legR, armL, armR);
    }
    var head;
    if (kind === "classic-worker" || kind === "reindeer" || kind === "spectre") {
      var bodyC = kind === "reindeer" ? [0.78, 0.55, 0.36] : kind === "spectre" ? [0.5, 0.92, 0.82] : [0.95, 0.97, 1.0];
      var legC = kind === "reindeer" ? [0.62, 0.42, 0.28] : kind === "spectre" ? [0.42, 0.8, 0.74] : [0.55, 0.68, 0.92];
      var headC = kind === "reindeer" ? [0.82, 0.6, 0.4] : kind === "spectre" ? [0.6, 0.96, 0.88] : P.skin;
      inner.add(mesh(new T.CapsuleGeometry(0.36, 0.5, 4, 10), bodyC, 0, 0.95, 0));
      head = mesh(new T.SphereGeometry(0.36, 14, 10), headC, 0, 1.68, 0); inner.add(head);
      limbs(bodyC, legC, kind === "classic-worker" ? P.skin : bodyC, 1.32, 0.6, 0.45);
      if (kind === "classic-worker") {
        inner.add(mesh(new T.SphereGeometry(0.4, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), P.amber, 0, 1.78, 0));
        inner.add(mesh(new T.CylinderGeometry(0.5, 0.5, 0.06, 16), P.amber, 0, 1.79, 0.04));
        inner.add(mesh(new T.BoxGeometry(0.5, 0.08, 0.05), [1.0, 0.9, 0.5], 0, 1.1, 0.36));
      } else if (kind === "reindeer") {
        inner.add(mesh(new T.SphereGeometry(0.09, 8, 6), [1.0, 0.25, 0.25], 0, 1.62, 0.36));
        [-1, 1].forEach(function (s) {
          inner.add(mesh(new T.BoxGeometry(0.06, 0.45, 0.06), [0.95, 0.85, 0.62], s * 0.2, 2.15, 0));
          inner.add(mesh(new T.BoxGeometry(0.2, 0.06, 0.06), [0.95, 0.85, 0.62], s * 0.3, 2.25, 0));
        });
      } else {
        inner.add(mesh(new T.ConeGeometry(0.4, 0.8, 12), [0.5, 0.92, 0.82], 0, 2.1, 0));
      }
      [-1, 1].forEach(function (s) { inner.add(mesh(new T.SphereGeometry(0.05, 6, 4), [0.15, 0.18, 0.3], s * 0.13, 1.72, 0.33)); });
      g.userData.height = 2.3 * FIG;
    } else {
      var robe = kind === "santa" ? [0.92, 0.25, 0.28] : [0.97, 0.98, 1.0];
      if (kind === "ghost") {
        inner.add(mesh(new T.CylinderGeometry(0.62, 0.78, 1.5, 14), robe, 0, 0.75, 0));
        head = mesh(new T.SphereGeometry(0.62, 16, 12), robe, 0, 1.55, 0); inner.add(head);
        [-1, 1].forEach(function (s) { inner.add(mesh(new T.SphereGeometry(0.1, 8, 6), [0.25, 0.18, 0.35], s * 0.2, 1.65, 0.56)); });
        limbs(robe, robe, robe, 1.2, 0.3, 0.7);
        legL.visible = legR.visible = false;
      } else {
        inner.add(mesh(new T.CylinderGeometry(0.4, 0.62, 1.4, 14), robe, 0, 0.75, 0));
        head = mesh(new T.SphereGeometry(0.46, 16, 12), P.skin, 0, 1.85, 0); inner.add(head);
        [-1, 1].forEach(function (s) { inner.add(mesh(new T.SphereGeometry(0.06, 6, 4), [0.2, 0.3, 0.55], s * 0.16, 1.9, 0.42)); });
        limbs(robe, robe, kind === "santa" ? robe : P.skin, 1.38, 0.3, 0.5);
        legL.visible = legR.visible = false;
        if (kind === "santa") {
          inner.add(mesh(new T.SphereGeometry(0.36, 12, 8), P.white, 0, 1.62, 0.2));
          inner.add(mesh(new T.ConeGeometry(0.44, 0.7, 14), [0.92, 0.25, 0.28], 0, 2.5, 0));
          inner.add(mesh(new T.CylinderGeometry(0.47, 0.47, 0.14, 16), P.white, 0, 2.18, 0));
          inner.add(mesh(new T.SphereGeometry(0.12, 8, 6), P.white, 0, 2.88, 0));
          inner.add(mesh(new T.BoxGeometry(1.0, 0.12, 0.9), [0.3, 0.22, 0.2], 0, 0.95, 0));
        } else {
          var halo = mesh(new T.TorusGeometry(0.42, 0.06, 6, 24), P.skyBlue, 0, 2.55, 0);
          halo.rotation.x = Math.PI / 2; inner.add(halo);
          var sash = mesh(new T.BoxGeometry(0.16, 1.2, 0.08), P.skyBlue, 0, 0.95, 0.5);
          sash.rotation.z = 0.6; inner.add(sash);
        }
      }
      g.userData.height = 2.9 * FIG;
    }
    parts.head = head;
    g.scale.setScalar(1);
    return parts;
  }

  // ---- The scene ------------------------------------------------------------
  function City(canvas, labelsEl, opts) {
    this.canvas = canvas;
    this.labelsEl = labelsEl;
    this.reduced = !!opts.reducedMotion;
    this.onPick = opts.onPick || function () {};
    this.onBubble = opts.onBubble || function () {};
    this.themeId = TG.DEFAULT_THEME;
    this.districts = {};
    this.agents = {};
    this.effects = [];
    this.labels = [];
    this.pickables = [];
    this.views = { web: false, model: false, git: false, arch: false };
    this.selectedDistrict = null;
    this.pins = [];
    this.webState = { shot: 1, button: false, bg: "#f4efe6", note: "" };
    this.tmpV = new T.Vector3();
    this.camTween = null;
    this.init();
  }
  TG.City = City;

  City.prototype.init = function () {
    var renderer = (this.renderer = new T.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: "high-performance" }));
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFSoftShadowMap;
    var scene = (this.scene = new T.Scene());
    scene.background = new T.Color(0x1d2752);
    scene.fog = new T.Fog(0x1d2752, 160, 320);
    var cam = (this.camera = new T.PerspectiveCamera(38, 1, 1, 600));
    this.home = { pos: new T.Vector3(CITY_X - 20, 35, 51), target: new T.Vector3(CITY_X - 7, 1, 1) };
    cam.position.copy(this.home.pos);
    var controls = (this.controls = new T.OrbitControls(cam, this.canvas));
    controls.target.copy(this.home.target);
    controls.enableDamping = !this.reduced;
    controls.dampingFactor = 0.08;
    controls.minDistance = 16;
    controls.maxDistance = 150;
    controls.maxPolarAngle = 1.42;
    controls.screenSpacePanning = true;
    controls.update();

    scene.add(new T.HemisphereLight(0xffffff, 0x8a96b8, 1.55));
    var sun = (this.sun = new T.DirectionalLight(0xfff4e6, 1.35));
    sun.position.set(30, 70, 40);
    sun.target.position.set(0, 0, 0);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    var sc = sun.shadow.camera; sc.left = -70; sc.right = 70; sc.top = 50; sc.bottom = -50; sc.near = 10; sc.far = 200;
    sun.shadow.bias = -0.0006;
    scene.add(sun, sun.target);

    this.buildRoom();
    this.cityRoot = new T.Group();
    this.cityRoot.position.set(CITY_X, 0, 0);
    scene.add(this.cityRoot);
    this.cityMat = new T.MeshLambertMaterial({ vertexColors: true });
    this.buildBubbleStem();
    this.buildWebBoard();
    this.buildPedestal();
    this.buildRailway();
    this.archGroup = new T.Group(); this.cityRoot.add(this.archGroup); this.archGroup.visible = false;
    this.pinGroup = new T.Group(); this.cityRoot.add(this.pinGroup);
    this.decor = new T.Group(); this.cityRoot.add(this.decor);
    this.raycaster = new T.Raycaster();
  };

  City.prototype.buildRoom = function () {
    // Desk with a painted wood grain.
    var cv = document.createElement("canvas"); cv.width = 512; cv.height = 256;
    var x = cv.getContext("2d");
    x.fillStyle = "#e8bf88"; x.fillRect(0, 0, 512, 256);
    for (var i = 0; i < 90; i++) {
      x.strokeStyle = "rgba(" + (170 + (i * 37) % 40) + "," + (120 + (i * 13) % 30) + ",70," + (0.05 + ((i * 7) % 10) / 90) + ")";
      x.lineWidth = 1 + (i % 4);
      x.beginPath();
      var y0 = (i * 53) % 256;
      x.moveTo(0, y0);
      for (var s = 0; s <= 8; s++) x.lineTo(s * 64, y0 + Math.sin(i + s * 0.7) * 5);
      x.stroke();
    }
    var tex = new T.CanvasTexture(cv); tex.colorSpace = T.SRGBColorSpace; tex.anisotropy = 4;
    var desk = new T.Mesh(new T.BoxGeometry(150, 3, 84), [
      new T.MeshLambertMaterial({ color: 0xc99c62 }), new T.MeshLambertMaterial({ color: 0xc99c62 }),
      new T.MeshLambertMaterial({ map: tex }), new T.MeshLambertMaterial({ color: 0xb98a52 }),
      new T.MeshLambertMaterial({ color: 0xd6a86c }), new T.MeshLambertMaterial({ color: 0xc99c62 })]);
    desk.position.set(0, -1.5, 0);
    desk.receiveShadow = true;
    desk.userData.surface = "desk";
    this.scene.add(desk);
    this.desk = desk;
    var floor = new T.Mesh(new T.PlaneGeometry(600, 600), new T.MeshLambertMaterial({ color: 0x26305c }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -75;
    this.scene.add(floor);

    // Laptop: base, keyboard, hinged lid with an editor on screen.
    var lap = (this.laptop = new T.Group());
    lap.position.set(-31, 0, 2);
    lap.rotation.y = 0.18;
    var shell = new T.MeshLambertMaterial({ color: 0xdfe4ee });
    var base = new T.Mesh(new T.BoxGeometry(31, 1.2, 21), shell); base.position.y = 0.6; base.castShadow = true; base.receiveShadow = true;
    lap.add(base);
    var keys = new T.Mesh(new T.BoxGeometry(26, 0.15, 9), new T.MeshLambertMaterial({ color: 0x5b6378 })); keys.position.set(0, 1.25, -2.5); lap.add(keys);
    var pad = new T.Mesh(new T.BoxGeometry(10, 0.1, 5.5), new T.MeshLambertMaterial({ color: 0xc9cfdb })); pad.position.set(0, 1.22, 5.6); lap.add(pad);
    var lid = new T.Group(); lid.position.set(0, 1.2, -10.4); lid.rotation.x = -0.22; lap.add(lid);
    var back = new T.Mesh(new T.BoxGeometry(31, 20, 0.8), shell); back.position.set(0, 10, -0.4); back.castShadow = true; lid.add(back);
    var bez = new T.Mesh(new T.BoxGeometry(30, 19, 0.2), new T.MeshLambertMaterial({ color: 0x3a4260 })); bez.position.set(0, 10, 0.05); lid.add(bez);
    var sc = document.createElement("canvas"); sc.width = 512; sc.height = 320;
    var c = sc.getContext("2d");
    c.fillStyle = "#1f2747"; c.fillRect(0, 0, 512, 320);
    c.fillStyle = "#2a3459"; c.fillRect(0, 0, 120, 320);
    var hues = ["#6cc3ff", "#74e8be", "#ffb52e", "#ff907f", "#b894ff", "#dfe7fb"];
    for (var ln = 0; ln < 24; ln++) {
      var ind = [0, 1, 1, 2, 2, 1, 0, 0, 1, 2, 3, 3, 2, 1, 0, 1, 2, 2, 1, 0, 0, 1, 1, 0][ln];
      var xx = 140 + ind * 18, w = 40 + ((ln * 71) % 200);
      c.fillStyle = hues[ln % hues.length]; c.globalAlpha = 0.85; c.fillRect(xx, 14 + ln * 12.5, w * 0.35, 6);
      c.fillStyle = "#dfe7fb"; c.globalAlpha = 0.55; c.fillRect(xx + w * 0.35 + 6, 14 + ln * 12.5, w * 0.6, 6);
    }
    c.globalAlpha = 0.6; c.fillStyle = "#dfe7fb";
    for (var f = 0; f < 12; f++) c.fillRect(14, 16 + f * 20, 60 + (f * 17) % 40, 6);
    var stex = new T.CanvasTexture(sc); stex.colorSpace = T.SRGBColorSpace;
    var screen = new T.Mesh(new T.PlaneGeometry(28, 17.5), new T.MeshBasicMaterial({ map: stex }));
    screen.position.set(0, 10, 0.17); lid.add(screen);
    lap.traverse(function (o) { o.userData.surface = "laptop"; });
    this.scene.add(lap);

    // A mug, for scale.
    var mug = new T.Mesh(new T.CylinderGeometry(4, 3.6, 9, 24), new T.MeshLambertMaterial({ color: 0x6cc3ff }));
    mug.position.set(-52, 4.5, 22); mug.castShadow = true; this.scene.add(mug);
  };

  City.prototype.resize = function () {
    var w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.width = w; this.height = h;
    // Narrow (phone) frames: start further back and look at the city itself.
    var narrow = w / h < 0.9;
    this.home = narrow
      ? { pos: new T.Vector3(CITY_X, 80, 64), target: new T.Vector3(CITY_X, 0, 2) }
      : { pos: new T.Vector3(CITY_X - 20, 35, 51), target: new T.Vector3(CITY_X - 7, 1, 1) };
    if (!this.placedOnce) { this.placedOnce = true; this.camera.position.copy(this.home.pos); this.controls.target.copy(this.home.target); this.controls.update(); }
  };

  // ---- City contents -----------------------------------------------------------
  City.prototype.reset = function (districts) {
    var self = this;
    Object.keys(this.agents).forEach(function (id) { self.removeAgent(id); });
    this.effects.forEach(function (e) { e.dispose(); });
    this.effects = [];
    this.clearPins();
    Object.keys(this.districts).forEach(function (id) {
      var od = self.districts[id];
      if (od.mesh) { self.cityRoot.remove(od.mesh); od.mesh.geometry.dispose(); var pi = self.pickables.indexOf(od.mesh); if (pi >= 0) self.pickables.splice(pi, 1); }
      self.removeLabel(od.label);
    });
    this.selectedDistrict = null;
    this.districts = {};
    var used = {};
    districts.forEach(function (d) {
      var src = null;
      TG.REPO.districts.forEach(function (rd) { if (rd.id === d.id) src = rd; });
      var dist = { id: d.id, name: d.name, path: d.path, lot: d.lot, blocks: src.blocks.slice(), files: [], active: {}, grow: {} };
      d.files.forEach(function (f) { dist.files.push({ path: f.path, name: f.name, lines: f.lines, shown: f.lines }); });
      dist.blocks.forEach(function (b) { used[b] = true; });
      self.districts[d.id] = dist;
    });
    this.openBlocks = [];
    BLOCKS.forEach(function (b) { if (!used[b.index]) self.openBlocks.push({ block: b.index, kind: TG.REPO.openLand[b.index] || "lawn" }); });
    this.webState = { shot: 1, button: false, bg: "#f4efe6", note: "" };
    this.drawWebBoard();
    this.commits = TG.COMMITS.slice(0, 5);
    this.rebuildAll();
    this.hideBubble();
  };

  City.prototype.rebuildAll = function () {
    if (this.groundMesh) { this.cityRoot.remove(this.groundMesh); this.groundMesh.geometry.dispose(); }
    var gp = new Part();
    buildGround(gp, this.openBlocks || []);
    this.groundMesh = new T.Mesh(gp.geometry(), this.cityMat);
    this.groundMesh.receiveShadow = true; this.groundMesh.castShadow = true;
    this.groundMesh.userData.surface = "city";
    this.cityRoot.add(this.groundMesh);
    var self = this;
    Object.keys(this.districts).forEach(function (id) { self.rebuildDistrict(id); });
    this.rebuildDistrictLabels();
    this.buildDecor();
    this.rebuildRailway();
    if (this.views.arch) this.buildArch();
  };

  City.prototype.cellOf = function (d, i) {
    var per = CELL_COLS * CELL_ROWS, b = BLOCKS[d.blocks[Math.min(d.blocks.length - 1, Math.floor(i / per))]];
    var k = i % per, cw = (b.w - 2 * BLOCK_RIM) / CELL_COLS, cd = (b.d - 2 * BLOCK_RIM) / CELL_ROWS;
    var cc = k % CELL_COLS, rr = Math.floor(k / CELL_COLS);
    return { x: b.x - b.w / 2 + BLOCK_RIM + (cc + 0.5) * cw, z: b.z - b.d / 2 + BLOCK_RIM + (rr + 0.5) * cd, w: cw, d: cd, block: b };
  };

  City.prototype.rebuildDistrict = function (id) {
    var d = this.districts[id];
    if (d.mesh) { this.cityRoot.remove(d.mesh); d.mesh.geometry.dispose(); this.pickables.splice(this.pickables.indexOf(d.mesh), 1); }
    var part = new Part(), hue = districtHue(d.lot), g = theme.ground, yard = mix(hue, P.white, 0.5), tallest = 0, self = this;
    d.blocks.forEach(function (bi) {
      var b = BLOCKS[bi];
      part.box(b.x, 0.05, b.z, b.w / 2, 0.05, b.d / 2, g.kerb);
      part.box(b.x, PAD_TOP / 2, b.z, b.w / 2 - 0.08, PAD_TOP / 2, b.d / 2 - 0.08, hue);
      part.box(b.x, PAD_TOP + 0.006, b.z, b.w / 2 - 0.3, 0.006, b.d / 2 - 0.3, yard);
      if (self.selectedDistrict === id || (self.views.arch && TG.LINKS.some(function (l) { return l.from === id || l.to === id; }))) {
        var t = 0.14, y = PAD_TOP + 0.05, hy = 0.05, frame = self.selectedDistrict === id ? P.amberGlow : [1.0, 0.72, 0.3];
        part.box(b.x, y, b.z + b.d / 2 - t / 2, b.w / 2, hy, t / 2, frame);
        part.box(b.x, y, b.z - b.d / 2 + t / 2, b.w / 2, hy, t / 2, frame);
        part.box(b.x + b.w / 2 - t / 2, y, b.z, t / 2, hy, b.d / 2, frame);
        part.box(b.x - b.w / 2 + t / 2, y, b.z, t / 2, hy, b.d / 2, frame);
      }
    });
    var activeSet = {};
    Object.keys(d.active).forEach(function (a) { activeSet[d.active[a]] = true; });
    d.files.forEach(function (f, i) {
      var cell = self.cellOf(d, i);
      var shape = streetShape(f.path, f.shown, cell.w, cell.d);
      var glow = !!activeSet[f.path];
      if (glow) part.box(cell.x, PAD_TOP + 0.02, cell.z, cell.w / 2 - 0.03, 0.02, cell.d / 2 - 0.03, P.amber);
      addBuilding(part, cell.x, cell.z, shape, roofColor(f.name), glow, hue);
      f.roofY = PAD_TOP + shape.roofY + 0.1; f.x = cell.x; f.z = cell.z; f.row = cell.block.row;
      if (shape.roofY > tallest) tallest = shape.roofY;
    });
    d.tallest = tallest;
    var m = new T.Mesh(part.geometry(), this.cityMat);
    m.castShadow = true; m.receiveShadow = true;
    m.userData.pick = { type: "district", id: id };
    m.userData.surface = "city";
    this.cityRoot.add(m);
    this.pickables.push(m);
    d.mesh = m;
    var cx = 0, cz = 0;
    d.blocks.forEach(function (bi) { cx += BLOCKS[bi].x; cz += BLOCKS[bi].z; });
    d.cx = cx / d.blocks.length; d.cz = cz / d.blocks.length;
  };

  City.prototype.rebuildDistrictLabels = function () {
    var self = this;
    Object.keys(this.districts).forEach(function (id) {
      var d = self.districts[id];
      if (!d.label) d.label = self.addLabel("lbl", d.name);
      d.label.anchor = new T.Vector3(d.cx, 7.6, d.cz - BLOCK_D / 2 + 0.4);
    });
  };

  City.prototype.addFile = function (districtId, file) {
    var d = this.districts[districtId];
    if (!d) return;
    d.files.push({ path: file.path, name: file.name, lines: file.lines, shown: 0.5 });
    d.grow[file.path] = true;
    this.rebuildDistrict(districtId);
  };

  City.prototype.findFile = function (districtId, path) {
    var d = this.districts[districtId];
    if (!d) return null;
    for (var i = 0; i < d.files.length; i++) if (d.files[i].path === path) return d.files[i];
    return null;
  };

  /** An agent's activity: where it goes, which building glows, and growth. */
  City.prototype.activity = function (agentId, districtId, path, lines) {
    var self = this;
    Object.keys(this.districts).forEach(function (id) {
      var d = self.districts[id];
      if (d.active[agentId] && (id !== districtId || d.active[agentId] !== path)) { delete d.active[agentId]; self.rebuildDistrict(id); }
    });
    var a = this.agents[agentId];
    if (districtId === "square" || !this.districts[districtId]) {
      if (a && a.role === "worker") this.walkToSquare(a);
      return;
    }
    var d = this.districts[districtId];
    var f = path ? this.findFile(districtId, path) : d.files[0];
    if (path && f) {
      d.active[agentId] = path;
      if (lines && lines !== f.lines) { f.lines = lines; d.grow[f.path] = true; }
      this.rebuildDistrict(districtId);
    }
    if (a && f) this.walkToBuilding(a, d, f);
  };

  City.prototype.updateGrowth = function (dt) {
    var self = this;
    Object.keys(this.districts).forEach(function (id) {
      var d = self.districts[id], changed = false;
      d.files.forEach(function (f) {
        if (!d.grow[f.path]) return;
        var k = self.reduced ? 1 : Math.min(1, dt * 2.2);
        f.shown += (f.lines - f.shown) * k + Math.sign(f.lines - f.shown) * Math.min(Math.abs(f.lines - f.shown), dt * 8);
        if (Math.abs(f.lines - f.shown) < 0.5) { f.shown = f.lines; delete d.grow[f.path]; }
        changed = true;
      });
      if (changed) {
        self.rebuildDistrict(id);
        // Keep a worker standing on a growing roof on top of it.
        Object.keys(d.active).forEach(function (aid) {
          var a = self.agents[aid], f = self.findFile(id, d.active[aid]);
          if (a && f && a.onRoof === f.path && !a.path.length) a.pos.y = f.roofY;
        });
      }
    });
  };

  // ---- Agents ------------------------------------------------------------------
  City.prototype.spawnAgent = function (id, role, label) {
    if (this.agents[id]) return;
    var parts = makeFigure(role === "parent" ? theme.parent : theme.worker);
    var a = { id: id, role: role, label: label, parts: parts, pos: new T.Vector3(), path: [], seg: null, walkT: 0, asking: false, onRoof: "", leaving: false, scale: 1 };
    if (role === "parent") a.pos.set(PARENT_SPOT.x, 0.14, PARENT_SPOT.z);
    else {
      var n = Object.keys(this.agents).length;
      a.pos.set(SQUARE.x + [-3.6, 3.6, -4.4, 4.4][n % 4], 0.14, SQUARE.z + [1.2, 1.2, -0.9, -0.9][n % 4]);
      a.scale = this.reduced ? 1 : 0.01;
    }
    parts.root.position.copy(a.pos);
    parts.root.traverse(function (o) { o.userData.pick = { type: "agent", id: id }; });
    this.cityRoot.add(parts.root);
    this.pickables.push(parts.root);
    a.chip = this.addLabel("lbl chip", "");
    a.chip.hiddenText = true;
    this.agents[id] = a;
  };

  City.prototype.setChip = function (id, text) {
    var a = this.agents[id];
    if (!a) return;
    a.chip.el.textContent = text;
    a.chip.hiddenText = !text;
  };

  City.prototype.removeAgent = function (id) {
    var a = this.agents[id];
    if (!a) return;
    this.cityRoot.remove(a.parts.root);
    var i = this.pickables.indexOf(a.parts.root);
    if (i >= 0) this.pickables.splice(i, 1);
    this.removeLabel(a.chip);
    delete this.agents[id];
    var self = this;
    Object.keys(this.districts).forEach(function (did) { if (self.districts[did].active[id]) { delete self.districts[did].active[id]; self.rebuildDistrict(did); } });
  };

  City.prototype.streetZOf = function (a) {
    // The street the agent is on, or will step down to.
    if (a.onRoof) { var f = this.fileByPath(a.onRoof); if (f) return frontStreetZ(f.row); }
    return a.pos.z;
  };
  City.prototype.fileByPath = function (path) {
    var out = null, self = this;
    Object.keys(this.districts).forEach(function (id) { self.districts[id].files.forEach(function (f) { if (f.path === path) out = f; }); });
    return out;
  };

  City.prototype.walkToBuilding = function (a, d, f) {
    if (a.onRoof === f.path && !a.path.length) return;
    var pts = [], y = 0.14;
    var start = a.path.length ? a.path[a.path.length - 1] : a.pos.clone();
    var zs = this.streetZOf(a);
    if (a.onRoof) { var of = this.fileByPath(a.onRoof); if (of) pts.push({ p: new T.Vector3(of.x, y, zs), hop: true }); }
    else if (start.y > 0.5) pts.push({ p: new T.Vector3(start.x, y, zs), hop: true });
    var zt = frontStreetZ(f.row);
    if (Math.abs(zs - zt) > 0.05) { pts.push({ p: new T.Vector3(AVENUE_X, y, zs) }); pts.push({ p: new T.Vector3(AVENUE_X, y, zt) }); }
    pts.push({ p: new T.Vector3(f.x, y, zt) });
    pts.push({ p: new T.Vector3(f.x, f.roofY, f.z), hop: true, roof: f.path });
    a.onRoof = "";
    this.setPath(a, pts);
  };

  City.prototype.walkToSquare = function (a, then) {
    var pts = [], y = 0.14, zs = this.streetZOf(a);
    if (a.onRoof) { var of = this.fileByPath(a.onRoof); if (of) pts.push({ p: new T.Vector3(of.x, y, zs), hop: true }); }
    pts.push({ p: new T.Vector3(AVENUE_X, y, zs) });
    pts.push({ p: new T.Vector3(AVENUE_X, y, SQUARE.z + 0.5) });
    pts.push({ p: new T.Vector3(SQUARE.x + (a.id.length % 2 ? 3.2 : -3.2), y, SQUARE.z + 1.0), then: then });
    a.onRoof = "";
    this.setPath(a, pts);
  };

  City.prototype.setPath = function (a, pts) {
    if (this.reduced) {
      var last = pts[pts.length - 1];
      a.pos.copy(last.p);
      if (last.roof) a.onRoof = last.roof;
      a.path = [];
      if (last.then) last.then();
      return;
    }
    a.path = pts; a.seg = null;
  };

  City.prototype.updateAgents = function (dt, time) {
    var self = this;
    Object.keys(this.agents).forEach(function (id) {
      var a = self.agents[id], p = a.parts;
      if (a.scale < 1 && !a.leaving) a.scale = Math.min(1, a.scale + dt * 2.5);
      var moving = false;
      if (a.path.length) {
        if (!a.seg) a.seg = { from: a.pos.clone(), to: a.path[0], t: 0, len: Math.max(0.01, a.pos.distanceTo(a.path[0].p)) };
        var spd = a.seg.to.hop ? 7 : 6.5;
        a.seg.t += (dt * spd) / a.seg.len;
        var t = Math.min(1, a.seg.t);
        a.pos.lerpVectors(a.seg.from, a.seg.to.p, t);
        if (a.seg.to.hop) a.pos.y += Math.sin(Math.PI * t) * 1.4;
        var dx = a.seg.to.p.x - a.seg.from.x, dz = a.seg.to.p.z - a.seg.from.z;
        if (Math.abs(dx) + Math.abs(dz) > 0.01) p.root.rotation.y = Math.atan2(dx, dz);
        moving = true;
        if (t >= 1) {
          var done = a.path.shift();
          a.seg = null;
          if (done.roof) a.onRoof = done.roof;
          if (done.then) done.then();
          if (!a.path.length) p.root.rotation.y = 0;
        }
      }
      p.root.position.copy(a.pos);
      p.root.scale.setScalar(a.scale);
      var sw = moving ? Math.sin(time * 12) * 0.6 : 0;
      p.legL.rotation.x = sw; p.legR.rotation.x = -sw;
      if (a.asking) {
        p.armR.rotation.z = Math.PI * 0.92 + (self.reduced ? 0 : Math.sin(time * 6) * 0.12);
        p.armL.rotation.x = 0;
      } else {
        p.armR.rotation.z = 0.18; p.armL.rotation.z = -0.18;
        p.armL.rotation.x = moving ? -sw : 0; p.armR.rotation.x = moving ? sw : 0;
        if (!moving && a.role === "worker" && a.onRoof && !self.reduced) p.armR.rotation.x = -0.6 + Math.sin(time * 8 + id.length) * 0.35;
      }
      p.inner.position.y = moving && !self.reduced ? Math.abs(Math.sin(time * 12)) * 0.12 : 0;
      if (a.chip) a.chip.anchor = a.pos.clone().setY(a.pos.y + (p.root.userData.height || 2.4) + 0.9);
    });
  };

  City.prototype.setAsking = function (id, on) {
    var a = this.agents[id];
    if (!a) return;
    a.asking = on;
    if (on) this.showBubble(id); else this.hideBubble();
  };

  // ---- The "?" bubble ------------------------------------------------------------
  City.prototype.buildBubbleStem = function () {
    var g = new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3(0, 1, 0)]);
    this.stem = new T.Line(g, new T.LineBasicMaterial({ color: 0xffffff }));
    this.stem.visible = false;
    this.cityRoot.add(this.stem);
    var b = (this.bubbleEl = document.createElement("button"));
    b.type = "button"; b.className = "bubble pulse"; b.textContent = "?";
    b.setAttribute("aria-label", "A worker has a question. Open it");
    b.hidden = true;
    var self = this;
    b.addEventListener("click", function () { self.onBubble(self.bubbleAgent); });
    this.labelsEl.appendChild(b);
  };
  City.prototype.showBubble = function (id) { this.bubbleAgent = id; this.bubbleEl.hidden = false; this.stem.visible = true; };
  City.prototype.hideBubble = function () { this.bubbleAgent = null; this.bubbleEl.hidden = true; this.stem.visible = false; };
  City.prototype.setBubbleSuppressed = function (on) { this.bubbleEl.hidden = on || !this.bubbleAgent; this.stem.visible = !on && !!this.bubbleAgent; };

  // ---- Labels over the canvas -------------------------------------------------------
  City.prototype.addLabel = function (cls, text) {
    var el = document.createElement("div");
    el.className = cls; el.textContent = text;
    el.setAttribute("aria-hidden", "true");
    this.labelsEl.appendChild(el);
    var l = { el: el, anchor: new T.Vector3(), world: false, visible: true };
    this.labels.push(l);
    return l;
  };
  City.prototype.removeLabel = function (l) {
    if (!l) return;
    if (l.el.parentNode) l.el.parentNode.removeChild(l.el);
    var i = this.labels.indexOf(l);
    if (i >= 0) this.labels.splice(i, 1);
  };
  City.prototype.project = function (local, world) {
    var v = this.tmpV.copy(local);
    if (!world) this.cityRoot.localToWorld(v);
    v.project(this.camera);
    return { x: (v.x * 0.5 + 0.5) * this.width, y: (-v.y * 0.5 + 0.5) * this.height, behind: v.z > 1 };
  };
  City.prototype.updateLabels = function () {
    for (var i = 0; i < this.labels.length; i++) {
      var l = this.labels[i];
      if (!l.visible || l.hiddenText) { l.el.style.display = "none"; continue; }
      var s = this.project(l.anchor, l.world);
      if (s.behind) { l.el.style.display = "none"; continue; }
      l.el.style.display = "";
      l.el.style.transform = "translate(" + Math.round(s.x - l.el.offsetWidth / 2) + "px," + Math.round(s.y - l.el.offsetHeight) + "px)";
    }
    if (this.bubbleAgent && this.agents[this.bubbleAgent] && !this.bubbleEl.hidden) {
      var a = this.agents[this.bubbleAgent];
      var top = new T.Vector3(a.pos.x, 13.5, a.pos.z);
      var s2 = this.project(top);
      this.bubbleEl.style.transform = "translate(" + Math.round(s2.x - this.bubbleEl.offsetWidth / 2) + "px," + Math.round(s2.y - this.bubbleEl.offsetHeight - 8) + "px)";
      var pos = this.stem.geometry.attributes.position;
      pos.setXYZ(0, a.pos.x, a.pos.y + 2.6 * FIG, a.pos.z); pos.setXYZ(1, a.pos.x, 13.3, a.pos.z);
      pos.needsUpdate = true;
      this.stem.geometry.computeBoundingSphere();
    }
  };

  // ---- Effects ---------------------------------------------------------------------
  City.prototype.addEffect = function (fx) { this.effects.push(fx); };
  City.prototype.updateEffects = function (dt) {
    for (var i = this.effects.length - 1; i >= 0; i--) {
      var e = this.effects[i];
      e.t += dt;
      if (e.update(e.t) === false || e.t > e.dur) { e.dispose(); this.effects.splice(i, 1); }
    }
  };
  function basic(c, op) { return new T.MeshBasicMaterial({ color: hex(c), transparent: op != null, opacity: op == null ? 1 : op }); }
  City.prototype.makeCloud = function (x, y, z, s, label) {
    var g = new T.Group();
    [[0, 0, 0, 1.6], [1.6, -0.3, 0.2, 1.2], [-1.5, -0.3, 0.1, 1.2], [0.6, 0.7, -0.2, 1.1], [-0.6, 0.6, 0.3, 1.0]].forEach(function (q) {
      var m = new T.Mesh(new T.SphereGeometry(q[3] * s, 14, 10), new T.MeshLambertMaterial({ color: 0xf4f7ff }));
      m.position.set(q[0] * s, q[1] * s, q[2] * s); g.add(m);
    });
    g.position.set(x, y, z);
    this.cityRoot.add(g);
    var lbl = label ? this.addLabel("lbl chip", label) : null;
    if (lbl) lbl.anchor = new T.Vector3(x, y - 2.2 * s, z);
    return { group: g, label: lbl };
  };
  City.prototype.disposeGroup = function (g) {
    if (!g) return;
    this.cityRoot.remove(g);
    g.traverse(function (o) { if (o.geometry) o.geometry.dispose(); if (o.material && o.material.dispose && !o.material.shared) o.material.dispose(); });
  };

  City.prototype.rain = function (whole, label) {
    var self = this, cloud = this.makeCloud(0, 16, -2, whole ? 2.4 : 1.8, label);
    var n = this.reduced ? 0 : 160, drops = new T.InstancedMesh(new T.BoxGeometry(0.06, 0.7, 0.06), basic([0.6, 0.82, 1.0]), Math.max(1, n));
    var seeds = [];
    for (var i = 0; i < n; i++) seeds.push([(Math.random() - 0.5) * (whole ? 32 : 20), Math.random(), (Math.random() - 0.5) * (whole ? 22 : 12)]);
    drops.count = n;
    this.cityRoot.add(drops);
    var mtx = new T.Matrix4();
    this.addEffect({ t: 0, dur: 2.8, update: function (t) {
      cloud.group.position.y = 16 + (self.reduced ? 0 : Math.sin(t * 2) * 0.3);
      for (var i = 0; i < n; i++) {
        var y = 14.5 - (((seeds[i][1] + t * 1.3) % 1) * 14.5);
        mtx.makeTranslation(seeds[i][0], y, seeds[i][2] - 2);
        drops.setMatrixAt(i, mtx);
      }
      drops.instanceMatrix.needsUpdate = true;
    }, dispose: function () { self.disposeGroup(cloud.group); self.removeLabel(cloud.label); self.cityRoot.remove(drops); drops.geometry.dispose(); drops.material.dispose(); } });
  };

  City.prototype.bolt = function (remote) {
    var self = this, parent = this.agents.parent;
    var from = parent ? parent.pos.clone().setY(parent.pos.y + 3) : new T.Vector3(0, 3, SQUARE.z);
    var to = new T.Vector3(3, 14.5, -3);
    var cloud = this.makeCloud(to.x, to.y + 1.4, to.z, 1.5, remote);
    var pts = [from];
    for (var i = 1; i < 7; i++) {
      var k = i / 7, p = from.clone().lerp(to, k);
      p.x += (i % 2 ? 1 : -1) * 1.1; pts.push(p);
    }
    pts.push(to);
    var path = new T.CurvePath();
    for (var j = 0; j < pts.length - 1; j++) path.add(new T.LineCurve3(pts[j], pts[j + 1]));
    var geo = new T.TubeGeometry(path, 80, 0.16, 6, false);
    var m = new T.Mesh(geo, basic(P.amber));
    this.cityRoot.add(m);
    var total = geo.index.count;
    this.addEffect({ t: 0, dur: 3.2, update: function (t) {
      geo.setDrawRange(0, self.reduced ? total : Math.floor(total * Math.min(1, t / 0.5) / 6) * 6);
      m.material.color.copy(hex(t % 0.2 < 0.1 || self.reduced ? P.amber : P.amberGlow));
    }, dispose: function () { self.cityRoot.remove(m); geo.dispose(); m.material.dispose(); self.disposeGroup(cloud.group); self.removeLabel(cloud.label); } });
  };

  /** A finished worker: a toy arrow from the parent, then an exit portal. */
  City.prototype.exitPortal = function (id, then) {
    var self = this, a = this.agents[id], parent = this.agents.parent;
    if (!a) { if (then) then(); return; }
    a.leaving = true;
    var arrow = new T.Group();
    var shaft = new T.Mesh(new T.CylinderGeometry(0.06, 0.06, 1.4, 6), basic(P.white)); shaft.rotation.x = Math.PI / 2; arrow.add(shaft);
    var tip = new T.Mesh(new T.ConeGeometry(0.2, 0.45, 8), basic(P.coral)); tip.rotation.x = Math.PI / 2; tip.position.z = 0.9; arrow.add(tip);
    this.cityRoot.add(arrow);
    var from = parent ? parent.pos.clone().setY(parent.pos.y + 2.2) : new T.Vector3(0, 2, SQUARE.z);
    var ring = new T.Mesh(new T.TorusGeometry(1.1, 0.12, 8, 32), basic(P.mint, 0.95));
    ring.visible = false; this.cityRoot.add(ring);
    var disc = new T.Mesh(new T.CircleGeometry(1.05, 32), basic(P.skyBlue, 0.55));
    disc.visible = false; this.cityRoot.add(disc);
    this.addEffect({ t: 0, dur: this.reduced ? 1.2 : 2.4, update: function (t) {
      var to = a.pos.clone().setY(a.pos.y + 1.3);
      if (t < 0.7 && !self.reduced) {
        var k = t / 0.7, p = from.clone().lerp(to, k); p.y += Math.sin(Math.PI * k) * 3;
        arrow.position.copy(p); arrow.lookAt(to);
      } else {
        arrow.visible = false;
        ring.visible = disc.visible = true;
        var k2 = self.reduced ? 1 : Math.min(1, (t - 0.7) / 0.4);
        ring.position.copy(to); disc.position.copy(to);
        ring.lookAt(self.camera.position.clone().sub(self.cityRoot.position)); disc.quaternion.copy(ring.quaternion);
        var shrink = self.reduced ? 1 : Math.max(0, 1 - (t - 1.5) / 0.8);
        ring.scale.setScalar(k2 * shrink + 0.001); disc.scale.copy(ring.scale);
        a.scale = Math.max(0.001, 1 - Math.max(0, t - 1.0) / 0.5);
      }
    }, dispose: function () {
      self.disposeGroup(arrow); self.cityRoot.remove(ring); self.cityRoot.remove(disc);
      ring.geometry.dispose(); disc.geometry.dispose(); ring.material.dispose(); disc.material.dispose();
      if (then) then();
    } });
  };

  /** A cancelled worker: a grey and coral puff, a drooping X. */
  City.prototype.puff = function (id, then) {
    var self = this, a = this.agents[id];
    if (!a) { if (then) then(); return; }
    a.leaving = true;
    var g = new T.Group(), center = a.pos.clone().setY(a.pos.y + 1.2);
    g.position.copy(center); this.cityRoot.add(g);
    var balls = [];
    for (var i = 0; i < 9; i++) {
      var m = new T.Mesh(new T.SphereGeometry(0.45, 10, 8), basic(i % 3 === 0 ? P.coral : [0.78, 0.8, 0.86], 0.9));
      var dir = new T.Vector3(Math.cos(i * 0.7) * 1.2, 0.4 + (i % 3) * 0.4, Math.sin(i * 0.7) * 1.2);
      m.userData.dir = dir; g.add(m); balls.push(m);
    }
    var x = new T.Group();
    var b1 = new T.Mesh(new T.BoxGeometry(1.6, 0.3, 0.3), basic(P.coral)); b1.rotation.z = 0.785; x.add(b1);
    var b2 = new T.Mesh(new T.BoxGeometry(1.6, 0.3, 0.3), basic(P.coral)); b2.rotation.z = -0.785; x.add(b2);
    x.position.set(0, 2.6, 0); g.add(x);
    this.addEffect({ t: 0, dur: 2.2, update: function (t) {
      var k = self.reduced ? 1 : Math.min(1, t / 0.6);
      balls.forEach(function (m) { m.position.copy(m.userData.dir).multiplyScalar(k); m.material.opacity = 0.9 * (1 - Math.max(0, t - 1) / 1.2); });
      a.scale = Math.max(0.001, 1 - t / 0.4);
      if (!self.reduced) { x.rotation.z = Math.min(0.5, t * 0.4); x.position.y = 2.6 - Math.max(0, t - 1.2) * 2; }
      x.lookAt(self.camera.position.clone().sub(self.cityRoot.position).sub(g.position));
    }, dispose: function () { self.disposeGroup(g); if (then) then(); } });
  };

  // ---- Theme decor (snow) ---------------------------------------------------------
  City.prototype.buildDecor = function () {
    var self = this;
    this.decor.children.slice().forEach(function (c) { self.decor.remove(c); if (c.geometry) c.geometry.dispose(); if (c.material) c.material.dispose(); });
    this.snow = null;
    if (theme.centrepiece === "tree" && !this.reduced) {
      var n = 260, pos = new Float32Array(n * 3);
      for (var i = 0; i < n; i++) { pos[i * 3] = (Math.random() - 0.5) * 40; pos[i * 3 + 1] = Math.random() * 16; pos[i * 3 + 2] = (Math.random() - 0.5) * 30; }
      var g = new T.BufferGeometry(); g.setAttribute("position", new T.BufferAttribute(pos, 3));
      this.snow = new T.Points(g, new T.PointsMaterial({ color: 0xffffff, size: 0.28, sizeAttenuation: true }));
      this.decor.add(this.snow);
    }
  };
  City.prototype.updateDecor = function (dt, time) {
    if (!this.snow) return;
    var p = this.snow.geometry.attributes.position;
    for (var i = 0; i < p.count; i++) {
      var y = p.getY(i) - dt * 1.4;
      if (y < 0) y += 16;
      p.setY(i, y);
      p.setX(i, p.getX(i) + Math.sin(time + i) * dt * 0.2);
    }
    p.needsUpdate = true;
  };

  City.prototype.setTheme = function (id) {
    if (!THEMES[id]) return;
    this.themeId = id;
    theme = THEMES[id];
    var self = this;
    // Figures swap their look in place; everything else is rebuilt.
    Object.keys(this.agents).forEach(function (aid) {
      var a = self.agents[aid], old = a.parts;
      var parts = makeFigure(a.role === "parent" ? theme.parent : theme.worker);
      parts.root.traverse(function (o) { o.userData.pick = { type: "agent", id: aid }; });
      self.cityRoot.remove(old.root);
      self.pickables.splice(self.pickables.indexOf(old.root), 1, parts.root);
      self.cityRoot.add(parts.root);
      a.parts = parts;
    });
    this.rebuildAll();
  };

  // ---- Web output board --------------------------------------------------------------
  City.prototype.buildWebBoard = function () {
    var cv = (this.webCanvas = document.createElement("canvas")); cv.width = 640; cv.height = 470;
    this.webTex = new T.CanvasTexture(cv); this.webTex.colorSpace = T.SRGBColorSpace; this.webTex.anisotropy = 4;
    var board = (this.webBoard = new T.Mesh(new T.PlaneGeometry(26, 19.1), new T.MeshBasicMaterial({ map: this.webTex, transparent: true })));
    board.position.set(-15, 13, -9);
    board.rotation.set(-0.1, 0.32, 0);
    board.visible = false;
    board.userData.surface = "board";
    this.scene.add(board);
    this.drawWebBoard();
  };
  City.prototype.drawWebBoard = function () {
    if (!this.webCanvas) return;
    var c = this.webCanvas.getContext("2d"), s = this.webState, W = 640, H = 470;
    c.clearRect(0, 0, W, H);
    roundRect(c, 4, 4, W - 8, H - 8, 28); c.fillStyle = "#223068"; c.fill(); c.lineWidth = 4; c.strokeStyle = "#b8ccf5"; c.stroke();
    c.fillStyle = "#dfe7fb"; c.font = "600 22px Overpass, sans-serif"; c.fillText("Web output", 28, 44);
    c.font = "400 15px Overpass, sans-serif"; c.fillStyle = "#9fb0dc"; c.fillText("simulated", 150, 44);
    // The page
    c.fillStyle = s.bg; roundRect(c, 28, 64, W - 56, 300, 10); c.fill();
    c.fillStyle = "#fffdf9"; roundRect(c, 150, 86, 340, 256, 8); c.fill();
    c.fillStyle = "#b5523b"; c.font = "700 11px Overpass, sans-serif"; c.fillText("FRIDAY 8 PM", 172, 116);
    c.fillStyle = "#24252b"; c.font = "800 30px Georgia, serif"; c.fillText("Jazz on the Pier", 172, 150);
    c.fillStyle = "#5f6168"; c.font = "400 14px Overpass, sans-serif"; c.fillText("Harbour stage, 120 seats", 172, 174);
    c.fillStyle = "#f1e2dc"; roundRect(c, 172, 190, 92, 26, 13); c.fill();
    c.fillStyle = "#b5523b"; c.font = "700 13px Overpass, sans-serif"; c.fillText("Sold out", 189, 208);
    c.fillStyle = "#e7e4de"; roundRect(c, 172, 232, 296, 40, 8); c.fill();
    c.fillStyle = "#9a978f"; c.font = "600 15px Overpass, sans-serif"; c.fillText("Book a seat", 280, 257);
    if (s.button) {
      c.fillStyle = "#c35a2c"; roundRect(c, 172, 284, 296, 40, 8); c.fill();
      c.fillStyle = "#fff"; c.font = "700 15px Overpass, sans-serif"; c.fillText("Join waitlist", 274, 309);
    }
    c.fillStyle = "#dfe7fb"; c.font = "500 17px Overpass, sans-serif";
    c.fillText("Screenshot #" + s.shot + " of 127.0.0.1:5173", 28, 398);
    c.fillStyle = "#9fb0dc"; c.font = "400 15px Overpass, sans-serif";
    c.fillText(s.note || "Page background " + s.bg.toUpperCase(), 28, 428);
    if (this.webTex) this.webTex.needsUpdate = true;
  };
  function roundRect(c, x, y, w, h, r) {
    c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
  }
  City.prototype.updateWeb = function (patch) {
    Object.assign(this.webState, patch);
    this.drawWebBoard();
  };

  // ---- 3D output pedestal ----------------------------------------------------------------
  City.prototype.buildPedestal = function () {
    var g = (this.pedestal = new T.Group());
    g.position.set(CITY_W / 2 + 5.5, 0, -1);
    var plinth = new T.Mesh(new T.BoxGeometry(7, 2.4, 7), new T.MeshLambertMaterial({ color: 0xd9e0ef })); plinth.position.y = 1.2; plinth.castShadow = true; plinth.receiveShadow = true; g.add(plinth);
    var cap = new T.Mesh(new T.BoxGeometry(7.6, 0.5, 7.6), new T.MeshLambertMaterial({ color: 0x6cc3ff })); cap.position.y = 2.6; g.add(cap);
    var model = (this.model = new T.Group());
    model.position.y = 2.85;
    // A small ticket kiosk, standing in for the project's exported model.
    var m = function (geo, col, x, y, z) { var o = new T.Mesh(geo, new T.MeshLambertMaterial({ color: col })); o.position.set(x, y, z); o.castShadow = true; model.add(o); return o; };
    m(new T.BoxGeometry(4, 0.4, 3), 0xf4efe6, 0, 0.2, 0);
    m(new T.BoxGeometry(3.4, 3.4, 2.4), 0xff907f, 0, 2.1, 0);
    m(new T.BoxGeometry(2.6, 1.4, 0.2), 0x223068, 0, 2.6, 1.25);
    m(new T.BoxGeometry(4.2, 0.35, 3.2), 0xffb52e, 0, 3.95, 0);
    m(new T.CylinderGeometry(0.12, 0.12, 1.6, 8), 0xdfe4ee, 1.6, 4.9, 0);
    m(new T.BoxGeometry(1.6, 0.9, 0.08), 0x74e8be, 0.75, 5.3, 0);
    g.add(model);
    g.visible = false;
    g.userData.surface = "pedestal";
    this.cityRoot.add(g);
    this.pedestalPlate = this.addLabel("lbl plate", "3D output: kiosk.glb, version 1. In this simulation a stand-in model; in the Lens, the .glb your project exported.");
    this.pedestalPlate.anchor = new T.Vector3(CITY_W / 2 + 5.5, 10.5, -1);
    this.pedestalPlate.visible = false;
  };

  // ---- Git railway ------------------------------------------------------------------------
  TG.COMMITS = [
    { hash: "3f9a1c0", subject: "Event list and booking form", branch: "main", files: ["web/src/EventList.tsx", "web/src/BookingForm.tsx", "web/src/App.tsx"] },
    { hash: "81d44e2", subject: "Bookings API", branch: "main", files: ["api/src/bookings.service.ts", "api/src/events.routes.ts", "db/migrations/002_bookings.sql"] },
    { hash: "c27b905", subject: "Sold-out badge", branch: "ui-badges", files: ["web/src/SoldOutBadge.tsx", "web/src/styles.css"] },
    { hash: "5e0d7aa", subject: "Merge ui-badges", branch: "main", merge: true, files: ["web/src/SoldOutBadge.tsx", "web/src/EventPage.tsx"] },
    { hash: "9b16f3d", subject: "Booking tests", branch: "main", files: ["tests/bookings.spec.ts", "tests/setup.ts"] },
  ];
  TG.NEW_COMMIT = { hash: "e4c2b18", subject: "Add a waitlist for sold-out events", branch: "main", files: [
    "web/src/JoinWaitlistButton.tsx", "web/src/api-client.ts", "api/src/waitlist.service.ts", "api/src/waitlist.routes.ts",
    "db/migrations/003_waitlist.sql", "tests/waitlist.spec.ts"] };

  City.prototype.buildRailway = function () {
    var g = (this.rail = new T.Group());
    g.position.set(0, 0, -CITY_D / 2 - 5);
    var slate = new T.MeshLambertMaterial({ color: 0x8b9bc0 });
    var deck = new T.Mesh(new T.BoxGeometry(38, 0.7, 2.6), slate); deck.position.y = 10; deck.castShadow = true; g.add(deck);
    [-16, -5.5, 5.5, 16].forEach(function (x) {
      var p = new T.Mesh(new T.BoxGeometry(0.8, 10, 0.8), new T.MeshLambertMaterial({ color: 0xe4e9f4 })); p.position.set(x, 5, 0); p.castShadow = true; g.add(p);
    });
    this.railStations = new T.Group(); g.add(this.railStations);
    g.visible = false;
    this.cityRoot.add(g);
    this.railLabels = [];
  };
  City.prototype.rebuildRailway = function () {
    var self = this, st = this.railStations;
    st.children.slice().forEach(function (c) { st.remove(c); if (c.geometry) c.geometry.dispose(); });
    this.railLabels.forEach(function (l) { self.removeLabel(l); });
    this.railLabels = [];
    var commits = this.commits || [], n = commits.length, x0 = -14, step = 28 / 5;
    var trackMain = new T.Mesh(new T.BoxGeometry(step * (n - 1) + 1, 0.12, 0.25), basic(P.skyBlue)); trackMain.position.set(x0 + step * (n - 1) / 2, 10.42, 0.4); st.add(trackMain);
    // The ui-badges branch leaves after commit 2 and merges at commit 4.
    var branch = new T.Mesh(new T.BoxGeometry(step * 2, 0.12, 0.25), basic(P.mint)); branch.position.set(x0 + step * 2, 10.42, -0.6); st.add(branch);
    commits.forEach(function (cm, i) {
      var x = x0 + i * step, z = cm.branch === "ui-badges" ? -0.6 : 0.4;
      var s = new T.Mesh(new T.BoxGeometry(1.3, 1.0, 1.0), new T.MeshLambertMaterial({ color: i === n - 1 && self.newCommit ? 0xffb52e : 0x6cc3ff }));
      s.position.set(x, 10.9, z); s.castShadow = true;
      s.userData.pick = { type: "commit", index: i };
      st.add(s);
      var roof = new T.Mesh(new T.BoxGeometry(1.5, 0.15, 1.2), new T.MeshLambertMaterial({ color: 0xf8faff })); roof.position.set(x, 11.5, z); st.add(roof);
    });
    var sign = this.addLabel("lbl station", "main");
    sign.anchor = new T.Vector3(x0 + step * (n - 1) + 1.2, 14.2, -CITY_D / 2 - 5);
    var sign2 = this.addLabel("lbl station", "ui-badges");
    sign2.anchor = new T.Vector3(x0 + step * 2, 13.4, -CITY_D / 2 - 5.6);
    this.railLabels.push(sign, sign2);
    this.railLabels.forEach(function (l) { l.visible = self.views.git; });
    this.pickables = this.pickables.filter(function (p) { return !p.userData.railPick; });
    st.userData.railPick = true;
    this.pickables.push(st);
  };
  City.prototype.addCommit = function () {
    this.newCommit = true;
    this.commits = TG.COMMITS.concat([TG.NEW_COMMIT]);
    this.rebuildRailway();
  };
  City.prototype.showPins = function (commit) {
    this.clearPins();
    var self = this;
    commit.files.forEach(function (path) {
      var f = self.fileByPath(path);
      if (!f) return;
      var pin = new T.Mesh(new T.ConeGeometry(0.35, 1.1, 10), basic(P.amber));
      pin.rotation.x = Math.PI; pin.position.set(f.x, f.roofY + 1.4, f.z);
      self.pinGroup.add(pin);
    });
  };
  City.prototype.clearPins = function () {
    var g = this.pinGroup;
    if (!g) return;
    g.children.slice().forEach(function (c) { g.remove(c); c.geometry.dispose(); c.material.dispose(); });
  };

  // ---- Architecture -------------------------------------------------------------------------
  TG.LINKS = [
    { from: "web", to: "api", kind: "import", why: "web/src/api-client.ts imports api/src/events.routes.ts types" },
    { from: "tests", to: "api", kind: "import", why: "tests import the API services" },
    { from: "api", to: "db", kind: "import", why: "api/src/db.ts reads the migrations" },
    { from: "tests", to: "web", kind: "import", why: "tests import web/src/format.ts" },
  ];
  City.prototype.buildArch = function () {
    var self = this, g = this.archGroup;
    g.children.slice().forEach(function (c) { g.remove(c); c.geometry.dispose(); c.material.dispose(); });
    TG.LINKS.forEach(function (l) {
      var a = self.districts[l.from], b = self.districts[l.to];
      if (!a || !b) return;
      var dim = self.selectedDistrict && self.selectedDistrict !== l.from && self.selectedDistrict !== l.to;
      var p0 = new T.Vector3(a.cx, 7.5, a.cz), p2 = new T.Vector3(b.cx, 7.5, b.cz);
      var p1 = p0.clone().lerp(p2, 0.5); p1.y = 7.5 + 2 + p0.distanceTo(p2) * 0.35;
      var curve = new T.QuadraticBezierCurve3(p0, p1, p2);
      var tube = new T.Mesh(new T.TubeGeometry(curve, 40, 0.16, 6, false), basic(P.amber, dim ? 0.2 : 1));
      g.add(tube);
      var tip = new T.Mesh(new T.ConeGeometry(0.42, 1.0, 10), basic(P.amber, dim ? 0.2 : 1));
      var t1 = curve.getPoint(0.96), dir = p2.clone().sub(t1).normalize();
      tip.position.copy(curve.getPoint(0.97));
      tip.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), dir);
      g.add(tip);
    });
  };

  // ---- Views and camera ---------------------------------------------------------------------
  City.prototype.setView = function (name, on) {
    this.views[name] = on;
    if (name === "web") this.webBoard.visible = on;
    if (name === "model") { this.pedestal.visible = on; this.pedestalPlate.visible = on; }
    if (name === "git") { this.rail.visible = on; this.railLabels.forEach(function (l) { l.visible = on; }); if (!on) this.clearPins(); }
    if (name === "arch") {
      this.archGroup.visible = on;
      if (on) this.buildArch();
      var self = this;
      Object.keys(this.districts).forEach(function (id) { self.rebuildDistrict(id); });
    }
  };
  City.prototype.selectDistrict = function (id) {
    var prev = this.selectedDistrict;
    this.selectedDistrict = id;
    if (prev && this.districts[prev]) this.rebuildDistrict(prev);
    if (id && this.districts[id]) this.rebuildDistrict(id);
    if (this.views.arch) this.buildArch();
  };

  City.prototype.flyTo = function (name) {
    var spots = {
      home: this.home,
      city: { pos: new T.Vector3(CITY_X, 32, 46), target: new T.Vector3(CITY_X, 4, -4) },
      web: { pos: new T.Vector3(-6, 26, 46), target: new T.Vector3(-6, 8, -3) },
      model: { pos: new T.Vector3(CITY_X + 14, 26, 40), target: new T.Vector3(CITY_X + 14, 4, -1) },
      git: { pos: new T.Vector3(CITY_X, 30, 46), target: new T.Vector3(CITY_X, 6, -7) },
      question: { pos: new T.Vector3(CITY_X - 4, 32, 48), target: new T.Vector3(CITY_X, 5, -2) },
    };
    var s = spots[name];
    if (!s) return;
    var narrow = this.width / this.height < 0.9;
    var pos = s.pos.clone(), target = s.target.clone();
    if (narrow) pos.sub(target).multiplyScalar(1.55).add(target);
    if (this.reduced) { this.camera.position.copy(pos); this.controls.target.copy(target); this.controls.update(); return; }
    this.camTween = { t: 0, fromP: this.camera.position.clone(), fromT: this.controls.target.clone(), toP: pos, toT: target };
  };
  City.prototype.focusAgent = function (id) {
    var a = this.agents[id];
    if (!a) return;
    var w = a.pos.clone(); this.cityRoot.localToWorld(w);
    var off = this.camera.position.clone().sub(this.controls.target).setLength(48);
    var pos = w.clone().add(off);
    if (this.reduced) { this.camera.position.copy(pos); this.controls.target.copy(w); this.controls.update(); return; }
    this.camTween = { t: 0, fromP: this.camera.position.clone(), fromT: this.controls.target.clone(), toP: pos, toT: w };
  };

  // ---- Picking ---------------------------------------------------------------------------------
  City.prototype.pickAt = function (clientX, clientY) {
    var r = this.canvas.getBoundingClientRect();
    var ndc = new T.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    var hits = this.raycaster.intersectObjects(this.pickables, true);
    for (var i = 0; i < hits.length; i++) {
      if (!shown(hits[i].object)) continue;
      var o = hits[i].object;
      while (o) { if (o.userData && o.userData.pick) return o.userData.pick; o = o.parent; }
    }
    return null;
  };
  function shown(o) { while (o) { if (!o.visible) return false; o = o.parent; } return true; }
  /** For Show the agent: what is at this point of a frozen frame (distance, surface). */
  City.prototype.measure = function (cam, nx, ny) {
    var rc = new T.Raycaster();
    rc.setFromCamera(new T.Vector2(nx, ny), cam);
    var objs = [this.desk, this.laptop, this.groundMesh, this.webBoard, this.pedestal];
    var self = this;
    Object.keys(this.districts).forEach(function (id) { objs.push(self.districts[id].mesh); });
    Object.keys(this.agents).forEach(function (id) { objs.push(self.agents[id].parts.root); });
    var hits = rc.intersectObjects(objs.filter(function (o) { return o; }), true).filter(function (h) { return shown(h.object); });
    if (!hits.length) return null;
    var h = hits[0], n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : null;
    var what = "", o = h.object;
    while (o) { if (o.userData.pick && o.userData.pick.type === "agent") { what = "agent"; break; } if (o.userData.surface) { what = o.userData.surface; break; } o = o.parent; }
    return { distance: h.distance, normal: n, what: what };
  };

  // ---- Frame loop -----------------------------------------------------------------------------
  City.prototype.frame = function (dt, time) {
    if (this.camTween) {
      var tw = this.camTween;
      tw.t = Math.min(1, tw.t + dt / 0.9);
      var k = tw.t < 0.5 ? 2 * tw.t * tw.t : 1 - Math.pow(-2 * tw.t + 2, 2) / 2;
      this.camera.position.lerpVectors(tw.fromP, tw.toP, k);
      this.controls.target.lerpVectors(tw.fromT, tw.toT, k);
      if (tw.t >= 1) this.camTween = null;
    }
    this.controls.update();
    this.updateGrowth(dt);
    this.updateAgents(dt, time);
    this.updateEffects(dt);
    this.updateDecor(dt, time);
    if (this.pedestal.visible && !this.reduced) this.model.rotation.y += dt * 0.5;
    this.renderer.render(this.scene, this.camera);
    this.updateLabels();
  };
  City.prototype.snapshot = function () {
    this.renderer.render(this.scene, this.camera);
    return { url: this.canvas.toDataURL("image/jpeg", 0.88), camera: this.camera.clone(), w: this.canvas.width, h: this.canvas.height };
  };
})();
