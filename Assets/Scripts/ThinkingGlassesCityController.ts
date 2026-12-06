/**
 * ThinkingGlassesCityController - the passive scene view of ThinkingGlassesCityState.
 *
 * Owns: the three BuildingViews (one per building slot), one FigureView per agent
 * under FiguresRoot, standing-spot assignment, pushing files / highlight / roof
 * state into the buildings, and reporting roof pinches upward.
 *
 * Expects: to be constructed by ThinkingGlassesMain inside its OnStartEvent handler
 * with valid CityRefs (cityRoot, three building slot objects, figuresRoot at
 * CityRoot's origin with unit scale, a vertex-colour material) and the CityState.
 * Main calls sync(effects) after every state change and update(dt) every frame.
 *
 * Must not: hold domain state (everything is re-read from CityState), mutate
 * CityState, create text, or decide what a pinch means (it only reports it).
 */

import { ThinkingGlassesCityState, CityEffect, AgentState, BuildingState } from "./ThinkingGlassesCityState";
import { ThinkingGlassesBuildingView } from "./ThinkingGlassesBuildingView";
import { ThinkingGlassesFigureView } from "./ThinkingGlassesFigureView";
import { SlotAllocator, SQUARE_SLOT, parentSpotLocal } from "./ThinkingGlassesCityLayout";

export interface CityRefs {
  cityRoot: SceneObject;
  buildingSlots: SceneObject[]; // length 3
  figuresRoot: SceneObject;
  material: Material;
}

const SLOT_COUNT = 3;
const UNKNOWN_BUBBLE_HEIGHT_CM = 5.5;
const LOG = "[ThinkingGlassesCityController] ";

export class ThinkingGlassesCityController {
  /** Called with the building id shown in the pinched slot; never for an empty slot. */
  onRoofPinched: ((buildingId: string) => void) | null = null;

  private refs: CityRefs;
  private state: ThinkingGlassesCityState;
  private buildingViews: (ThinkingGlassesBuildingView | null)[] = [];
  private figures: { [agentId: string]: ThinkingGlassesFigureView } = {};
  private figureOrder: string[] = [];
  private allocator: SlotAllocator = new SlotAllocator();

  constructor(refs: CityRefs, state: ThinkingGlassesCityState) {
    this.refs = refs;
    this.state = state;

    for (let i = 0; i < SLOT_COUNT; i++) {
      const slotObject = refs.buildingSlots ? refs.buildingSlots[i] : null;
      if (!slotObject || isNull(slotObject)) {
        print(LOG + "building slot " + i + " is missing; that building will not be shown");
        this.buildingViews.push(null);
        continue;
      }
      const view = new ThinkingGlassesBuildingView(slotObject, i, refs.material);
      const slotIndex = i;
      view.onRoofPinched = () => this.handleRoofPinched(slotIndex);
      this.buildingViews.push(view);
    }

    this.syncAll();
  }

  // ---------------------------------------------------------------- sync

  sync(effects: CityEffect[]): void {
    const list = effects || [];

    for (let i = 0; i < list.length; i++) {
      const kind = list[i].kind;
      if (kind === "reset" || kind === "sessionRefreshed") {
        this.syncAll();
        return;
      }
    }

    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      switch (e.kind) {
        case "buildingsChanged":
          this.syncBuildings();
          break;
        case "buildingFiles":
          this.syncBuildingSlot(this.state.getBuildingSlot(e.buildingId));
          break;
        case "agentSpawned":
          this.syncAgent(e.agentId, true);
          break;
        case "agentMoved":
          this.syncAgent(e.agentId, false);
          break;
        case "agentChanged":
          this.syncAgent(e.agentId, false);
          break;
        default:
          break;
      }
    }

    this.removeStaleFigures();
    this.syncRoofs();
  }

  syncAll(): void {
    this.removeStaleFigures();
    this.syncBuildings();

    const agents = this.state.getAgents();
    for (let i = 0; i < agents.length; i++) {
      this.syncAgent(agents[i].agentId, false);
    }

    this.syncRoofs();
  }

  update(dt: number): void {
    for (let i = 0; i < this.buildingViews.length; i++) {
      const view = this.buildingViews[i];
      if (view) view.update(dt);
    }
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

  getBubbleAnchorWorld(agentId: string): vec3 {
    const figure = this.getFigure(agentId);
    if (figure && !isNull(figure.root)) return figure.getTopWorldPosition();
    const spot = parentSpotLocal();
    return this.localToWorld(new vec3(spot.x, spot.y + UNKNOWN_BUBBLE_HEIGHT_CM, spot.z));
  }

  getBuildingView(slot: number): ThinkingGlassesBuildingView | null {
    if (slot < 0 || slot >= this.buildingViews.length) return null;
    return this.buildingViews[slot];
  }

  isRoofOpen(buildingId: string): boolean {
    if (!buildingId) return false;
    const view = this.getBuildingView(this.state.getBuildingSlot(buildingId));
    return view ? view.isRoofOpen() : false;
  }

  localToWorld(cityLocal: vec3): vec3 {
    if (!this.refs.cityRoot || isNull(this.refs.cityRoot)) return cityLocal;
    return this.refs.cityRoot.getTransform().getWorldTransform().multiplyPoint(cityLocal);
  }

  // ---------------------------------------------------------------- buildings

  private handleRoofPinched(slot: number): void {
    const building = this.buildingAtSlot(slot);
    if (!building) return;
    if (this.onRoofPinched) this.onRoofPinched(building.id);
  }

  private buildingAtSlot(slot: number): BuildingState | null {
    if (slot < 0) return null;
    const buildings = this.state.getBuildings();
    if (slot >= buildings.length) return null;
    const building = buildings[slot];
    return building ? building : null;
  }

  private syncBuildings(): void {
    for (let i = 0; i < this.buildingViews.length; i++) this.syncBuildingSlot(i);
  }

  private syncBuildingSlot(slot: number): void {
    const view = this.getBuildingView(slot);
    if (!view) return;
    const building = this.buildingAtSlot(slot);
    if (!building) {
      // A slot with no building keeps an empty, closed building.
      view.setFiles([]);
      view.setHighlightedFile(null);
      return;
    }
    view.setFiles(building.files ? building.files.slice() : []);
    view.setHighlightedFile(this.state.getHighlightedFile(building.id) || null);
  }

  /** Roof of slot i is open iff state says its building id is the open roof. */
  private syncRoofs(): void {
    const openId = this.state.getOpenRoofBuildingId();
    for (let i = 0; i < this.buildingViews.length; i++) {
      const view = this.buildingViews[i];
      if (!view) continue;
      const building = this.buildingAtSlot(i);
      const shouldOpen = !!building && openId !== "" && building.id === openId;
      if (view.isRoofOpen() !== shouldOpen) view.setRoofOpen(shouldOpen);
    }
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
    const slot = this.state.getBuildingSlot(agent.building);
    return this.allocator.assign(agent.agentId, slot >= 0 ? slot : SQUARE_SLOT);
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
      figure = new ThinkingGlassesFigureView(this.refs.figuresRoot, agent.agentId, agent.role, this.refs.material);
      this.figures[agentId] = figure;
      this.figureOrder.push(agentId);
      created = true;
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
