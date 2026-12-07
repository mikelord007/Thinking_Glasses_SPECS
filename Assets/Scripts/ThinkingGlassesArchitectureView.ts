/**
 * ThinkingGlassesArchitectureView - the Architecture view: stepping back from
 * the files to how the whole project works.
 *
 * Opening it hides the city (every child of CityRoot except this view; the
 * session, state, figures and bubbles keep running underneath) and stands a
 * blueprint board upright in front of the wearer, like a whiteboard ([front-cards]):
 *  - a raised slab per component with its name, one purpose line and a meta
 *    line; primary parts large, external actors (outside the repo) in a
 *    coral column at the left, the supporting group (tests, docs, tooling)
 *    as a quiet row at the back;
 *  - labelled connections routed between the slabs (prominent ones always,
 *    the others when one of their ends is selected), arrowhead at the
 *    receiving end, the label plate is the pinch target;
 *  - a front band with "Back to city", the repo title and an honest note on
 *    what the scan cut or cannot see (pinch it for the details);
 *  - an amber badge when an agent is waiting for an answer.
 * Pinching a slab selects it: its module chips appear inside it, its links
 * light up, the detail card covers the board just in front of it. Pinching a label shows
 * that link's evidence. The layout never moves while inspecting.
 *
 * Closing (Back, or the Architecture action again) re-enables exactly what it
 * hid: the same city, untouched.
 *
 * Expects: deps from ThinkingGlassesSideViews, setData() with every
 * `architecture` event (or null on a new session), update(dt, camera) per frame.
 * Must not: change city state, or decide what Back means beyond onBack.
 */

import { CanvasController } from "UIKit.lspkg/Scripts/Utility/CanvasController";
import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import {
  FlexAlign,
  FlexItem,
  FlexJustify,
  RoundedRectangle,
  addButton,
  applyTextRole,
  contentHost,
  dynamicText,
  flexColumn,
  flexRow,
  makeCardRect,
  obj,
  roleSize,
} from "./UIKitHelpers";
import { MeshPart, Palette, RGBA, makeChild, mixColor } from "./Meshes/MeshKit";
import { ArchComponent, ArchConnection, ArchEvidence, ArchitectureEvent, ArchitectureModel } from "./ThinkingGlassesProtocol";
import {
  ARCH_VIEW_DIST,
  ArchLayout,
  ArchTextRole,
  DistrictInfo,
  FACE,
  FRONT_BAND_D,
  LinkLayout,
  MARGIN,
  SlabLayout,
  emFor,
  fitText,
  layoutArchitecture,
  modelFromEdges,
} from "./ThinkingGlassesArchitectureModel";
import { InfoRow, ThinkingGlassesInfoCard } from "./ThinkingGlassesInfoCard";
import { BOARD_MAX_DIST_CM, FrontPose, frontBottom, frontFitScale, frontLookAt, frontPose } from "./ThinkingGlassesFrontPlacement"; // [front-cards]

// ---- Names (LEAF reads these) ----------------------------------------------------
export const ArchitectureNames = {
  root: "ArchitectureModel",
  board: "ArchitectureBoard",
  componentPrefix: "ArchComp_",
  labelPrefix: "ArchLabel_",
  linkPrefix: "ArchLink_",
  back: "ArchitectureBack",
  note: "ArchNote",
  title: "ArchTitle",
  badge: "ArchQuestionBadge",
  card: "ArchitectureCard",
  empty: "ArchEmpty",
};

// ---- Pose ---------------------------------------------------------------------------
// [front-cards] The board stands upright in front of the wearer like a whiteboard (taken
// once on open, then fixed in the world): board-local +Y (its surface normal) faces the
// wearer, board-local -Z (its back edge) points up. Its front edge (z = 0) is the bottom.
/** The detail card stands this much nearer the eye than the board, same centre (cm). */
const CARD_IN_FRONT_CM = 4;
const OPEN_SEC = 0.5;
/** Below the board's bottom edge: the question badge hangs there. */
const BELOW_BOARD_CM = 2.2 + 0.3;

// ---- Geometry ------------------------------------------------------------------------
const BOARD_THICK = 0.3;
const RIM_W = 0.14;
const GRID_STEP = 2.5;
const GRID_W = 0.035;
const SLAB_H = { primary: 1.0, external: 0.7, supporting: 0.35 };
const FACE_LIFT = 0.04;
const CHIP_LIFT = 0.1;
const LINE_Y = 0.12;
const LABEL_LIFT = 0.25;
/** [front-cards] Connection label plates are this much taller than their layout slot. */
const LABEL_EXTRA_H = 0.5;
const LINE_HW = [0, 0.09, 0.13, 0.17];
const ARROW_LEN = 1.0;
const ARROW_HALF = 0.5;
const DASH = 0.6;
const DASH_GAP = 0.4;
const CHIP_MIN_W = 4.6;
const CHIP_GAP = 0.3;
const BACK_W = 8.0;
/** Wide enough for "This bridge only reports imports" on one Caption line. */
const NOTE_W = 13.0;
const BAND_H = 2.8;
const BADGE_H = 2.2;

// ---- Colours ---------------------------------------------------------------------------
// Additive display: dark is transparent. The board is a dim blueprint, the slabs and
// lines are bright, text is white on dark-blue plates (like every other plate).
const BOARD_TOP: RGBA = [0.12, 0.24, 0.46, 1];
const BOARD_RIM: RGBA = [0.55, 0.8, 1.0, 1];
const BOARD_GRID: RGBA = [0.2, 0.36, 0.62, 1];
const SLAB_SIDE: { [tier: string]: RGBA } = {
  primary: Palette.skyBlue,
  external: Palette.coral,
  supporting: [0.5, 0.57, 0.68, 1],
};
const LINE_BASE: RGBA[] = [Palette.white, [0.75, 0.82, 0.95, 1], Palette.skyBlue, Palette.amber];

