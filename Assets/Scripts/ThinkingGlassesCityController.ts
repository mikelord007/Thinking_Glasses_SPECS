/**
 * ThinkingGlassesCityController - the passive scene view of ThinkingGlassesCityState.
 *
 * Owns: the code-built ground (streets, town square, parks), one DistrictView
 * per district in state, the enlarged neighbourhood (FocusView) of the open
 * district, one FigureView per agent under FiguresRoot, and where each figure
 * stands: the parent in the square, a worker on the roof of the file it works
 * on, otherwise on the street in front of its district.
 *
 * Expects: to be constructed by ThinkingGlassesMain inside its OnStartEvent handler
 * with valid CityRefs (cityRoot, figuresRoot at CityRoot's origin with unit
 * scale, a vertex-colour material) and the CityState. Main calls sync(effects)
 * after every state change and update(dt) every frame.
 *
 * Must not: hold domain state (everything is re-read from CityState), mutate
 * CityState, create text, or decide what a pinch means (it only reports it).
 */

import { ThinkingGlassesCityState, CityEffect, AgentState, DistrictState, FileState } from "./ThinkingGlassesCityState";
import { ThinkingGlassesDistrictView } from "./ThinkingGlassesDistrictView";
import { ThinkingGlassesFocusView } from "./ThinkingGlassesFocusView";
import { ThinkingGlassesFigureView } from "./ThinkingGlassesFigureView";
import {
  CARD_BOTTOM_Y_CM, LOT_COUNT, LOT_D, LayoutId, PAD_TOP, SlotAllocator, SQUARE_SLOT, buildingShape, cardBottomLocal, lotCenter,
  parentSpotLocal, plotRect,
} from "./ThinkingGlassesCityLayout";
import { MeshPart, makeChild } from "./Meshes/MeshKit";
import { buildGround } from "./Meshes/CityBuilder";
import { buildStreetsGround } from "./Meshes/StreetsBuilder";
import { ThinkingGlassesStreetsDistrictView } from "./ThinkingGlassesStreetsDistrictView";
import { STREET_BLOCKS, StreetsPlan, streetShape, streetsLanternSpots, streetsSquareSpot } from "./ThinkingGlassesStreetsLayout";
import { RuntimeNames, SceneNames } from "./ThinkingGlassesSceneContracts";
import { FigureVariant, ThemeDef, ThemeId, activeTheme, setActiveTheme } from "./ThinkingGlassesTheme";
import { ThinkingGlassesThemeDecor } from "./ThinkingGlassesThemeDecor";
import { AgentRole } from "./ThinkingGlassesProtocol";

export interface CityRefs {
  cityRoot: SceneObject;
  figuresRoot: SceneObject;
  material: Material;
}

const UNKNOWN_BUBBLE_HEIGHT_CM = 5.5;
const CHIP_GAP_CM = 1.7;
const CHIP_ABOVE_PLATE_CM = 1.7;
const LOG = "[ThinkingGlassesCityController] ";
/** Street spots in front of a Streets district's front block, relative to its centre (x) and front edge (z). */
const STREETS_STREET_OFFSETS: number[][] = [[0, 0.5], [-1.4, 0.5], [1.4, 0.5], [-0.7, 0.5], [0.7, 0.5], [2.0, 0.5]];

/** What the controller needs from a district view (classic lot or Streets blocks). */
interface DistrictViewLike {
  readonly lot: number;
  onPinched: (() => void) | null;
  setDistrict(d: DistrictState, pulse: boolean): void;
  getTallest(): number;
  setOpen(open: boolean): void;
  isOpen(): boolean;
  update(dt: number): void;
  destroy(): void;
}

export class ThinkingGlassesCityController {
  /** A district block was pinched at overview scale. */
  onDistrictPinched: ((districtId: string) => void) | null = null;
  /** A file building was pinched / hovered in the open neighbourhood. */
  onFilePinched: ((districtId: string, path: string) => void) | null = null;
  onFileHover: ((districtId: string, path: string, hovered: boolean) => void) | null = null;
  /** A figure was pinched (its own body, not its bubble or chip). */
  onFigurePinched: ((agentId: string) => void) | null = null;

