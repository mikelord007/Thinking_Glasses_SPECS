/**
 * ThinkingGlassesGitRailway - the repository's recent Git history as a small
 * branching toy railway along the back edge of the city.
 *
 * Owns: the railway objects (raised bed, tracks, station huts, branch signs,
 * the info plate) and their hover / selection look.
 *
 * Layout (CityRoot-local cm): the bed runs along x behind the city
 * (z centred at BED_Z), oldest commit at the left, newest at the right. Lane 0
 * is the track nearest the city; further lanes step away from it (-z).
 * Stations are commits, signs are branch pointers, a diagonal track joins two
 * lanes where a line branches off or merges back.
 *
 * Expects: a parent (CityRoot), the vertex-colour material, update(dt,
 * cameraWorld) every frame, setSelected() from the owner after a pinch.
 * Must not: decide what a pinch means beyond reporting the sha.
 */

import { CanvasController } from "UIKit.lspkg/Scripts/Utility/CanvasController";
import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import { FlexAlign, FlexJustify, applyTextRole, contentHost, dynamicText, flexColumn, makeCardRect, obj } from "./UIKitHelpers";
import { MeshPart, Palette, RGBA, makeChild, mixColor } from "./Meshes/MeshKit";
import { GitCommitSpec, GitGraphEvent } from "./ThinkingGlassesProtocol";

// ---- Names -------------------------------------------------------------------
export const GitRailwayNames = {
  root: "GitRailway",
  track: "GitRailway_Track",
  stationPrefix: "Station_",
  pick: "Pick",
  signPrefix: "GitSign_",
  info: "GitRailway_Info",
  status: "GitRailway_Status",
};

// ---- Layout (CityRoot-local cm) ----------------------------------------------
const CITY_D = 25;
const BED_Z = -(CITY_D / 2 + 4.5);      // -17
const BED_X0 = -17.25;
const BED_X1 = 17.25;
const BED_TOP = 0.6;
const LANE_GAP = 1.5;
const ELEVATION_CM = 12;                 // height of the bed above the desk
const PILLAR_XS = [-15, -5, 5, 15];
const MAX_LANES = 4;
const MAX_STATIONS = 24;
const RUN_SPAN = 32;                     // stations spread over at most this much x
const RUN_CENTER_X = 0.5;                // shifted right: room for stubs / "…" at the left
const MAX_SPACING = 3.2;                 // a short history spreads out so stations are easy to pinch

const PLATFORM_HW = 0.5;
const PLATFORM_HH = 0.075;
const PLATFORM_HD = 0.45;
const HUT_BASE = PLATFORM_HH * 2;        // station-local y of the hut floor
const HUT_TOP = HUT_BASE + 0.6 + 0.14;   // roof top, station-local

const PICK_W = 1.3;
const PICK_H = 2.4;
const PICK_D = 1.3;

const SIGN_BASE_Y = 3.4;                 // CityRoot-local y of the lowest sign centre
const SIGN_TIER_STEP = 1.35;
const SIGN_TIERS = 3;
const SIGN_VIEW_DIST = 55;
const SIGN_CHAR_W = 0.25;
const SIGN_LINE_H = 0.55;

const INFO_W = 15;
const INFO_H = 1.9;
const INFO_Y = 8.0;
const INFO_VIEW_DIST = 70;

const STATUS_Y = 2.0;

const HOVER_SCALE = 1.18;
const SELECTED_SCALE = 1.1;
const SCALE_EASE = 10;

const PLATE_FILL = new vec4(0.05, 0.14, 0.3, 0.86);
const PLATE_BORDER = new vec4(0.85, 0.94, 1.0, 0.55);
const PLATE_TEXT = new vec4(1, 1, 1, 1);

const BED_COLOR: RGBA = [0.5, 0.58, 0.72, 1];
const BALLAST_COLOR: RGBA = [0.64, 0.7, 0.8, 1];
const RAIL_COLOR: RGBA = [0.93, 0.95, 1.0, 1];
const PLATFORM_COLOR: RGBA = [0.78, 0.84, 0.93, 1];
const WALL_COLOR: RGBA = Palette.white;
const LANE_COLORS: RGBA[] = [Palette.skyBlue, Palette.mint, Palette.coral, [0.86, 0.62, 1.0, 1]];

interface Station {
  sha: string;
  short: string;
  index: number;
  obj: SceneObject;
  part: MeshPart;
  wallsFirst: number;
  hovered: boolean;
  scale: number;
}

