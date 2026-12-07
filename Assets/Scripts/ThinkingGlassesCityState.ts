/**
 * ThinkingGlassesCityState - the domain state of the city.
 *
 * Owns: the session, the districts (folders) with their file buildings, the
 * agents, the input requests and the single open detail
 * ("none" | "district:<districtId>" | "card:<requestId>"), plus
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
  DistrictAddedEvent,
  DistrictSpec,
  FeedEvent,
  AgentInfoEvent,
  DoneOutcome,
  ModelScope,
  FileAddedEvent,
  FileRemovedEvent,
  FileSpec,
  FileTouchEvent,
  InputAckEvent,
  InputRequestEvent,
  MAX_DISTRICTS,
  MAX_SIDE,
  Provider,
  ReplyChannel,
  ResumeEvent,
  SessionEndEvent,
  SessionStartEvent,
  SQUARE,
  basename,
  clampTier,
  v1File,
} from "./ThinkingGlassesProtocol";
import { MAX_WORKERS } from "./ThinkingGlassesCityLayout";

export type RequestStatus = "pending" | "open" | "sending" | "acked" | "cleared";
export interface SessionInfo { provider: Provider; sessionId: string; task: string; repo: string; ended: boolean }
export interface FileState { path: string; name: string; plot: number; tier: number; lines: number }
export interface DistrictState {
  id: string; name: string; path: string;
  lot: number;                 // 0..MAX_DISTRICTS-1, never changes
  side: number;                // side x side plots; only grows
  files: FileState[];
  activeFile: string;          // path of the file last worked on, "" when none
  module: string;
}
export interface AgentState {
  agentId: string; role: AgentRole; label: string;
  building: string;            // a known district id, or SQUARE
  path: string;                // path of the file it works on inside that district, "" when none
  action: AgentAction; file: string; module: string; detail: string;   // "" when none
  handRaised: boolean; done: boolean;
  /** How it ended, once done. */
  outcome: DoneOutcome;
  /** What it was asked to do, "" when unknown. */
  task: string;
  /** Model id and whose it is ("agent" = its own, "session" = the session default), "" when unknown. */
  model: string; modelScope: ModelScope;
  /** The last thing it was seen doing (kept while idle, so the card can say what it did). */
  lastAction: AgentAction; lastPath: string; lastDetail: string;
  /** Counts every observed activity; the activity chip uses it to notice a new one. */
  activitySeq: number;
}
export interface RequestState {
  requestId: string;
  askedBy: string;             // agentId from the event, verbatim
  ownerAgentId: string;        // figure that shows the hand + bubble: askedBy if known, else the parent's id, else ""
  question: string; options: string[]; replyChannel: ReplyChannel; freeText: boolean;
  status: RequestStatus; notified: boolean; answerSent: boolean; answer: string;
}
export type CityEffect =
  | { kind: "reset" }                               // everything was cleared (new session)
  | { kind: "sessionRefreshed" }                    // same sessionId again: nothing reset
  | { kind: "sessionEnded" }
  | { kind: "districtsChanged" }                    // the set of districts changed
  | { kind: "districtFiles"; districtId: string }   // files of one district changed (geometry)
  | { kind: "districtHighlight"; districtId: string } // only the active file of one district changed
  | { kind: "agentSpawned"; agentId: string }
  | { kind: "agentMoved"; agentId: string }
  | { kind: "agentChanged"; agentId: string }       // action / file / handRaised / done changed
  | { kind: "agentInfo"; agentId: string }          // task / model became known
  | { kind: "agentDone"; agentId: string; outcome: DoneOutcome }
  | { kind: "requestNew"; requestId: string }
  | { kind: "requestChanged"; requestId: string }   // status changed by a user intent
  | { kind: "requestAcked"; requestId: string }
  | { kind: "requestCleared"; requestId: string }
  | { kind: "detailChanged" };

