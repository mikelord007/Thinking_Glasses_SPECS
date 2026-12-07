/**
 * ThinkingGlassesLiveFeed - the Live transport for session events.
 *
 * Owns: the WebSocket connection to the local bridge (ws://<address>/), the
 * HTTP polling fallback (GET /poll, POST /answer), the ~3 s reconnect loop,
 * de-duplication of events by seq, and "an answer is sent at most once".
 *
 * Expects: Main constructs it inside its OnStartEvent handler, passes its own
 * component as `host` (only used for DelayedCallbackEvents) and the bridge
 * address ("127.0.0.1:8787"), and calls update(dt) every frame.
 *
 * Must not: touch the scene, fall back to Replay, or clear anything. On a
 * failure or close it only reports "disconnected" and keeps retrying.
 */

import { CLIENT_NAME, CityMessage, FeedEvent, FeedStatus, SessionFeed, parseEvent } from "./ThinkingGlassesProtocol";

const TAG = "[ThinkingGlassesLiveFeed] ";
const RETRY_SEC = 3;
const POLL_SEC = 0.5;
/** A connect or poll that neither answers nor fails within this time counts as failed. */
const STALL_SEC = 8;

export class ThinkingGlassesLiveFeed implements SessionFeed {
  onEvent: ((e: FeedEvent) => void) | null = null;
  onStatus: ((s: FeedStatus) => void) | null = null;
  onAnswerFailed: ((requestId: string) => void) | null = null;

  private internetModule: InternetModule = require("LensStudio:InternetModule");
  private host: BaseScriptComponent;
  private address: string;

  private started: boolean = false;
  /** Bumped on every attempt, loss and stop: callbacks holding an older value are ignored. */
  private generation: number = 0;
  private status: FeedStatus = "idle";
  private transport: string = "none";

  private socket: WebSocket | null = null;
  private socketOpen: boolean = false;
  private connectingSec: number = -1; // >= 0 while a socket attempt has not opened yet
  private failBeforeOpen: (() => void) | null = null;

  private retryEvent: DelayedCallbackEvent | null = null;
  private pollEvent: DelayedCallbackEvent | null = null;
  private pollActive: boolean = false;
  private pollHealthy: boolean = false;
  private pollInFlight: boolean = false;
  private pollWaitSec: number = 0;

  private seen: { [seq: string]: boolean } = {};
  private lastSessionId: string = "";
  private cursor: number = 0; // highest seq received over either transport
  private lastPollSeq: number = 0;
  private sent: { [requestId: string]: boolean } = {};

  constructor(host: BaseScriptComponent, address: string) {
    this.host = host;
    this.address = address;
  }

  getTransport(): string {
    return this.transport;
  }

  start(): void {
    this.started = true;
    this.ensureTimers();
    if (this.retryEvent) this.retryEvent.enabled = false;
    print(TAG + "start " + this.address);
    this.setStatus("connecting");
    this.beginAttempt();
  }

  stop(): void {
    this.started = false;
    this.generation++;
    this.closeSocket();
    this.pollActive = false;
    this.pollHealthy = false;
    this.pollInFlight = false;
    this.connectingSec = -1;
    this.failBeforeOpen = null;
    if (this.retryEvent) this.retryEvent.enabled = false;
    if (this.pollEvent) this.pollEvent.enabled = false;
    this.transport = "none";
    this.status = "idle"; // deliberately not emitted
    print(TAG + "stopped");
  }

  update(dt: number): void {
    if (!this.started) return;
    if (this.connectingSec >= 0) {
      this.connectingSec += dt;
      if (this.connectingSec > STALL_SEC && this.failBeforeOpen) {
        print(TAG + "websocket did not open in time");
        this.failBeforeOpen();
      }
    }
    if (this.pollInFlight) {
      this.pollWaitSec += dt;
      if (this.pollWaitSec > STALL_SEC) this.lose("poll timed out");
    }
  }

  isReady(): boolean {
    if (!this.started) return false;
    if (this.transport === "websocket") {
      return this.socket !== null && this.socketOpen && this.socket.readyState === 1;
    }
    return this.transport === "http-poll" && this.pollHealthy;
  }

