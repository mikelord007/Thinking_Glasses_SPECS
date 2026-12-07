/**
 * ThinkingGlassesArchitectureModel - the pure layout of the Architecture view:
 * where each component slab, each connection route and each label sits on the
 * blueprint board. Plus the v1 fallback that turns legacy `edges` into a
 * small model of folders.
 *
 * Board coordinates (cm, "board-local"): x across (-BOARD_W/2 .. +BOARD_W/2),
 * y up from the board surface, z from the FRONT edge (0, toward the user) to
 * the back edge (-boardD). The view tilts the whole board toward the seat.
 *
 * Bands, front to back:
 *  - the control band (Back to city, title, the honest scan note),
 *  - the main rows: primary parts large, laid out by flow (a part that sends
 *    to another stands behind it), external actors in a column at the left
 *    (the side the laptop is on), connections routed through the corridors
 *    between rows so no line ever crosses a slab or its text,
 *  - the supporting row at the back: tests, docs, tooling, quiet and small.
 *
 * Every connection is routed (prominent ones first), so selecting something
 * only changes what is visible and how bright: the layout never moves.
 *
 * Deterministic: the same model gives the same layout on every run.
 *
 * Expects: a parsed ArchitectureModel (ThinkingGlassesProtocol).
 * Must not: touch the scene or any Lens API (plain numbers only).
 */

import { ArchComponent, ArchConnection, ArchitectureEdge, ArchitectureModel } from "./ThinkingGlassesProtocol";

// ---- Measures (cm) -------------------------------------------------------------

export const BOARD_W = 35;
export const BOARD_MIN_D = 20;
/** Deeper than the 25 cm city: the board is tilted, so its plan depth is boardD * cos(pitch) (~26 cm at 31). */
export const BOARD_MAX_D = 31;
export const MARGIN = 0.6;
export const FRONT_BAND_D = 3.6;
const FRONT_GAP = 0.3;
const BACK_MARGIN = 0.6;
const SLAB_GAP = 2.4;
const EXT_W = 8.4;
const EXT_GAP = 2.6;
const PRIMARY_MAX_W = 15;
const SUPPORT_MAX_W = 9;
const MAX_MAIN = 10;
const MAX_SUPPORT = 6;
const MAX_MAIN_ROWS = 4;
const MAX_LAYERS = 3;
const MIN_CORRIDOR = 1.3;
const LANE_GAP = 0.5;
const UNLABELLED_PITCH = 0.9;
const MAX_LANES = 5;
const PORT_INSET = 0.8;
const PORT_SPACING = 1.0;
const LABEL_MAX_W = 11;
const LABEL_PAD_W = 1.0;
export const LABEL_H1 = 1.5;
export const LABEL_H2 = 2.4;

/** Distance the type is sized for (the seat to the middle of the board). */
export const ARCH_VIEW_DIST = 90;
/** Mirrors UIKitHelpers.TYPE_SCALE sizes (kept here so this module stays free of UIKit). */
const TYPE_SIZE = { Headline2: 48, Subheadline: 41, Body: 39, Caption: 38 };
export type ArchTextRole = "Headline2" | "Subheadline" | "Body" | "Caption";

/** Glyph em-square height (cm) of a role at the view distance (same formula as roleSize / 43.886). */
export function emFor(role: ArchTextRole): number {
  return (TYPE_SIZE[role] * ARCH_VIEW_DIST) / 110 / 43.886;
}

/** Inside a face: padding, the name line, each purpose line, the meta line, the module strip. */
export const FACE = {
  padX: 0.5,
  padY: 0.35,
  nameH: 1.35,
  lineH: 0.95,
  metaH: 0.95,
  moduleH: 1.9,
  chipH: 1.4,
  supportD: 3.3,
};

// ---- Output ------------------------------------------------------------------

/** Centre (x, z) and size (w across, d deep) on the board. */
export interface Rect2 {
  x: number;
  z: number;
  w: number;
  d: number;
}

export interface SlabLayout {
  id: string;
  tier: "primary" | "supporting" | "external";
  /** Unified row: 0 is the backmost (the supporting row when there is one). */
  row: number;
  rect: Rect2;
  nameRole: ArchTextRole;
  /** The name as it fits on one line ("…" when cut). */
  name: string;
  purpose: string;
  purposeLines: number;
  meta: string;
  /** Room for module chips (shown when the component is selected). */
  moduleStrip: boolean;
}

export interface LabelLayout {
  rect: Rect2;
  lines: number;
}

export interface LinkLayout {
  id: string;
  from: string;
  to: string;
  prominent: boolean;
  strength: number;
  /** Polyline [x, z] from the source slab's edge to the target slab's edge. */
  points: number[][];
  label: LabelLayout | null;
}

export interface ArchLayout {
  boardW: number;
  boardD: number;
  frontBand: Rect2;
  slabs: SlabLayout[];
  links: LinkLayout[];
  /** Components that did not fit on the board (listed in the note, never drawn). */
  offBoard: string[];
  /** Links drawn without a label on the board (their label is in the cards). */
  unlabelled: number;
  /** 0 = everything; 1..3 = purpose lines / module strips given up to fit the footprint. */
  compaction: number;
}