interface Plate {
  root: SceneObject;
  text: Text;
}

export class ThinkingGlassesGitRailway {
  onStationPinched: ((sha: string) => void) | null = null;

  private parent: SceneObject;
  private material: Material;
  private root: SceneObject;
  private graph: GitGraphEvent | null = null;
  private commits: GitCommitSpec[] = [];
  private stations: Station[] = [];
  private plates: SceneObject[] = [];     // billboarded each frame
  private built: SceneObject[] = [];      // destroyed on rebuild
  private signTexts: string[] = [];
  private mergeCount = 0;
  private info: Plate | null = null;
  private selected = "";
  private stationX: number[] = [];
  private stationZ: number[] = [];

  constructor(parent: SceneObject, material: Material) {
    this.parent = parent;
    this.material = material;
    this.root = makeChild(parent, GitRailwayNames.root);
    // An elevated line: the bed rides above the back row's skyline and name plates,
    // so a seated viewer sees every station over the city.
    this.root.getTransform().setLocalPosition(new vec3(0, ELEVATION_CM, 0));
    this.buildViaduct(material);
    this.root.enabled = false;
  }

  /** Pillars from the desk up to the bed, so the line reads as a viaduct and not as floating track. */
  private buildViaduct(material: Material): void {
    const part = new MeshPart();
    for (let i = 0; i < PILLAR_XS.length; i++) {
      part.box(PILLAR_XS[i], -ELEVATION_CM / 2, -17, 0.35, ELEVATION_CM / 2, 0.35, Palette.white);
      part.box(PILLAR_XS[i], -0.15, -17, 0.9, 0.15, 0.6, Palette.white);
    }
    part.attachTo(makeChild(this.root, "GitRailway_Viaduct"), material);
  }

  setGraph(e: GitGraphEvent): void {
    this.clear();
    this.graph = e;
    if (e.state === "no-git") {
      this.addStatusSign("No Git history");
    } else if (e.state === "unborn" || !e.commits || e.commits.length === 0) {
      this.buildBed(1);
      this.addStatusSign("No commits yet");
    } else {
      this.buildRailway(e);
    }
    this.info = this.makePlate(GitRailwayNames.info, INFO_W, INFO_H, INFO_VIEW_DIST);
    this.info.root.enabled = false;
    this.setLayer(this.root, this.root.layer);

    const keep = this.selected;
    this.selected = "";
    this.setSelected(keep && this.findStation(keep) ? keep : "");
  }

  /**
   * The city's depth (CityRoot-local cm; 25 on the desk). The line keeps the same
   * distance behind the back edge on a deeper (Enlarged) city; it grows with
   * CityRoot's scale like everything else under it.
   */
  setCityDepth(depthCm: number): void {
    if (isNull(this.root)) return;
    this.root.getTransform().setLocalPosition(new vec3(0, ELEVATION_CM, -(depthCm - CITY_D) / 2));
  }

  setVisible(visible: boolean): void {
    if (!isNull(this.root)) this.root.enabled = visible;
  }

  isVisible(): boolean {
    return !isNull(this.root) && this.root.enabled;
  }

  setSelected(sha: string): void {
    const want = sha && this.findStation(sha) ? sha : "";
    if (want === this.selected && this.info && (this.info.root.enabled === (want !== ""))) return;
    const prev = this.findStation(this.selected);
    if (prev) this.recolorWalls(prev, WALL_COLOR);
    this.selected = want;
    const st = this.findStation(want);
    if (st) this.recolorWalls(st, Palette.amberGlow);

    if (!this.info) return;
    const c = this.getCommit(want);
    if (!st || !c) {
      this.info.root.enabled = false;
      this.info.text.text = "";
      return;
    }
    this.info.text.text = this.infoText(c);
    const halfRoom = BED_X1 - INFO_W / 2;
    const x = Math.max(-halfRoom, Math.min(halfRoom, this.stationX[st.index]));
    this.info.root.getTransform().setLocalPosition(new vec3(x, INFO_Y, BED_Z));
    this.info.root.enabled = true;
  }

  getSelected(): string {
    return this.selected;
  }

  getCommit(sha: string): GitCommitSpec | null {
    if (!sha) return null;
    for (let i = 0; i < this.commits.length; i++) if (this.commits[i].sha === sha) return this.commits[i];
    return null;
  }