  sendAnswer(requestId: string, answer: string): boolean {
    if (!requestId || this.sent[requestId] === true) return false;
    if (!this.isReady()) return false;
    const payload = JSON.stringify({ type: "answer", requestId: requestId, answer: answer });
    if (this.transport === "websocket" && this.socket) {
      try {
        this.socket.send(payload);
      } catch (e) {
        print(TAG + "answer send threw: " + e);
        return false;
      }
      this.sent[requestId] = true;
      print(TAG + "answer sent over websocket for " + requestId);
      return true;
    }
    this.sent[requestId] = true;
    this.postAnswer(requestId, payload, this.generation);
    return true;
  }

  /** Any other message for the bridge (an instruction, a refresh request). Not retried. */
  send(message: CityMessage): boolean {
    if (!this.isReady()) return false;
    const payload = JSON.stringify(message);
    if (this.transport === "websocket" && this.socket) {
      try {
        this.socket.send(payload);
      } catch (e) {
        print(TAG + message.type + " send threw: " + e);
        return false;
      }
      return true;
    }
    this.postMessage(payload);
    return true;
  }

  getFileBase(): string {
    return "http://" + this.address;
  }

  private async postMessage(payload: string): Promise<void> {
    try {
      await this.internetModule.fetch("http://" + this.address + "/answer", {
        method: "POST", body: payload, headers: { "Content-Type": "application/json" },
      });
    } catch (e) {
      print(TAG + "message post failed: " + e);
    }
  }

  // ---------------------------------------------------------------- connect

  private ensureTimers(): void {
    if (!this.retryEvent) {
      this.retryEvent = this.host.createEvent("DelayedCallbackEvent");
      this.retryEvent.bind(() => {
        if (!this.started) return;
        if (this.isReady() || this.connectingSec >= 0 || this.pollInFlight) return; // something is live
        this.beginAttempt();
      });
      this.retryEvent.enabled = false;
    }
    if (!this.pollEvent) {
      this.pollEvent = this.host.createEvent("DelayedCallbackEvent");
      this.pollEvent.bind(() => {
        if (!this.started || !this.pollActive) return;
        this.poll(this.generation, false);
      });
      this.pollEvent.enabled = false;
    }
  }

  /** One full attempt: WebSocket first, HTTP polling once if the socket never opens. */
  private beginAttempt(): void {
    this.generation++;
    const gen = this.generation;
    this.closeSocket();
    this.pollActive = false;
    this.pollHealthy = false;
    this.pollInFlight = false;
    this.transport = "none";

    const url = "ws://" + this.address + "/";
    let opened = false;
    let settled = false; // the first of throw / error / close / stall decides this attempt

    const settle = (reason: string): void => {
      if (settled || gen !== this.generation) return;
      settled = true;
      this.connectingSec = -1;
      this.failBeforeOpen = null;
      if (opened) {
        this.lose(reason);
      } else {
        print(TAG + reason + " before open - trying HTTP polling");
        this.closeSocket();
        this.poll(gen, true);
      }
    };

    this.connectingSec = 0;
    this.failBeforeOpen = () => settle("websocket stalled");
    print(TAG + "websocket connecting " + url);

    try {
      const socket = this.internetModule.createWebSocket(url);
      this.socket = socket;
      this.socketOpen = false;
      socket.binaryType = "blob";
      socket.onopen = () => {
        if (settled || gen !== this.generation) return;
        opened = true;
        this.socketOpen = true;
        this.connectingSec = -1;
        this.failBeforeOpen = null;
        this.transport = "websocket";
        print(TAG + "websocket open " + url);
        try {
          socket.send(JSON.stringify({ type: "hello", client: CLIENT_NAME }));
        } catch (e) {
          print(TAG + "hello send threw: " + e);
        }
        this.setStatus("connected");
      };
      socket.onmessage = async (event) => {
        if (gen !== this.generation) return;
        try {
          const data = event.data instanceof Blob ? await event.data.text() : (event.data as string);
          if (gen !== this.generation) return;
          this.handleRaw(data);
        } catch (e) {
          print(TAG + "bad websocket message: " + e);
        }
      };
      socket.onclose = () => settle("websocket closed");
      socket.onerror = () => settle("websocket error");
    } catch (e) {
      // e.g. "URL is not secure" when Experimental API is not allowed.
      print(TAG + "createWebSocket threw: " + e);
      this.socket = null;
      settle("websocket threw");
    }
  }

  private closeSocket(): void {
    const socket = this.socket;
    this.socket = null;
    this.socketOpen = false;
    if (!socket) return;
    try {
      socket.close();
    } catch (e) {
      // already closed
    }
  }