  private refs: CityRefs;
  private state: ThinkingGlassesCityState;
  private districtsRoot: SceneObject;
  private groundObject: SceneObject | null = null;
  private groundKey: string = "";
  private views: { [districtId: string]: DistrictViewLike } = {};
  private layout: LayoutId = "classic";
  /** The Streets plan, kept in step with state; null in the classic layout. */
  private plan: StreetsPlan | null = null;
  private focus: ThinkingGlassesFocusView;
  private selectedPath: string = "";
  private figures: { [agentId: string]: ThinkingGlassesFigureView } = {};
  private figureOrder: string[] = [];
  private allocator: SlotAllocator = new SlotAllocator();
  private decor: ThinkingGlassesThemeDecor;
  private reducedEffects: boolean = false;

  constructor(refs: CityRefs, state: ThinkingGlassesCityState) {
    this.refs = refs;
    this.state = state;
    this.decor = new ThinkingGlassesThemeDecor(refs.cityRoot, refs.material);

    // The generated slab carries a printed three-plot layout; the city now
    // draws its own ground, so the slab is switched off (it stays in the scene).
    this.hideAuthored(SceneNames.cityBase);
    for (let i = 0; i < 3; i++) this.hideAuthored(SceneNames.buildingSlotPrefix + i);

    this.districtsRoot = makeChild(refs.cityRoot, RuntimeNames.districtsRoot);
    this.focus = new ThinkingGlassesFocusView(refs.cityRoot, refs.material);
    this.focus.onFilePinched = (path) => {
      const id = this.state.getOpenDistrictId();
      if (id && this.onFilePinched) this.onFilePinched(id, path);
    };
    this.focus.onFileHover = (path, hovered) => {
      const id = this.state.getOpenDistrictId();
      if (id && this.onFileHover) this.onFileHover(id, path, hovered);
    };

    this.syncAll();
  }

  // ---------------------------------------------------------------- sync

  sync(effects: CityEffect[]): void {
    const list = effects || [];

    for (let i = 0; i < list.length; i++) {
      const kind = list[i].kind;
      if (kind === "reset" || kind === "sessionRefreshed") {
        // A new session lays its streets out afresh; a refresh keeps every address.
        if (kind === "reset" && this.plan) this.renewPlan();
        this.syncAll();
        return;
      }
    }

    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      switch (e.kind) {
        case "districtsChanged":
          this.syncDistricts();
          break;
        case "districtFiles":
          if (this.plan) this.syncPlan();
          this.syncDistrict(e.districtId, true);
          this.restandAgents(e.districtId);
          break;
        case "districtHighlight":
          this.syncDistrict(e.districtId, true);
          break;
        case "agentSpawned":
          this.syncAgent(e.agentId, true);
          break;
        case "agentMoved":
        case "agentChanged":
          this.syncAgent(e.agentId, false);
          break;
        default:
          break;
      }
    }