const FACE_FILL: { [tier: string]: vec4 } = {
  primary: new vec4(0.05, 0.15, 0.34, 0.94),
  external: new vec4(0.2, 0.07, 0.05, 0.9),
  supporting: new vec4(0.06, 0.09, 0.15, 0.82),
};
const FACE_BORDER: { [tier: string]: vec4 } = {
  primary: new vec4(0.55, 0.82, 1.0, 0.9),
  external: new vec4(1.0, 0.6, 0.5, 0.9),
  supporting: new vec4(0.6, 0.68, 0.8, 0.5),
};
const BORDER_SELECTED = new vec4(1.0, 0.78, 0.35, 1);
const BORDER_RELATED = new vec4(0.95, 0.97, 1.0, 0.95);
const BORDER_HOVER = new vec4(1, 1, 1, 1);
const LABEL_FILL: vec4[] = [
  new vec4(0.08, 0.1, 0.14, 0.88),
  new vec4(0.08, 0.1, 0.14, 0.88),
  new vec4(0.05, 0.14, 0.3, 0.92),
  new vec4(0.22, 0.13, 0.02, 0.94),
];
const LABEL_BORDER: vec4[] = [
  new vec4(0.75, 0.82, 0.95, 0.7),
  new vec4(0.75, 0.82, 0.95, 0.7),
  new vec4(0.6, 0.85, 1.0, 0.85),
  new vec4(1.0, 0.78, 0.3, 0.9),
];
const PLATE_FILL = new vec4(0.07, 0.19, 0.4, 0.9);
const PLATE_BORDER = new vec4(0.85, 0.94, 1.0, 0.75);
const CHIP_FILL = new vec4(0.1, 0.24, 0.5, 0.95);
const CHIP_BORDER = new vec4(0.7, 0.88, 1.0, 0.8);
const BADGE_FILL = new vec4(0.45, 0.28, 0.02, 0.96);
const TEXT_WHITE = new vec4(1, 1, 1, 1);
const TEXT_PALE = new vec4(0.86, 0.92, 1.0, 1);
const TEXT_DIM = new vec4(0.62, 0.74, 0.92, 1);
const TEXT_EXTERNAL = new vec4(1.0, 0.9, 0.85, 1);
const TEXT_AMBER = new vec4(1.0, 0.78, 0.35, 1);
const TEXT_FADED = new vec4(0.5, 0.58, 0.72, 1);

export interface ArchitectureViewDeps {
  cityRoot: SceneObject;
  uiRoot: SceneObject;
  material: Material;
  camera: SceneObject;
  /** CityRoot-local cm -> world. */
  toWorld: (cityLocal: vec3) => vec3;
  /** Name, path and size of a city district (for the v1 fallback). */
  district: (districtId: string) => DistrictInfo | null;
  /** Repo folder name of the session ("" before one). */
  repoName: () => string;
  /** "" when no agent waits for an answer; else a short line naming who asks. */
  pendingQuestion: () => string;
  isLive: () => boolean;
}

interface Plate {
  root: SceneObject;
  rect: RoundedRectangle;
  texts: Text[];
}

interface CompView {
  c: ArchComponent;
  slab: SlabLayout;
  root: SceneObject;
  face: Plate;
  chips: Plate[];
  chipTexts: string[];
  hovered: boolean;
  borderKey: string;
}

interface LinkView {
  conn: ArchConnection;
  lay: LinkLayout;
  line: SceneObject;
  part: MeshPart;
  label: Plate | null;
  hovered: boolean;
  colorKey: string;
  visible: boolean;
}

type CardKind = "" | "component" | "link" | "limits";

export class ThinkingGlassesArchitectureView {
  /** "Back to city" (the button, or the question badge). */
  onBack: (() => void) | null = null;

  private deps: ArchitectureViewDeps;
  private root: SceneObject;
  private board: SceneObject | null = null;
  private card: ThinkingGlassesInfoCard;

  private active = false;
  private event: ArchitectureEvent | null = null;
  private model: ArchitectureModel | null = null;
  private fallback = false;
  private layout: ArchLayout | null = null;
  private dataKey = "";
  private builtKey = "-";

  private comps: { [id: string]: CompView } = {};
  private compOrder: string[] = [];
  private links: { [id: string]: LinkView } = {};
  private linkOrder: string[] = [];
  private titleText = "";
  private noteText = "";
  private emptyText = "";
  private badge: Plate | null = null;
  private badgeText = "";

  private selectedComp = "";
  private selectedLink = "";
  private cardKind: CardKind = "";
  private cardKey = "";
  /** Bumped on every rebuild so an open card is re-rendered with the new data. */
  private buildCount = 0;

  private hiddenCity: SceneObject[] = [];
  private openT = 1;
  private scale = 1;
  /** [front-cards] Where the board stands while open (null when closed). */
  private front: FrontPose | null = null;

  constructor(deps: ArchitectureViewDeps) {
    this.deps = deps;
    // [front-cards] Not under CityRoot any more: the board stands in front of the wearer, whatever the city's size or place.
    this.root = makeChild(deps.uiRoot, ArchitectureNames.root);
    this.root.enabled = false;
    // Created after the board's root: drawn after (over) it.
    this.card = new ThinkingGlassesInfoCard(deps.uiRoot, ArchitectureNames.card, {
      width: 34, rows: 8, buttons: 1, viewDistanceCm: ARCH_VIEW_DIST, rowLines: 2,
      citySized: false, // [front-cards]
    });
    this.card.onClose = () => this.clearSelection();
    this.card.onButton = () => this.clearSelection(); // [front-cards] "Back to board"
  }

  // ---- Data ------------------------------------------------------------------------

  /** Every `architecture` event, or null when a new session starts. */
  setData(e: ArchitectureEvent | null): void {
    this.event = e;
    this.recompute();
  }

  /** District names may have changed (the v1 fallback names its parts after them). */
  refreshNames(): void {
    if (this.fallback) this.recompute();
  }

  private recompute(): void {
    const e = this.event;
    let model: ArchitectureModel | null = null;
    let fallback = false;
    if (e && e.model) model = e.model;
    else if (e) {
      model = modelFromEdges(e.edges, this.deps.district, this.deps.repoName());
      fallback = true;
    }
    const key = (e ? "e" : "-") + (fallback ? "v1" : "v2") + (model ? JSON.stringify(model) : "");
    if (key === this.dataKey) return; // same model: the layout stays exactly where it is
    this.dataKey = key;
    this.model = model;
    this.fallback = fallback;
    this.layout = model ? layoutArchitecture(model) : null;
    if (this.active) this.rebuild();
  }

