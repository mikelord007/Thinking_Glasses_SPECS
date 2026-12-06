/**
 * ThinkingGlassesCityState - the domain state of the city.
 *
 * Owns: the session, the building slots, the agents, the input requests and the
 * single open detail ("none" | "roof:<buildingId>" | "card:<requestId>"), plus
 * the idempotent apply(event) reducer and the user intents. Every mutation
 * returns the CityEffect list that the views replay.
 *
 * Expects: well-formed FeedEvents (ThinkingGlassesProtocol.parseEvent output).
 * Getters return the live objects/arrays; callers treat them as read-only.
 *
 * Must not: touch the scene, use vec3 or any Lens API, play sound, or know
 * which feed (Replay / Live) produced an event.
 *
 * Size reason: the whole reducer and its types stay in one file so the
 * idempotency rules can be read (and tested) in one place.
 */

import {
  AgentAction,
  AgentActivityEvent,
  AgentDoneEvent,
  AgentRole,
  AgentSpawnEvent,
  BuildingFilesEvent,
  FeedEvent,
  InputAckEvent,
  InputRequestEvent,
  MAX_BUILDINGS,
  MAX_FILES_PER_BUILDING,
  Provider,
  ReplyChannel,
  ResumeEvent,
  SessionEndEvent,
  SessionStartEvent,
  SQUARE,
} from "./ThinkingGlassesProtocol";
import { MAX_WORKERS } from "./ThinkingGlassesCityLayout";

export type RequestStatus = "pending" | "open" | "sending" | "acked" | "cleared";
export interface SessionInfo { provider: Provider; sessionId: string; task: string; ended: boolean }
export interface BuildingState { slot: number; id: string; name: string; files: string[]; activeFile: string; module: string }
export interface AgentState {
  agentId: string; role: AgentRole; label: string;
  building: string;            // a known building id, or SQUARE
  action: AgentAction; file: string; module: string; detail: string;   // "" when none
  handRaised: boolean; done: boolean;
}
export interface RequestState {
  requestId: string;
  askedBy: string;             // agentId from the event, verbatim
  ownerAgentId: string;        // figure that shows the hand + bubble: askedBy if known, else the parent's id, else ""
  question: string; options: string[]; replyChannel: ReplyChannel;
  status: RequestStatus; notified: boolean; answerSent: boolean; answer: string;
}
export type CityEffect =
  | { kind: "reset" }                               // everything was cleared (new session)
  | { kind: "sessionRefreshed" }                    // same sessionId again: nothing reset
  | { kind: "sessionEnded" }
  | { kind: "buildingsChanged" }                    // names/slots changed
  | { kind: "buildingFiles"; buildingId: string }   // files or active file of one building changed
  | { kind: "agentSpawned"; agentId: string }
  | { kind: "agentMoved"; agentId: string }
  | { kind: "agentChanged"; agentId: string }       // action / file / handRaised / done changed
  | { kind: "requestNew"; requestId: string }
  | { kind: "requestChanged"; requestId: string }   // status changed by a user intent
  | { kind: "requestAcked"; requestId: string }
  | { kind: "requestCleared"; requestId: string }
  | { kind: "detailChanged" };

const DETAIL_NONE = "none";
const ROOF_PREFIX = "roof:";
const CARD_PREFIX = "card:";

function basename(path: string): string {
  const a = path.lastIndexOf("/");
  const b = path.lastIndexOf("\\");
  const cut = a > b ? a : b;
  return cut >= 0 ? path.substring(cut + 1) : path;
}

function trimFiles(files: string[]): void {
  if (files.length > MAX_FILES_PER_BUILDING) files.length = MAX_FILES_PER_BUILDING;
}

export class ThinkingGlassesCityState {
  private session: SessionInfo | null = null;
  private buildings: BuildingState[] = [];
  private agents: AgentState[] = [];
  private agentById: { [id: string]: AgentState } = {};
  private requests: RequestState[] = [];
  private requestById: { [id: string]: RequestState } = {};
  private parentAgent: AgentState | null = null;
  private workerCount: number = 0;
  private openDetail: string = DETAIL_NONE;

  // ---------------------------------------------------------------- reducer

