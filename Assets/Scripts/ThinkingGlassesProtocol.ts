/**
 * ThinkingGlassesProtocol - the session-event protocol (bridge/PROTOCOL.md, v2).
 *
 * Owns: event types (feed -> city and city -> feed), the parseEvent() validator,
 * the v1 -> v2 compatibility mapping (three "buildings" become three districts)
 * and the SessionFeed interface that both the Replay feed and the Live feed
 * implement. The city never knows which feed is behind the interface.
 *
 * Expects: nothing (plain TypeScript, no @input, no scene access).
 * Must not: touch the scene, hold state, or know about Replay/Live specifics.
 */

export type Provider = "replay" | "claude" | "codex" | "simulated" | "repo";
export type AgentRole = "parent" | "worker";
export type AgentAction = "edit" | "read" | "run" | "think" | "idle";
export type ReplyChannel = "lens" | "terminal";

/** District id used for anything without an attributable district. */
export const SQUARE = "square";

/** v1 shape: a folder shown as one building with a few files inside. */
export interface BuildingSpec {
  id: string;
  name: string;
  files: string[];
}

/** One file = one building on a plot of its district. */
export interface FileSpec {
  /** Repo-relative posix path; the file's identity. */
  path: string;
  name: string;
  /** Plot index inside the district (>= 0), or -1 to let the city pick a free one. */
  plot: number;
  /** 1..5, from the file's size. Drives height and silhouette. */
  tier: number;
  lines: number;
}

/** One folder = one district on a lot of the city. */
export interface DistrictSpec {
  id: string;
  name: string;
  path: string;
  /** Lot index 0..MAX_DISTRICTS-1, or -1 to let the city pick a free one. */
  lot: number;
  /** The district is a side x side plot grid. */
  side: number;
  files: FileSpec[];
}

interface BaseEvent {
  /** Only grows. 0 when the sender did not provide one (e.g. a test injection). */
  seq: number;
  /** True for an event re-sent as part of a snapshot (reconnect): state only, no alert, sound or animation. */
  replayed?: boolean;
}

export type ModelScope = "" | "agent" | "session";
export type DoneOutcome = "success" | "failed" | "cancelled";

export interface SessionStartEvent extends BaseEvent {
  type: "session_start";
  provider: Provider;
  sessionId: string;
  task: string;
  repo: string;
  /** Always filled: sent by a v2 feed, or mapped from v1 `buildings`. */
  districts: DistrictSpec[];
}
/** v1 only (Replay, simulation): replace the files listed for one building. */
export interface BuildingFilesEvent extends BaseEvent {
  type: "building_files";
  building: string;
  files: string[];
}
export interface DistrictAddedEvent extends BaseEvent {
  type: "district_added";
  district: DistrictSpec;
}
export interface FileAddedEvent extends BaseEvent {
  type: "file_added";
  district: string;
  file: FileSpec;
  /** The district's grid side after the add (it grows when plots run out); 0 when not sent. */
  side: number;
}
/** A file changed on disk with no agent attributed. */
export interface FileTouchEvent extends BaseEvent {
  type: "file_touch";
  district: string;
  path: string;
  kind: "edit" | "create";
  tier: number;
  lines: number;
}
export interface FileRemovedEvent extends BaseEvent {
  type: "file_removed";
  district: string;
  path: string;
}
export interface AgentSpawnEvent extends BaseEvent {
  type: "agent_spawn";
  agentId: string;
  role: AgentRole;
  label: string;
  /** What this agent was asked to do, in a few words. */
  task?: string;
  /** Model id when the provider tells; `modelScope` says whether it is this agent's own or the session default. */
  model?: string;
  modelScope?: ModelScope;
}
/** Later facts about an agent (its task or model became known). */
export interface AgentInfoEvent extends BaseEvent {
  type: "agent_info";
  agentId: string;
  task?: string;
  model?: string;
  modelScope?: ModelScope;
}
export interface AgentActivityEvent extends BaseEvent {
  type: "agent_activity";
  agentId: string;
  /** District id, or SQUARE. */
  building: string;
  action: AgentAction;
  /** Basename (v1) of the file being worked on. */
  file?: string;
  /** Repo-relative path (v2) of the file being worked on. */
  path?: string;
  /** Size of that file after the edit, when the feed knows it. */
  tier?: number;
  lines?: number;
  module?: string;
  detail?: string;
}
export interface InputRequestEvent extends BaseEvent {
  type: "input_request";
  requestId: string;
  agentId: string;
  question: string;
  options: string[];
  replyChannel: ReplyChannel;
  /** The session also takes an answer in the user's own words (spoken or typed). */
  freeText?: boolean;
}
export interface InputAckEvent extends BaseEvent {
  type: "input_ack";
  requestId: string;
  answer: string;
}
export interface ResumeEvent extends BaseEvent {
  type: "resume";
  requestId?: string;
  agentId: string;
}
export interface AgentDoneEvent extends BaseEvent {
  type: "agent_done";
  agentId: string;
  /** How the worker ended; "success" when the provider does not say. */
  outcome: DoneOutcome;
}