    this.removeStaleFigures();
    this.syncFocus();
  }

  syncAll(): void {
    // Main's resetCity() empties state and calls this: the plan starts over too.
    if (this.plan && this.state.getDistricts().length === 0) this.renewPlan();
    this.removeStaleFigures();
    this.syncDistricts();
    const agents = this.state.getAgents();
    for (let i = 0; i < agents.length; i++) this.syncAgent(agents[i].agentId, false);
    this.syncFocus();
  }

  // ---------------------------------------------------------------- theme

  /**
   * Switch the city's look in place: ground, every district mesh, the open
   * neighbourhood, every figure's rig and the decor are rebuilt from the theme
   * definition. Layout, agents, their spots, actions and raised hands are
   * untouched (nothing here reads or writes CityState).
   */
  setTheme(id: ThemeId, reducedEffects: boolean): void {
    const changed = activeTheme().id !== id;
    const theme = setActiveTheme(id);
    this.reducedEffects = reducedEffects;
    this.decor.setTheme(theme, reducedEffects, this.lanternSpots());
    if (!changed) return;

    this.groundKey = "";
    this.syncGround();
    const districts = this.state.getDistricts();
    for (let i = 0; i < districts.length; i++) {
      const view = this.views[districts[i].id];
      if (view) view.setDistrict(districts[i], false);
    }
    const openId = this.state.getOpenDistrictId();
    const open = openId ? this.state.getDistrict(openId) : null;
    if (open) this.focus.rebuildLook(open);
    for (let i = 0; i < this.figureOrder.length; i++) {
      const figure = this.figures[this.figureOrder[i]];
      if (figure && !isNull(figure.root)) figure.setVariant(this.variantFor(figure.role, theme));
    }
  }

  /** Reduced effects changed: only the decor cares (no falling snow). */
  setReducedEffects(reduced: boolean): void {
    if (reduced === this.reducedEffects) return;
    this.reducedEffects = reduced;
    this.decor.setTheme(activeTheme(), reduced, this.lanternSpots());
  }

  // ---------------------------------------------------------------- layout

  /**
   * Switch between the classic lots and the Streets plan. Every district view,
   * the ground and the open neighbourhood are rebuilt; agents keep their state and
   * walk to their building's new place. A Streets plan made now lays out the
   * current districts from scratch (shortest files to the front).
   */
  setLayout(id: LayoutId): void {
    if (id === this.layout) return;
    this.layout = id;
    this.plan = id === "streets" ? new StreetsPlan() : null;
    this.focus.setStreets(this.plan);
    for (const key in this.views) this.views[key].destroy();
    this.views = {};
    this.allocator.reset();
    this.groundKey = "";
    this.decor.setTheme(activeTheme(), this.reducedEffects, this.lanternSpots());
    this.syncAll();
  }

  getLayout(): LayoutId {
    return this.layout;
  }

  /** The Streets plan (null in the classic layout). Test surface. */
  getStreetsPlan(): StreetsPlan | null {
    return this.plan;
  }

  /** A fresh Streets plan (new session); the open neighbourhood follows it. */
  private renewPlan(): void {
    this.plan = new StreetsPlan();
    this.focus.setStreets(this.plan);
  }

  private lanternSpots(): number[][] | null {
    return this.plan ? streetsLanternSpots() : null;
  }

  /** Bring the Streets plan in line with state; rebuild districts whose blocks or buildings changed. */
  private syncPlan(): void {
    if (!this.plan) return;
    const r = this.plan.sync(this.state.getDistricts());
    for (let i = 0; i < r.changed.length; i++) {
      const view = this.views[r.changed[i]];
      const d = this.state.getDistrict(r.changed[i]);
      if (view && d) view.setDistrict(d, false);
    }
    if (r.groundChanged) this.syncGround();
  }

  getThemeId(): ThemeId {
    return activeTheme().id;
  }

  /** The figure look an agent shows right now, "" when it has no figure. */
  getFigureVariant(agentId: string): string {
    const figure = this.getFigure(agentId);
    return figure && !isNull(figure.root) ? figure.getVariant() : "";
  }

  getSnowflakeCount(): number {
    return this.decor.getSnowflakeCount();
  }

  getLanternCount(): number {
    return this.decor.getLanternCount();
  }

  private variantFor(role: AgentRole, theme: ThemeDef): FigureVariant {
    return role === "parent" ? theme.parentFigure : theme.workerFigure;
  }

  update(dt: number): void {
    this.decor.update(dt);
    for (const id in this.views) this.views[id].update(dt);
    this.focus.update(dt);
    for (let i = 0; i < this.figureOrder.length; i++) {
      const figure = this.figures[this.figureOrder[i]];
      if (figure) figure.update(dt);
    }
  }

  // ---------------------------------------------------------------- queries

  getFigure(agentId: string): ThinkingGlassesFigureView | null {
    if (!agentId) return null;
    const figure = this.figures[agentId];
    return figure ? figure : null;
  }

  getFigureCount(): number {
    return this.figureOrder.length;
  }

  getFigureWorldPosition(agentId: string): vec3 {
    const figure = this.getFigure(agentId);
    if (figure && !isNull(figure.root)) return figure.getWorldPosition();
    return this.localToWorld(parentSpotLocal());
  }

  /** True while the agent's figure stands in the city (a finished worker has left). */
  isFigurePresent(agentId: string): boolean {
    const figure = this.getFigure(agentId);
    return !!figure && !isNull(figure.root) && figure.isPresent();
  }

  /**
   * Where an agent's activity chip floats: above its head, and for a worker in
   * a district above that district's pick box and name plate, so the chip is
   * never hidden inside the block.
   */
  getChipAnchorWorld(agentId: string): vec3 {
    const figure = this.getFigure(agentId);
    if (!figure || isNull(figure.root)) return this.localToWorld(parentSpotLocal());
    const top = figure.getTopWorldPosition();
    let y = top.y + CHIP_GAP_CM;
    const agent = this.state.getAgent(agentId);
    const view = agent ? this.views[agent.building] : null;
    const label = agent && view ? this.getDistrictLabelLocal(agent.building) : null;
    if (label) y = Math.max(y, this.localToWorld(label).y + CHIP_ABOVE_PLATE_CM);
    return new vec3(top.x, y, top.z);
  }

  getBubbleAnchorWorld(agentId: string): vec3 {
    const figure = this.getFigure(agentId);
    if (figure && !isNull(figure.root)) return figure.getTopWorldPosition();
    const spot = parentSpotLocal();
    return this.localToWorld(new vec3(spot.x, spot.y + UNKNOWN_BUBBLE_HEIGHT_CM, spot.z));
  }

  isDistrictOpen(districtId: string): boolean {
    const view = districtId ? this.views[districtId] : null;
    return !!view && view.isOpen();
  }

  getDistrictViewCount(): number {
    let n = 0;
    for (const id in this.views) n++;
    return n;
  }

  /** The file selected in the open neighbourhood, "" when none. */
  getSelectedPath(): string {
    return this.selectedPath;
  }

  setSelectedPath(path: string): void {
    if (this.selectedPath === path) return;
    this.selectedPath = path;
    this.syncFocus();
  }

  /** City-local roof centre of a file's building at overview scale, or null. */
  getFileRoofLocal(districtId: string, path: string): vec3 | null {
    const d = this.state.getDistrict(districtId);
    const f = d ? this.findFile(d, path) : null;
    if (!d || !f) return null;
    if (this.plan) {
      const cell = this.plan.getCell(d.id, f.path);
      if (!cell) return null;
      const s = streetShape(f.path, f.tier, f.lines, cell.cellW, cell.cellD);
      return new vec3(cell.x, PAD_TOP + s.roofY + 0.06, cell.z);
    }
    const rect = plotRect(d.side, f.plot);
    const shape = buildingShape(f.path, f.tier, rect);
    const c = lotCenter(d.lot);
    return new vec3(c.x + rect.x, PAD_TOP + shape.roofY + 0.06, c.z + rect.z);
  }

  /** City-local point above a district's skyline where its name plate floats. */
  getDistrictLabelLocal(districtId: string): vec3 | null {
    const d = this.state.getDistrict(districtId);
    const view = this.views[districtId];
    if (!d || !view) return null;
    if (this.plan) {
      const b = this.plan.getBounds(d.id);
      if (!b) return null;
      const front = STREET_BLOCKS[this.plan.getFrontBlock(d.id)];
      const zFront = front.z + front.d / 2;
      const liftS = zFront < -3 ? 2.6 : zFront < 3 ? 1.3 : 0;
      return new vec3(front.x, PAD_TOP + view.getTallest() + 1.5 + liftS, zFront - 1.2);
    }
    const c = lotCenter(d.lot);
    // Plates of the rows further back float higher: a hand ray is flatter than the
    // line of sight, and must clear the blocks in front to reach them.
    const lift = c.z < -LOT_D / 2 ? 2.6 : c.z < LOT_D / 2 ? 1.3 : 0;
    return new vec3(c.x, PAD_TOP + view.getTallest() + 1.5 + lift, c.z + LOT_D / 2 - 1.2);
  }

  /** City-local point where a card for an agent at this district (or the square) has its bottom edge. */
  getCardBottomLocal(districtId: string): vec3 {
    const lot = this.state.getDistrictLot(districtId);
    if (!this.plan) return cardBottomLocal(lot >= 0 ? lot : SQUARE_SLOT);
    const b = lot >= 0 ? this.plan.getBounds(districtId) : null;
    if (!b) return cardBottomLocal(SQUARE_SLOT);
    return new vec3((b.x0 + b.x1) / 2, CARD_BOTTOM_Y_CM, (b.z0 + b.z1) / 2);
  }

  localToWorld(cityLocal: vec3): vec3 {
    if (!this.refs.cityRoot || isNull(this.refs.cityRoot)) return cityLocal;
    return this.refs.cityRoot.getTransform().getWorldTransform().multiplyPoint(cityLocal);
  }

  // ---------------------------------------------------------------- districts

  private hideAuthored(name: string): void {
    const root = this.refs.cityRoot;
    for (let i = 0; i < root.getChildrenCount(); i++) {
      const child = root.getChild(i);
      if (child.name === name) child.enabled = false;
    }
  }

  private findFile(d: DistrictState, path: string): FileState | null {
    for (let i = 0; i < d.files.length; i++) if (d.files[i].path === path) return d.files[i];
    return null;
  }

  private syncDistricts(): void {
    const districts = this.state.getDistricts();
    const wanted: { [id: string]: boolean } = {};
    for (let i = 0; i < districts.length; i++) wanted[districts[i].id] = true;
    for (const id in this.views) {
      if (!wanted[id] || this.views[id].lot !== this.state.getDistrictLot(id)) {
        this.views[id].destroy();
        delete this.views[id];
      }
    }
    if (this.plan) this.plan.sync(districts);
    for (let i = 0; i < districts.length; i++) this.syncDistrict(districts[i].id, false);
    this.syncGround();
  }

  private syncDistrict(districtId: string, pulse: boolean): void {
    const d = this.state.getDistrict(districtId);
    if (!d) return;
    const existing = this.views[d.id];
    if (existing) {
      existing.setDistrict(d, pulse);
      return;
    }
    const view: DistrictViewLike = this.plan
      ? new ThinkingGlassesStreetsDistrictView(this.districtsRoot, d, this.refs.material, this.plan)
      : new ThinkingGlassesDistrictView(this.districtsRoot, d, this.refs.material);
    const id = d.id;
    view.onPinched = () => {
      if (this.onDistrictPinched) this.onDistrictPinched(id);
    };
    this.views[id] = view;
  }

  /** Paving, streets, square, and a park on every lot without a district. */
  private syncGround(): void {
    if (this.plan) {
      const key = "streets|" + this.plan.getGroundKey();
      if (key === this.groundKey && this.groundObject && !isNull(this.groundObject)) return;
      this.groundKey = key;
      if (this.groundObject && !isNull(this.groundObject)) this.groundObject.destroy();
      this.groundObject = makeChild(this.refs.cityRoot, RuntimeNames.ground);
      const streets = new MeshPart();
      buildStreetsGround(streets, this.plan.getOpenBlocks());
      streets.attachTo(this.groundObject, this.refs.material);
      return;
    }
    const occupied: boolean[] = [];
    for (let lot = 0; lot < LOT_COUNT; lot++) occupied.push(false);
    const districts = this.state.getDistricts();
    for (let i = 0; i < districts.length; i++) occupied[districts[i].lot] = true;
    const key = occupied.join(",");
    if (key === this.groundKey && this.groundObject && !isNull(this.groundObject)) return;
    this.groundKey = key;
    if (this.groundObject && !isNull(this.groundObject)) this.groundObject.destroy();
    this.groundObject = makeChild(this.refs.cityRoot, RuntimeNames.ground);
    const part = new MeshPart();
    buildGround(part, occupied);
    part.attachTo(this.groundObject, this.refs.material);
  }

  /** The neighbourhood is shown iff state says a district is the open detail. */
  private syncFocus(): void {
    const openId = this.state.getOpenDistrictId();
    for (const id in this.views) {
      const open = id === openId;
      if (this.views[id].isOpen() !== open) this.views[id].setOpen(open);
    }
    const d = openId ? this.state.getDistrict(openId) : null;
    if (!d) {
      this.selectedPath = "";
      if (this.focus.isOpen()) this.focus.hide();
      return;
    }
    if (this.focus.isOpen() && this.focus.getDistrictId() !== d.id) {
      this.selectedPath = "";
      this.focus.hide();
    }
    this.focus.show(d, this.selectedPath);
  }

  // ---------------------------------------------------------------- figures

  /** The one agent that stands on the parent spot: the first role "parent" in spawn order. */
  private parentAgentId(): string {
    const agents = this.state.getAgents();
    for (let i = 0; i < agents.length; i++) {
      if (agents[i].role === "parent") return agents[i].agentId;
    }
    return "";
  }

  private spotFor(agent: AgentState): vec3 {
    if (agent.agentId === this.parentAgentId()) {
      this.allocator.release(agent.agentId);
      return parentSpotLocal();
    }
    // On the roof of the file it works on: visible over the skyline from the seat.
    const roof = agent.path ? this.getFileRoofLocal(agent.building, agent.path) : null;
    if (roof) {
      this.allocator.release(agent.agentId);
      return roof;
    }
    const lot = this.state.getDistrictLot(agent.building);
    if (this.plan) return this.streetsSpot(agent.agentId, lot >= 0 ? agent.building : "");
    return this.allocator.assign(agent.agentId, lot >= 0 ? lot : SQUARE_SLOT);
  }

  /** Streets: a spot on the street in front of the district's front block, or on the square. */
  private streetsSpot(agentId: string, districtId: string): vec3 {
    const plan = this.plan as StreetsPlan;
    const block = districtId ? plan.getFrontBlock(districtId) : -1;
    return this.allocator.assignWith(agentId, block >= 0 ? block : SQUARE_SLOT, (index) => {
      if (block < 0) {
        const s = streetsSquareSpot(index);
        return new vec3(s.x, 0, s.z);
      }
      const b = STREET_BLOCKS[block];
      const o = STREETS_STREET_OFFSETS[index % 6];
      return new vec3(b.x + o[0], 0, b.z + b.d / 2 + o[1] + Math.floor(index / 6) * 0.3);
    });
  }

  /** A district's buildings changed: anyone standing on one of its roofs follows the roof. */
  private restandAgents(districtId: string): void {
    const agents = this.state.getAgents();
    for (let i = 0; i < agents.length; i++) {
      if (agents[i].building === districtId) this.syncAgent(agents[i].agentId, false);
    }
  }

  /** Creates the figure if needed (snapped to its spot) and pushes the agent's whole view state. */
  private syncAgent(agentId: string, snap: boolean): void {
    const agent = this.state.getAgent(agentId);
    if (!agent) return; // gone from state: removeStaleFigures() cleans it up

    let figure = this.figures[agentId];
    let created = false;
    if (figure && isNull(figure.root)) {
      // The scene object was destroyed behind our back: forget it and rebuild.
      this.dropFigure(agentId, false);
      figure = undefined;
    }
    if (!figure) {
      if (!this.refs.figuresRoot || isNull(this.refs.figuresRoot)) {
        print(LOG + "figuresRoot is missing; cannot show agent " + agentId);
        return;
      }
      figure = new ThinkingGlassesFigureView(
        this.refs.figuresRoot, agent.agentId, agent.role, this.refs.material, this.variantFor(agent.role, activeTheme())
      );
      this.figures[agentId] = figure;
      this.figureOrder.push(agentId);
      created = true;
      const id = agentId;
      const view = figure;
      figure.onPinched = () => {
        if (this.onFigurePinched) this.onFigurePinched(id);
      };
      figure.onHover = (hovered) => view.setOutline(hovered);
    }

    figure.setTargetLocalPosition(this.spotFor(agent), created || snap);
    figure.setAction(agent.action);
    figure.setDone(agent.done);
    figure.setHandRaised(agent.handRaised);
  }

  /** Destroys every figure whose agent is no longer in state and frees its spot. */
  private removeStaleFigures(): void {
    const ids = this.figureOrder.slice();
    for (let i = 0; i < ids.length; i++) {
      if (!this.state.getAgent(ids[i])) this.dropFigure(ids[i], true);
    }
  }

  private dropFigure(agentId: string, destroyView: boolean): void {
    const figure = this.figures[agentId];
    if (figure && destroyView) figure.destroy();
    delete this.figures[agentId];
    const index = this.figureOrder.indexOf(agentId);
    if (index >= 0) this.figureOrder.splice(index, 1);
    this.allocator.release(agentId);
  }
}