  // ---- Open / close ------------------------------------------------------------------

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.selectedComp = "";
    this.selectedLink = "";
    if (active) {
      if (this.builtKey !== this.dataKey) this.rebuild();
      this.root.enabled = true;
      this.hideCity();
      // [front-cards] taken once, then fixed. Real size: pushed further until all of it is in view.
      this.front = frontPose(this.deps.camera, this.boardW(), this.boardH(), { maxDistCm: BOARD_MAX_DIST_CM, headPitch: true });
      this.scale = this.front.scale;
      this.openT = 0;
      this.applyPose();
      this.applySelection();
    } else {
      this.card.hide();
      this.cardKind = "";
      this.front = null;
      this.root.enabled = false;
      this.showCity();
    }
  }

  isActive(): boolean {
    return this.active;
  }

  update(dt: number, cameraWorld: vec3): void {
    if (!this.active || isNull(this.root)) return;
    // Anything the city adds while the view is open (a new district, a new effect) stays hidden too.
    this.sweepCity();
    if (this.openT < 1) {
      this.openT = Math.min(1, this.openT + Math.max(0, Math.min(dt, 0.1)) / OPEN_SEC);
      this.applyPose();
    }
    this.refreshBadge();
    void cameraWorld;
  }

  destroy(): void {
    this.setActive(false);
    this.card.destroy();
    if (!isNull(this.root)) this.root.destroy();
  }

  // ---- City hiding -------------------------------------------------------------------

  private hideCity(): void {
    this.hiddenCity = [];
    this.sweepCity();
  }

  private sweepCity(): void {
    const city = this.deps.cityRoot;
    for (let i = 0; i < city.getChildrenCount(); i++) {
      const child = city.getChild(i);
      if (child === this.root || isNull(child) || !child.enabled) continue;
      child.enabled = false;
      this.hiddenCity.push(child);
    }
  }

  private showCity(): void {
    for (let i = 0; i < this.hiddenCity.length; i++) {
      const o = this.hiddenCity[i];
      if (!isNull(o)) o.enabled = true;
    }
    this.hiddenCity = [];
  }

  // ---- Pose --------------------------------------------------------------------------

  // [front-cards] begin: upright in front of the wearer.
  private boardW(): number {
    return this.layout ? this.layout.boardW : 35;
  }

  /** Board depth (now its height) plus the badge hanging below it. */
  private boardH(): number {
    return (this.layout ? this.layout.boardD : 20) + BELOW_BOARD_CM;
  }

  /** Board-local to the front pose's frame: stand the board up (its normal toward the wearer). */
  private targetRotation(): quat {
    const f = this.front;
    const stand = quat.angleAxis(Math.PI / 2, vec3.right());
    return f ? f.rotation.multiply(stand) : stand;
  }

  /** World position of the board's front-edge centre (root origin) at its final pose. */
  private targetPosition(): vec3 {
    const f = this.front;
    if (!f) return vec3.zero();
    // The pose's centre is the middle of board + badge: the origin sits below it.
    const mid = (this.boardH() / 2 - BELOW_BOARD_CM) * this.scale;
    return f.centre.sub(f.up.uniformScale(mid));
  }

  private applyPose(): void {
    if (!this.front) return;
    const t = this.openT;
    const e = 1 - Math.pow(1 - t, 3);
    const tr = this.root.getTransform();
    tr.setWorldRotation(this.targetRotation());
    tr.setWorldPosition(this.targetPosition());
    const s = this.scale * (0.9 + 0.1 * e);
    tr.setWorldScale(new vec3(s, s, s));
  }
  // [front-cards] end

  // ---- Build -------------------------------------------------------------------------

  private clearBuilt(): void {
    if (this.board && !isNull(this.board)) this.board.destroy();
    this.board = null;
    this.comps = {};
    this.compOrder = [];
    this.links = {};
    this.linkOrder = [];
    this.badge = null;
    this.badgeText = "";
    this.titleText = "";
    this.noteText = "";
    this.emptyText = "";
  }

  private rebuild(): void {
    const keepComp = this.selectedComp;
    const keepLink = this.selectedLink;
    this.clearBuilt();
    this.builtKey = this.dataKey;
    this.buildCount++;
    const board = makeChild(this.root, ArchitectureNames.board);
    this.board = board;
    const layout = this.layout;
    const model = this.model;
    const boardD = layout ? layout.boardD : 20;
    // [front-cards] New data while open: same place, refit the size.
    if (this.front) {
      this.scale = frontFitScale(this.boardW(), this.boardH(), this.front.distance);
      this.applyPose();
    }

    // Static mesh: the board, its rim and grid, and every slab body.
    const part = new MeshPart();
    const w = layout ? layout.boardW : 35;
    part.box(0, -BOARD_THICK / 2, -boardD / 2, w / 2, BOARD_THICK / 2, boardD / 2, BOARD_TOP);
    part.box(0, 0.02, -RIM_W / 2, w / 2, 0.03, RIM_W / 2, BOARD_RIM);
    part.box(0, 0.02, -boardD + RIM_W / 2, w / 2, 0.03, RIM_W / 2, BOARD_RIM);
    part.box(-w / 2 + RIM_W / 2, 0.02, -boardD / 2, RIM_W / 2, 0.03, boardD / 2, BOARD_RIM);
    part.box(w / 2 - RIM_W / 2, 0.02, -boardD / 2, RIM_W / 2, 0.03, boardD / 2, BOARD_RIM);
    for (let x = -w / 2 + GRID_STEP; x < w / 2 - 0.5; x += GRID_STEP) part.box(x, 0.005, -boardD / 2, GRID_W, 0.006, boardD / 2 - RIM_W, BOARD_GRID);
    for (let z = -GRID_STEP; z > -boardD + 0.5; z -= GRID_STEP) part.box(0, 0.005, z, w / 2 - RIM_W, 0.006, GRID_W, BOARD_GRID);
    if (layout && model) {
      for (let i = 0; i < layout.slabs.length; i++) {
        const s = layout.slabs[i];
        const h = SLAB_H[s.tier];
        part.box(s.rect.x, h / 2, s.rect.z, s.rect.w / 2, h / 2, s.rect.d / 2, SLAB_SIDE[s.tier]);
      }
    }
    part.attachTo(makeChild(board, "BoardMesh"), this.deps.material);

    this.buildFrontBand(board, model);
    if (layout && model) {
      for (let i = 0; i < layout.slabs.length; i++) {
        const s = layout.slabs[i];
        const c = model.components.filter((x) => x.id === s.id)[0];
        if (c) this.buildComponent(board, c, s);
      }
      for (let i = 0; i < layout.links.length; i++) {
        const l = layout.links[i];
        const conn = model.connections.filter((x) => x.id === l.id)[0];
        if (conn) this.buildLink(board, conn, l);
      }
    } else {
      this.buildEmpty(board, boardD);
    }
    this.buildBadge(board);
    this.setLayer(board, this.root.layer);

    this.selectedComp = keepComp && this.comps[keepComp] ? keepComp : "";
    this.selectedLink = keepLink && this.links[keepLink] ? keepLink : "";
    if (this.active) this.applySelection();
  }

  /** A flat plate lying on the board (its front faces up the board's normal). */
  private makePlate(parent: SceneObject, name: string, pos: vec3, w: number, h: number, fill: vec4, border: vec4, radius: number): Plate {
    const root = makeChild(parent, name);
    root.getTransform().setLocalPosition(pos);
    root.getTransform().setLocalRotation(quat.angleAxis(-Math.PI / 2, vec3.right()));
    new CanvasController(root).ensure(new vec2(w, h));
    const rect = makeCardRect(obj(root, "Plate"), w, h, { color: fill, border: true, cornerRadius: radius });
    rect.borderSize = 0.08;
    rect.borderColor = border;
    rect.initialize();
    return { root: root, rect: rect, texts: [] };
  }

  /** Rows of text in a column hanging from the plate's top edge (InfoCard's row pattern). */
  private addRows(plate: Plate, w: number, h: number, rows: { text: string; role: ArchTextRole; h: number; color: vec4; center?: boolean }[], padX: number, padY: number, justify: FlexJustify): void {
    const col = flexColumn(contentHost(plate.root), w, h, { padX: padX, padY: padY, gap: 0, justify: justify, align: FlexAlign.Stretch });
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const t = dynamicText(col, r.text, r.role, w - 2 * padX, r.h, r.color);
      applyTextRole(t, r.role, ARCH_VIEW_DIST);
      t.horizontalAlignment = r.center ? HorizontalAlignment.Center : HorizontalAlignment.Left;
      // Wrap at one size and cut at the box: never shrink text into small print.
      t.horizontalOverflow = HorizontalOverflow.Wrap;
      t.verticalOverflow = VerticalOverflow.Truncate;
      const item = t.getSceneObject().getComponent(FlexItem.getTypeName()) as FlexItem | null;
      if (item) item.flexShrink = 0;
      plate.texts.push(t);
    }
  }

  private buildComponent(board: SceneObject, c: ArchComponent, s: SlabLayout): void {
    const root = makeChild(board, ArchitectureNames.componentPrefix + c.id);
    const h = SLAB_H[s.tier];
    root.getTransform().setLocalPosition(new vec3(s.rect.x, 0, s.rect.z));

    const fw = s.rect.w - 0.2;
    const fd = s.rect.d - 0.2;
    const face = this.makePlate(root, "Face", new vec3(0, h + FACE_LIFT, 0), fw, fd, FACE_FILL[s.tier], FACE_BORDER[s.tier], 0.6);
    const nameColor = s.tier === "external" ? TEXT_EXTERNAL : s.tier === "supporting" ? TEXT_PALE : TEXT_WHITE;
    const rows: { text: string; role: ArchTextRole; h: number; color: vec4 }[] = [{ text: s.name, role: s.nameRole, h: FACE.nameH, color: nameColor }];
    if (s.purposeLines > 0) rows.push({ text: s.purpose, role: "Caption", h: s.purposeLines * FACE.lineH, color: TEXT_PALE });
    if (s.meta) rows.push({ text: s.meta, role: "Caption", h: FACE.metaH, color: TEXT_DIM });
    // [front-cards] Supporting tiles: inner padding so the name does not sit on the top edge.
    const support = s.tier === "supporting";
    this.addRows(face, fw, fd, rows, FACE.padX - 0.1 + (support ? 0.3 : 0), FACE.padY - 0.1 + (support ? 0.3 : 0), FlexJustify.Start);

    // Module chips: built now, shown only while the component is selected.
    const chips: Plate[] = [];
    const chipTexts: string[] = [];
    if (s.moduleStrip) {
      const inner = s.rect.w - 2 * FACE.padX;
      const fit = Math.max(1, Math.min(4, Math.floor((inner + CHIP_GAP) / (CHIP_MIN_W + CHIP_GAP))));
      const total = c.modules.length + c.moreModules;
      const named = total > fit ? fit - 1 : Math.min(fit, c.modules.length);
      const count = named + (total > named ? 1 : 0);
      if (count > 0) {
        const chipW = (inner - (count - 1) * CHIP_GAP) / count;
        const z = s.rect.d / 2 - FACE.padY - FACE.moduleH / 2;
        const em = emFor("Caption");
        for (let k = 0; k < count; k++) {
          const isMore = k === named;
          const m = isMore ? null : c.modules[k];
          const text = isMore ? "+" + (total - named) + " more" : fitText(m ? m.name : "", chipW - 0.6, em, 1);
          const x = -inner / 2 + chipW / 2 + k * (chipW + CHIP_GAP);
          const chip = this.makePlate(root, "Module_" + k, new vec3(x, h + CHIP_LIFT, z), chipW, FACE.chipH, CHIP_FILL, m && m.entry ? BORDER_SELECTED : CHIP_BORDER, 0.5);
          this.addRows(chip, chipW, FACE.chipH, [{ text: text, role: "Caption", h: FACE.chipH, color: isMore ? TEXT_DIM : TEXT_WHITE, center: true }], 0.3, 0, FlexJustify.Center);
          chip.root.enabled = false;
          chips.push(chip);
          chipTexts.push(text);
        }
      }
    }

    // Pinch target: the whole slab (a box centred on the board surface; the half below is empty).
    const collider = root.createComponent("Physics.ColliderComponent") as ColliderComponent;
    const box = Shape.createBoxShape();
    box.size = new vec3(s.rect.w, 2 * (h + 1.0), s.rect.d);
    collider.shape = box;
    const interactable = root.createComponent(Interactable.getTypeName()) as Interactable;
    const view: CompView = { c: c, slab: s, root: root, face: face, chips: chips, chipTexts: chipTexts, hovered: false, borderKey: "" };
    interactable.onTriggerEnd.add(() => this.pinchComponent(c.id));
    interactable.onHoverEnter.add(() => {
      view.hovered = true;
      this.applySelection();
    });
    interactable.onHoverExit.add(() => {
      view.hovered = false;
      this.applySelection();
    });
    this.comps[c.id] = view;
    this.compOrder.push(c.id);
  }

  private buildLink(board: SceneObject, conn: ArchConnection, l: LinkLayout): void {
    const line = makeChild(board, ArchitectureNames.linkPrefix + conn.id);
    const part = new MeshPart();
    part.shade = false;
    const strength = Math.max(1, Math.min(3, conn.strength));
    drawRoute(part, l.points, LINE_HW[strength], strength === 1, LINE_BASE[strength]);
    part.attachTo(line, this.deps.material);

    let label: Plate | null = null;
    if (l.label) {
      const r = l.label.rect;
      // [front-cards] A little taller than its layout slot, text centred with room above and below: it was cut at the top.
      const ph = r.d + LABEL_EXTRA_H;
      label = this.makePlate(board, ArchitectureNames.labelPrefix + conn.id, new vec3(r.x, LABEL_LIFT, r.z), r.w, ph, LABEL_FILL[strength], LABEL_BORDER[strength], Math.min(0.6, ph / 2));
      this.addRows(label, r.w, ph, [{ text: conn.label, role: "Caption", h: r.d, color: TEXT_WHITE, center: true }], 0.4, 0, FlexJustify.Center);
      const lt = label.texts[0];
      if (lt) {
        lt.verticalAlignment = VerticalAlignment.Center;
        lt.verticalOverflow = VerticalOverflow.Overflow;
      }
      const collider = label.root.createComponent("Physics.ColliderComponent") as ColliderComponent;
      const box = Shape.createBoxShape();
      // The label root lies flat: its local z is the board's up.
      box.size = new vec3(r.w + 0.4, ph + 0.4, 1.2);
      collider.shape = box;
      const interactable = label.root.createComponent(Interactable.getTypeName()) as Interactable;
      const id = conn.id;
      interactable.onTriggerEnd.add(() => this.pinchLink(id));
      interactable.onHoverEnter.add(() => {
        const v = this.links[id];
        if (v) v.hovered = true;
        this.applySelection();
      });
      interactable.onHoverExit.add(() => {
        const v = this.links[id];
        if (v) v.hovered = false;
        this.applySelection();
      });
    }
    this.links[conn.id] = { conn: conn, lay: l, line: line, part: part, label: label, hovered: false, colorKey: "", visible: true };
    this.linkOrder.push(conn.id);
  }

  private buildFrontBand(board: SceneObject, model: ArchitectureModel | null): void {
    const bandZ = -FRONT_BAND_D / 2;
    const bandL = -17.5 + MARGIN;
    const bandR = 17.5 - MARGIN;
    const y = 0.06;

    // Back to city: the dock's button pattern on its own strip.
    const backX = bandL + BACK_W / 2;
    const back = this.makePlate(board, "ArchBackStrip", new vec3(backX, y, bandZ), BACK_W, BAND_H, PLATE_FILL, PLATE_BORDER, 0.8);
    const row = flexRow(contentHost(back.root), BACK_W, BAND_H, { gap: 0, padX: 0.3, padY: 0.2, justify: FlexJustify.Center, align: FlexAlign.Center });
    const made = addButton(row, "Back to city", BACK_W - 0.6, BAND_H - 0.4, () => {
      if (this.onBack) this.onBack();
    }, { role: "Button", variant: { shape: "Rectangle", style: "Secondary" }, padX: 0.4 });
    made.button.sceneObject.name = ArchitectureNames.back;
    made.content.textSize = roleSize("Button", ARCH_VIEW_DIST);
    made.content.useTextColorOverride = true;
    made.content.textColorOverride = TEXT_WHITE;
    made.button.initialize();

    // Title: what this is, and of which repository (the slabs carry the rest).
    const noteX = bandR - NOTE_W / 2;
    const titleL = bandL + BACK_W + 0.4;
    const titleR = bandR - NOTE_W - 0.4;
    const titleW = titleR - titleL;
    const repo = model && model.repo ? model.repo : this.deps.repoName();
    const title = this.makePlate(board, ArchitectureNames.title, new vec3((titleL + titleR) / 2, y, bandZ), titleW, BAND_H, PLATE_FILL, PLATE_BORDER, 0.8);
    const titleRows: { text: string; role: ArchTextRole; h: number; color: vec4 }[] = [{ text: "Architecture", role: "Body", h: 1.2, color: TEXT_WHITE }];
    if (repo) titleRows.push({ text: fitText(repo, titleW - 0.8, emFor("Caption"), 1), role: "Caption", h: 1.0, color: TEXT_PALE });
    this.addRows(title, titleW, BAND_H, titleRows, 0.4, 0.25, FlexJustify.Center);
    this.titleText = "Architecture" + (repo ? " · " + repo : "");

    // The honest note: what was cut, or that this bridge reports only imports.
    const note = this.noteLines(model);
    this.noteText = note.join(" | ");
    const notePlate = this.makePlate(board, ArchitectureNames.note, new vec3(noteX, y, bandZ), NOTE_W, BAND_H, PLATE_FILL, PLATE_BORDER, 0.8);
    const em = emFor("Caption");
    this.addRows(notePlate, NOTE_W, BAND_H, note.map((t, i) => ({
      text: fitText(t, NOTE_W - 0.8, em, 1), role: "Caption" as ArchTextRole, h: 1.0, color: i === 0 && (this.fallback || (model && model.limits.truncated)) ? TEXT_AMBER : TEXT_DIM,
    })), 0.4, 0.25, FlexJustify.Center);
    const collider = notePlate.root.createComponent("Physics.ColliderComponent") as ColliderComponent;
    const box = Shape.createBoxShape();
    box.size = new vec3(NOTE_W, BAND_H, 1.2);
    collider.shape = box;
    const interactable = notePlate.root.createComponent(Interactable.getTypeName()) as Interactable;
    interactable.onTriggerEnd.add(() => this.pinchNote());
  }

  private buildEmpty(board: SceneObject, boardD: number): void {
    const w = 22;
    const h = 5;
    const lines = this.emptyLines();
    this.emptyText = lines.join(" | ");
    const plate = this.makePlate(board, ArchitectureNames.empty, new vec3(0, 0.06, -(FRONT_BAND_D + boardD) / 2), w, h, PLATE_FILL, PLATE_BORDER, 1.0);
    this.addRows(plate, w, h, lines.map((t, i) => ({
      text: t, role: (i === 0 ? "Body" : "Caption") as ArchTextRole, h: i === 0 ? 1.4 : 1.9, color: i === 0 ? TEXT_WHITE : TEXT_PALE, center: true,
    })), 0.8, 0.6, FlexJustify.Center);
  }

  private buildBadge(board: SceneObject): void {
    const x = -17.5 + MARGIN + BACK_W / 2;
    // A tab hanging off the board's front edge, under "Back to city".
    const badge = this.makePlate(board, ArchitectureNames.badge, new vec3(x, 0.3, BADGE_H / 2 + 0.3), BACK_W, BADGE_H, BADGE_FILL, BORDER_SELECTED, 0.8);
    this.addRows(badge, BACK_W, BADGE_H, [{ text: "", role: "Caption", h: 1.8, color: TEXT_WHITE, center: true }], 0.4, 0.2, FlexJustify.Center);
    const collider = badge.root.createComponent("Physics.ColliderComponent") as ColliderComponent;
    const box = Shape.createBoxShape();
    box.size = new vec3(BACK_W, BADGE_H, 1.2);
    collider.shape = box;
    const interactable = badge.root.createComponent(Interactable.getTypeName()) as Interactable;
    interactable.onTriggerEnd.add(() => {
      if (this.onBack) this.onBack();
    });
    badge.root.enabled = false;
    this.badge = badge;
  }

  private refreshBadge(): void {
    if (!this.badge || isNull(this.badge.root)) return;
    const who = this.deps.pendingQuestion();
    const text = who ? fitText("? " + who + " · back to city", BACK_W - 0.8, emFor("Caption"), 2) : "";
    if (text === this.badgeText) return;
    this.badgeText = text;
    if (this.badge.texts[0]) this.badge.texts[0].text = text;
    this.badge.root.enabled = text !== "";
  }

  // ---- Words ------------------------------------------------------------------------

  private noteLines(model: ArchitectureModel | null): string[] {
    if (!model) return ["No architecture yet", ""];
    if (this.fallback) return ["This bridge only reports imports", "Pinch: what it cannot see"];
    const lim = model.limits;
    const cut: string[] = [];
    let moreModules = 0;
    for (let i = 0; i < model.components.length; i++) moreModules += model.components[i].moreModules;
    if (lim.connections.collapsed > 0) cut.push(lim.connections.collapsed + " links collapsed");
    if (lim.components.foldedIntoOther > 0) cut.push(lim.components.foldedIntoOther + " parts in Other");
    if (this.layout && this.layout.offBoard.length > 0) cut.push(this.layout.offBoard.length + " parts not drawn");
    if (moreModules > 0) cut.push(moreModules + " modules unlisted");
    if (lim.bytesTrimmed) cut.push("details trimmed");
    // One cut on the plate (it must fit one line); the card lists them all.
    if (lim.truncated || cut.length > 0) return ["Scan cut: " + (cut.length > 0 ? cut[0] + (cut.length > 1 ? ", more" : "") : "lists shortened"), "Pinch: what the scan saw"];
    return ["Complete scan" + (lim.filesScanned > 0 ? " of " + lim.filesScanned + " files" : ""), "Pinch: what the scan saw"];
  }

  private emptyLines(): string[] {
    if (!this.event) {
      return this.deps.isLive()
        ? ["Waiting for the architecture", "The companion sends it after scanning the repository."]
        : ["No architecture in Demo", "Go Live with the companion to see how this project is built."];
    }
    return ["No parts found yet", "The companion found no relations between the project's folders."];
  }

  private nameOf(id: string): string {
    const m = this.model;
    if (!m) return id;
    for (let i = 0; i < m.components.length; i++) if (m.components[i].id === id) return m.components[i].name;
    return id;
  }

  private connection(id: string): ArchConnection | null {
    const m = this.model;
    if (!m) return null;
    for (let i = 0; i < m.connections.length; i++) if (m.connections[i].id === id) return m.connections[i];
    return null;
  }

  private componentRows(c: ArchComponent): InfoRow[] {
    const rows: InfoRow[] = [];
    rows.push({ text: c.purpose || "No file says what this part is for." });
    rows.push({ text: purposeSource(c), dim: true });
    if (c.tier === "external") {
      const ev = c.evidence[0];
      rows.push({ text: "Outside this repo" + (ev ? ". Seen in " + evidenceLine(ev) : "") });
    } else {
      const where: string[] = [];
      if (c.folders.length > 0) where.push("Folders: " + c.folders.slice(0, 3).join(", ") + (c.folders.length > 3 ? " +" + (c.folders.length - 3) : ""));
      if (c.entryFiles.length > 0) where.push("Starts at " + c.entryFiles[0].path + (c.entryFiles[0].why ? " (" + c.entryFiles[0].why + ")" : ""));
      if (where.length > 0) rows.push({ text: where.join("  ·  ") });
    }
    const shown = c.modules.slice(0, 3);
    const more = c.modules.length - shown.length + c.moreModules;
    for (let i = 0; i < shown.length; i++) {
      const m = shown[i];
      let text = m.name + (m.entry ? " (entry)" : "") + (m.purpose ? ": " + m.purpose : "");
      if (i === shown.length - 1 && more > 0) text += "  ·  +" + more + " more modules";
      rows.push({ text: text, dim: !m.purpose });
    }
    if (shown.length === 0 && more > 0) rows.push({ text: more + " modules (none listed)", dim: true });

    const outs: string[] = [];
    const ins: string[] = [];
    let missing = 0;
    for (let i = 0; i < c.outgoing.length; i++) {
      const k = this.connection(c.outgoing[i]);
      if (k) outs.push(k.label + " (to " + this.nameOf(k.to) + ")");
      else missing++;
    }
    for (let i = 0; i < c.incoming.length; i++) {
      const k = this.connection(c.incoming[i]);
      if (k) ins.push(k.label + " (from " + this.nameOf(k.from) + ")");
      else missing++;
    }
    const collapsed = c.collapsedConnections + missing;
    if (outs.length > 0) rows.push({ text: "Out: " + outs.join("; "), accent: true });
    if (ins.length > 0) rows.push({ text: "In: " + ins.join("; ") });
    if (outs.length === 0 && ins.length === 0) rows.push({ text: "No links to other parts were found", dim: true });
    if (collapsed > 0) {
      const last = rows[rows.length - 1];
      last.text += "  ·  +" + collapsed + " more links not shown";
    }
    return rows.slice(0, 8);
  }

  private linkRows(k: ArchConnection): InfoRow[] {
    const rows: InfoRow[] = [];
    const how = k.kind ? " · " + k.kind : "";
    rows.push({ text: k.label + how + (k.labelBy === "agent" ? " · label by the coding agent" : ""), accent: true });
    if (k.evidence.length === 0) rows.push({ text: "No source line was kept for this link", dim: true });
    for (let i = 0; i < k.evidence.length && i < 4; i++) rows.push({ text: evidenceLine(k.evidence[i]) });
    if (k.also.length > 0) rows.push({ text: "Also: " + k.also.map((a) => a.label + (a.count > 1 ? " (" + a.count + ")" : "")).join("; "), dim: true });
    const basis = k.basis ? "backed by " + k.basis : "";
    rows.push({ text: k.count + (k.count === 1 ? " reference found" : " references found") + (basis ? " · " + basis : ""), dim: true });
    return rows.slice(0, 8);
  }

  private limitRows(): InfoRow[] {
    const m = this.model;
    if (!m) return [{ text: this.emptyText || "No architecture yet" }];
    const lim = m.limits;
    const rows: InfoRow[] = [];
    if (this.fallback) rows.push({ text: "This bridge only reports imports and folder nesting between folders.", accent: true });
    else if (lim.filesScanned > 0) rows.push({ text: lim.filesScanned + " files read" + (lim.filesTooLarge > 0 ? ", " + lim.filesTooLarge + " too large to read" : "") });
    rows.push({ text: "Parts: " + lim.components.primary + " main, " + lim.components.external + " outside, " + lim.components.supporting + " supporting" + (lim.components.foldedIntoOther > 0 ? ", " + lim.components.foldedIntoOther + " folded into Other" : "") });
    rows.push({ text: "Links: " + lim.connections.shown + " of " + lim.connections.total + " shown" + (lim.connections.collapsed > 0 ? ", " + lim.connections.collapsed + " collapsed" : "") });
    let moreModules = 0;
    for (let i = 0; i < m.components.length; i++) moreModules += m.components[i].moreModules;
    if (moreModules > 0) rows.push({ text: "Modules: " + moreModules + " not listed (each part's card counts its own)" });
    if (this.layout && this.layout.offBoard.length > 0) rows.push({ text: "Not drawn (no room): " + this.layout.offBoard.join(", ") });
    if (this.layout && this.layout.unlabelled > 0) rows.push({ text: this.layout.unlabelled + " links drawn without a label: pinch their ends to read them" });
    if (!this.fallback && (lim.agentClaims.applied > 0 || lim.agentClaims.dropped > 0)) {
      rows.push({ text: "From the coding agent: " + lim.agentClaims.applied + " in force" + (lim.agentClaims.dropped > 0 ? ", " + lim.agentClaims.dropped + " dropped (code changed)" : ""), dim: true });
    }
    if (lim.bytesTrimmed) rows.push({ text: "Some module details and evidence were trimmed to keep the frame small", dim: true });
    if (lim.notScanned) rows.push({ text: lim.notScanned, dim: true });
    return rows.slice(0, 8);
  }

  // ---- Selection -------------------------------------------------------------------

  private pinchComponent(id: string): void {
    if (!this.active) return;
    this.selectComponent(this.selectedComp === id && this.cardKind === "component" ? "" : id);
  }

  private pinchLink(id: string): void {
    if (!this.active) return;
    this.selectLink(this.selectedLink === id && this.cardKind === "link" ? "" : id);
  }

  private pinchNote(): void {
    if (!this.active) return;
    if (this.cardKind === "limits") {
      this.clearSelection();
      return;
    }
    this.selectedComp = "";
    this.selectedLink = "";
    this.cardKind = "limits";
    this.applySelection();
  }

  /** Focus a component ("" clears). The layout does not move. */
  selectComponent(id: string): void {
    this.selectedComp = id && this.comps[id] ? id : "";
    this.selectedLink = "";
    this.cardKind = this.selectedComp ? "component" : "";
    this.applySelection();
  }

  /** Focus a connection ("" clears). */
  selectLink(id: string): void {
    this.selectedLink = id && this.links[id] ? id : "";
    this.selectedComp = "";
    this.cardKind = this.selectedLink ? "link" : "";
    this.applySelection();
  }

  clearSelection(): void {
    this.selectedComp = "";
    this.selectedLink = "";
    this.cardKind = "";
    this.applySelection();
  }

  private applySelection(): void {
    const sc = this.selectedComp;
    const sl = this.selectedLink;
    const focus = sc !== "" || sl !== "";
    const slConn = sl ? this.links[sl].conn : null;

    for (let i = 0; i < this.compOrder.length; i++) {
      const v = this.comps[this.compOrder[i]];
      if (!v || isNull(v.root)) continue;
      const id = v.c.id;
      let related = false;
      if (sc) for (let k = 0; k < this.linkOrder.length; k++) {
        const c = this.links[this.linkOrder[k]].conn;
        if ((c.from === sc && c.to === id) || (c.to === sc && c.from === id)) related = true;
      }
      if (slConn && (slConn.from === id || slConn.to === id)) related = true;
      const state = id === sc ? "sel" : v.hovered ? "hover" : related ? "rel" : focus ? "dim" : "base";
      if (state !== v.borderKey) {
        v.borderKey = state;
        v.face.rect.borderColor = state === "sel" ? BORDER_SELECTED : state === "hover" ? BORDER_HOVER : state === "rel" ? BORDER_RELATED : FACE_BORDER[v.slab.tier];
        v.face.rect.borderSize = state === "sel" ? 0.2 : state === "base" || state === "dim" ? 0.08 : 0.14;
        const faded = state === "dim";
        for (let t = 0; t < v.face.texts.length; t++) {
          const base = t === 0 ? (v.slab.tier === "external" ? TEXT_EXTERNAL : v.slab.tier === "supporting" ? TEXT_PALE : TEXT_WHITE) : t === 1 && v.slab.purposeLines > 0 ? TEXT_PALE : TEXT_DIM;
          v.face.texts[t].textFill.color = faded && t > 0 ? TEXT_FADED : base;
        }
      }
      const showChips = id === sc;
      for (let k = 0; k < v.chips.length; k++) if (v.chips[k].root.enabled !== showChips) v.chips[k].root.enabled = showChips;
    }

    for (let i = 0; i < this.linkOrder.length; i++) {
      const v = this.links[this.linkOrder[i]];
      if (!v || isNull(v.line)) continue;
      const c = v.conn;
      const touches = sc !== "" && (c.from === sc || c.to === sc);
      const lit = touches || c.id === sl || v.hovered;
      const visible = c.prominent || touches || c.id === sl;
      const strength = Math.max(1, Math.min(3, c.strength));
      const colour = lit ? mixColor(LINE_BASE[strength], Palette.white, 0.35) : focus ? mixColor(LINE_BASE[strength], BOARD_TOP, 0.6) : LINE_BASE[strength];
      const key = (visible ? "v" : "h") + (lit ? "l" : focus ? "d" : "b");
      if (key !== v.colorKey) {
        v.colorKey = key;
        if (v.line.enabled !== visible) v.line.enabled = visible;
        v.part.recolorRange(0, v.part.vertexCount, colour);
        if (v.label) {
          if (v.label.root.enabled !== visible) v.label.root.enabled = visible;
          v.label.rect.borderColor = lit ? BORDER_SELECTED : LABEL_BORDER[strength];
          v.label.rect.borderSize = lit ? 0.16 : 0.08;
          if (v.label.texts[0]) v.label.texts[0].textFill.color = !lit && focus ? TEXT_FADED : TEXT_WHITE;
        }
      }
      v.visible = visible;
    }

    this.renderCard();
  }

  private renderCard(): void {
    if (!this.active || this.cardKind === "") {
      if (this.card.isOpen()) this.card.hide();
      this.cardKey = "";
      return;
    }
    // Hover changes repaint the board, not the card: show and pose only on a new selection or new data.
    const key = this.cardKind + "|" + this.selectedComp + "|" + this.selectedLink + "|" + this.buildCount;
    if (key === this.cardKey && this.card.isOpen()) return;
    this.cardKey = key;
    const back = [{ id: "back", label: "Back to board" }]; // [front-cards]
    if (this.cardKind === "component") {
      const v = this.comps[this.selectedComp];
      if (!v) return;
      const c = v.c;
      this.card.show({ title: c.name + (c.platform ? "  ·  " + c.platform : ""), rows: this.componentRows(c), buttons: back });
    } else if (this.cardKind === "link") {
      const v = this.links[this.selectedLink];
      if (!v) return;
      this.card.show({ title: this.nameOf(v.conn.from) + " to " + this.nameOf(v.conn.to), rows: this.linkRows(v.conn), buttons: back });
    } else {
      this.card.show({ title: this.fallback ? "What this bridge reports" : "What the scan saw", rows: this.limitRows(), buttons: back });
    }
    // [front-cards] Same centre as the board, a few cm nearer the wearer, upright: it covers the
    // board until it is closed ("Back to board" or its X). Posed on every new selection.
    const f = this.front;
    if (!f) return;
    const h = this.card.getHeightCm();
    const bottom = frontBottom(f, h, CARD_IN_FRONT_CM);
    this.card.setPose(bottom, frontLookAt(f, bottom));
  }

  // ---- Test surface ---------------------------------------------------------------

  /** True once the open animation has finished (the layout is at rest). */
  isSettled(): boolean {
    return this.active && this.openT >= 1;
  }

  /** True while every other child of CityRoot is switched off. */
  isCityHidden(): boolean {
    const city = this.deps.cityRoot;
    for (let i = 0; i < city.getChildrenCount(); i++) {
      const child = city.getChild(i);
      if (child !== this.root && child.enabled) return false;
    }
    return true;
  }

  isFallback(): boolean {
    return this.fallback;
  }

  getComponentIds(): string[] {
    return this.compOrder.slice();
  }

  /** The names as they read on the slabs. */
  getComponentNames(): string[] {
    return this.compOrder.map((id) => {
      const v = this.comps[id];
      return v && v.face.texts[0] ? v.face.texts[0].text : "";
    });
  }

  /** Everything written on one slab (name, purpose, meta), joined with " | ". */
  getComponentFaceText(id: string): string {
    const v = this.comps[id];
    return v ? v.face.texts.map((t) => t.text).join(" | ") : "";
  }

  /** Module chips shown inside a component right now. */
  getShownModuleChips(id: string): string[] {
    const v = this.comps[id];
    if (!v) return [];
    const out: string[] = [];
    for (let i = 0; i < v.chips.length; i++) if (v.chips[i].root.enabled && this.root.enabled) out.push(v.chipTexts[i]);
    return out;
  }

  /** Labels of the connections visible on the board right now. */
  getVisibleLinkLabels(): string[] {
    const out: string[] = [];
    for (let i = 0; i < this.linkOrder.length; i++) {
      const v = this.links[this.linkOrder[i]];
      if (v.visible && v.label && v.label.texts[0]) out.push(v.label.texts[0].text);
    }
    return out;
  }

  getVisibleLinkIds(): string[] {
    return this.linkOrder.filter((id) => this.links[id].visible);
  }

  getSelectedComponent(): string {
    return this.selectedComp;
  }

  getSelectedLink(): string {
    return this.selectedLink;
  }

  getCardTitle(): string {
    return this.card.isOpen() ? this.card.getTitle() : "";
  }

  getCardRows(): string[] {
    return this.card.isOpen() ? this.card.getRowTexts() : [];
  }

  getTitleText(): string {
    return this.titleText;
  }

  getNoteText(): string {
    return this.noteText;
  }

  getEmptyText(): string {
    return this.emptyText;
  }

  getBadgeText(): string {
    return this.badge && !isNull(this.badge.root) && this.badge.root.enabled ? this.badgeText : "";
  }

  /** World position of every component slab (to check that the layout stays put). */
  getComponentWorldPositions(): { [id: string]: vec3 } {
    const out: { [id: string]: vec3 } = {};
    for (let i = 0; i < this.compOrder.length; i++) {
      const v = this.comps[this.compOrder[i]];
      if (v && !isNull(v.root)) out[v.c.id] = v.root.getTransform().getWorldPosition();
    }
    return out;
  }

  getLayout(): ArchLayout | null {
    return this.layout;
  }

  private setLayer(parent: SceneObject, layer: LayerSet): void {
    for (let i = 0; i < parent.getChildrenCount(); i++) {
      const child = parent.getChild(i);
      child.layer = layer;
      this.setLayer(child, layer);
    }
  }
}