// ---- Text measure (same advances as ThinkingGlassesInfoCard.estimateLines) ----------

function advance(ch: string): number {
  if (ch === " ") return 0.28;
  if ("ilI.,:;'|!".indexOf(ch) >= 0) return 0.3;
  if ("mwMW@%".indexOf(ch) >= 0) return 0.86;
  if (ch >= "A" && ch <= "Z") return 0.66;
  if (ch >= "0" && ch <= "9") return 0.58;
  return 0.54;
}

/** Rough width of one line of `text` at an em size (cm). */
export function textWidth(text: string, em: number): number {
  let w = 0;
  for (let i = 0; i < text.length; i++) w += advance(text[i]);
  return w * em;
}

/** Rough wrapped line count of `text` in a box `width` wide. */
export function wrapLines(text: string, width: number, em: number): number {
  if (!text) return 0;
  const words = text.split(" ");
  const space = advance(" ") * em;
  let lines = 1;
  let x = 0;
  for (let i = 0; i < words.length; i++) {
    const w = textWidth(words[i], em);
    const need = x > 0 ? x + space + w : w;
    if (need <= width || x === 0) {
      x = need;
      while (x > width) {
        lines++;
        x -= width;
      }
    } else {
      lines++;
      x = w;
    }
  }
  return lines;
}

/** `text` cut (with "…") so it wraps onto at most `lines` lines of `width`. */
export function fitText(text: string, width: number, em: number, lines: number): string {
  if (!text || lines <= 0) return "";
  if (wrapLines(text, width, em) <= lines) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = text.substring(0, mid).replace(/\s+$/, "") + "…";
    if (wrapLines(candidate, width, em) <= lines) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? text.substring(0, lo).replace(/\s+$/, "") + "…" : "…";
}

// ---- Layout --------------------------------------------------------------------

interface Node {
  c: ArchComponent;
  index: number;
  row: number;
  x: number;
  w: number;
}

interface Segment {
  link: number;
  corridor: number;
  x0: number;
  x1: number;
  lane: number;
  labelled: boolean;
  labelW: number;
  labelD: number;
  labelLines: number;
  /** "on": the label sits on the line; "right" / "left": beside a short segment. */
  labelSide: "on" | "right" | "left";
  lo: number;
  hi: number;
}

interface Plan {
  conn: ArchConnection;
  index: number;
  from: Node;
  to: Node;
  exitFront: boolean;
  enterFront: boolean;
  corridors: number[];
  gapRows: number[];
  xs: number[];
  segments: Segment[];
}