  getStationCount(): number {
    return this.stations.length;
  }

  getMergeCount(): number {
    return this.mergeCount;
  }

  getSignTexts(): string[] {
    return this.signTexts.slice();
  }

  getInfoText(): string {
    if (!this.info || isNull(this.info.root) || !this.info.root.enabled) return "";
    return this.info.text.text;
  }

  update(dt: number, cameraWorld: vec3): void {
    if (isNull(this.root) || !this.root.enabled) return;
    const step = Math.max(0, Math.min(dt, 0.1));
    for (let i = 0; i < this.stations.length; i++) {
      const st = this.stations[i];
      if (isNull(st.obj)) continue;
      const target = st.hovered ? HOVER_SCALE : st.sha === this.selected ? SELECTED_SCALE : 1;
      if (Math.abs(target - st.scale) < 0.001) continue;
      st.scale += (target - st.scale) * Math.min(1, step * SCALE_EASE);
      st.obj.getTransform().setLocalScale(new vec3(st.scale, st.scale, st.scale));
    }
    for (let i = 0; i < this.plates.length; i++) {
      const p = this.plates[i];
      if (isNull(p) || !p.enabled) continue;
      const tr = p.getTransform();
      const dir = cameraWorld.sub(tr.getWorldPosition());
      if (dir.length > 0.0001) tr.setWorldRotation(quat.lookAt(dir.normalize(), vec3.up()));
    }
  }

  destroy(): void {
    this.clear();
    if (!isNull(this.root)) this.root.destroy();
    this.onStationPinched = null;
  }

  // ---- Build -------------------------------------------------------------------

  private clear(): void {
    for (let i = 0; i < this.built.length; i++) if (!isNull(this.built[i])) this.built[i].destroy();
    this.built = [];
    this.stations = [];
    this.plates = [];
    this.signTexts = [];
    this.mergeCount = 0;
    this.commits = [];
    this.stationX = [];
    this.stationZ = [];
    this.info = null;
  }

  private laneCountFor(e: GitGraphEvent, list: GitCommitSpec[]): number {
    let maxLane = 0;
    for (let i = 0; i < list.length; i++) maxLane = Math.max(maxLane, list[i].lane);
    return Math.max(1, Math.min(MAX_LANES, Math.max(e.lanes || 1, maxLane + 1)));
  }

  private laneZ(lane: number, laneCount: number): number {
    const l = Math.max(0, Math.min(laneCount - 1, lane));
    return BED_Z + ((laneCount - 1) * LANE_GAP) / 2 - l * LANE_GAP;
  }

  private bedPart(laneCount: number): MeshPart {
    const part = new MeshPart();
    const hd = ((laneCount - 1) * LANE_GAP) / 2 + 0.9;
    part.box((BED_X0 + BED_X1) / 2, BED_TOP / 2, BED_Z, (BED_X1 - BED_X0) / 2, BED_TOP / 2, hd, BED_COLOR);
    return part;
  }

  private buildBed(laneCount: number): void {
    const o = this.track();
    this.bedPart(laneCount).attachTo(o, this.material);
  }

  private track(): SceneObject {
    const o = makeChild(this.root, GitRailwayNames.track);
    this.built.push(o);
    return o;
  }