  /** Any loss: report it and retry the whole sequence (WebSocket first) in ~3 s. */
  private lose(reason: string): void {
    this.generation++;
    this.closeSocket();
    this.pollActive = false;
    this.pollHealthy = false;
    this.pollInFlight = false;
    this.connectingSec = -1;
    this.failBeforeOpen = null;
    if (this.pollEvent) this.pollEvent.enabled = false;
    this.transport = "none";
    print(TAG + "lost: " + reason + " - retry in " + RETRY_SEC + " s");
    this.setStatus("disconnected");
    if (this.started && this.retryEvent) {
      this.retryEvent.enabled = true;
      this.retryEvent.reset(RETRY_SEC);
    }
  }

  private setStatus(s: FeedStatus): void {
    if (this.status === s) return;
    this.status = s;
    print(TAG + "status " + s + " (" + this.transport + ")");
    if (this.onStatus) this.onStatus(s);
  }

  // ------------------------------------------------------------------- poll

  private async poll(gen: number, first: boolean): Promise<void> {
    if (gen !== this.generation || this.pollInFlight) return;
    this.pollInFlight = true;
    this.pollWaitSec = 0;
    let body: any = null;
    let failure = "";
    try {
      const res = await this.internetModule.fetch("http://" + this.address + "/poll?since=" + this.cursor, { method: "GET" });
      const code = (res as any).status;
      if (typeof code === "number" && (code < 200 || code >= 300)) throw new Error("HTTP " + code);
      body = await res.json();
      if (!body || typeof body !== "object") throw new Error("empty poll response");
    } catch (e) {
      failure = "poll failed: " + e;
    }
    if (gen !== this.generation) return; // stopped, lost or superseded meanwhile
    this.pollInFlight = false;
    if (failure) {
      this.lose(failure);
      return;
    }

    if (first) {
      this.transport = "http-poll";
      this.pollActive = true;
      print(TAG + "http polling ok");
    }
    this.pollHealthy = true;
    this.setStatus("connected");

    const events: any[] = Array.isArray(body.events) ? body.events : [];
    for (let i = 0; i < events.length; i++) {
      if (gen !== this.generation) return;
      this.handleRaw(events[i]);
    }
    const seq = typeof body.seq === "number" && isFinite(body.seq) ? body.seq : this.lastPollSeq;
    if (seq < this.lastPollSeq) {
      // The bridge restarted: its numbering began again, so ask for everything.
      print(TAG + "poll seq went back (" + this.lastPollSeq + " -> " + seq + "), cursor reset");
      this.cursor = 0;
      this.seen = {};
    }
    this.lastPollSeq = seq;

    if (gen === this.generation && this.pollActive && this.pollEvent) {
      this.pollEvent.enabled = true;
      this.pollEvent.reset(POLL_SEC);
    }
  }

  private async postAnswer(requestId: string, payload: string, gen: number): Promise<void> {
    try {
      const res = await this.internetModule.fetch("http://" + this.address + "/answer", {
        method: "POST",
        body: payload,
        headers: { "Content-Type": "application/json" },
      });
      const code = (res as any).status;
      if (typeof code === "number" && (code < 200 || code >= 300)) throw new Error("HTTP " + code);
      const body: any = await res.json();
      print(TAG + "answer posted for " + requestId);
      if (gen !== this.generation) return;
      const replies: any[] = body && Array.isArray(body.replies) ? body.replies : [];
      for (let i = 0; i < replies.length; i++) {
        if (gen !== this.generation) return;
        this.handleRaw(replies[i]);
      }
    } catch (e) {
      print(TAG + "answer post failed for " + requestId + ": " + e);
      delete this.sent[requestId];
      if (this.started && this.onAnswerFailed) this.onAnswerFailed(requestId);
    }
  }

  // ----------------------------------------------------------------- events

  /** Single event path for both transports: validate, de-duplicate by seq, deliver. */
  private handleRaw(raw: string | object): void {
    if (raw === null || raw === undefined) return;
    const e = parseEvent(raw);
    if (!e) return;

    if (e.type === "session_start") {
      if (e.sessionId !== this.lastSessionId) {
        // New session or restarted bridge: old seq numbers mean nothing now.
        this.lastSessionId = e.sessionId;
        this.seen = {};
        this.cursor = 0;
      }
    } else if (e.seq > 0 && this.seen[String(e.seq)] === true) {
      return;
    }
    if (e.seq > 0) {
      this.seen[String(e.seq)] = true;
      if (e.seq > this.cursor) this.cursor = e.seq;
    }
    if (this.onEvent) this.onEvent(e);
  }
}