// ---- Events beside the city reducer (boards, graphs, effects) ----------------

/** An observed repository operation and its result (drives the push / pull / clone effects). */
export interface RepoOpEvent extends BaseEvent {
  type: "repo_op";
  op: "push" | "pull" | "clone" | "commit";
  ok: boolean;
  /** Remote name or host when known, e.g. "origin" or "github.com". */
  remote: string;
  /** District that received changes (pull), "" when unknown. */
  district: string;
}
/** A screenshot of the project's own web page, served by the bridge. */
export interface PreviewUpdateEvent extends BaseEvent {
  type: "preview_update";
  configured: boolean;
  status: "idle" | "capturing" | "ok" | "failed";
  /** 0 = no successful capture yet. */
  version: number;
  /** Path on the bridge, e.g. "/preview/3.png"; "" when there is none. */
  image: string;
  pageUrl: string;
  width: number;
  height: number;
  capturedAt: number;
  error: string;
  /** Element whose background was measured, and its computed colour "#rrggbb" ("" unknown). */
  selector: string;
  background: string;
}
export interface GitCommitSpec {
  sha: string;
  short: string;
  subject: string;
  parents: string[];
  refs: string[];
  isHead: boolean;
  isMerge: boolean;
  row: number;
  lane: number;
  files: { district: string; path: string }[];
}
export interface GitGraphEvent extends BaseEvent {
  type: "git_graph";
  state: "ok" | "no-git" | "unborn";
  branch: string;
  detached: boolean;
  truncated: boolean;
  lanes: number;
  commits: GitCommitSpec[];
}
export interface ArchitectureEdge {
  from: string;
  to: string;
  kind: "import" | "folder";
  count: number;
  example: string;
}
export interface ArchitectureEvent extends BaseEvent {
  type: "architecture";
  edges: ArchitectureEdge[];
}
/** What became of an instruction the Lens sent. */
export interface InstructionStatusEvent extends BaseEvent {
  type: "instruction_status";
  id: string;
  /**
   * sent: the agent has it; queued: it gets it when its turn ends; waiting: saved, delivered
   * at the next opportunity; handoff: type it in the terminal; failed. Any other state a newer
   * bridge reports is passed through and shown neutrally with its detail.
   */
  state: string;
  text: string;
  detail: string;
}

/** The project's 3D output (an exported .glb / self-contained .gltf), served by the bridge. */
export interface ModelUpdateEvent extends BaseEvent {
  type: "model_update";
  configured: boolean;
  /** The file on disk now. version/url always name the last good file. */
  state: "none" | "missing" | "ok" | "too_large" | "error";
  /** Folder name of the project the model comes from. */
  repo: string;
  path: string;
  file: string;
  size: number;
  maxBytes: number;
  /** 0 = no good file yet. */
  version: number;
  /** Path on the bridge, e.g. "/model/2.glb?t=…"; "" when there is none. */
  url: string;
  format: string;
  changedAt: number;
  error: string;
}

export type SideEvent = RepoOpEvent | PreviewUpdateEvent | ModelUpdateEvent | GitGraphEvent | ArchitectureEvent | InstructionStatusEvent;
const SIDE_TYPES: string[] = ["repo_op", "preview_update", "model_update", "git_graph", "architecture", "instruction_status"];
export function isSideEvent(e: FeedEvent): e is SideEvent {
  return SIDE_TYPES.indexOf(e.type) >= 0;
}
export interface SessionEndEvent extends BaseEvent {
  type: "session_end";
  sessionId: string;
}