  private buildRailway(e: GitGraphEvent): void {
    // Newest first; keep the newest MAX_STATIONS, unique by sha.
    const seen: { [sha: string]: number } = {};
    const list: GitCommitSpec[] = [];
    const sorted = e.commits.slice().sort((a, b) => a.row - b.row);
    for (let i = 0; i < sorted.length && list.length < MAX_STATIONS; i++) {
      const c = sorted[i];
      if (!c || !c.sha || seen[c.sha] !== undefined) continue;
      seen[c.sha] = list.length;
      list.push(c);
    }
    this.commits = list;
    const n = list.length;
    const laneCount = this.laneCountFor(e, list);
    const spacing = Math.min(MAX_SPACING, RUN_SPAN / Math.max(1, n - 1));
    for (let i = 0; i < n; i++) {
      this.stationX.push(RUN_CENTER_X + ((n - 1) * spacing) / 2 - i * spacing);
      this.stationZ.push(this.laneZ(list[i].lane, laneCount));
    }

    const part = this.bedPart(laneCount);

    // Tracks: one segment per (child, parent in window); a stub per parent outside it.
    for (let i = 0; i < n; i++) {
      const c = list[i];
      const all = this.allParents(c);
      const shown = this.shownParents(c);
      let inWindow = 0;
      for (let k = 0; k < shown.length; k++) {
        const j = seen[shown[k]];
        if (j === undefined) continue;
        inWindow++;
        const laneHi = Math.max(list[i].lane, list[j].lane);
        const col = this.trackColor(laneHi);
        this.trackSegment(part, this.stationX[j], this.stationZ[j], this.stationX[i], this.stationZ[i], col, col);
      }
      if (inWindow >= 2) this.mergeCount++;
      let outside = false;
      for (let k = 0; k < all.length; k++) if (seen[all[k]] === undefined) outside = true;
      if (outside) {
        const x = this.stationX[i];
        const z = this.stationZ[i];
        const len = Math.min(1.3, x - BED_X0 - 0.1);
        if (len > 0.2) this.trackSegment(part, x - len, z, x, z, BED_COLOR, this.trackColor(c.lane));
      }
    }

    // Truncated: a "…" of three little blocks and a buffer stop at the left end.
    if (e.truncated) {
      const z0 = this.laneZ(0, laneCount);
      const xl = BED_X0 + 0.35;
      part.box(xl, BED_TOP + 0.25, z0, 0.12, 0.25, 0.45, Palette.coral);
      for (let d = 0; d < 3; d++) part.box(xl + 0.4 + d * 0.3, BED_TOP + 0.08, z0 + 0.6, 0.06, 0.06, 0.06, Palette.white);
    }

    // Platforms.
    for (let i = 0; i < n; i++) {
      part.box(this.stationX[i], BED_TOP + PLATFORM_HH, this.stationZ[i], PLATFORM_HW, PLATFORM_HH, PLATFORM_HD, PLATFORM_COLOR);
    }

    // Signs (posts go into the static mesh).
    this.buildSigns(e, list, part);

    part.attachTo(this.track(), this.material);

    for (let i = 0; i < n; i++) this.buildStation(list[i], i);
  }

  private buildStation(c: GitCommitSpec, index: number): void {
    const o = makeChild(this.root, GitRailwayNames.stationPrefix + (c.short || c.sha.substring(0, 7)));
    o.getTransform().setLocalPosition(new vec3(this.stationX[index], BED_TOP, this.stationZ[index]));
    this.built.push(o);

    const part = new MeshPart();
    const wallsFirst = part.box(0, HUT_BASE + 0.3, 0, 0.3, 0.3, 0.25, WALL_COLOR);
    const laneCol = LANE_COLORS[Math.min(LANE_COLORS.length - 1, c.lane)];
    part.box(0, HUT_BASE + 0.67, 0, 0.38, 0.07, 0.33, laneCol);
    part.box(0, HUT_BASE + 0.18, 0.255, 0.09, 0.18, 0.01, mixColor(laneCol, Palette.white, 0.3)); // door
    if (c.isHead) {
      // HEAD: a tall pole with an amber flag and lamp.
      part.box(0.44, HUT_BASE + 0.6, 0, 0.03, 0.6, 0.03, Palette.paleGrey);
      part.box(0.6, HUT_BASE + 1.05, 0, 0.16, 0.12, 0.02, Palette.amber);
      part.box(0.44, HUT_BASE + 1.24, 0, 0.07, 0.07, 0.07, Palette.amberGlow);
    }
    part.attachTo(o, this.material);

    const pick = makeChild(o, GitRailwayNames.pick);
    pick.getTransform().setLocalPosition(new vec3(0, PICK_H / 2, 0));
    const collider = pick.createComponent("Physics.ColliderComponent") as ColliderComponent;
    const shape = Shape.createBoxShape();
    shape.size = new vec3(PICK_W, PICK_H, PICK_D);
    collider.shape = shape;
    const interactable = pick.createComponent(Interactable.getTypeName()) as Interactable;

    const st: Station = { sha: c.sha, short: c.short, index: index, obj: o, part: part, wallsFirst: wallsFirst, hovered: false, scale: 1 };
    interactable.onTriggerEnd.add(() => {
      if (this.onStationPinched) this.onStationPinched(c.sha);
    });
    interactable.onHoverEnter.add(() => {
      st.hovered = true;
    });
    interactable.onHoverExit.add(() => {
      st.hovered = false;
    });
    this.stations.push(st);
  }

