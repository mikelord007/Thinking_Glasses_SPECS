/**
 * ThinkingGlassesReplayFeed - the deterministic Replay (waitlist) timeline.
 *
 * Owns: the scripted session that plays when no live session is attached. It
 * emits protocol events identical in shape to the Live feed's, so the city
 * cannot tell the two apart.
 *
 * Expects: Main to construct it, set onEvent / onStatus, call start() and then
 * update(dt) every frame. Time only advances inside update(dt).
 *
 * Must not: touch the scene, use DelayedCallbackEvent or getTime(), emit the
 * ack and the resume in the same frame, or ever time out the user's answer.
 */

import {
  AgentAction,
  AgentRole,
  CityMessage,
  FeedEvent,
  FeedStatus,
  SessionFeed,
  SQUARE,
  districtsFromBuildings,
} from "./ThinkingGlassesProtocol";
import { Replay } from "./ThinkingGlassesSceneContracts";

export interface ReplayConfig {
  requestDelaySec: number;
  ackDelaySec: number;
  resumeDelaySec: number;
}

const DEFAULT_REQUEST_DELAY_SEC = 8;
const DEFAULT_ACK_DELAY_SEC = 0.6;
const DEFAULT_RESUME_DELAY_SEC = 2.5;
/** The gap between ack and resume is never allowed to collapse below this. */
const MIN_RESUME_DELAY_SEC = 0.1;

const FILE_JOIN_BUTTON = "JoinWaitlistButton.tsx";
const FILE_EVENT_PAGE = "EventPage.tsx";
const FILE_API_CLIENT = "api-client.ts";
const FILE_WAITLIST_ROUTES = "waitlist.routes.ts";
const FILE_BOOKINGS_SERVICE = "bookings.service.ts";
const FILE_WAITLIST_SPEC = "waitlist.spec.ts";
const FILE_BOOKINGS_SPEC = "bookings.spec.ts";

const MODULE_WEB = "event page";
const MODULE_TESTS = "waitlist tests";

interface Step {
  t: number;
  order: number;
  fire: () => void;
}

function cleanDelay(v: any, fallback: number, min: number): number {
  const n = typeof v === "number" && isFinite(v) ? v : fallback;
  return n < min ? min : n;
}

export class ThinkingGlassesReplayFeed implements SessionFeed {
  onEvent: ((e: FeedEvent) => void) | null = null;
  onStatus: ((s: FeedStatus) => void) | null = null;
  onAnswerFailed: ((requestId: string) => void) | null = null;

  private requestDelaySec: number;
  private ackDelaySec: number;
  private resumeDelaySec: number;

  private started: boolean = false;
  private time: number = 0;
  private seq: number = 0;
  private runCounter: number = 0;
  /** Bumped by start() and stop(); a step loop from an older run stops at once. */
  private generation: number = 0;
  private sessionId: string = "";
  private steps: Step[] = [];
  private stepOrder: number = 0;
  private requestEmitted: boolean = false;
  private answerSent: boolean = false;

  constructor(config: ReplayConfig) {
    const c: any = config || {};
    this.requestDelaySec = cleanDelay(c.requestDelaySec, DEFAULT_REQUEST_DELAY_SEC, 0);
    this.ackDelaySec = cleanDelay(c.ackDelaySec, DEFAULT_ACK_DELAY_SEC, 0);
    this.resumeDelaySec = cleanDelay(c.resumeDelaySec, DEFAULT_RESUME_DELAY_SEC, MIN_RESUME_DELAY_SEC);
  }

  /** Restart from t = 0 with a new sessionId. Safe at any moment. */
  start(): void {
    this.generation++;
    this.runCounter++;
    this.started = true;
    this.time = 0;
    this.seq = 0;
    this.steps = [];
    this.stepOrder = 0;
    this.requestEmitted = false;
    this.answerSent = false;
    this.sessionId = Replay.sessionPrefix + this.runCounter;
    this.scheduleOpening();
    if (this.onStatus) this.onStatus("connected");
  }