export type FeedEvent =
  | SessionStartEvent
  | BuildingFilesEvent
  | DistrictAddedEvent
  | FileAddedEvent
  | FileTouchEvent
  | FileRemovedEvent
  | AgentSpawnEvent
  | AgentInfoEvent
  | AgentActivityEvent
  | InputRequestEvent
  | InputAckEvent
  | ResumeEvent
  | AgentDoneEvent
  | SessionEndEvent
  | SideEvent;

/** City -> feed. */
export interface HelloMessage {
  type: "hello";
  client: string;
}
export interface AnswerMessage {
  type: "answer";
  requestId: string;
  answer: string;
}
/** A picture sent with an instruction: the whole frozen frame, or the marked part of it. */
export interface InstructionAttachment {
  kind: "frame" | "crop";
  mime: "image/jpeg";
  /** Base64, no "data:" prefix. */
  data: string;
  width: number;
  height: number;
}
export type SurfaceOrientation = "horizontal" | "vertical" | "sloped";
/** What the glasses measured about the marked thing. A field is present only when it was really measured. */
export interface InstructionContext {
  /** Marked box, normalised 0..1 in the frame, origin top-left. */
  region?: { x: number; y: number; w: number; h: number };
  /** Average colour of the marked box, "#RRGGBB". */
  color?: string;
  /** Glasses to the marked surface. */
  distanceCm?: number;
  /** Real-world size of the marked box at the surface. */
  widthCm?: number;
  heightCm?: number;
  surface?: SurfaceOrientation;
  /** "preview" in the Lens Studio simulator (a simulated room). */
  source: "glasses" | "preview";
  /** Short honest caveats. */
  notes?: string[];
}
/** A fresh instruction for an agent (not an answer to a question). */
export interface InstructionMessage {
  type: "instruction";
  id: string;
  agentId: string;
  text: string;
  attachments?: InstructionAttachment[];
  context?: InstructionContext;
}
export interface PreviewRefreshMessage {
  type: "preview_refresh";
}
export type CityMessage = HelloMessage | AnswerMessage | InstructionMessage | PreviewRefreshMessage;

export const CLIENT_NAME = "thinking-glasses";
export const MAX_DISTRICTS = 10;
export const MAX_SIDE = 10;
export const MAX_TIER = 5;
export const MAX_CARD_OPTIONS = 4;
export const MAX_COMMITS = 24;
const MAX_V1_BUILDINGS = 3;
const MAX_V1_FILES = 4;
const MAX_FILES_PER_DISTRICT = MAX_SIDE * MAX_SIDE;

export type FeedStatus = "idle" | "connecting" | "connected" | "disconnected";

/**
 * One source of session events. Replay and Live both implement this; Main
 * holds exactly one at a time and drives update(dt) every frame.
 */
export interface SessionFeed {
  /** (Re)start from scratch. Replay: timeline from t = 0. Live: connect. */
  start(): void;
  /** Cancel everything pending and close any connection. No callbacks after this. */
  stop(): void;
  /** Called every frame by Main with the frame's delta time in seconds. */
  update(dt: number): void;
  /**
   * Deliver the user's answer. Returns true if it was handed to the session.
   * Returns false if the feed cannot send right now or this requestId was
   * already sent (an answer is never sent twice).
   */
  sendAnswer(requestId: string, answer: string): boolean;
  /** True while an answer could be delivered right now. */
  isReady(): boolean;
  /** Send any other city -> feed message. False when it could not be handed over. */
  send(message: CityMessage): boolean;
  /** Base URL for files the feed serves (web preview images), "" when it serves none. */
  getFileBase(): string;
  onEvent: ((e: FeedEvent) => void) | null;
  onStatus: ((s: FeedStatus) => void) | null;
  /** An answer that sendAnswer() accepted could not be delivered after all. */
  onAnswerFailed: ((requestId: string) => void) | null;
}

function modelScope(v: any): ModelScope {
  return v === "agent" || v === "session" ? v : "";
}

function str(v: any, fallback: string = ""): string {
  return typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v);
}

function int(v: any, fallback: number): number {
  return typeof v === "number" && isFinite(v) ? Math.floor(v) : fallback;
}