/** True when two links can be visible at the same time (a prominent one, or a shared end). */
function coVisible(a: ArchConnection, b: ArchConnection): boolean {
  if (a.prominent || b.prominent) return true;
  return a.from === b.from || a.from === b.to || a.to === b.from || a.to === b.to;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function layoutArchitecture(model: ArchitectureModel): ArchLayout {
  const comps = model.components;
  const mains = comps.filter((c) => c.tier !== "supporting").slice(0, MAX_MAIN);
  const supports = comps.filter((c) => c.tier === "supporting").slice(0, MAX_SUPPORT);
  const offBoard: string[] = [];
  for (let i = 0; i < comps.length; i++) {
    if (mains.indexOf(comps[i]) < 0 && supports.indexOf(comps[i]) < 0) offBoard.push(comps[i].name);
  }
  const prims = mains.filter((c) => c.tier === "primary");
  const exts = mains.filter((c) => c.tier === "external");
  const conns = model.connections;

  // --- 1. Layers of the primary parts, by flow (a sender stands behind its receiver).
  const pIndex: { [id: string]: number } = {};
  for (let i = 0; i < prims.length; i++) pIndex[prims[i].id] = i;
  const adj: number[][] = prims.map(() => []);
  const reaches = (a: number, b: number): boolean => {
    const seen: boolean[] = prims.map(() => false);
    const stack = [a];
    while (stack.length > 0) {
      const n = stack.pop() as number;
      if (n === b) return true;
      if (seen[n]) continue;
      seen[n] = true;
      for (let k = 0; k < adj[n].length; k++) stack.push(adj[n][k]);
    }
    return false;
  };
  for (let i = 0; i < conns.length; i++) {
    const a = pIndex[conns[i].from];
    const b = pIndex[conns[i].to];
    if (a === undefined || b === undefined || a === b || adj[a].indexOf(b) >= 0) continue;
    if (reaches(b, a)) continue; // would close a loop: the stronger direction already decides
    adj[a].push(b);
  }
  const layer: number[] = prims.map(() => 0);
  for (let pass = 0; pass < prims.length; pass++) {
    for (let a = 0; a < prims.length; a++) {
      for (let k = 0; k < adj[a].length; k++) layer[adj[a][k]] = Math.max(layer[adj[a][k]], layer[a] + 1);
    }
  }
  let layers = 0;
  for (let i = 0; i < layer.length; i++) layers = Math.max(layers, layer[i] + 1);
  if (layers > MAX_LAYERS) {
    for (let i = 0; i < layer.length; i++) layer[i] = Math.floor((layer[i] * MAX_LAYERS) / layers);
  }

  // --- 2. Main rows (back to front), externals in the left column of the row they talk to.
  let mainRows: ArchComponent[][] = [];
  for (let l = 0; l < Math.max(1, layers); l++) {
    const row = prims.filter((_c, i) => layer[i] === l);
    if (row.length > 0) mainRows.push(row);
  }
  if (mainRows.length === 0) mainRows.push([]);
  const rowOfPrim = (id: string): number => {
    for (let r = 0; r < mainRows.length; r++) for (let k = 0; k < mainRows[r].length; k++) if (mainRows[r][k].id === id) return r;
    return -1;
  };
  const extRow: number[] = exts.map((e) => {
    let best = -1;
    let bestScore = 0;
    for (let i = 0; i < conns.length; i++) {
      const c = conns[i];
      const other = c.from === e.id ? c.to : c.to === e.id ? c.from : "";
      if (!other || pIndex[other] === undefined) continue;
      const score = c.strength * 10 + (c.prominent ? 5 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = rowOfPrim(other);
      }
    }
    return best < 0 ? 0 : best;
  });

  // Too many parts side by side: split a row into chunks (externals stay with the first).
  const perRow = exts.length > 0 ? 3 : 4;
  const split: ArchComponent[][] = [];
  const splitExt: number[] = exts.map(() => 0);
  for (let r = 0; r < mainRows.length; r++) {
    const first = split.length;
    for (let s = 0; s < mainRows[r].length || s === 0; s += perRow) split.push(mainRows[r].slice(s, s + perRow));
    for (let e = 0; e < exts.length; e++) if (extRow[e] === r) splitExt[e] = first;
  }
  mainRows = split;
  while (mainRows.length > MAX_MAIN_ROWS) {
    const last = mainRows.pop() as ArchComponent[];
    mainRows[mainRows.length - 1] = mainRows[mainRows.length - 1].concat(last);
    for (let e = 0; e < exts.length; e++) if (splitExt[e] >= mainRows.length) splitExt[e] = mainRows.length - 1;
  }

  // Order inside rows: next to its external first; then under the parts it talks to.
  const neighbours = (id: string): string[] => {
    const out: string[] = [];
    for (let i = 0; i < conns.length; i++) {
      if (conns[i].from === id) out.push(conns[i].to);
      else if (conns[i].to === id) out.push(conns[i].from);
    }
    return out;
  };
  const extIdsInRow = (r: number): string[] => exts.filter((_e, i) => splitExt[i] === r).map((e) => e.id);
  for (let r = 0; r < mainRows.length; r++) {
    const row = mainRows[r];
    const prev = r > 0 ? mainRows[r - 1].map((c) => c.id) : [];
    const extIds = extIdsInRow(r);
    const key = (c: ArchComponent): number => {
      const ns = neighbours(c.id);
      if (r === 0 || prev.length === 0) return ns.some((n) => extIds.indexOf(n) >= 0) ? 0 : 1;
      let sum = 0;
      let n = 0;
      for (let k = 0; k < ns.length; k++) {
        const at = prev.indexOf(ns[k]);
        if (at >= 0) {
          sum += at;
          n++;
        }
      }
      return n > 0 ? sum / n : 1000;
    };
    const order = row.map((c) => ({ c: c, k: key(c), i: comps.indexOf(c) }));
    order.sort((a, b) => (a.k !== b.k ? a.k - b.k : a.i - b.i));
    mainRows[r] = order.map((o) => o.c);
  }

  // --- 3. Unified rows: the supporting row (if any) at the back, then the main rows.
  const hasSupport = supports.length > 0;
  const nodes: { [id: string]: Node } = {};
  const rowNodes: Node[][] = [];
  const left = -BOARD_W / 2 + MARGIN;
  const right = BOARD_W / 2 - MARGIN;
  let extCols = 0;
  for (let r = 0; r < mainRows.length; r++) extCols = Math.max(extCols, extIdsInRow(r).length);
  const extColW = extCols > 0 ? extCols * EXT_W + (extCols - 1) * SLAB_GAP : 0;
  const primLeft = extCols > 0 ? left + extColW + EXT_GAP : left;

  if (hasSupport) {
    const n = supports.length;
    const sw = Math.min(SUPPORT_MAX_W, (right - left - (n - 1) * SLAB_GAP) / n);
    const span = n * sw + (n - 1) * SLAB_GAP;
    const x0 = left + (right - left - span) / 2;
    const row: Node[] = [];
    for (let k = 0; k < n; k++) {
      const node: Node = { c: supports[k], index: comps.indexOf(supports[k]), row: 0, x: x0 + sw / 2 + k * (sw + SLAB_GAP), w: sw };
      nodes[node.c.id] = node;
      row.push(node);
    }
    rowNodes.push(row);
  }
  for (let r = 0; r < mainRows.length; r++) {
    const u = rowNodes.length;
    const row: Node[] = [];
    const extIds = extIdsInRow(r);
    for (let k = 0; k < extIds.length; k++) {
      const c = exts.filter((e) => e.id === extIds[k])[0];
      const node: Node = { c: c, index: comps.indexOf(c), row: u, x: left + EXT_W / 2 + k * (EXT_W + SLAB_GAP), w: EXT_W };
      nodes[c.id] = node;
      row.push(node);
    }
    const ps = mainRows[r];
    const n = ps.length;
    if (n > 0) {
      const pw = Math.min(PRIMARY_MAX_W, (right - primLeft - (n - 1) * SLAB_GAP) / n);
      const span = n * pw + (n - 1) * SLAB_GAP;
      const x0 = primLeft + (right - primLeft - span) / 2;
      for (let k = 0; k < n; k++) {
        const node: Node = { c: ps[k], index: comps.indexOf(ps[k]), row: u, x: x0 + pw / 2 + k * (pw + SLAB_GAP), w: pw };
        nodes[ps[k].id] = node;
        row.push(node);
      }
    }
    row.sort((a, b) => a.x - b.x);
    rowNodes.push(row);
  }
  const rowCount = rowNodes.length;

  // --- 4. Route plans: which corridors each link travels, where it crosses other rows.
  const plans: Plan[] = [];
  const order: number[] = [];
  for (let i = 0; i < conns.length; i++) if (conns[i].prominent) order.push(i);
  for (let i = 0; i < conns.length; i++) if (!conns[i].prominent) order.push(i);
  for (let o = 0; o < order.length; o++) {
    const conn = conns[order[o]];
    const from = nodes[conn.from];
    const to = nodes[conn.to];
    if (!from || !to) continue;
    const ra = from.row;
    const rb = to.row;
    const plan: Plan = {
      conn: conn, index: order[o], from: from, to: to, exitFront: true, enterFront: true,
      corridors: [], gapRows: [], xs: [], segments: [],
    };
    if (ra === rb) {
      plan.corridors = [ra];
    } else if (ra < rb) {
      plan.enterFront = false;
      for (let c = ra; c < rb; c++) plan.corridors.push(c);
      for (let g = ra + 1; g < rb; g++) plan.gapRows.push(g);
    } else {
      plan.exitFront = false;
      for (let c = ra - 1; c >= rb; c--) plan.corridors.push(c);
      for (let g = ra - 1; g > rb; g--) plan.gapRows.push(g);
    }
    plans.push(plan);
  }

  // Where a route crosses a row it does not stop at: the free x nearest its way.
  const gapX = (row: number, want: number): number => {
    const free: number[][] = [];
    let at = -BOARD_W / 2 + 0.4;
    const list = rowNodes[row];
    for (let k = 0; k < list.length; k++) {
      const x0 = list[k].x - list[k].w / 2 - 0.4;
      if (x0 - at >= 0.8) free.push([at, x0]);
      at = Math.max(at, list[k].x + list[k].w / 2 + 0.4);
    }
    if (BOARD_W / 2 - 0.4 - at >= 0.8) free.push([at, BOARD_W / 2 - 0.4]);
    let best = want;
    let bestD = Infinity;
    for (let k = 0; k < free.length; k++) {
      const x = clamp(want, free[k][0] + 0.3, free[k][1] - 0.3);
      const d = Math.abs(x - want);
      if (d < bestD) {
        bestD = d;
        best = x;
      }
    }
    return best;
  };
  for (let p = 0; p < plans.length; p++) {
    const plan = plans[p];
    const mid = (plan.from.x + plan.to.x) / 2;
    plan.xs = [plan.from.x];
    for (let g = 0; g < plan.gapRows.length; g++) plan.xs.push(gapX(plan.gapRows[g], mid));
    plan.xs.push(plan.to.x);
  }

  // Ports: each link end gets its own x along the slab edge, nearest to where it heads.
  interface End { plan: Plan; first: boolean; want: number }
  const ends: { [key: string]: End[] } = {};
  const addEnd = (node: Node, front: boolean, end: End) => {
    const key = node.c.id + (front ? "|f" : "|b");
    if (!ends[key]) ends[key] = [];
    ends[key].push(end);
  };
  for (let p = 0; p < plans.length; p++) {
    const plan = plans[p];
    const n = plan.xs.length;
    addEnd(plan.from, plan.exitFront, { plan: plan, first: true, want: plan.xs[1] });
    addEnd(plan.to, plan.enterFront, { plan: plan, first: false, want: plan.xs[n - 2] });
  }
  for (const key in ends) {
    const list = ends[key];
    const node = list[0].first ? list[0].plan.from : list[0].plan.to;
    const lo = node.x - node.w / 2 + PORT_INSET;
    const hi = node.x + node.w / 2 - PORT_INSET;
    list.sort((a, b) => (a.want !== b.want ? a.want - b.want : a.plan.index - b.plan.index));
    const pos = list.map((e) => clamp(e.want, lo, hi));
    for (let i = 1; i < pos.length; i++) pos[i] = Math.max(pos[i], pos[i - 1] + PORT_SPACING);
    for (let i = pos.length - 1; i >= 0; i--) pos[i] = Math.min(pos[i], i === pos.length - 1 ? hi : pos[i + 1] - PORT_SPACING);
    for (let i = 0; i < pos.length; i++) pos[i] = clamp(pos[i], node.x - node.w / 2 + 0.3, node.x + node.w / 2 - 0.3);
    for (let i = 0; i < list.length; i++) {
      const plan = list[i].plan;
      if (list[i].first) plan.xs[0] = pos[i];
      else plan.xs[plan.xs.length - 1] = pos[i];
    }
  }

  // --- 5. Lanes: one horizontal segment per corridor crossed; the first carries the label.
  const capEm = emFor("Caption");
  const lanes: Segment[][][] = [];
  for (let c = 0; c < rowCount; c++) lanes.push([]);
  let unlabelled = 0;
  for (let p = 0; p < plans.length; p++) {
    const plan = plans[p];
    for (let s = 0; s < plan.corridors.length; s++) {
      const x0 = plan.xs[s];
      const x1 = plan.xs[s + 1];
      const seg: Segment = {
        link: p, corridor: plan.corridors[s], x0: x0, x1: x1, lane: 0, labelled: s === 0,
        labelW: 0, labelD: 0, labelLines: 0, labelSide: "on", lo: 0, hi: 0,
      };
      if (seg.labelled) {
        const tw = textWidth(plan.conn.label, capEm);
        if (tw + LABEL_PAD_W <= LABEL_MAX_W) {
          seg.labelW = tw + LABEL_PAD_W;
          seg.labelD = LABEL_H1;
          seg.labelLines = 1;
        } else {
          seg.labelW = Math.min(LABEL_MAX_W, tw / 2 + LABEL_PAD_W + 1.2);
          seg.labelD = LABEL_H2;
          seg.labelLines = 2;
        }
      }
      placeInLane(seg, lanes[seg.corridor], plans);
      plan.segments.push(seg);
    }
  }
  for (let p = 0; p < plans.length; p++) if (plans[p].segments.length > 0 && !plans[p].segments[0].labelled) unlabelled++;

  // --- 6. Depths: rows from their faces, corridors from their lanes; compact until it fits.
  const pitchOf = (corridor: number): number[] =>
    lanes[corridor].map((lane) => {
      let h = UNLABELLED_PITCH;
      for (let k = 0; k < lane.length; k++) if (lane[k].labelled) h = Math.max(h, lane[k].labelD + LANE_GAP);
      return h;
    });
  const corridorD: number[] = [];
  for (let c = 0; c < rowCount; c++) {
    const pitches = pitchOf(c);
    let sum = 0;
    for (let k = 0; k < pitches.length; k++) sum += pitches[k];
    corridorD.push(Math.max(MIN_CORRIDOR, sum + 0.5));
  }

  const nameEm = emFor("Headline2");
  const smallNameEm = emFor("Subheadline");
  const faces: { [id: string]: { role: ArchTextRole; name: string; lines: number; meta: string } } = {};
  for (const id in nodes) {
    const node = nodes[id];
    const inner = node.w - 2 * FACE.padX;
    const c = node.c;
    let role: ArchTextRole = c.tier === "supporting" ? "Body" : "Headline2";
    if (role === "Headline2" && textWidth(c.name, nameEm) > inner) role = "Subheadline";
    const em = role === "Headline2" ? nameEm : role === "Subheadline" ? smallNameEm : emFor("Body");
    faces[id] = { role: role, name: fitText(c.name, inner, em, 1), lines: wrapLines(c.purpose, inner, capEm), meta: metaLine(c) };
  }

  const rowDepth = (r: number, level: number): number => {
    if (hasSupport && r === 0) return FACE.supportD;
    const maxLines = level === 0 ? 3 : level === 1 ? 2 : 1;
    let d = 0;
    for (let k = 0; k < rowNodes[r].length; k++) {
      const node = rowNodes[r][k];
      const lines = Math.min(maxLines, faces[node.c.id].lines);
      const strip = node.c.tier === "primary" && level < 3 ? FACE.moduleH : 0;
      d = Math.max(d, 2 * FACE.padY + FACE.nameH + lines * FACE.lineH + FACE.metaH + strip);
    }
    return Math.max(d, 2 * FACE.padY + FACE.nameH + FACE.metaH);
  };
  let level = 0;
  let total = 0;
  const depths: number[] = [];
  for (; level <= 3; level++) {
    depths.length = 0;
    total = FRONT_BAND_D + FRONT_GAP + BACK_MARGIN;
    for (let r = 0; r < rowCount; r++) {
      depths.push(rowDepth(r, level));
      total += depths[r] + corridorD[r];
    }
    if (total <= BOARD_MAX_D || level === 3) break;
  }
  // Spare depth goes to the corridors (air around the labels), the rest to the back margin.
  let spare = BOARD_MIN_D - total;
  for (let c = rowCount - 1; c >= 0 && spare > 0; c--) {
    const add = Math.min(1.6, spare);
    corridorD[c] += add;
    spare -= add;
  }
  const boardD = Math.max(BOARD_MIN_D, total);

  // --- 7. Positions along the depth (v grows toward the back; z = -v).
  const rowV0: number[] = [];
  const rowV1: number[] = [];
  const corrV0: number[] = [];
  let v = FRONT_BAND_D + FRONT_GAP;
  for (let r = rowCount - 1; r >= 0; r--) {
    corrV0[r] = v;
    v += corridorD[r];
    rowV0[r] = v;
    v += depths[r];
    rowV1[r] = v;
  }
  const laneV = (corridor: number, lane: number): number => {
    const pitches = pitchOf(corridor);
    let sum = 0;
    for (let k = 0; k < pitches.length; k++) sum += pitches[k];
    const back = rowV0[corridor] - (corridorD[corridor] - sum) / 2;
    let at = back;
    for (let k = 0; k < lane; k++) at -= pitches[k];
    return at - (pitches[lane] || UNLABELLED_PITCH) / 2;
  };

  const slabs: SlabLayout[] = [];
  for (let r = 0; r < rowCount; r++) {
    for (let k = 0; k < rowNodes[r].length; k++) {
      const node = rowNodes[r][k];
      const c = node.c;
      const f = faces[c.id];
      const supportRow = hasSupport && r === 0;
      const maxLines = level === 0 ? 3 : level === 1 ? 2 : 1;
      const lines = supportRow ? 0 : Math.min(maxLines, f.lines);
      const inner = node.w - 2 * FACE.padX;
      slabs.push({
        id: c.id, tier: c.tier, row: r,
        rect: { x: node.x, z: -(rowV0[r] + rowV1[r]) / 2, w: node.w, d: rowV1[r] - rowV0[r] },
        nameRole: f.role, name: f.name,
        purpose: fitText(c.purpose, inner, capEm, lines), purposeLines: lines,
        meta: fitText(f.meta, inner, capEm, 1),
        moduleStrip: c.tier === "primary" && !supportRow && level < 3,
      });
    }
  }

  // --- 8. Polylines and label positions.
  const polylines: number[][][] = [];
  for (let p = 0; p < plans.length; p++) {
    const plan = plans[p];
    const pts: number[][] = [];
    const startV = plan.exitFront ? rowV0[plan.from.row] : rowV1[plan.from.row];
    const endV = plan.enterFront ? rowV0[plan.to.row] : rowV1[plan.to.row];
    pts.push([plan.xs[0], startV]);
    for (let s = 0; s < plan.segments.length; s++) {
      const seg = plan.segments[s];
      const lv = laneV(seg.corridor, seg.lane);
      pts.push([seg.x0, lv]);
      pts.push([seg.x1, lv]);
    }
    pts.push([plan.xs[plan.xs.length - 1], endV]);
    const clean: number[][] = [];
    for (let i = 0; i < pts.length; i++) {
      const prev = clean[clean.length - 1];
      if (prev && Math.abs(prev[0] - pts[i][0]) < 1e-4 && Math.abs(prev[1] - pts[i][1]) < 1e-4) continue;
      clean.push(pts[i]);
    }
    polylines.push(clean);
  }

  // A label must not cover a line that can show with it, another label, or a slab:
  // a label on its line slides along it; a label beside a short line tries both sides.
  const placed: { p: number; x: number; v: number; w: number; d: number }[] = [];
  const clear = (p: number, x: number, v: number, w: number, d: number): boolean => {
    const x0 = x - w / 2 - 0.15, x1 = x + w / 2 + 0.15, v0 = v - d / 2 - 0.1, v1 = v + d / 2 + 0.1;
    if (x0 < -BOARD_W / 2 + 0.2 || x1 > BOARD_W / 2 - 0.2) return false;
    for (let q = 0; q < plans.length; q++) {
      if (q === p || !coVisible(plans[q].conn, plans[p].conn)) continue;
      const pts = polylines[q];
      for (let i = 1; i < pts.length; i++) {
        const sx0 = Math.min(pts[i][0], pts[i - 1][0]), sx1 = Math.max(pts[i][0], pts[i - 1][0]);
        const sv0 = Math.min(pts[i][1], pts[i - 1][1]), sv1 = Math.max(pts[i][1], pts[i - 1][1]);
        if (sx1 >= x0 && sx0 <= x1 && sv1 >= v0 && sv0 <= v1) return false;
      }
    }
    for (let k = 0; k < placed.length; k++) {
      const o = placed[k];
      if (!coVisible(plans[o.p].conn, plans[p].conn)) continue;
      if (Math.abs(o.x - x) < (o.w + w) / 2 + 0.2 && Math.abs(o.v - v) < (o.d + d) / 2 + 0.1) return false;
    }
    for (let k = 0; k < slabs.length; k++) {
      const r = slabs[k].rect;
      if (Math.abs(r.x - x) < (r.w + w) / 2 && Math.abs(-r.z - v) < (r.d + d) / 2) return false;
    }
    return true;
  };

  const links: LinkLayout[] = [];
  for (let p = 0; p < plans.length; p++) {
    const plan = plans[p];
    const seg = plan.segments[0];
    let label: LabelLayout | null = null;
    if (seg && seg.labelled) {
      const lv = laneV(seg.corridor, seg.lane);
      const w = seg.labelW, d = seg.labelD, half = w / 2;
      const candidates: number[] = [];
      const sx0 = Math.min(seg.x0, seg.x1), sx1 = Math.max(seg.x0, seg.x1);
      if (seg.labelSide === "on") {
        const lo = sx0 + half + 0.3;
        const hi = sx1 - half - 0.3;
        const want = clamp((seg.x0 + seg.x1) / 2, lo, hi);
        candidates.push(want);
        for (let step = 0.5; step <= hi - lo + 0.5; step += 0.5) {
          if (want + step <= hi) candidates.push(want + step);
          if (want - step >= lo) candidates.push(want - step);
        }
      } else {
        const x = (seg.x0 + seg.x1) / 2;
        const sides = seg.labelSide === "right" ? [1, -1] : [-1, 1];
        for (let s = 0; s < sides.length; s++) {
          for (let step = 0; step <= 4; step += 0.5) candidates.push(x + sides[s] * (0.5 + half + step));
        }
      }
      let cx = candidates[0];
      for (let k = 0; k < candidates.length; k++) {
        if (clear(p, candidates[k], lv, w, d)) {
          cx = candidates[k];
          break;
        }
      }
      placed.push({ p: p, x: cx, v: lv, w: w, d: d });
      label = { rect: { x: cx, z: -lv, w: w, d: d }, lines: seg.labelLines };
    }
    links.push({
      id: plan.conn.id, from: plan.conn.from, to: plan.conn.to, prominent: plan.conn.prominent, strength: plan.conn.strength,
      points: polylines[p].map((pt) => [pt[0], -pt[1]]), label: label,
    });
  }

  return {
    boardW: BOARD_W,
    boardD: boardD,
    frontBand: { x: 0, z: -FRONT_BAND_D / 2, w: BOARD_W - 2 * MARGIN, d: FRONT_BAND_D - 0.4 },
    slabs: slabs,
    links: links,
    offBoard: offBoard,
    unlabelled: unlabelled,
    compaction: level > 3 ? 3 : level,
  };
}

/** Lowest lane of the corridor where this segment (and its label) overlaps nothing that can show with it. */
function placeInLane(seg: Segment, corridor: Segment[][], plans: Plan[]): void {
  const span0 = Math.min(seg.x0, seg.x1);
  const span1 = Math.max(seg.x0, seg.x1);
  const reserve = (labelled: boolean): void => {
    seg.labelled = labelled;
    if (!labelled) {
      seg.lo = span0 - 0.45;
      seg.hi = span1 + 0.45;
      return;
    }
    if (span1 - span0 >= seg.labelW + 0.8) {
      seg.labelSide = "on";
      seg.lo = span0 - 0.45;
      seg.hi = span1 + 0.45;
    } else {
      // A short segment: the label stands beside the line, toward the middle of the board.
      const x = (span0 + span1) / 2;
      seg.labelSide = x <= 0 ? "right" : "left";
      if (seg.labelSide === "right") {
        seg.lo = span0 - 0.45;
        seg.hi = Math.max(span1, x + 0.5 + seg.labelW) + 0.45;
      } else {
        seg.lo = Math.min(span0, x - 0.5 - seg.labelW) - 0.45;
        seg.hi = span1 + 0.45;
      }
    }
  };
  const fits = (lane: Segment[]): boolean => {
    for (let k = 0; k < lane.length; k++) {
      const o = lane[k];
      if (o.hi < seg.lo || o.lo > seg.hi) continue;
      if (coVisible(plans[o.link].conn, plans[seg.link].conn)) return false;
    }
    return true;
  };
  const tryPlace = (): boolean => {
    for (let l = 0; l < MAX_LANES; l++) {
      if (!corridor[l]) corridor[l] = [];
      if (fits(corridor[l])) {
        seg.lane = l;
        corridor[l].push(seg);
        return true;
      }
    }
    return false;
  };
  reserve(seg.labelled);
  if (tryPlace()) return;
  // No room with a label: the line still gets drawn, its label lives in the cards.
  if (seg.labelled) {
    reserve(false);
    if (tryPlace()) return;
  }
  const extra = corridor.length;
  corridor[extra] = [seg];
  seg.lane = extra;
}

/** "Node.js · 23 files · 11 modules", "Claude Code, Codex · outside this repo". */
function metaLine(c: ArchComponent): string {
  const parts: string[] = [];
  if (c.platform) parts.push(c.platform);
  if (c.tier === "external") parts.push("outside this repo");
  else {
    if (c.fileCount > 0) parts.push(c.fileCount + (c.fileCount === 1 ? " file" : " files"));
    const modules = c.modules.length + c.moreModules;
    if (modules > 0 && c.tier === "primary") parts.push(modules + (modules === 1 ? " module" : " modules"));
  }
  return parts.join(" · ");
}

// ---- v1 fallback -----------------------------------------------------------------

export interface DistrictInfo {
  name: string;
  path: string;
  fileCount: number;
}

const V1_MAX_PRIMARY = 7;
const V1_MAX_PROMINENT = 6;

/**
 * A plain model of folders from the legacy `edges` (a bridge that only reports
 * imports and folder nesting): every folder with a relation is a part, the
 * relations are its links, each backed by the bridge's example sentence. No
 * purposes are invented. Null when there is nothing to show.
 */
export function modelFromEdges(edges: ArchitectureEdge[], resolve: (districtId: string) => DistrictInfo | null, repo: string): ArchitectureModel | null {
  const list = (edges || []).filter((e) => !!e && !!e.from && !!e.to && e.from !== e.to);
  if (list.length === 0) return null;
  const degree: { [id: string]: number } = {};
  for (let i = 0; i < list.length; i++) {
    degree[list[i].from] = (degree[list[i].from] || 0) + list[i].count;
    degree[list[i].to] = (degree[list[i].to] || 0) + list[i].count;
  }
  const ids = Object.keys(degree);
  ids.sort((a, b) => (degree[b] !== degree[a] ? degree[b] - degree[a] : a < b ? -1 : a > b ? 1 : 0));
  const primary = ids.slice(0, V1_MAX_PRIMARY);
  const folded = ids.slice(V1_MAX_PRIMARY);
  const OTHER = "s-other-folders";
  const owner = (id: string): string => (primary.indexOf(id) >= 0 ? id : OTHER);

  const components: ArchComponent[] = [];
  const blank = (id: string, name: string, purpose: string, tier: "primary" | "supporting", folders: string[], districts: string[], fileCount: number): ArchComponent => ({
    id: id, name: name, purpose: purpose,
    purposeFrom: { file: "", line: 0, excerpt: "", derived: "the folder's path; this bridge reports no purposes", by: "" },
    role: "module", tier: tier, external: false, platform: "", folders: folders, files: [], filesTruncated: 0,
    districts: districts, fileCount: fileCount, entryFiles: [], modules: [], moreModules: 0,
    incoming: [], outgoing: [], collapsedConnections: 0, evidence: [], basis: "",
  });
  for (let i = 0; i < primary.length; i++) {
    const info = resolve(primary[i]);
    const path = info ? info.path : primary[i];
    components.push(blank(primary[i], info ? info.name : primary[i], path ? "Folder " + path : "The repository's top folder", "primary", path ? [path] : [], [primary[i]], info ? info.fileCount : 0));
  }
  if (folded.length > 0) {
    const folders: string[] = [];
    let files = 0;
    for (let i = 0; i < folded.length; i++) {
      const info = resolve(folded[i]);
      folders.push(info ? info.path || info.name : folded[i]);
      files += info ? info.fileCount : 0;
    }
    components.push(blank(OTHER, "Other folders", folded.length + " more folders with relations", "supporting", folders, folded.slice(), files));
  }

  const connections: ArchConnection[] = [];
  const byKey: { [key: string]: number } = {};
  const usedIds: { [id: string]: boolean } = {};
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const from = owner(e.from);
    const to = owner(e.to);
    if (from === to) continue;
    const key = from + ">" + to + ":" + e.kind;
    if (byKey[key] !== undefined) {
      // Several folders folded into "Other folders": one link, summed.
      const prev = connections[byKey[key]];
      prev.count += e.count;
      if (prev.evidence.length < 4 && e.example) prev.evidence.push({ file: "", line: 0, excerpt: e.example });
      continue;
    }
    let id = from + ">" + to;
    if (usedIds[id]) id += ":" + e.kind;
    usedIds[id] = true;
    byKey[key] = connections.length;
    connections.push({
      id: id, from: from, to: to,
      label: e.kind === "import" ? "imports" : "is inside",
      kind: e.kind === "import" ? "imports" : "folder", basis: e.kind === "import" ? "import" : "folder",
      strength: e.kind === "import" && e.count >= 5 ? 2 : 1, count: e.count, prominent: false, also: [],
      evidence: e.example ? [{ file: "", line: 0, excerpt: e.example }] : [], labelBy: "",
    });
  }
  // The strongest links between two drawn parts show before anything is selected.
  const ranked = connections.filter((c) => c.from !== OTHER && c.to !== OTHER).slice();
  ranked.sort((a, b) => (a.kind !== b.kind ? (a.kind === "imports" ? -1 : 1) : b.count - a.count));
  for (let i = 0; i < ranked.length && i < V1_MAX_PROMINENT; i++) ranked[i].prominent = true;
  for (let i = 0; i < connections.length && i < 16; i++) {
    const c = connections[i];
    for (let k = 0; k < components.length; k++) {
      if (components[k].id === c.from) components[k].outgoing.push(c.id);
      if (components[k].id === c.to) components[k].incoming.push(c.id);
    }
  }
  return {
    version: 1, repo: repo,
    summary: primary.length + " folders with relations" + (folded.length > 0 ? " (+" + folded.length + " more)" : ""),
    headline: "",
    components: components,
    connections: connections.slice(0, 16),
    limits: {
      truncated: folded.length > 0 || connections.length > 16,
      components: { primary: primary.length, supporting: folded.length > 0 ? 1 : 0, external: 0, foldedIntoOther: folded.length },
      connections: { total: connections.length, shown: Math.min(16, connections.length), collapsed: Math.max(0, connections.length - 16) },
      filesScanned: 0, filesTooLarge: 0, agentClaims: { applied: 0, dropped: 0 },
      notScanned: "This bridge only reports imports and folder nesting between folders: no purposes, entry files or runtime links.",
      bytesTrimmed: false,
    },
  };
}