// ---- Helpers ---------------------------------------------------------------------------

function evidenceLine(e: ArchEvidence): string {
  if (!e.file) return e.excerpt;
  return e.file + (e.line > 0 ? ":" + e.line : "") + (e.excerpt ? "  " + e.excerpt : "");
}

function purposeSource(c: ArchComponent): string {
  const f = c.purposeFrom;
  const agent = f.by === "agent" || c.basis === "agent" ? " (given by the coding agent)" : "";
  if (f.file) return "From " + f.file + (f.line > 0 ? ":" + f.line : "") + (f.excerpt ? "  " + f.excerpt : "") + agent;
  if (f.derived) return "Derived from " + f.derived + agent;
  return "No source for this purpose" + agent;
}

type P2 = number[];

/** A flat quad facing +Y (board up) through four points given in either winding. */
function flatQuad(part: MeshPart, a: P2, b: P2, c: P2, d: P2, y: number, col: RGBA): void {
  // Cross product y-component of (b - a) x (c - a) in the xz plane decides the winding.
  const cy = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
  const pts = cy >= 0 ? [a, b, c, d] : [a, d, c, b];
  part.quad([pts[0][0], y, pts[0][1]], [pts[1][0], y, pts[1][1]], [pts[2][0], y, pts[2][1]], [pts[3][0], y, pts[3][1]], [0, 1, 0], col);
}