  /** Cancel every pending step. Nothing is emitted after this. */
  stop(): void {
    this.generation++;
    this.started = false;
    this.steps = [];
    this.requestEmitted = false;
    this.answerSent = false;
  }

  update(dt: number): void {
    if (!this.started) return;
    if (typeof dt === "number" && isFinite(dt) && dt > 0) this.time += dt;

    // Take the steps that are due out of the queue first. Anything a step
    // schedules while firing (the resume, after the ack) waits for a later
    // update, so ack and resume can never land in the same frame.
    const due: Step[] = [];
    const later: Step[] = [];
    for (let i = 0; i < this.steps.length; i++) {
      if (this.steps[i].t <= this.time) due.push(this.steps[i]);
      else later.push(this.steps[i]);
    }
    if (due.length === 0) return;
    this.steps = later;
    due.sort((a, b) => (a.t !== b.t ? a.t - b.t : a.order - b.order));

    const gen = this.generation;
    for (let i = 0; i < due.length; i++) {
      if (gen !== this.generation) return; // start()/stop() was called from a handler
      due[i].fire();
    }
  }

  /** Replay has no agent behind it: nothing else can be delivered. */
  send(_message: CityMessage): boolean {
    return false;
  }

  getFileBase(): string {
    return "";
  }

  sendAnswer(requestId: string, answer: string): boolean {
    if (!this.started || !this.requestEmitted || this.answerSent) return false;
    if (requestId !== Replay.requestId) return false;
    this.answerSent = true;
    const text = typeof answer === "string" ? answer : String(answer);
    this.at(this.time + this.ackDelaySec, () => {
      this.emit({ type: "input_ack", seq: 0, requestId: Replay.requestId, answer: text });
      // Scheduled from the moment the ack actually went out, so a long frame
      // cannot shorten the visible gap before the agent resumes.
      this.scheduleResume(this.time + this.resumeDelaySec);
    });
    return true;
  }

  isReady(): boolean {
    return this.started;
  }

  // ---- timeline ----------------------------------------------------------

  private scheduleOpening(): void {
    this.at(0, () => {
      this.emit({
        type: "session_start",
        seq: 0,
        provider: "replay",
        sessionId: this.sessionId,
        task: Replay.task,
        repo: "event-booking",
        // The scenario keeps its original three-building shape; the same
        // mapping that serves any v1 feed turns it into districts.
        districts: districtsFromBuildings([
          { id: Replay.buildingWeb, name: "Web", files: [FILE_JOIN_BUTTON, FILE_EVENT_PAGE, FILE_API_CLIENT] },
          { id: Replay.buildingApi, name: "API", files: [Replay.waitlistFile, FILE_WAITLIST_ROUTES, FILE_BOOKINGS_SERVICE] },
          { id: Replay.buildingTests, name: "Tests", files: [FILE_WAITLIST_SPEC, FILE_BOOKINGS_SPEC] },
        ]),
      });
    });

    this.at(0.4, () => {
      this.spawn(Replay.parentId, "parent", "Parent agent");
      this.activity(Replay.parentId, SQUARE, "think", "", "");
    });
    this.at(1.0, () => {
      this.spawn(Replay.workerWebId, "worker", "Web worker");
      this.activity(Replay.workerWebId, Replay.buildingWeb, "edit", FILE_JOIN_BUTTON, MODULE_WEB);
    });
    this.at(1.6, () => {
      this.spawn(Replay.workerApiId, "worker", "API worker");
      this.activity(Replay.workerApiId, Replay.buildingApi, "edit", Replay.waitlistFile, Replay.waitlistModule);
    });
    this.at(2.2, () => {
      this.spawn(Replay.workerTestsId, "worker", "Tests worker");
      this.activity(Replay.workerTestsId, Replay.buildingTests, "edit", FILE_WAITLIST_SPEC, MODULE_TESTS);
    });

    this.at(0.2, () => this.repoOp("clone"));
    this.at(3.4, () => this.repoOp("pull"));
    this.at(4.5, () => this.activity(Replay.workerWebId, Replay.buildingWeb, "read", FILE_EVENT_PAGE, MODULE_WEB));
    this.at(5.5, () => this.activity(Replay.workerWebId, Replay.buildingWeb, "edit", FILE_JOIN_BUTTON, MODULE_WEB));
    this.at(6.0, () => this.activity(Replay.workerTestsId, Replay.buildingTests, "run", FILE_WAITLIST_SPEC, MODULE_TESTS));

    const r = this.requestDelaySec;
    this.at(r, () => {
      this.requestEmitted = true;
      this.emit({
        type: "input_request",
        seq: 0,
        requestId: Replay.requestId,
        agentId: Replay.workerApiId,
        question: Replay.question,
        options: Replay.options.slice(),
        replyChannel: "lens",
      });
    });
    // The request now waits for the user for as long as it takes. The other
    // workers carry on a little so the city does not look frozen.
    this.at(r + 3, () => this.activity(Replay.workerWebId, Replay.buildingWeb, "edit", FILE_API_CLIENT, MODULE_WEB));
    this.at(r + 6, () => this.activity(Replay.workerTestsId, Replay.buildingTests, "edit", FILE_BOOKINGS_SPEC, MODULE_TESTS));
  }

