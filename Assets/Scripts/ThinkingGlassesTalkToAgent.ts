/**
 * ThinkingGlassesTalkToAgent - "Talk": say or type a message to one agent (the parent or any
 * worker) from its card, send it, and see what became of it.
 *
 * Owns: the Talk card (compose -> status), the words, the instruction it builds
 * ({type:"instruction", id, agentId, text}, no pictures) and the bridge's answer about it.
 *
 * Expects: open() from the agent card's Talk button (Main), with the point the agent card
 * stood on; handleStatus() for every instruction_status event (it ignores ids it did not send).
 * The words field is the InfoCard's own (microphone + keyboard), as in "Show the agent".
 *
 * Routing is the bridge's job: the Lens names the agent it was talking to ("parent" for the
 * parent) and shows the bridge's `detail`, which says when a message went another way (only
 * the parent can message a running Claude subagent; a finished worker's message goes to the
 * parent). A finished worker can still be addressed.
 *
 * Must not: send before the Send pinch, claim delivery the bridge did not report, or turn a
 * state it does not know into a failure. With no feed that takes it (Replay, or Live while
 * disconnected) it says plainly that nothing was sent.
 */

import { InfoButton, InfoRow, ThinkingGlassesInfoCard } from "./ThinkingGlassesInfoCard";
import { InstructionMessage, InstructionStatusEvent, SessionFeed } from "./ThinkingGlassesProtocol";
import { InstructionRecord, applyStatus, instructionStatusRows, newInstructionId } from "./ThinkingGlassesInstructionStatus";

const CARD_W = 21;
const LABEL_MAX = 40;
export const REPLAY_NOT_SENT = "Replay is a script; nothing was sent.";
export const LIVE_NOT_CONNECTED = "The companion is not connected, so nothing was sent. Type it in the agent's terminal.";

/** What the city knows about the agent being talked to. */
export interface TalkTarget {
  agentId: string;
  role: "parent" | "worker";
  /** Readable name ("Build the waitlist form"); "" when unknown. */
  label: string;
  /** It has finished (a worker that left the city). */
  done: boolean;
}

export interface TalkDeps {
  uiRoot: SceneObject;
  getFeed: () => SessionFeed | null;
  isLive: () => boolean;
  /** The agent as the city knows it now; null when it does not know it. */
  describe: (agentId: string) => TalkTarget | null;
}

type Step = "compose" | "status";

interface TalkInstruction extends InstructionRecord {
  /** The agentId the message named ("parent" for the parent). */
  agentId: string;
}

export class ThinkingGlassesTalkToAgent {
  /** Opened or closed. */
  onOpenChanged: (() => void) | null = null;

  private deps: TalkDeps;
  private card: ThinkingGlassesInfoCard;
  private opened: boolean = false;
  private step: Step = "compose";
  private target: TalkTarget | null = null;
  private words: string = "";
  private pending: TalkInstruction | null = null;
  private lastInstruction: TalkInstruction | null = null;
  private lastMessage: InstructionMessage | null = null;
  private standWorld: vec3 = vec3.zero();
  private lookAtWorld: vec3 = vec3.zero();

  constructor(deps: TalkDeps) {
    this.deps = deps;
    this.card = new ThinkingGlassesInfoCard(deps.uiRoot, "TalkCard", {
      width: CARD_W, rows: 4, buttons: 2, viewDistanceCm: 85, rowLines: 4,
      field: { placeholder: "Say or type what to tell it" },
      citySized: false, // [front-cards] opens in front of the wearer (Main): one size for both city sizes
    });
    this.card.onClose = () => this.close();
    this.card.onFieldChanged = (text) => {
      this.words = text;
      if (this.step === "compose") this.render();
    };
    this.card.onButton = (id) => this.onButton(id);
  }

  // ---- Open / close -----------------------------------------------------------

  isOpen(): boolean {
    return this.opened;
  }

  /**
   * Open the compose step for `agentId`, standing on `bottomWorld` (where the agent card stood),
   * facing `lookAtWorld`. False when the city does not know the agent.
   */
  open(agentId: string, bottomWorld: vec3, lookAtWorld: vec3): boolean {
    const target = this.deps.describe(agentId);
    if (!target) return false;
    this.target = target;
    this.standWorld = bottomWorld;
    this.lookAtWorld = lookAtWorld;
    this.opened = true;
    this.toCompose();
    if (this.onOpenChanged) this.onOpenChanged();
    return true;
  }

  close(): void {
    if (!this.opened) return;
    this.opened = false;
    this.render();
    if (this.onOpenChanged) this.onOpenChanged();
  }

  /** What the city knows about the agent changed (it finished): show it on the open card. */
  refresh(): void {
    if (this.opened) this.render();
  }

  /** A new session: forget what belonged to the old one. */
  reset(): void {
    this.pending = null;
    this.lastInstruction = null;
    this.close();
  }

  // ---- Steps ------------------------------------------------------------------

  private onButton(id: string): void {
    if (id === "send") this.send();
    else if (id === "again") this.toCompose();
    else if (id === "cancel") this.close();
  }