function flatTri(part: MeshPart, a: P2, b: P2, c: P2, y: number, col: RGBA): void {
  const cy = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
  const p = cy >= 0 ? [a, b, c] : [a, c, b];
  const i = part.vertex(p[0][0], y, p[0][1], 0, 1, 0, col);
  part.vertex(p[1][0], y, p[1][1], 0, 1, 0, col);
  part.vertex(p[2][0], y, p[2][1], 0, 1, 0, col);
  part.indices.push(i, i + 1, i + 2);
}

/** One straight ribbon from a to b, half width hw, lying at LINE_Y. */
function ribbon(part: MeshPart, a: P2, b: P2, hw: number, col: RGBA): void {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len = Math.sqrt(dx * dx + dz * dz);
  if (len < 1e-4) return;
  const sx = (-dz / len) * hw;
  const sz = (dx / len) * hw;
  flatQuad(part, [a[0] - sx, a[1] - sz], [a[0] + sx, a[1] + sz], [b[0] + sx, b[1] + sz], [b[0] - sx, b[1] - sz], LINE_Y, col);
}

/**
 * A route: ribbons along the polyline (dashed for weak links), a small square
 * where it leaves its source and an arrowhead where it enters its target.
 */
function drawRoute(part: MeshPart, points: number[][], hw: number, dashed: boolean, col: RGBA): void {
  if (points.length < 2) return;
  const pts = points.map((p) => [p[0], p[1]]);
  // Stop the shaft at the arrowhead's base.
  const n = pts.length;
  const tip = pts[n - 1];
  const prev = pts[n - 2];
  const ldx = tip[0] - prev[0];
  const ldz = tip[1] - prev[1];
  const llen = Math.sqrt(ldx * ldx + ldz * ldz);
  const arrow = Math.min(ARROW_LEN, llen * 0.8);
  const ux = llen > 1e-4 ? ldx / llen : 0;
  const uz = llen > 1e-4 ? ldz / llen : 1;
  const base = [tip[0] - ux * arrow, tip[1] - uz * arrow];
  pts[n - 1] = base;

  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.sqrt(dx * dx + dz * dz);
    if (len < 1e-4) continue;
    const ex = dx / len;
    const ez = dz / len;
    // Joints overlap by the half width so corners have no gaps.
    const s = i === 1 ? a : [a[0] - ex * hw, a[1] - ez * hw];
    const e = i === pts.length - 1 ? b : [b[0] + ex * hw, b[1] + ez * hw];
    if (!dashed) {
      ribbon(part, s, e, hw, col);
      continue;
    }
    const total = Math.sqrt((e[0] - s[0]) * (e[0] - s[0]) + (e[1] - s[1]) * (e[1] - s[1]));
    for (let t = 0; t < total; t += DASH + DASH_GAP) {
      const t1 = Math.min(total, t + DASH);
      ribbon(part, [s[0] + ex * t, s[1] + ez * t], [s[0] + ex * t1, s[1] + ez * t1], hw, col);
    }
  }
  // Port square at the source.
  const p0 = pts[0];
  const q = hw * 2.2;
  flatQuad(part, [p0[0] - q, p0[1] - q], [p0[0] + q, p0[1] - q], [p0[0] + q, p0[1] + q], [p0[0] - q, p0[1] + q], LINE_Y + 0.01, col);
  // Arrowhead at the target.
  const sx = -uz * ARROW_HALF;
  const sz = ux * ARROW_HALF;
  flatTri(part, [base[0] - sx, base[1] - sz], [base[0] + sx, base[1] + sz], tip, LINE_Y + 0.01, col);
}
