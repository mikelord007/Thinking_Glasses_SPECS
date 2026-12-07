/**
 * ThinkingGlassesCityController - the passive scene view of ThinkingGlassesCityState.
 *
 * Owns: the code-built ground (streets, town square, open land), the StreetsPlan
 * (which blocks and cells each district gets), one StreetsDistrictView per
 * district in state, the enlarged neighbourhood (FocusView) of the open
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
import { ThinkingGlassesFocusView } from "./ThinkingGlassesFocusView";
import { ThinkingGlassesFigureView } from "./ThinkingGlassesFigureView";
import { CARD_BOTTOM_Y_CM, PAD_TOP, SlotAllocator, SQUARE_SLOT } from "./ThinkingGlassesCityLayout";
import { MeshPart, makeChild } from "./Meshes/MeshKit";
import { buildStreetsGround } from "./Meshes/StreetsBuilder";
import { ThinkingGlassesStreetsDistrictView } from "./ThinkingGlassesStreetsDistrictView";
import { CitySize, StreetsPlan, parentSpotLocal, setActiveStreetsGrid, streetShape, streetsSquareSpot } from "./ThinkingGlassesStreetsLayout";
import { SizeProfile, remapCompactXZ, sizeProfile, uiHeightWorld } from "./ThinkingGlassesCitySize";
import { cityFootprint } from "./ThinkingGlassesCityLayout";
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
/** A district's name plate floats this far above its tallest roof: clear of a 4 cm worker standing there. */
const PLATE_OVER_ROOF_CM = 4.6;
const LOG = "[ThinkingGlassesCityController] ";
/** Street spots in front of a district's front block, relative to its centre (x) and front edge (z). */
const STREETS_STREET_OFFSETS: number[][] = [[0, 0.5], [-1.4, 0.5], [1.4, 0.5], [-0.7, 0.5], [0.7, 0.5], [2.0, 0.5]];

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
  private views: { [districtId: string]: ThinkingGlassesStreetsDistrictView } = {};
  /** Which blocks and cells each district has, kept in step with state. */
  private plan: StreetsPlan = new StreetsPlan();
  /** Compact or Enlarged; each size keeps its own plan for the session, so its addresses stay put. */
  private size: CitySize = "compact";
  private plans: { [size: string]: StreetsPlan } = {};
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
    this.focus = new ThinkingGlassesFocusView(refs.cityRoot, refs.material, this.plan);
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
        if (kind === "reset") this.renewPlan();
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
          this.syncPlan();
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
    if (this.state.getDistricts().length === 0) this.renewPlan();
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
    this.decor.setTheme(theme, reducedEffects);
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
    this.decor.setTheme(activeTheme(), reduced);
  }

  // ---------------------------------------------------------------- plan

  /** The city plan (blocks, cells, open land). Test surface. */
  getStreetsPlan(): StreetsPlan {
    return this.plan;
  }

  /** A fresh plan (new session) for each size; the open neighbourhood follows it. */
  private renewPlan(): void {
    this.plan = new StreetsPlan(this.size);
    this.plans = {};
    this.plans[this.size] = this.plan;
    setActiveStreetsGrid(this.plan.getGrid());
    this.focus.setStreets(this.plan);
  }

  // ---------------------------------------------------------------- size

  getCitySize(): CitySize {
    return this.size;
  }

  getSizeProfile(): SizeProfile {
    return sizeProfile(this.size);
  }

  /** Changes when the grid (and so the footprint) changes: Enlarged may grow it at the first layout. */
  getGridId(): string {
    return this.size + "|" + this.plan.getGrid().id;
  }

  /**
   * Lay the city out for another size, once. Each size keeps its own plan for the
   * session (addresses stay stable within a size; they may differ between sizes).
   * State is untouched: agents, raised hands, questions and the open detail carry
   * over; figures snap to their spots on the new plan. The caller (Main) scales and
   * places CityRoot.
   */
  setCitySize(size: CitySize): void {
    if (size === this.size) return;
    this.size = size;
    let plan = this.plans[size];
    if (!plan) {
      plan = new StreetsPlan(size);
      this.plans[size] = plan;
    }
    this.plan = plan;
    this.plan.sync(this.state.getDistricts());
    setActiveStreetsGrid(this.plan.getGrid());
    this.focus.setStreets(this.plan);
    for (const id in this.views) this.views[id].destroy();
    this.views = {};
    this.groundKey = "";
    this.allocator.reset();
    this.syncDistricts();
    const agents = this.state.getAgents();
    for (let i = 0; i < agents.length; i++) this.syncAgent(agents[i].agentId, true);
    this.decor.setTheme(activeTheme(), this.reducedEffects);
    this.syncFocus();
  }

  /** The city's world scale right now (1 on the desk). */
  private cityScale(): number {
    if (!this.refs.cityRoot || isNull(this.refs.cityRoot)) return 1;
    return this.refs.cityRoot.getTransform().getWorldScale().x;
  }

  /**
   * World point for a floating card or panel anchored at city-local (x, z) whose
   * height is given in Compact cm (e.g. CARD_BOTTOM_Y_CM). Compact: localToWorld.
   * Enlarged: over (x, z), at reading height above the floor map (see CitySize).
   */
  uiPointWorld(local: vec3): vec3 {
    const p = sizeProfile(this.size);
    if (p.size === "compact") return this.localToWorld(local);
    const base = this.localToWorld(new vec3(local.x, 0, local.z));
    if (!this.refs.cityRoot || isNull(this.refs.cityRoot)) return base;
    const up = this.refs.cityRoot.getTransform().getWorldRotation().multiplyVec3(vec3.up());
    return base.add(up.uniformScale(uiHeightWorld(local.y, p)));
  }

  /** City-local (x, z) of a point given in Compact city-local cm beside the desk city (stands, pedestal). */
  compactAnchorToLocal(compactLocal: vec3): vec3 {
    const xz = remapCompactXZ(compactLocal.x, compactLocal.z, cityFootprint(), sizeProfile(this.size));
    return new vec3(xz.x, compactLocal.y, xz.z);
  }

  /** World point of a side panel anchored in Compact city-local cm (the board stand, the settings card). */
  sideAnchorWorld(compactLocal: vec3): vec3 {
    return this.uiPointWorld(this.compactAnchorToLocal(compactLocal));
  }

  /** Bring the plan in line with state; rebuild districts whose blocks or buildings changed. */
  private syncPlan(): void {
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
    // Gaps are city cm: on the floor city they grow with it.
    const k = this.cityScale();
    let y = top.y + CHIP_GAP_CM * k;
    const agent = this.state.getAgent(agentId);
    const view = agent ? this.views[agent.building] : null;
    const label = agent && view ? this.getDistrictLabelLocal(agent.building) : null;
    if (label) y = Math.max(y, this.localToWorld(label).y + CHIP_ABOVE_PLATE_CM * k);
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
    const cell = this.plan.getCell(d.id, f.path);
    if (!cell) return null;
    const s = streetShape(f.path, f.tier, f.lines, cell.cellW, cell.cellD, this.plan.getGrid().buildingScale);
    return new vec3(cell.x, PAD_TOP + s.roofY + 0.06, cell.z);
  }

  /** City-local point above a district's skyline where its name plate floats. */
  getDistrictLabelLocal(districtId: string): vec3 | null {
    const d = this.state.getDistrict(districtId);
    const view = this.views[districtId];
    if (!d || !view) return null;
    const b = this.plan.getBounds(d.id);
    if (!b) return null;
    const grid = this.plan.getGrid();
    const front = grid.blocks[this.plan.getFrontBlock(d.id)];
    const zFront = front.z + front.d / 2;
    // The plate floats over the head of a worker standing on the district's tallest
    // roof, so a worker never hides its own district's name. Plates of the back rows
    // float a little higher still: a hand ray is flatter than the line of sight.
    const lift = zFront < -grid.cityD * 0.12 ? 1.3 : 0;
    return new vec3(front.x, PAD_TOP + view.getTallest() + PLATE_OVER_ROOF_CM + lift, zFront - 1.2);
  }

  /** City-local point where a card for an agent at this district (or the square) has its bottom edge. */
  getCardBottomLocal(districtId: string): vec3 {
    const lot = this.state.getDistrictLot(districtId);
    const b = lot >= 0 ? this.plan.getBounds(districtId) : null;
    const sq = this.plan.getGrid().square;
    if (!b) return new vec3(sq.x, CARD_BOTTOM_Y_CM, sq.z);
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
    this.plan.sync(districts);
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
    const view = new ThinkingGlassesStreetsDistrictView(this.districtsRoot, d, this.refs.material, this.plan);
    const id = d.id;
    view.onPinched = () => {
      if (this.onDistrictPinched) this.onDistrictPinched(id);
    };
    this.views[id] = view;
  }

  /** Paving, streets, the square, and open land on every block without a district. */
  private syncGround(): void {
    // The plan picks its grid at the first layout (Enlarged may grow it): the helpers follow.
    setActiveStreetsGrid(this.plan.getGrid());
    const key = this.plan.getGroundKey();
    if (key === this.groundKey && this.groundObject && !isNull(this.groundObject)) return;
    this.groundKey = key;
    if (this.groundObject && !isNull(this.groundObject)) this.groundObject.destroy();
    this.groundObject = makeChild(this.refs.cityRoot, RuntimeNames.ground);
    const streets = new MeshPart();
    buildStreetsGround(streets, this.plan.getGrid(), this.plan.getOpenBlocks());
    streets.attachTo(this.groundObject, this.refs.material);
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
    return this.streetsSpot(agent.agentId, lot >= 0 ? agent.building : "");
  }

  /** A spot on the street in front of the district's front block, or on the square. */
  private streetsSpot(agentId: string, districtId: string): vec3 {
    const plan = this.plan;
    const block = districtId ? plan.getFrontBlock(districtId) : -1;
    return this.allocator.assignWith(agentId, block >= 0 ? block : SQUARE_SLOT, (index) => {
      if (block < 0) {
        const s = streetsSquareSpot(index);
        return new vec3(s.x, 0, s.z);
      }
      const b = plan.getGrid().blocks[block];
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
