/**
 * ThinkingGlassesProtocol - the session-event protocol (bridge/PROTOCOL.md, v1).
 *
 * Owns: event types (feed -> city and city -> feed), the parseEvent() validator
 * and the SessionFeed interface that both the Replay feed and the Live feed
 * implement. The city never knows which feed is behind the interface.
 *
 * Expects: nothing (plain TypeScript, no @input, no scene access).
 * Must not: touch the scene, hold state, or know about Replay/Live specifics.
 */

export type Provider = "replay" | "claude" | "codex" | "simulated";
export type AgentRole = "parent" | "worker";
export type AgentAction = "edit" | "read" | "run" | "think" | "idle";
export type ReplyChannel = "lens" | "terminal";

/** Building id used for anything without an attributable building. */
export const SQUARE = "square";

export interface BuildingSpec {
  id: string;
  name: string;
  files: string[];
}

interface BaseEvent {
  /** Only grows. 0 when the sender did not provide one (e.g. a test injection). */
  seq: number;
}

export interface SessionStartEvent extends BaseEvent {
  type: "session_start";
  provider: Provider;
  sessionId: string;
  task: string;
  buildings: BuildingSpec[];
}
export interface BuildingFilesEvent extends BaseEvent {
  type: "building_files";
  building: string;
  files: string[];
}
export interface AgentSpawnEvent extends BaseEvent {
  type: "agent_spawn";
  agentId: string;
  role: AgentRole;
  label: string;
}
export interface AgentActivityEvent extends BaseEvent {
  type: "agent_activity";
  agentId: string;
  building: string;
  action: AgentAction;
  file?: string;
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
}
export interface SessionEndEvent extends BaseEvent {
  type: "session_end";
  sessionId: string;
}

export type FeedEvent =
  | SessionStartEvent
  | BuildingFilesEvent
  | AgentSpawnEvent
  | AgentActivityEvent
  | InputRequestEvent
  | InputAckEvent
  | ResumeEvent
  | AgentDoneEvent
  | SessionEndEvent;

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
export type CityMessage = HelloMessage | AnswerMessage;

export const CLIENT_NAME = "thinking-glasses";
export const MAX_BUILDINGS = 3;
export const MAX_FILES_PER_BUILDING = 4;
export const MAX_CARD_OPTIONS = 3;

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
  onEvent: ((e: FeedEvent) => void) | null;
  onStatus: ((s: FeedStatus) => void) | null;
  /** An answer that sendAnswer() accepted could not be delivered after all. */
  onAnswerFailed: ((requestId: string) => void) | null;
}

function str(v: any, fallback: string = ""): string {
  return typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v);
}

function strList(v: any, max: number): string[] {
  const out: string[] = [];
  if (!Array.isArray(v)) return out;
  for (let i = 0; i < v.length && out.length < max; i++) {
    if (v[i] !== undefined && v[i] !== null) out.push(String(v[i]));
  }
  return out;
}

const ACTIONS: string[] = ["edit", "read", "run", "think", "idle"];
const PROVIDERS: string[] = ["replay", "claude", "codex", "simulated"];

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
  if (!m || typeof m !== "object" || typeof m.type !== "string") return null;
  const seq = typeof m.seq === "number" && isFinite(m.seq) ? m.seq : 0;

  switch (m.type) {
    case "session_start": {
      if (!str(m.sessionId)) return null;
      const buildings: BuildingSpec[] = [];
      if (Array.isArray(m.buildings)) {
        for (let i = 0; i < m.buildings.length && buildings.length < MAX_BUILDINGS; i++) {
          const b = m.buildings[i];
          if (!b || !str(b.id)) continue;
          buildings.push({ id: str(b.id), name: str(b.name, str(b.id)), files: strList(b.files, MAX_FILES_PER_BUILDING) });
        }
      }
      const provider = PROVIDERS.indexOf(str(m.provider)) >= 0 ? (str(m.provider) as Provider) : "claude";
      return { type: "session_start", seq, provider, sessionId: str(m.sessionId), task: str(m.task), buildings };
    }
    case "building_files":
      if (!str(m.building)) return null;
      return { type: "building_files", seq, building: str(m.building), files: strList(m.files, MAX_FILES_PER_BUILDING) };
    case "agent_spawn":
      if (!str(m.agentId)) return null;
      return {
        type: "agent_spawn", seq, agentId: str(m.agentId),
        role: m.role === "parent" ? "parent" : "worker",
        label: str(m.label, str(m.agentId)),
      };
    case "agent_activity": {
      if (!str(m.agentId)) return null;
      const e: AgentActivityEvent = {
        type: "agent_activity", seq, agentId: str(m.agentId),
        building: str(m.building, SQUARE),
        action: ACTIONS.indexOf(str(m.action)) >= 0 ? (str(m.action) as AgentAction) : "think",
      };
      if (str(m.file)) e.file = str(m.file);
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
      return { type: "agent_done", seq, agentId: str(m.agentId) };
    case "session_end":
      return { type: "session_end", seq, sessionId: str(m.sessionId) };
    default:
      return null;
  }
}