  apply(e: FeedEvent): CityEffect[] {
    if (!e) return [];
    switch (e.type) {
      case "session_start": return this.onSessionStart(e);
      case "building_files": return this.onBuildingFiles(e);
      case "agent_spawn": return this.onAgentSpawn(e);
      case "agent_activity": return this.onAgentActivity(e);
      case "input_request": return this.onInputRequest(e);
      case "input_ack": return this.onInputAck(e);
      case "resume": return this.onResume(e);
      case "agent_done": return this.onAgentDone(e);
      case "session_end": return this.onSessionEnd(e);
      default: return [];
    }
  }

  reset(): void {
    this.session = null;
    this.buildings = [];
    this.agents = [];
    this.agentById = {};
    this.requests = [];
    this.requestById = {};
    this.parentAgent = null;
    this.workerCount = 0;
    this.openDetail = DETAIL_NONE;
  }

  private onSessionStart(e: SessionStartEvent): CityEffect[] {
    if (this.session && this.session.sessionId === e.sessionId) {
      this.session.ended = false;
      return [{ kind: "sessionRefreshed" }];
    }
    this.reset();
    this.session = { provider: e.provider, sessionId: e.sessionId, task: e.task || "", ended: false };
    const specs = e.buildings || [];
    for (let i = 0; i < specs.length && this.buildings.length < MAX_BUILDINGS; i++) {
      const spec = specs[i];
      if (!spec || !spec.id || spec.id === SQUARE || this.getBuilding(spec.id)) continue;
      const files = (spec.files || []).slice(0, MAX_FILES_PER_BUILDING);
      this.buildings.push({
        slot: this.buildings.length, id: spec.id, name: spec.name || spec.id,
        files: files, activeFile: "", module: "",
      });
    }
    return [{ kind: "reset" }, { kind: "buildingsChanged" }];
  }

  private onBuildingFiles(e: BuildingFilesEvent): CityEffect[] {
    const b = this.getBuilding(e.building);
    if (!b) return [];
    const files = (e.files || []).slice(0, MAX_FILES_PER_BUILDING);
    if (b.activeFile !== "" && files.indexOf(b.activeFile) < 0) {
      files.unshift(b.activeFile);
      trimFiles(files);
    }
    b.files = files;
    return [{ kind: "buildingFiles", buildingId: b.id }];
  }

  /** Adds an agent, or returns null when it is a worker beyond the cap. */
  private addAgent(agentId: string, role: AgentRole, label: string): AgentState | null {
    let actualRole: AgentRole = role;
    if (actualRole === "parent" && this.parentAgent) actualRole = "worker";
    if (actualRole === "worker" && this.workerCount >= MAX_WORKERS) return null;
    const agent: AgentState = {
      agentId: agentId, role: actualRole, label: label || agentId,
      building: SQUARE, action: "idle", file: "", module: "", detail: "",
      handRaised: false, done: false,
    };
    this.agents.push(agent);
    this.agentById[agentId] = agent;
    if (actualRole === "parent") this.parentAgent = agent;
    else this.workerCount++;
    return agent;
  }

  private onAgentSpawn(e: AgentSpawnEvent): CityEffect[] {
    if (this.getAgent(e.agentId)) return [];
    const agent = this.addAgent(e.agentId, e.role, e.label);
    if (!agent) return [];
    return [{ kind: "agentSpawned", agentId: agent.agentId }];
  }

  private onAgentActivity(e: AgentActivityEvent): CityEffect[] {
    const effects: CityEffect[] = [];
    let agent = this.getAgent(e.agentId);
    if (!agent) {
      agent = this.addAgent(e.agentId, "worker", e.agentId);
      if (!agent) return [];
      effects.push({ kind: "agentSpawned", agentId: agent.agentId });
    }

    let building: BuildingState | null = null;
    if (agent.role !== "parent") building = this.getBuilding(e.building);
    const buildingId = building ? building.id : SQUARE;
    if (agent.building !== buildingId) {
      agent.building = buildingId;
      effects.push({ kind: "agentMoved", agentId: agent.agentId });
    }

    agent.action = e.action;
    agent.file = e.file || "";
    agent.module = e.module || "";
    agent.detail = e.detail || "";
    agent.done = false;
    effects.push({ kind: "agentChanged", agentId: agent.agentId });

    if (building) {
      let changed = false;
      if (e.file) {
        let entry = "";
        if (building.files.indexOf(e.file) >= 0) {
          entry = e.file;
        } else {
          const base = basename(e.file);
          for (let i = 0; i < building.files.length; i++) {
            if (basename(building.files[i]) === base) { entry = building.files[i]; break; }
          }
          if (entry === "") {
            entry = base !== "" ? base : e.file;
            building.files.unshift(entry);
            trimFiles(building.files);
            changed = true;
          }
        }
        if (building.activeFile !== entry) {
          building.activeFile = entry;
          changed = true;
        }
      }
      if (e.module && building.module !== e.module) {
        building.module = e.module;
        changed = true;
      }
      if (changed) effects.push({ kind: "buildingFiles", buildingId: building.id });
    }
    return effects;
  }

