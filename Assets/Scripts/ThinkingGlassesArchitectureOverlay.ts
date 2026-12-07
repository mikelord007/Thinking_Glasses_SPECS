/**
 * ThinkingGlassesArchitectureOverlay - the relations between districts, drawn
 * as a layer over the city while the Architecture control is on.
 *
 * Owns: the hint markers (a small amber ring over every district that has at
 * least one relation), the at-most-two link arcs of the chosen district with
 * their label plates, and the "No verified links" notice.
 *
 * Two kinds of link, told apart without colour alone:
 *  - verified import: solid, thicker, amber, arrowhead on the imported district.
 *  - folder relation: dashed, thinner, pale blue, no arrowhead.
 *
 * Geometry is rebuilt only when the selection, the edges, the active state or
 * the resolver's positions change (`refresh`). Per frame, labels billboard and
 * hint rings bob gently.
 *
 * Expects: a parent in city-local cm (CityRoot), the vertex-colour material, a
 * resolver for district positions/names, and update(dt, cameraWorld) per frame.
 * Must not: touch the city itself, or decide what a pinch means.
 */

import { CanvasController } from "UIKit.lspkg/Scripts/Utility/CanvasController";
import { FlexAlign, FlexJustify, applyTextRole, contentHost, dynamicText, flexColumn, makeCardRect, obj } from "./UIKitHelpers";
import { MeshPart, RGBA, makeChild, sphereProfile, torusProfile } from "./Meshes/MeshKit";
import { ArchitectureEdge } from "./ThinkingGlassesProtocol";

export type ArchEdge = ArchitectureEdge;

export interface ShownLink {
  from: string;
  to: string;
  kind: "import" | "folder";
  label: string;
}

type Resolver = (districtId: string) => { top: vec3; name: string } | null;
type P3 = [number, number, number];

const MAX_LINKS = 2;
const ARC_SEGMENTS = 10;
const DASH_COUNT = 18;
const DASH_DUTY = 0.55;
const ARC_MIN_PEAK = 10;        // cm: the arc's middle clears the skyline
const ARC_MIN_LIFT = 2.5;       // cm above the higher endpoint
const ARC_PAIR_EXTRA = 3;       // cm: a second link between the same pair rides higher
const END_LIFT = 0.6;           // cm: arcs start/end a little above the anchors
const IMPORT_HALF_W = 0.12;
const FOLDER_HALF_W = 0.065;
const ARROW_LEN = 1.3;
const ARROW_HALF = 0.42;
const LABEL_W = 8.4;
const LABEL_H = 1.3;
const LABEL_RADIUS = 0.55;
const LABEL_LIFT = 1.1;
const NOTICE_LIFT = 2.0;
const VIEW_DIST = 78;
const HINT_LIFT = 1.6;
const HINT_RING_R = 0.75;
const HINT_TUBE_R = 0.12;
const HINT_DOT_R = 0.22;
const HINT_BOB = 0.18;
const HINT_BOB_SPEED = 2.2;

const IMPORT_COLOR: RGBA = [1.0, 0.72, 0.18, 1];
const FOLDER_COLOR: RGBA = [0.62, 0.84, 1.0, 1];
const HINT_COLOR: RGBA = [1.0, 0.8, 0.3, 1];
const IMPORT_FILL = new vec4(0.22, 0.13, 0.02, 0.88);
const IMPORT_BORDER = new vec4(1.0, 0.78, 0.3, 0.8);
const FOLDER_FILL = new vec4(0.05, 0.14, 0.3, 0.86);
const FOLDER_BORDER = new vec4(0.7, 0.88, 1.0, 0.7);
const NOTICE_FILL = new vec4(0.08, 0.09, 0.1, 0.82);
const NOTICE_BORDER = new vec4(0.85, 0.9, 1.0, 0.5);
const LABEL_TEXT = new vec4(1, 1, 1, 1);

interface Plate {
  root: SceneObject;
  text: Text;
}

interface Hint {
  id: string;
  obj: SceneObject;
  base: vec3;
}

// ---- small vector helpers on number triples ---------------------------------