  private toCompose(): void {
    this.step = "compose";
    this.pending = null;
    this.words = "";
    this.card.setFieldText("");
    this.render();
  }

  /** Send what the field holds to the agent the card is for. */
  send(): void {
    const t = this.currentTarget();
    const words = this.card.getFieldText() || this.words;
    if (!this.opened || this.step !== "compose" || !t || !words) return;
    const id = newInstructionId();
    const agentId = t.role === "parent" ? "parent" : t.agentId;
    const message: InstructionMessage = { type: "instruction", id: id, agentId: agentId, text: words };
    this.lastMessage = message;
    const pending: TalkInstruction = { id: id, agentId: agentId, text: words, state: "sending", detail: "" };
    this.pending = pending;
    this.lastInstruction = pending;
    this.step = "status";
    const feed = this.deps.getFeed();
    const sent = !!feed && feed.send(message);
    print("[ThinkingGlasses] talk " + id + " to " + agentId + (sent ? " handed to the bridge" : " not sent") + ": \"" + words + "\"");
    if (!sent) {
      // Honest: nothing left the glasses. Live while disconnected: the words to type.
      if (this.deps.isLive()) {
        pending.state = "handoff";
        pending.detail = LIVE_NOT_CONNECTED;
      } else {
        pending.state = "not_sent";
        pending.detail = REPLAY_NOT_SENT;
      }
    }
    this.words = "";
    this.card.setFieldText("");
    this.render();
  }

  /** An instruction_status from the bridge; true when it was about a message sent from here. */
  handleStatus(e: InstructionStatusEvent): boolean {
    const r = applyStatus([this.pending, this.lastInstruction], e);
    if (!r) return false;
    this.render();
    return true;
  }

  // ---- Rendering ----------------------------------------------------------------

  /** The target with what the city knows now (a worker may have finished since the card opened). */
  private currentTarget(): TalkTarget | null {
    if (!this.target) return null;
    const now = this.deps.describe(this.target.agentId);
    if (now) this.target = now;
    return this.target;
  }

  private render(): void {
    if (!this.opened) {
      if (this.card.isOpen()) this.card.hide();
      return;
    }
    const t = this.currentTarget();
    if (!t) return;
    const parent = t.role === "parent";
    const rows: InfoRow[] = [];
    let buttons: InfoButton[] = [];
    let fieldHidden = false;

    if (this.step === "compose") {
      const words = this.card.getFieldText() || this.words;
      // The field is one line: the words are repeated whole, wrapped, so what Send delivers can be read.
      rows.push({ text: words ? "Send gives it exactly these words:" : "Say or type what to tell " + (parent ? "the parent agent" : "this worker"), accent: true });
      if (words) rows.push({ text: "“" + words + "”" });
      if (!parent && t.done) rows.push({ text: "It has finished. The bridge will pass this to the parent instead.", dim: true });
      if (!this.deps.isLive()) rows.push({ text: "Replay is a script: nothing will be sent.", dim: true });
      buttons = [{ id: "send", label: "Send", disabled: !words }, { id: "cancel", label: "Cancel" }];
    } else {
      fieldHidden = true;
      const p = this.pending;
      // "Sent" names the parent only when it was for the parent; for a worker the detail says where it went.
      if (p) rows.push(...instructionStatusRows(p, { sentTo: parent ? "the parent agent" : "", detailDim: false }));
      buttons = [{ id: "again", label: "New message", disabled: !!p && p.state === "sending" }, { id: "cancel", label: "Close" }];
    }

    this.card.show({
      title: parent ? "Talk to the parent agent" : "Talk to " + clip(t.label || "this worker", LABEL_MAX),
      rows: rows,
      fieldHidden: fieldHidden,
      buttons: buttons,
    });
    // The card's height follows its step: keep its bottom edge on the stand, facing the same way.
    this.card.setPose(this.standWorld, this.lookAtWorld);
  }

  // ---- Test surface ----------------------------------------------------------------

  getCard(): ThinkingGlassesInfoCard {
    return this.card;
  }
  getRows(): string[] {
    return this.card.isOpen() ? this.card.getRowTexts() : [];
  }
  getTitle(): string {
    return this.card.isOpen() ? this.card.getTitle() : "";
  }
  /** "compose" | "status", "" while closed. */
  getStep(): string {
    return this.opened ? this.step : "";
  }
  /** The agent the card is for, "" while closed. */
  getAgentId(): string {
    return this.opened && this.target ? this.target.agentId : "";
  }
  /** The last instruction message built for sending (what the bridge was, or would have been, handed). */
  getLastMessage(): InstructionMessage | null {
    return this.lastMessage;
  }
  getInstructionId(): string {
    return this.lastInstruction ? this.lastInstruction.id : "";
  }
  getInstructionState(): string {
    return this.lastInstruction ? this.lastInstruction.state : "";
  }
}

function clip(s: string, max: number): string {
  return s.length > max ? s.substring(0, max - 1) + "…" : s;
}