  private onInputRequest(e: InputRequestEvent): CityEffect[] {
    if (this.getRequest(e.requestId)) return [];
    const askedBy = e.agentId || "";
    let owner: AgentState | null = askedBy !== "" ? this.getAgent(askedBy) : null;
    if (!owner) owner = this.parentAgent;
    const request: RequestState = {
      requestId: e.requestId, askedBy: askedBy, ownerAgentId: owner ? owner.agentId : "",
      question: e.question || "", options: (e.options || []).slice(0),
      replyChannel: e.replyChannel,
      status: "pending", notified: false, answerSent: false, answer: "",
    };
    this.requests.push(request);
    this.requestById[request.requestId] = request;
    const effects: CityEffect[] = [{ kind: "requestNew", requestId: request.requestId }];
    if (owner) {
      owner.handRaised = true;
      effects.push({ kind: "agentChanged", agentId: owner.agentId });
    }
    return effects;
  }

  private onInputAck(e: InputAckEvent): CityEffect[] {
    const r = this.getRequest(e.requestId);
    if (!r || r.status === "cleared") return [];
    // A replayed ack (reconnect) for an already acked request changes nothing.
    if (r.status === "acked" && r.answer === e.answer) return [];
    r.status = "acked";
    r.answer = e.answer || "";
    r.answerSent = true;
    return [{ kind: "requestAcked", requestId: r.requestId }];
  }

  private onResume(e: ResumeEvent): CityEffect[] {
    const toClear: RequestState[] = [];
    const named = e.requestId ? this.getRequest(e.requestId) : null;
    if (named) {
      if (named.status !== "cleared") toClear.push(named);
    } else if (e.agentId) {
      for (let i = 0; i < this.requests.length; i++) {
        const r = this.requests[i];
        if (r.status === "cleared") continue;
        if (r.askedBy === e.agentId || r.ownerAgentId === e.agentId) toClear.push(r);
      }
    }
    if (toClear.length === 0) return [];

    const effects: CityEffect[] = [];
    const owners: string[] = [];
    const openCardId = this.getOpenCardRequestId();
    for (let i = 0; i < toClear.length; i++) {
      const r = toClear[i];
      r.status = "cleared";
      effects.push({ kind: "requestCleared", requestId: r.requestId });
      if (openCardId !== "" && openCardId === r.requestId) {
        this.openDetail = DETAIL_NONE;
        effects.push({ kind: "detailChanged" });
      }
      if (r.ownerAgentId !== "" && owners.indexOf(r.ownerAgentId) < 0) owners.push(r.ownerAgentId);
    }

    const changed: string[] = [];
    for (let i = 0; i < owners.length; i++) {
      const owner = this.getAgent(owners[i]);
      if (!owner) continue;
      if (this.getActiveRequestForAgent(owner.agentId)) continue;
      owner.handRaised = false;
      changed.push(owner.agentId);
    }
    const resumed = e.agentId ? this.getAgent(e.agentId) : null;
    if (resumed && resumed.done) {
      resumed.done = false;
      if (changed.indexOf(resumed.agentId) < 0) changed.push(resumed.agentId);
    }
    for (let i = 0; i < changed.length; i++) effects.push({ kind: "agentChanged", agentId: changed[i] });
    return effects;
  }

  private onAgentDone(e: AgentDoneEvent): CityEffect[] {
    const agent = this.getAgent(e.agentId);
    if (!agent) return [];
    agent.done = true;
    agent.action = "idle";
    return [{ kind: "agentChanged", agentId: agent.agentId }];
  }

  private onSessionEnd(e: SessionEndEvent): CityEffect[] {
    if (!this.session) return [];
    // A late session_end that names a different session is not ours.
    if (e.sessionId && e.sessionId !== this.session.sessionId) return [];
    this.session.ended = true;
    return [{ kind: "sessionEnded" }];
  }

  // ---------------------------------------------------------------- getters

  getSession(): SessionInfo | null { return this.session; }
  getBuildings(): BuildingState[] { return this.buildings; }