const DETAIL_NONE = "none";
const AGENT_PREFIX = "agent:";
const DISTRICT_PREFIX = "district:";
const CARD_PREFIX = "card:";

export class ThinkingGlassesCityState {
  private session: SessionInfo | null = null;
  private districts: DistrictState[] = [];
  private agents: AgentState[] = [];
  private agentById: { [id: string]: AgentState } = {};
  private requests: RequestState[] = [];
  private requestById: { [id: string]: RequestState } = {};
  private parentAgent: AgentState | null = null;
  private openDetail: string = DETAIL_NONE;

  // ---------------------------------------------------------------- reducer

  apply(e: FeedEvent): CityEffect[] {
    if (!e) return [];
    switch (e.type) {
      case "session_start": return this.onSessionStart(e);
      case "building_files": return this.onBuildingFiles(e);
      case "district_added": return this.onDistrictAdded(e);
      case "file_added": return this.onFileAdded(e);
      case "file_touch": return this.onFileTouch(e);
      case "file_removed": return this.onFileRemoved(e);
      case "agent_spawn": return this.onAgentSpawn(e);
      case "agent_info": return this.onAgentInfo(e);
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
    this.districts = [];
    this.agents = [];
    this.agentById = {};
    this.requests = [];
    this.requestById = {};
    this.parentAgent = null;
    this.openDetail = DETAIL_NONE;
  }

  private onSessionStart(e: SessionStartEvent): CityEffect[] {
    if (this.session && this.session.sessionId === e.sessionId) {
      this.session.ended = false;
      // A refresh after a reconnect: keep everything, add what appeared meanwhile.
      const fresh = e.districts || [];
      for (let i = 0; i < fresh.length; i++) {
        const known = this.getDistrict(fresh[i].id);
        if (!known) {
          this.addDistrict(fresh[i]);
          continue;
        }
        for (let j = 0; j < fresh[i].files.length; j++) {
          if (!this.findFileExact(known, fresh[i].files[j].path)) this.addFile(known, fresh[i].files[j]);
        }
      }
      return [{ kind: "sessionRefreshed" }];
    }
    this.reset();
    this.session = { provider: e.provider, sessionId: e.sessionId, task: e.task || "", repo: e.repo || "", ended: false };
    const specs = e.districts || [];
    for (let i = 0; i < specs.length; i++) this.addDistrict(specs[i]);
    return [{ kind: "reset" }, { kind: "districtsChanged" }];
  }

  // -------------------------------------------------------------- districts

  private lotTaken(lot: number): boolean {
    for (let i = 0; i < this.districts.length; i++) if (this.districts[i].lot === lot) return true;
    return false;
  }

  private addDistrict(spec: DistrictSpec): DistrictState | null {
    if (!spec || !spec.id || spec.id === SQUARE || this.getDistrict(spec.id)) return null;
    if (this.districts.length >= MAX_DISTRICTS) return null;
    let lot = spec.lot;
    if (lot < 0 || lot >= MAX_DISTRICTS || this.lotTaken(lot)) {
      lot = 0;
      while (this.lotTaken(lot)) lot++;
    }
    const d: DistrictState = {
      id: spec.id, name: spec.name || spec.id, path: spec.path || "", lot: lot,
      side: Math.max(2, Math.min(MAX_SIDE, spec.side || 2)), files: [], activeFile: "", module: "",
    };
    this.districts.push(d);
    const files = spec.files || [];
    for (let i = 0; i < files.length; i++) this.addFile(d, files[i]);
    return d;
  }

  /** Exact path first, then the same basename (v1 events only know names). */
  findFile(d: DistrictState, pathOrName: string): FileState | null {
    if (!pathOrName) return null;
    for (let i = 0; i < d.files.length; i++) if (d.files[i].path === pathOrName) return d.files[i];
    const base = basename(pathOrName);
    for (let i = 0; i < d.files.length; i++) if (d.files[i].name === base) return d.files[i];
    return null;
  }

  private plotTaken(d: DistrictState, plot: number): boolean {
    for (let i = 0; i < d.files.length; i++) if (d.files[i].plot === plot) return true;
    return false;
  }

  /**
   * Adds a file on its plot. A plot that is missing or already taken becomes the
   * lowest free one; nobody else moves. Returns null when the district is full.
   */
  private addFile(d: DistrictState, spec: FileSpec): FileState | null {
    if (!spec || !spec.path) return null;
    let plot = spec.plot;
    if (plot < 0 || this.plotTaken(d, plot)) {
      plot = 0;
      while (this.plotTaken(d, plot)) plot++;
    }
    while (plot >= d.side * d.side && d.side < MAX_SIDE) d.side++;
    if (plot >= d.side * d.side) return null;
    const f: FileState = {
      path: spec.path, name: spec.name || basename(spec.path), plot: plot,
      tier: clampTier(spec.tier), lines: spec.lines || 0,
    };
    d.files.push(f);
    return f;
  }

  private onDistrictAdded(e: DistrictAddedEvent): CityEffect[] {
    return this.addDistrict(e.district) ? [{ kind: "districtsChanged" }] : [];
  }

  private onFileAdded(e: FileAddedEvent): CityEffect[] {
    const d = this.getDistrict(e.district);
    if (!d) return [];
    if (e.side > d.side) d.side = e.side;
    const known = this.findFileExact(d, e.file.path);
    if (known) {
      if (known.tier === clampTier(e.file.tier)) return [];
      known.tier = clampTier(e.file.tier);
      known.lines = e.file.lines || 0;
      return [{ kind: "districtFiles", districtId: d.id }];
    }
    return this.addFile(d, e.file) ? [{ kind: "districtFiles", districtId: d.id }] : [];
  }

  private findFileExact(d: DistrictState, path: string): FileState | null {
    for (let i = 0; i < d.files.length; i++) if (d.files[i].path === path) return d.files[i];
    return null;
  }

  private onFileTouch(e: FileTouchEvent): CityEffect[] {
    const d = this.getDistrict(e.district);
    if (!d) return [];
    let f = this.findFileExact(d, e.path);
    let geometry = false;
    if (!f) {
      f = this.addFile(d, { path: e.path, name: basename(e.path), plot: -1, tier: e.tier, lines: e.lines });
      if (!f) return [];
      geometry = true;
    } else if (f.tier !== e.tier) {
      f.tier = e.tier;
      geometry = true;
    }
    f.lines = e.lines;
    d.activeFile = f.path;
    if (geometry) return [{ kind: "districtFiles", districtId: d.id }];
    // A repeated touch of the same file still re-triggers the highlight pulse.
    return [{ kind: "districtHighlight", districtId: d.id }];
  }

  private onFileRemoved(e: FileRemovedEvent): CityEffect[] {
    const d = this.getDistrict(e.district);
    if (!d) return [];
    const f = this.findFileExact(d, e.path);
    if (!f) return [];
    d.files.splice(d.files.indexOf(f), 1);
    if (d.activeFile === f.path) d.activeFile = "";
    const effects: CityEffect[] = [{ kind: "districtFiles", districtId: d.id }];
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      if (a.building === d.id && a.path === f.path) {
        a.path = "";
        effects.push({ kind: "agentMoved", agentId: a.agentId });
      }
    }
    return effects;
  }