function strList(v: any, max: number): string[] {
  const out: string[] = [];
  if (!Array.isArray(v)) return out;
  for (let i = 0; i < v.length && out.length < max; i++) {
    if (v[i] !== undefined && v[i] !== null) out.push(String(v[i]));
  }
  return out;
}

export function basename(path: string): string {
  const a = path.lastIndexOf("/");
  const b = path.lastIndexOf("\\");
  const cut = a > b ? a : b;
  return cut >= 0 ? path.substring(cut + 1) : path;
}

export function clampTier(v: any): number {
  const t = int(v, 2);
  return t < 1 ? 1 : t > MAX_TIER ? MAX_TIER : t;
}

/** Small stable hash of a string (same value on every run and every machine). */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  return h >>> 0;
}

function parseFile(f: any): FileSpec | null {
  if (!f) return null;
  const path = str(f.path) || str(f.name);
  if (!path) return null;
  return {
    path: path,
    name: str(f.name) || basename(path),
    plot: int(f.plot, -1),
    tier: clampTier(f.tier),
    lines: Math.max(0, int(f.lines, 0)),
  };
}

function parseDistrict(d: any): DistrictSpec | null {
  if (!d || !str(d.id) || str(d.id) === SQUARE) return null;
  const files: FileSpec[] = [];
  if (Array.isArray(d.files)) {
    for (let i = 0; i < d.files.length && files.length < MAX_FILES_PER_DISTRICT; i++) {
      const f = parseFile(d.files[i]);
      if (f) files.push(f);
    }
  }
  let side = int(d.side, 2);
  side = side < 2 ? 2 : side > MAX_SIDE ? MAX_SIDE : side;
  return { id: str(d.id), name: str(d.name, str(d.id)), path: str(d.path), lot: int(d.lot, -1), side: side, files: files };
}

/** Lots used for the three v1 buildings: a row right behind the town square. */
const V1_LOTS: number[] = [2, 3, 7];

/**
 * Compatibility mapping for v1 feeds (Replay, simulation): each building
 * becomes a small district and each listed file a building on a plot.
 */
export function districtsFromBuildings(buildings: BuildingSpec[]): DistrictSpec[] {
  const out: DistrictSpec[] = [];
  for (let i = 0; i < buildings.length && out.length < MAX_V1_BUILDINGS; i++) {
    const b = buildings[i];
    const files: FileSpec[] = [];
    for (let j = 0; j < b.files.length && j < MAX_V1_FILES; j++) {
      files.push(v1File(b.files[j], j));
    }
    out.push({ id: b.id, name: b.name, path: b.id, lot: V1_LOTS[out.length], side: 2, files: files });
  }
  return out;
}

/** A v1 file name has no size: give it a stable tier from its name. */
export function v1File(name: string, plot: number): FileSpec {
  return { path: name, name: basename(name), plot: plot, tier: 2 + (hashString(name) % 4), lines: 0 };
}

const ACTIONS: string[] = ["edit", "read", "run", "think", "idle"];
const PROVIDERS: string[] = ["replay", "claude", "codex", "simulated", "repo"];

/**
 * Validate one message (JSON text or an already-parsed object) and return a
 * well-formed FeedEvent, or null when it is not a feed event the city knows.
 * Unknown optional values are normalised (action -> "think", role -> "worker",
 * replyChannel -> "lens", missing seq -> 0); missing required ids reject it.
 */
export function parseEvent(input: string | object): FeedEvent | null {
  let m: any = input;
  if (typeof input === "string") {
    try {
      m = JSON.parse(input);
    } catch (e) {
      return null;
    }
  }
  const e = parseEventBody(m);
  if (e && m && m.replayed === true) e.replayed = true;
  return e;
}