function v3(p: vec3): P3 { return [p.x, p.y, p.z]; }
function add(a: P3, b: P3): P3 { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function sub(a: P3, b: P3): P3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function mul(a: P3, s: number): P3 { return [a[0] * s, a[1] * s, a[2] * s]; }
function dot(a: P3, b: P3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a: P3, b: P3): P3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function len(a: P3): number { return Math.sqrt(dot(a, a)); }
function norm(a: P3): P3 {
  const l = len(a);
  return l > 1e-9 ? mul(a, 1 / l) : [0, 1, 0];
}

/** Quad with outward winding decided by a point known to be inside the solid. */
function faceAuto(part: MeshPart, p: P3[], inside: P3, c: RGBA): void {
  let n = norm(cross(sub(p[1], p[0]), sub(p[2], p[0])));
  const centre = mul(add(add(p[0], p[1]), add(p[2], p[3])), 0.25);
  if (dot(n, sub(centre, inside)) < 0) {
    p = [p[0], p[3], p[2], p[1]];
    n = mul(n, -1);
  }
  part.quad(p[0], p[1], p[2], p[3], n, c);
}

/** Triangle with outward winding decided by an inside point. */
function triAuto(part: MeshPart, a: P3, b: P3, d: P3, inside: P3, c: RGBA): void {
  let n = norm(cross(sub(b, a), sub(d, a)));
  let p1 = b, p2 = d;
  const centre = mul(add(add(a, b), d), 1 / 3);
  if (dot(n, sub(centre, inside)) < 0) {
    p1 = d;
    p2 = b;
    n = mul(n, -1);
  }
  const i = part.vertex(a[0], a[1], a[2], n[0], n[1], n[2], c);
  part.vertex(p1[0], p1[1], p1[2], n[0], n[1], n[2], c);
  part.vertex(p2[0], p2[1], p2[2], n[0], n[1], n[2], c);
  part.indices.push(i, i + 1, i + 2);
}

/** A frame (side, up) perpendicular to direction d. */
function frameFor(d: P3): { s: P3; u: P3 } {
  let s = cross(d, [0, 1, 0]);
  if (len(s) < 1e-4) s = cross(d, [1, 0, 0]);
  s = norm(s);
  const u = norm(cross(s, d));
  return { s: s, u: u };
}

/** Square-section bar from a to b (half width hw), oriented along a->b. */
function bar(part: MeshPart, a: P3, b: P3, hw: number, c: RGBA): void {
  const d0 = sub(b, a);
  if (len(d0) < 1e-4) return;
  const d = norm(d0);
  const f = frameFor(d);
  const s = mul(f.s, hw), u = mul(f.u, hw);
  const corner = (base: P3, ks: number, ku: number): P3 => add(add(base, mul(s, ks)), mul(u, ku));
  const a00 = corner(a, -1, -1), a10 = corner(a, 1, -1), a11 = corner(a, 1, 1), a01 = corner(a, -1, 1);
  const b00 = corner(b, -1, -1), b10 = corner(b, 1, -1), b11 = corner(b, 1, 1), b01 = corner(b, -1, 1);
  const mid = mul(add(a, b), 0.5);
  faceAuto(part, [a10, b10, b11, a11], mid, c);  // +s
  faceAuto(part, [a00, a01, b01, b00], mid, c);  // -s
  faceAuto(part, [a01, a11, b11, b01], mid, c);  // +u
  faceAuto(part, [a00, b00, b10, a10], mid, c);  // -u
  faceAuto(part, [a00, a10, a11, a01], mid, c);  // cap a
  faceAuto(part, [b00, b01, b11, b10], mid, c);  // cap b
}

/** Square pyramid: base centred on `base`, apex at `tip`. */
function arrowHead(part: MeshPart, base: P3, tip: P3, half: number, c: RGBA): void {
  const d = norm(sub(tip, base));
  const f = frameFor(d);
  const k: P3[] = [
    add(add(base, mul(f.s, -half)), mul(f.u, -half)),
    add(add(base, mul(f.s, half)), mul(f.u, -half)),
    add(add(base, mul(f.s, half)), mul(f.u, half)),
    add(add(base, mul(f.s, -half)), mul(f.u, half)),
  ];
  const inside = add(base, mul(sub(tip, base), 0.25));
  for (let i = 0; i < 4; i++) triAuto(part, k[i], k[(i + 1) % 4], tip, inside, c);
  faceAuto(part, [k[0], k[1], k[2], k[3]], inside, c);
}

export class ThinkingGlassesArchitectureOverlay {
  private parent: SceneObject;
  private material: Material;
  private root: SceneObject;
  private resolve: Resolver | null = null;
  private edges: ArchitectureEdge[] = [];
  private active = false;
  private selected = "";

  private linkObjs: SceneObject[] = [];
  private labels: Plate[] = [];
  private notice: Plate | null = null;
  private hints: Hint[] = [];
  private shown: ShownLink[] = [];
  private noticeText = "";
  private time = 0;

  constructor(parent: SceneObject, material: Material) {
    this.parent = parent;
    this.material = material;
    this.root = makeChild(parent, "ArchitectureOverlay");
    this.root.enabled = false;
  }

  setResolver(resolve: Resolver): void {
    this.resolve = resolve;
    this.rebuild();
  }

  setEdges(edges: ArchEdge[]): void {
    this.edges = (edges || []).filter((e) => !!e && !!e.from && !!e.to && e.from !== e.to);
    this.rebuild();
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.rebuild();
  }

  isActive(): boolean {
    return this.active;
  }

  /** "" clears the selection. */
  selectDistrict(districtId: string): void {
    const id = districtId || "";
    if (this.selected === id) return;
    this.selected = id;
    this.rebuild();
  }

  getSelectedDistrict(): string {
    return this.selected;
  }

  /** Positions may have changed: rebuild everything from the resolver. */
  refresh(): void {
    this.rebuild();
  }

  getShownLinks(): ShownLink[] {
    return this.shown.map((l) => ({ from: l.from, to: l.to, kind: l.kind, label: l.label }));
  }

  getHintDistricts(): string[] {
    return this.hints.map((h) => h.id);
  }

  getNoticeText(): string {
    return this.noticeText;
  }

  update(dt: number, cameraWorld: vec3): void {
    if (!this.active || isNull(this.root)) return;
    this.time += Math.max(0, Math.min(dt, 0.1));

    for (let i = 0; i < this.hints.length; i++) {
      const h = this.hints[i];
      if (isNull(h.obj)) continue;
      const bob = Math.sin(this.time * HINT_BOB_SPEED + i * 0.9) * HINT_BOB;
      h.obj.getTransform().setLocalPosition(new vec3(h.base.x, h.base.y + bob, h.base.z));
    }

    for (let i = 0; i < this.labels.length; i++) this.billboard(this.labels[i], cameraWorld);
    if (this.notice) this.billboard(this.notice, cameraWorld);
  }

  destroy(): void {
    this.clear();
    if (!isNull(this.root)) this.root.destroy();
  }

  // ---- Private ---------------------------------------------------------------

  private billboard(plate: Plate, cameraWorld: vec3): void {
    if (isNull(plate.root)) return;
    const tr = plate.root.getTransform();
    const dir = cameraWorld.sub(tr.getWorldPosition());
    if (dir.length > 0.0001) tr.setWorldRotation(quat.lookAt(dir.normalize(), vec3.up()));
  }

  private clear(): void {
    for (let i = 0; i < this.linkObjs.length; i++) if (!isNull(this.linkObjs[i])) this.linkObjs[i].destroy();
    for (let i = 0; i < this.labels.length; i++) if (!isNull(this.labels[i].root)) this.labels[i].root.destroy();
    for (let i = 0; i < this.hints.length; i++) if (!isNull(this.hints[i].obj)) this.hints[i].obj.destroy();
    if (this.notice && !isNull(this.notice.root)) this.notice.root.destroy();
    this.linkObjs = [];
    this.labels = [];
    this.hints = [];
    this.notice = null;
    this.shown = [];
    this.noticeText = "";
  }

  private lookup(id: string): { top: vec3; name: string } | null {
    if (!this.resolve) return null;
    try {
      return this.resolve(id);
    } catch (e) {
      return null;
    }
  }

  private rebuild(): void {
    if (isNull(this.root)) return;
    this.clear();
    this.root.enabled = this.active;
    if (!this.active || !this.resolve) return;

    // Only edges whose two ends are both in the city exist for the overlay.
    const live: ArchitectureEdge[] = [];
    for (let i = 0; i < this.edges.length; i++) {
      const e = this.edges[i];
      if (this.lookup(e.from) && this.lookup(e.to)) live.push(e);
    }

    if (!this.selected) {
      this.buildHints(live);
      return;
    }

    const here = this.lookup(this.selected);
    if (!here) return;

    const touching = live.filter((e) => e.from === this.selected || e.to === this.selected);
    touching.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "import" ? -1 : 1;
      if (a.count !== b.count) return b.count - a.count;
      const oa = a.from === this.selected ? a.to : a.from;
      const ob = b.from === this.selected ? b.to : b.from;
      return oa < ob ? -1 : oa > ob ? 1 : 0;
    });

    if (touching.length === 0) {
      this.noticeText = "No verified links";
      this.notice = this.makePlate("ArchNotice", this.noticeText, NOTICE_FILL, NOTICE_BORDER);
      const t = here.top;
      this.notice.root.getTransform().setLocalPosition(new vec3(t.x, t.y + NOTICE_LIFT, t.z));
      return;
    }

    const pairsDrawn: string[] = [];
    for (let i = 0; i < touching.length && i < MAX_LINKS; i++) {
      const e = touching[i];
      const a = this.lookup(e.from);
      const b = this.lookup(e.to);
      if (!a || !b) continue;
      const pairKey = e.from < e.to ? e.from + "|" + e.to : e.to + "|" + e.from;
      const extra = pairsDrawn.indexOf(pairKey) >= 0 ? ARC_PAIR_EXTRA : 0;
      pairsDrawn.push(pairKey);

      const otherName = e.from === this.selected ? b.name : a.name;
      const label = this.labelFor(e, otherName);
      const idx = this.linkObjs.length;
      const mid = this.buildLink(idx, e.kind, v3(a.top), v3(b.top), extra);

      const plate = this.makePlate(
        "ArchLabel_" + idx, label,
        e.kind === "import" ? IMPORT_FILL : FOLDER_FILL,
        e.kind === "import" ? IMPORT_BORDER : FOLDER_BORDER
      );
      plate.root.getTransform().setLocalPosition(new vec3(mid[0], mid[1] + LABEL_LIFT, mid[2]));
      this.labels.push(plate);
      this.shown.push({ from: e.from, to: e.to, kind: e.kind, label: label });
    }
  }

  private labelFor(e: ArchitectureEdge, otherName: string): string {
    const chosenIsFrom = e.from === this.selected;
    if (e.kind === "import") {
      const times = e.count > 1 ? " ×" + e.count : "";
      return (chosenIsFrom ? "imports " : "used by ") + otherName + times;
    }
    return (chosenIsFrom ? "inside " : "contains ") + otherName;
  }

  /** Builds "ArchLink_<idx>" from edge.from (a) to edge.to (b); returns the arc's midpoint. */
  private buildLink(idx: number, kind: "import" | "folder", aTop: P3, bTop: P3, extra: number): P3 {
    const a: P3 = [aTop[0], aTop[1] + END_LIFT, aTop[2]];
    const b: P3 = [bTop[0], bTop[1] + END_LIFT, bTop[2]];
    const avgY = (a[1] + b[1]) / 2;
    const peak = Math.max(ARC_MIN_PEAK, Math.max(a[1], b[1]) + ARC_MIN_LIFT) + extra;
    const h = peak - avgY;
    const at = (t: number): P3 => {
      const p = add(a, mul(sub(b, a), t));
      p[1] += 4 * h * t * (1 - t);
      return p;
    };

    const linkObj = makeChild(this.root, "ArchLink_" + idx);
    const part = new MeshPart();
    part.shade = true;

    if (kind === "import") {
      const pts: P3[] = [];
      for (let i = 0; i <= ARC_SEGMENTS; i++) pts.push(at(i / ARC_SEGMENTS));
      // Arrowhead at the imported end (b); the shaft stops at the arrow's base.
      const tip = pts[ARC_SEGMENTS];
      const prev = pts[ARC_SEGMENTS - 1];
      const lastLen = len(sub(tip, prev));
      const arrowLen = Math.min(ARROW_LEN, lastLen * 0.8);
      const base = sub(tip, mul(norm(sub(tip, prev)), arrowLen));
      pts[ARC_SEGMENTS] = base;
      for (let i = 0; i < ARC_SEGMENTS; i++) {
        // Extend each bar by its half width so the joints have no gaps.
        const d = norm(sub(pts[i + 1], pts[i]));
        const s = i === 0 ? pts[i] : sub(pts[i], mul(d, IMPORT_HALF_W));
        const e = i === ARC_SEGMENTS - 1 ? pts[i + 1] : add(pts[i + 1], mul(d, IMPORT_HALF_W));
        bar(part, s, e, IMPORT_HALF_W, IMPORT_COLOR);
      }
      arrowHead(part, base, tip, ARROW_HALF, IMPORT_COLOR);
    } else {
      const step = 1 / DASH_COUNT;
      for (let i = 0; i < DASH_COUNT; i++) {
        const t0 = i * step;
        const t1 = t0 + step * DASH_DUTY;
        bar(part, at(t0), at(t1), FOLDER_HALF_W, FOLDER_COLOR);
      }
    }

    part.attachTo(linkObj, this.material);
    this.linkObjs.push(linkObj);
    return at(0.5);
  }

  private buildHints(live: ArchitectureEdge[]): void {
    const ids: string[] = [];
    for (let i = 0; i < live.length; i++) {
      if (ids.indexOf(live[i].from) < 0) ids.push(live[i].from);
      if (ids.indexOf(live[i].to) < 0) ids.push(live[i].to);
    }
    ids.sort();
    for (let i = 0; i < ids.length; i++) {
      const r = this.lookup(ids[i]);
      if (!r) continue;
      const o = makeChild(this.root, "ArchHint_" + ids[i]);
      const part = new MeshPart();
      part.shade = true;
      part.lathe(torusProfile(HINT_RING_R, HINT_TUBE_R, 8), 20, HINT_COLOR);
      part.lathe(sphereProfile(HINT_DOT_R, 6), 10, HINT_COLOR);
      part.attachTo(o, this.material);
      const base = new vec3(r.top.x, r.top.y + HINT_LIFT, r.top.z);
      o.getTransform().setLocalPosition(base);
      this.hints.push({ id: ids[i], obj: o, base: base });
    }
  }

  private makePlate(name: string, label: string, fill: vec4, border: vec4): Plate {
    const root = makeChild(this.root, name);
    new CanvasController(root).ensure(new vec2(LABEL_W, LABEL_H));
    const plate = makeCardRect(obj(root, "Plate"), LABEL_W, LABEL_H, { color: fill, border: true, cornerRadius: LABEL_RADIUS });
    plate.borderSize = 0.07;
    plate.borderColor = border;
    plate.initialize();
    const col = flexColumn(contentHost(root), LABEL_W, LABEL_H, { justify: FlexJustify.Center, align: FlexAlign.Center });
    const text = dynamicText(col, label, "Caption", LABEL_W - 0.8, LABEL_H, LABEL_TEXT);
    applyTextRole(text, "Caption", VIEW_DIST);
    text.horizontalOverflow = HorizontalOverflow.Shrink;
    this.setLayer(root, root.layer);
    return { root: root, text: text };
  }

  private setLayer(parent: SceneObject, layer: LayerSet): void {
    for (let i = 0; i < parent.getChildrenCount(); i++) {
      const child = parent.getChild(i);
      child.layer = layer;
      this.setLayer(child, layer);
    }
  }
}