  getBuilding(buildingId: string): BuildingState | null {
    for (let i = 0; i < this.buildings.length; i++) {
      if (this.buildings[i].id === buildingId) return this.buildings[i];
    }
    return null;
  }

  getBuildingSlot(buildingId: string): number {
    const b = this.getBuilding(buildingId);
    return b ? b.slot : -1;
  }

  getAgents(): AgentState[] { return this.agents; }

  getAgent(agentId: string): AgentState | null {
    if (!Object.prototype.hasOwnProperty.call(this.agentById, agentId)) return null;
    return this.agentById[agentId];
  }

  getParent(): AgentState | null { return this.parentAgent; }
  getWorkerCount(): number { return this.workerCount; }
  getRequests(): RequestState[] { return this.requests; }

  getRequest(requestId: string): RequestState | null {
    if (!Object.prototype.hasOwnProperty.call(this.requestById, requestId)) return null;
    return this.requestById[requestId];
  }

  getActiveRequestForAgent(ownerAgentId: string): RequestState | null {
    for (let i = 0; i < this.requests.length; i++) {
      const r = this.requests[i];
      if (r.status !== "cleared" && r.ownerAgentId === ownerAgentId) return r;
    }
    return null;
  }

  getOpenDetail(): string { return this.openDetail; }

  getOpenCardRequestId(): string {
    return this.openDetail.indexOf(CARD_PREFIX) === 0 ? this.openDetail.substring(CARD_PREFIX.length) : "";
  }

  getOpenRoofBuildingId(): string {
    return this.openDetail.indexOf(ROOF_PREFIX) === 0 ? this.openDetail.substring(ROOF_PREFIX.length) : "";
  }

  getHighlightedFile(buildingId: string): string {
    const b = this.getBuilding(buildingId);
    return b ? b.activeFile : "";
  }

  // ----------------------------------------------------------- user intents

  /** Returns an open card's request to "pending" (no detail change). */
  private releaseOpenCard(effects: CityEffect[]): void {
    const id = this.getOpenCardRequestId();
    if (id === "") return;
    const r = this.getRequest(id);
    if (r && r.status === "open") {
      r.status = "pending";
      effects.push({ kind: "requestChanged", requestId: r.requestId });
    }
  }

  openCard(requestId: string): CityEffect[] {
    const r = this.getRequest(requestId);
    if (!r || r.status === "cleared") return [];
    if (this.getOpenCardRequestId() === requestId) return [];
    const effects: CityEffect[] = [];
    this.releaseOpenCard(effects);            // another card, if any
    this.openDetail = CARD_PREFIX + requestId; // also closes any roof
    if (r.status === "pending") {
      r.status = "open";
      effects.push({ kind: "requestChanged", requestId: r.requestId });
    }
    effects.push({ kind: "detailChanged" });
    return effects;
  }

  closeCard(): CityEffect[] {
    if (this.getOpenCardRequestId() === "") return [];
    const effects: CityEffect[] = [];
    this.releaseOpenCard(effects);
    this.openDetail = DETAIL_NONE;
    effects.push({ kind: "detailChanged" });
    return effects;
  }

  toggleRoof(buildingId: string): CityEffect[] {
    const b = this.getBuilding(buildingId);
    if (!b) return [];
    if (this.getOpenRoofBuildingId() === b.id) {
      this.openDetail = DETAIL_NONE;
      return [{ kind: "detailChanged" }];
    }
    const effects: CityEffect[] = [];
    this.releaseOpenCard(effects);
    this.openDetail = ROOF_PREFIX + b.id;
    effects.push({ kind: "detailChanged" });
    return effects;
  }

  closeDetail(): CityEffect[] {
    if (this.openDetail === DETAIL_NONE) return [];
    if (this.getOpenCardRequestId() !== "") return this.closeCard();
    this.openDetail = DETAIL_NONE;
    return [{ kind: "detailChanged" }];
  }

  markAnswerSending(requestId: string, answer: string): boolean {
    const r = this.getRequest(requestId);
    if (!r || r.status !== "open" || r.replyChannel !== "lens" || r.answerSent) return false;
    r.status = "sending";
    r.answerSent = true;
    r.answer = answer;
    return true;
  }

  revertAnswer(requestId: string): void {
    const r = this.getRequest(requestId);
    if (!r || r.status !== "sending") return;
    r.status = "open";
    r.answerSent = false;
  }

  markNotified(requestId: string): boolean {
    const r = this.getRequest(requestId);
    if (!r || r.notified) return false;
    r.notified = true;
    return true;
  }
}