  /** v1: the files listed for a building. New names get buildings; nothing is removed. */
  private onBuildingFiles(e: BuildingFilesEvent): CityEffect[] {
    const d = this.getDistrict(e.building);
    if (!d) return [];
    let changed = false;
    const files = e.files || [];
    for (let i = 0; i < files.length; i++) {
      if (this.findFile(d, files[i])) continue;
      if (this.addFile(d, v1File(files[i], -1))) changed = true;
    }
    return changed ? [{ kind: "districtFiles", districtId: d.id }] : [];
  }

  /** Adds an agent, or returns null when it is a worker beyond the cap. */
  private addAgent(agentId: string, role: AgentRole, label: string): AgentState | null {
    let actualRole: AgentRole = role;
    if (actualRole === "parent" && this.parentAgent) actualRole = "worker";
    // Finished workers have left the city, so they do not hold a place.
    if (actualRole === "worker" && this.getWorkerCount() >= MAX_WORKERS) return null;
    const agent: AgentState = {
      agentId: agentId, role: actualRole, label: label || agentId,
      building: SQUARE, path: "", action: "idle", file: "", module: "", detail: "",
      handRaised: false, done: false, outcome: "success",
      task: "", model: "", modelScope: "",
      lastAction: "idle", lastPath: "", lastDetail: "", activitySeq: 0,
    };
    this.agents.push(agent);
    this.agentById[agentId] = agent;
    if (actualRole === "parent") this.parentAgent = agent;
    return agent;
  }