  private buildSigns(e: GitGraphEvent, list: GitCommitSpec[], part: MeshPart): void {
    // Walk left to right (oldest first) and stack signs into tiers so neighbours do not overlap.
    const tierRight: number[] = [];
    for (let t = 0; t < SIGN_TIERS; t++) tierRight.push(-Infinity);
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      const lines = this.signLines(c, e);
      if (lines.length === 0) continue;
      let maxChars = 0;
      for (let k = 0; k < lines.length; k++) maxChars = Math.max(maxChars, lines[k].length);
      const w = Math.max(2.4, 0.8 + maxChars * SIGN_CHAR_W);
      const h = 0.35 + lines.length * SIGN_LINE_H;
      const x = this.stationX[i];
      let tier = -1;
      for (let t = 0; t < SIGN_TIERS; t++) {
        if (x - w / 2 > tierRight[t] + 0.2) {
          tier = t;
          break;
        }
      }
      if (tier < 0) {
        tier = 0;
        for (let t = 1; t < SIGN_TIERS; t++) if (tierRight[t] < tierRight[tier]) tier = t;
      }
      tierRight[tier] = x + w / 2;
      const y = SIGN_BASE_Y + tier * SIGN_TIER_STEP;
      const z = this.stationZ[i];

      const text = lines.join("\n");
      const plate = this.makePlate(GitRailwayNames.signPrefix + (c.short || c.sha.substring(0, 7)), w, h, SIGN_VIEW_DIST);
      plate.text.text = text;
      plate.root.getTransform().setLocalPosition(new vec3(x, y, z));
      this.signTexts.push(text);

      // Post from the hut roof up to the sign's lower edge (behind the hut, so it does not hide it).
      const y0 = BED_TOP + HUT_TOP;
      const y1 = y - h / 2;
      if (y1 > y0) part.box(x, (y0 + y1) / 2, z - 0.3, 0.04, (y1 - y0) / 2, 0.04, Palette.paleGrey);
    }
  }

  private signLines(c: GitCommitSpec, e: GitGraphEvent): string[] {
    const lines: string[] = [];
    if (c.isHead && e.detached) lines.push("HEAD (detached)");
    const refs = c.refs || [];
    for (let k = 0; k < refs.length && lines.length < 2; k++) {
      let r = (refs[k] || "").trim();
      if (r.indexOf("HEAD -> ") === 0) r = r.substring(8);
      if (!r || r === "HEAD") continue;
      if (r.length > 14) r = r.substring(0, 13) + "…";
      if (lines.indexOf(r) < 0) lines.push(r);
    }
    return lines;
  }

  private addStatusSign(text: string): void {
    const w = Math.max(3, 0.8 + text.length * SIGN_CHAR_W);
    const plate = this.makePlate(GitRailwayNames.status, w, 0.35 + SIGN_LINE_H, SIGN_VIEW_DIST);
    plate.text.text = text;
    plate.root.getTransform().setLocalPosition(new vec3(0, STATUS_Y, BED_Z));
    this.signTexts.push(text);
  }

  private makePlate(name: string, w: number, h: number, viewDist: number): Plate {
    const root = makeChild(this.root, name);
    new CanvasController(root).ensure(new vec2(w, h));
    const plate = makeCardRect(obj(root, "Plate"), w, h, { color: PLATE_FILL, border: true, cornerRadius: Math.min(0.5, h / 2) });
    plate.borderSize = 0.06;
    plate.borderColor = PLATE_BORDER;
    plate.initialize();
    const col = flexColumn(contentHost(root), w, h, { justify: FlexJustify.Center, align: FlexAlign.Center });
    const text = dynamicText(col, "", "Caption", w - 0.5, h, PLATE_TEXT);
    applyTextRole(text, "Caption", viewDist);
    text.horizontalOverflow = HorizontalOverflow.Shrink;
    this.built.push(root);
    this.plates.push(root);
    return { root: root, text: text };
  }

  // ---- Geometry helpers --------------------------------------------------------

  /** Ballast strip plus two rails from (x0,z0) to (x1,z1) on top of the bed; colours fade c0 -> c1. */
  private trackSegment(part: MeshPart, x0: number, z0: number, x1: number, z1: number, c0: RGBA, c1: RGBA): void {
    const b0 = mixColor(BALLAST_COLOR, c0, 0.25);
    const b1 = mixColor(BALLAST_COLOR, c1, 0.25);
    this.strip(part, x0, z0, x1, z1, 0, BED_TOP, 0.7, 0.04, b0, b1);
    const r0 = mixColor(RAIL_COLOR, c0, 0.45);
    const r1 = mixColor(RAIL_COLOR, c1, 0.45);
    this.strip(part, x0, z0, x1, z1, -0.2, BED_TOP + 0.04, 0.08, 0.08, r0, r1);
    this.strip(part, x0, z0, x1, z1, 0.2, BED_TOP + 0.04, 0.08, 0.08, r0, r1);
  }

  /**
   * An oriented box strip (top + two sides) along a segment, offset sideways by
   * `off`, from y = base to base + height; vertex colours run c0 (start) -> c1 (end).
   */
  private strip(
    part: MeshPart, x0: number, z0: number, x1: number, z1: number,
    off: number, base: number, width: number, height: number, c0: RGBA, c1: RGBA
  ): void {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.sqrt(dx * dx + dz * dz);
    if (len < 1e-4) return;
    const ux = dx / len, uz = dz / len;
    const vx = -uz, vz = ux;                // u x up: right-handed side vector
    const ax = x0 + vx * off, az = z0 + vz * off;
    const hw = width / 2;
    const top = base + height;
    const P = (a: number, b: number, y: number): number[] => [ax + ux * a + vx * b, y, az + uz * a + vz * b];
    // Top (+Y)
    this.quad2(part, P(0, -hw, top), P(0, hw, top), P(len, hw, top), P(len, -hw, top), [0, 1, 0], c0, c0, c1, c1);
    // +v side
    this.quad2(part, P(0, hw, base), P(len, hw, base), P(len, hw, top), P(0, hw, top), [vx, 0, vz], c0, c1, c1, c0);
    // -v side
    this.quad2(part, P(len, -hw, base), P(0, -hw, base), P(0, -hw, top), P(len, -hw, top), [-vx, 0, -vz], c1, c0, c0, c1);
  }

  private quad2(
    part: MeshPart, p0: number[], p1: number[], p2: number[], p3: number[], n: number[],
    k0: RGBA, k1: RGBA, k2: RGBA, k3: RGBA
  ): void {
    const a = part.vertex(p0[0], p0[1], p0[2], n[0], n[1], n[2], k0);
    part.vertex(p1[0], p1[1], p1[2], n[0], n[1], n[2], k1);
    part.vertex(p2[0], p2[1], p2[2], n[0], n[1], n[2], k2);
    part.vertex(p3[0], p3[1], p3[2], n[0], n[1], n[2], k3);
    part.indices.push(a, a + 1, a + 2, a, a + 2, a + 3);
  }

  // ---- Small helpers -----------------------------------------------------------

  private trackColor(lane: number): RGBA {
    return LANE_COLORS[Math.max(0, Math.min(LANE_COLORS.length - 1, lane))];
  }

  /** Parents to draw tracks to (inside the window). Uses `parentsShown` when the data carries it. */
  private shownParents(c: GitCommitSpec): string[] {
    const ps = (c as GitCommitSpec & { parentsShown?: string[] }).parentsShown;
    return Array.isArray(ps) ? ps : c.parents || [];
  }

  /** Every parent the commit has (some may be outside the window). */
  private allParents(c: GitCommitSpec): string[] {
    return c.parents || [];
  }

  private infoText(c: GitCommitSpec): string {
    let subject = c.subject || "";
    if (subject.length > 40) subject = subject.substring(0, 39) + "…";
    const files = c.files ? c.files.length : 0;
    const shownInWindow = this.shownParents(c).filter((p) => this.getCommit(p) !== null).length;
    const second = files === 0 && (c.isMerge || shownInWindow >= 2)
      ? "merge of 2 lines"
      : files + " files in the city";
    return (c.short || c.sha.substring(0, 7)) + "  " + subject + "\n" + second;
  }

  private findStation(sha: string): Station | null {
    if (!sha) return null;
    for (let i = 0; i < this.stations.length; i++) if (this.stations[i].sha === sha) return this.stations[i];
    return null;
  }

  private recolorWalls(st: Station, c: RGBA): void {
    if (isNull(st.obj)) return;
    st.part.recolorRange(st.wallsFirst, 24, c);
  }

  private setLayer(parent: SceneObject, layer: LayerSet): void {
    for (let i = 0; i < parent.getChildrenCount(); i++) {
      const child = parent.getChild(i);
      child.layer = layer;
      this.setLayer(child, layer);
    }
  }
}