  private scheduleResume(t: number): void {
    this.at(t, () => {
      this.emit({ type: "resume", seq: 0, requestId: Replay.requestId, agentId: Replay.workerApiId });
    });
    this.at(t + 0.3, () =>
      this.activity(Replay.workerApiId, Replay.buildingApi, "edit", Replay.waitlistFile, Replay.waitlistModule)
    );
    this.at(t + 4, () => this.activity(Replay.workerTestsId, Replay.buildingTests, "run", FILE_WAITLIST_SPEC, MODULE_TESTS));
    this.at(t + 6, () => this.done(Replay.workerWebId));
    this.at(t + 9, () => this.done(Replay.workerApiId));
    // The scripted ending shows each exit and each repository cue once: two workers
    // succeed, one is cancelled, then a commit (no effect of its own) and a push.
    this.at(t + 10, () => this.done(Replay.workerTestsId, "cancelled"));
    this.at(t + 11, () => this.repoOp("commit"));
    this.at(t + 11.6, () => this.repoOp("push"));
    this.at(t + 14, () => {
      this.emit({ type: "session_end", seq: 0, sessionId: this.sessionId });
    });
  }

  // ---- helpers -----------------------------------------------------------

  private at(t: number, fire: () => void): void {
    this.steps.push({ t: t, order: this.stepOrder++, fire: fire });
  }

  private spawn(agentId: string, role: AgentRole, label: string): void {
    this.emit({ type: "agent_spawn", seq: 0, agentId: agentId, role: role, label: label });
  }

  private activity(agentId: string, building: string, action: AgentAction, file: string, module: string): void {
    const e: FeedEvent = { type: "agent_activity", seq: 0, agentId: agentId, building: building, action: action };
    if (file) e.file = file;
    if (module) e.module = module;
    this.emit(e);
  }

  /** A scripted repository operation; the remote is the script's, named like a usual one. */
  private repoOp(op: "clone" | "pull" | "push" | "commit"): void {
    this.emit({ type: "repo_op", seq: 0, op: op, ok: true, remote: op === "commit" ? "" : "origin", district: "" });
  }

  private done(agentId: string, outcome: "success" | "failed" | "cancelled" = "success"): void {
    this.emit({ type: "agent_done", seq: 0, agentId: agentId, outcome: outcome });
  }

  /** Stamps the next seq of this run and hands the event to the listener. */
  private emit(e: FeedEvent): void {
    if (!this.started) return;
    e.seq = ++this.seq;
    if (this.onEvent) this.onEvent(e);
  }
}