  private onAgentSpawn(e: AgentSpawnEvent): CityEffect[] {
    if (this.getAgent(e.agentId)) return [];
    const agent = this.addAgent(e.agentId, e.role, e.label);
    if (!agent) return [];
    agent.task = e.task || "";
    agent.model = e.model || "";
    agent.modelScope = agent.model ? e.modelScope || "" : "";
    return [{ kind: "agentSpawned", agentId: agent.agentId }];
  }

  private onAgentInfo(e: AgentInfoEvent): CityEffect[] {
    const agent = this.getAgent(e.agentId);
    if (!agent) return [];
    if (e.task) agent.task = e.task;
    if (e.model) {
      agent.model = e.model;
      agent.modelScope = e.modelScope || "";
    }
    return [{ kind: "agentInfo", agentId: agent.agentId }];
  }

  private onAgentActivity(e: AgentActivityEvent): CityEffect[] {
    const effects: CityEffect[] = [];
    let agent = this.getAgent(e.agentId);
    if (!agent) {
      agent = this.addAgent(e.agentId, "worker", e.agentId);
      if (!agent) return [];
      effects.push({ kind: "agentSpawned", agentId: agent.agentId });
    }

    // The district is resolved for every agent (a parent's edit still lights its
    // plot); only workers leave the square to stand there.
    const district = this.getDistrict(e.building);
    let file: FileState | null = null;
    let geometry = false;
    const fileKey = e.path || e.file || "";
    if (district && fileKey) {
      file = this.findFile(district, fileKey);
      if (!file) {
        file = this.addFile(district, { path: fileKey, name: basename(fileKey), plot: -1, tier: 2, lines: 0 });
        geometry = file !== null;
      }
      // An edit can move a file into another size tier: its building changes.
      if (file && e.tier && file.tier !== e.tier) {
        file.tier = e.tier;
        geometry = true;
      }
      if (file && e.lines !== undefined) file.lines = e.lines;
    }

    const standsAt = district && agent.role !== "parent" ? district.id : SQUARE;
    const standsOn = standsAt !== SQUARE && file ? file.path : "";
    if (agent.building !== standsAt || agent.path !== standsOn) {
      agent.building = standsAt;
      agent.path = standsOn;
      effects.push({ kind: "agentMoved", agentId: agent.agentId });
    }

    agent.action = e.action;
    agent.file = e.file || (file ? file.name : "");
    agent.module = e.module || "";
    agent.detail = e.detail || "";
    agent.done = false;
    agent.activitySeq++;
    if (e.action !== "idle") {
      agent.lastAction = e.action;
      agent.lastPath = fileKey;
      agent.lastDetail = agent.detail;
    }
    effects.push({ kind: "agentChanged", agentId: agent.agentId });

    if (district) {
      let highlight = false;
      if (file && district.activeFile !== file.path) {
        district.activeFile = file.path;
        highlight = true;
      }
      if (e.module && district.module !== e.module) {
        district.module = e.module;
        highlight = true;
      }
      if (geometry) effects.push({ kind: "districtFiles", districtId: district.id });
      else if (highlight) effects.push({ kind: "districtHighlight", districtId: district.id });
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
      replyChannel: e.replyChannel, freeText: e.freeText === true,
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
    if (agent.done) return [];
    agent.done = true;
    agent.outcome = e.outcome || "success";
    agent.action = "idle";
    const effects: CityEffect[] = [{ kind: "agentChanged", agentId: agent.agentId }];
    // Not for a snapshot replay: the exit was shown when it happened.
    if (!e.replayed) effects.push({ kind: "agentDone", agentId: agent.agentId, outcome: agent.outcome });
    if (this.getOpenAgentId() === agent.agentId && agent.role !== "parent") {
      this.openDetail = DETAIL_NONE;
      effects.push({ kind: "detailChanged" });
    }
    return effects;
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
  getDistricts(): DistrictState[] { return this.districts; }

  getDistrict(districtId: string): DistrictState | null {
    for (let i = 0; i < this.districts.length; i++) {
      if (this.districts[i].id === districtId) return this.districts[i];
    }
    return null;
  }

  /** Lot of a district, or -1 for the square / an unknown id. */
  getDistrictLot(districtId: string): number {
    const d = this.getDistrict(districtId);
    return d ? d.lot : -1;
  }

  getFileCount(): number {
    let n = 0;
    for (let i = 0; i < this.districts.length; i++) n += this.districts[i].files.length;
    return n;
  }

  getAgents(): AgentState[] { return this.agents; }

  getAgent(agentId: string): AgentState | null {
    if (!Object.prototype.hasOwnProperty.call(this.agentById, agentId)) return null;
    return this.agentById[agentId];
  }

  getParent(): AgentState | null { return this.parentAgent; }
  /** Workers still in the city: a finished worker has left and is not counted. */
  getWorkerCount(): number {
    let n = 0;
    for (let i = 0; i < this.agents.length; i++) {
      if (this.agents[i].role === "worker" && !this.agents[i].done) n++;
    }
    return n;
  }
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

  getOpenDistrictId(): string {
    return this.openDetail.indexOf(DISTRICT_PREFIX) === 0 ? this.openDetail.substring(DISTRICT_PREFIX.length) : "";
  }

  /** The agent whose card is open, "" when none. */
  getOpenAgentId(): string {
    return this.openDetail.indexOf(AGENT_PREFIX) === 0 ? this.openDetail.substring(AGENT_PREFIX.length) : "";
  }

  /** Name of the file last worked on in a district, "" when none. */
  getHighlightedFile(districtId: string): string {
    const d = this.getDistrict(districtId);
    return d && d.activeFile ? basename(d.activeFile) : "";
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
    this.openDetail = CARD_PREFIX + requestId; // also closes any open district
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

  /** Opens an agent's card; pinching the same agent again closes it. */
  toggleAgent(agentId: string): CityEffect[] {
    const a = this.getAgent(agentId);
    if (!a) return [];
    if (this.getOpenAgentId() === a.agentId) {
      this.openDetail = DETAIL_NONE;
      return [{ kind: "detailChanged" }];
    }
    const effects: CityEffect[] = [];
    this.releaseOpenCard(effects);
    this.openDetail = AGENT_PREFIX + a.agentId;
    effects.push({ kind: "detailChanged" });
    return effects;
  }

  toggleDistrict(districtId: string): CityEffect[] {
    const b = this.getDistrict(districtId);
    if (!b) return [];
    if (this.getOpenDistrictId() === b.id) {
      this.openDetail = DETAIL_NONE;
      return [{ kind: "detailChanged" }];
    }
    const effects: CityEffect[] = [];
    this.releaseOpenCard(effects);
    this.openDetail = DISTRICT_PREFIX + b.id;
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