function parseEventBody(m: any): FeedEvent | null {
  if (!m || typeof m !== "object" || typeof m.type !== "string") return null;
  const seq = typeof m.seq === "number" && isFinite(m.seq) ? m.seq : 0;

  switch (m.type) {
    case "session_start": {
      if (!str(m.sessionId)) return null;
      let districts: DistrictSpec[] = [];
      if (Array.isArray(m.districts) && m.districts.length > 0) {
        for (let i = 0; i < m.districts.length && districts.length < MAX_DISTRICTS; i++) {
          const d = parseDistrict(m.districts[i]);
          if (d) districts.push(d);
        }
      } else if (Array.isArray(m.buildings)) {
        const buildings: BuildingSpec[] = [];
        for (let i = 0; i < m.buildings.length && buildings.length < MAX_V1_BUILDINGS; i++) {
          const b = m.buildings[i];
          if (!b || !str(b.id)) continue;
          buildings.push({ id: str(b.id), name: str(b.name, str(b.id)), files: strList(b.files, MAX_V1_FILES) });
        }
        districts = districtsFromBuildings(buildings);
      }
      const provider = PROVIDERS.indexOf(str(m.provider)) >= 0 ? (str(m.provider) as Provider) : "claude";
      return {
        type: "session_start", seq, provider, sessionId: str(m.sessionId), task: str(m.task),
        repo: str(m.repo), districts,
      };
    }
    case "building_files":
      if (!str(m.building)) return null;
      return { type: "building_files", seq, building: str(m.building), files: strList(m.files, MAX_V1_FILES) };
    case "district_added": {
      const d = parseDistrict(m.district);
      if (!d) return null;
      return { type: "district_added", seq, district: d };
    }
    case "file_added": {
      const f = parseFile(m.file);
      if (!f || !str(m.district)) return null;
      return { type: "file_added", seq, district: str(m.district), file: f, side: Math.min(MAX_SIDE, Math.max(0, int(m.side, 0))) };
    }
    case "file_touch":
      if (!str(m.district) || !str(m.path)) return null;
      return {
        type: "file_touch", seq, district: str(m.district), path: str(m.path),
        kind: m.kind === "create" ? "create" : "edit",
        tier: clampTier(m.tier), lines: Math.max(0, int(m.lines, 0)),
      };
    case "file_removed":
      if (!str(m.district) || !str(m.path)) return null;
      return { type: "file_removed", seq, district: str(m.district), path: str(m.path) };
    case "agent_spawn":
      if (!str(m.agentId)) return null;
      return {
        type: "agent_spawn", seq, agentId: str(m.agentId),
        role: m.role === "parent" ? "parent" : "worker",
        label: str(m.label, str(m.agentId)),
        task: str(m.task), model: str(m.model), modelScope: modelScope(m.modelScope),
      };
    case "agent_info": {
      if (!str(m.agentId)) return null;
      const e: AgentInfoEvent = { type: "agent_info", seq, agentId: str(m.agentId) };
      if (str(m.task)) e.task = str(m.task);
      if (str(m.model)) {
        e.model = str(m.model);
        e.modelScope = modelScope(m.modelScope);
      }
      return e;
    }
    case "agent_activity": {
      if (!str(m.agentId)) return null;
      const e: AgentActivityEvent = {
        type: "agent_activity", seq, agentId: str(m.agentId),
        building: str(m.building, SQUARE),
        action: ACTIONS.indexOf(str(m.action)) >= 0 ? (str(m.action) as AgentAction) : "think",
      };
      if (str(m.file)) e.file = str(m.file);
      if (str(m.path)) e.path = str(m.path);
      if (typeof m.tier === "number") e.tier = clampTier(m.tier);
      if (typeof m.lines === "number") e.lines = Math.max(0, int(m.lines, 0));
      if (str(m.module)) e.module = str(m.module);
      if (str(m.detail)) e.detail = str(m.detail);
      return e;
    }
    case "input_request":
      if (!str(m.requestId)) return null;
      return {
        type: "input_request", seq, requestId: str(m.requestId), agentId: str(m.agentId),
        question: str(m.question), options: strList(m.options, MAX_CARD_OPTIONS),
        replyChannel: m.replyChannel === "terminal" ? "terminal" : "lens",
        freeText: m.freeText === true && m.replyChannel !== "terminal",
      };
    case "input_ack":
      if (!str(m.requestId)) return null;
      return { type: "input_ack", seq, requestId: str(m.requestId), answer: str(m.answer) };
    case "resume": {
      if (!str(m.agentId) && !str(m.requestId)) return null;
      const e: ResumeEvent = { type: "resume", seq, agentId: str(m.agentId) };
      if (str(m.requestId)) e.requestId = str(m.requestId);
      return e;
    }
    case "agent_done":
      if (!str(m.agentId)) return null;
      return {
        type: "agent_done", seq, agentId: str(m.agentId),
        outcome: m.outcome === "failed" ? "failed" : m.outcome === "cancelled" ? "cancelled" : "success",
      };
    case "repo_op": {
      const op = str(m.op);
      if (op !== "push" && op !== "pull" && op !== "clone" && op !== "commit") return null;
      return { type: "repo_op", seq, op: op, ok: m.ok !== false, remote: str(m.remote), district: str(m.district) };
    }
    case "preview_update": {
      const st = str(m.status);
      return {
        type: "preview_update", seq, configured: m.configured !== false,
        status: st === "capturing" || st === "ok" || st === "failed" ? st : "idle",
        version: Math.max(0, int(m.version, 0)), image: str(m.image), pageUrl: str(m.pageUrl),
        width: Math.max(1, int(m.width, 1024)), height: Math.max(1, int(m.height, 640)),
        capturedAt: typeof m.capturedAt === "number" ? m.capturedAt : 0,
        error: str(m.error), selector: str(m.selector), background: str(m.background),
      };
    }
    case "model_update": {
      const st = str(m.state);
      return {
        type: "model_update", seq, configured: m.configured === true,
        state: st === "missing" || st === "ok" || st === "too_large" || st === "error" ? st : m.configured === true ? "error" : "none",
        repo: str(m.repo), path: str(m.path), file: str(m.file),
        size: Math.max(0, int(m.size, 0)), maxBytes: Math.max(0, int(m.maxBytes, 0)),
        version: Math.max(0, int(m.version, 0)), url: str(m.url), format: str(m.format),
        changedAt: typeof m.changedAt === "number" ? m.changedAt : 0, error: str(m.error),
      };
    }
    case "git_graph": {
      const st = str(m.state);
      const commits: GitCommitSpec[] = [];
      const list = Array.isArray(m.commits) ? m.commits : [];
      for (let i = 0; i < list.length && commits.length < MAX_COMMITS; i++) {
        const c = list[i];
        if (!c || !str(c.sha)) continue;
        const files: { district: string; path: string }[] = [];
        const fl = Array.isArray(c.files) ? c.files : [];
        for (let j = 0; j < fl.length && files.length < 12; j++) {
          if (fl[j] && str(fl[j].district) && str(fl[j].path)) files.push({ district: str(fl[j].district), path: str(fl[j].path) });
        }
        commits.push({
          sha: str(c.sha), short: str(c.short, str(c.sha).substring(0, 7)), subject: str(c.subject),
          parents: strList(c.parentsShown !== undefined ? c.parentsShown : c.parents, 4), refs: strList(c.refs, 4),
          isHead: c.isHead === true, isMerge: c.isMerge === true,
          row: Math.max(0, int(c.row, commits.length)), lane: Math.max(0, int(c.lane, 0)), files: files,
        });
      }
      const head = m.head && typeof m.head === "object" ? m.head : {};
      return {
        type: "git_graph", seq, state: st === "ok" || st === "unborn" ? st : "no-git",
        branch: str(head.branch !== undefined ? head.branch : m.branch), detached: head.detached === true || m.detached === true,
        truncated: m.truncated === true, lanes: Math.max(1, int(m.lanes, 1)), commits: commits,
      };
    }
    case "architecture": {
      const edges: ArchitectureEdge[] = [];
      const list = Array.isArray(m.edges) ? m.edges : [];
      for (let i = 0; i < list.length && edges.length < 40; i++) {
        const e = list[i];
        if (!e || !str(e.from) || !str(e.to)) continue;
        edges.push({ from: str(e.from), to: str(e.to), kind: e.kind === "import" ? "import" : "folder", count: Math.max(1, int(e.count, 1)), example: str(e.example) });
      }
      return { type: "architecture", seq, edges: edges };
    }
    case "instruction_status": {
      const st = str(m.state);
      return {
        type: "instruction_status", seq, id: str(m.id),
        state: st || "failed",
        text: str(m.text), detail: str(m.detail),
      };
    }
    case "session_end":
      return { type: "session_end", seq, sessionId: str(m.sessionId) };
    default:
      return null;
  }
}
