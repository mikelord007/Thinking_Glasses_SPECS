/**
 * ThinkingGlassesShowAgent - "Show the agent": freeze what the glasses see, ask or instruct
 * in your own words, send.
 *
 * Owns: the card and its steps (compose -> status), the words, the instruction it builds
 * (text + the whole picture + what was measured at the centre of it) and what became of it.
 *
 * Expects: open()/close() from the dock or the web board, update(dt) every frame,
 * handleStatus() for instruction_status events. Sends through the feed it is given; with
 * no feed that takes it, the card says so and shows the words to type (an honest handoff).
 *
 * Must not: send anything before the Send pinch, claim a measurement it did not make, or
 * keep sensors running while closed.
 */

import { InfoRow, ThinkingGlassesInfoCard } from "./ThinkingGlassesInfoCard";
import { InstructionAttachment, InstructionContext, InstructionMessage, InstructionStatusEvent, SessionFeed } from "./ThinkingGlassesProtocol";
import { Measurement, RoomCapture } from "./ThinkingGlassesRoomCapture";
import { InstructionRecord, applyStatus, instructionStatusRows, newInstructionId } from "./ThinkingGlassesInstructionStatus";

/** Show agent always sends to the parent: its "sent" headline says so. */
const STATUS_OPTS = { sentTo: "the parent agent", detailDim: true };

const roomFixture = requireAsset("../Textures/RoomFixture.png") as Texture;

const CARD_W = 21;
/** [no-box] Was 12.9 beside the box controls: tall enough that a 4:3 picture fills the card's inner width (21 - 2 x 1.2 = 18.6 cm). */
const IMAGE_H = 14;

type Step = "compose" | "status";

export interface ShowAgentDeps {
  uiRoot: SceneObject;
  camera: SceneObject;
  /** World point the card stands on (bottom centre). */
  standWorld: () => vec3;
  getFeed: () => SessionFeed | null;
  isLive: () => boolean;
}

export class ThinkingGlassesShowAgent {
  /** Opened or closed (the dock shows it lit). */
  onOpenChanged: (() => void) | null = null;
  /** A line for the web board about the last instruction. */
  onBoardNote: ((note: string) => void) | null = null;

  private deps: ShowAgentDeps;
  private card: ThinkingGlassesInfoCard;
  private capture: RoomCapture = new RoomCapture();
  private opened: boolean = false;
  private step: Step = "compose";
  private measurement: Measurement | null = null;
  private words: string = "";
  /** The whole picture as JPEG, prepared as soon as the picture is frozen. */
  private frame: InstructionAttachment | null = null;
  private frameError: string = "";
  private framePicture: Texture | null = null;
  private frameSeq: number = 0;
  private pending: InstructionRecord | null = null;
  private lastInstruction: InstructionRecord | null = null;
  private lastMessage: InstructionMessage | null = null;
  private poseLookAt: vec3 = vec3.zero();

  constructor(deps: ShowAgentDeps) {
    this.deps = deps;
    this.card = new ThinkingGlassesInfoCard(deps.uiRoot, "ShowAgentCard", {
      width: CARD_W, rows: 4, buttons: 2, viewDistanceCm: 85,
      image: { height: IMAGE_H }, field: { placeholder: "Ask or instruct about this picture" },
      citySized: false, // [front-cards] opens in front of the wearer: one size for both city sizes
    });
    this.card.onClose = () => this.close();
    this.card.onFieldChanged = (text) => {
      this.words = text;
      if (this.step === "compose") this.render();
    };
    this.card.onButton = (id) => this.onButton(id);
    this.capture.onChange = () => this.pictureChanged();
  }

  // ---- Open / close -----------------------------------------------------------

  isOpen(): boolean {
    return this.opened;
  }

  open(): void {
    if (this.opened) return;
    this.opened = true;
    this.pending = null;
    // [no-box] Posed toward where the wearer is now, then it stays put; render() keeps its bottom on the stand as it grows.
    this.poseLookAt = this.deps.camera.getTransform().getWorldPosition();
    this.retake();
    if (this.onOpenChanged) this.onOpenChanged();
  }

  close(): void {
    if (!this.opened) return;
    this.opened = false;
    this.capture.release();
    this.render();
    if (this.onOpenChanged) this.onOpenChanged();
  }

  /** A new session: forget what belonged to the old one. */
  reset(): void {
    this.pending = null;
    this.lastInstruction = null;
    this.render();
  }

  update(dt: number): void {
    if (this.opened) this.capture.update(dt);
  }

  // ---- Steps ------------------------------------------------------------------

  private onButton(id: string): void {
    if (id === "retake" || id === "new") this.retake();
    else if (id === "send") this.send();
  }

  /** Freeze a new picture: the camera (the simulated room in the Preview), else a labelled sample. */
  retake(): void {
    this.toCompose();
    this.capture.freeze(roomFixture);
    this.render(); // "Taking a picture…" until the frame comes
  }

  /** Test hook: show this picture instead of the camera's (nothing is measured on it). */
  useTestPicture(texture: Texture, note: string): void {
    this.toCompose();
    this.capture.useSample(texture, note);
  }

  private toCompose(): void {
    this.step = "compose";
    this.measurement = null;
    this.frame = null;
    this.frameError = "";
    this.framePicture = null;
    this.frameSeq++;
    this.pending = null;
    this.render();
  }

  /** The picture, its depth or its surface changed: measure the centre again; prepare the JPEG of a new picture. */
  private pictureChanged(): void {
    this.measurement = this.capture.measureCentre();
    const picture = this.capture.getTexture();
    if (picture && picture !== this.framePicture) {
      this.framePicture = picture;
      this.frame = null;
      this.frameError = "";
      const seq = ++this.frameSeq;
      this.capture
        .encode()
        .then((frame) => {
          if (seq !== this.frameSeq) return;
          this.frame = frame;
          this.render();
        })
        .catch((err) => {
          if (seq !== this.frameSeq) return;
          this.frameError = "" + err;
          print("[ThinkingGlasses] picture could not be encoded: " + err);
          this.render();
        });
    }
    this.render();
  }

  /** What the agent receives besides the picture: only what was measured, and where. */
  private buildContext(): InstructionContext {
    const context: InstructionContext = { source: this.capture.source };
    const m = this.measurement;
    const notes: string[] = [];
    if (m) {
      if (m.distanceCm !== undefined) context.distanceCm = m.distanceCm;
      if (m.surface !== undefined) context.surface = m.surface;
      notes.push(...m.notes);
      if (m.surfacePending) notes.push("Surface not measured: the world query had not answered yet");
    } else {
      notes.push(this.capture.getPictureNote());
    }
    const kept = notes.filter((n) => !!n).map((n) => (n === "Measuring depth…" ? "Distance and surface not measured: the depth had not arrived yet" : n));
    if (kept.length > 0) context.notes = kept;
    return context;
  }

  private currentWords(): string {
    return this.card.getFieldText() || this.words;
  }

  private send(): void {
    const frame = this.frame;
    const words = this.currentWords();
    if (this.step !== "compose" || !frame || !words) return;
    const id = newInstructionId();
    const message: InstructionMessage = {
      type: "instruction", id: id, agentId: "parent", text: words,
      attachments: [frame], context: this.buildContext(),
    };
    this.lastMessage = message;
    const pending: InstructionRecord = { id: id, text: words, state: "sending", detail: "" };
    this.pending = pending;
    this.lastInstruction = pending;
    this.step = "status";
    const feed = this.deps.getFeed();
    const sent = !!feed && feed.send(message);
    const kb = Math.round((frame.data.length * 3) / 4 / 1024);
    print("[ThinkingGlasses] instruction " + id + (sent ? " handed to the bridge" : " not sent (no feed)") + ": \"" + words + "\" + " +
      frame.kind + " " + frame.width + "x" + frame.height + " (" + kb + " KB) " + JSON.stringify(message.context));
    if (!sent) {
      pending.state = "handoff";
      pending.detail = this.deps.isLive() ? "The companion is not connected. Type it in the agent's terminal (the picture cannot go that way)." : "Replay sends nothing. In Live this goes to the parent agent with the picture.";
    }
    if (this.onBoardNote) this.onBoardNote("");
    this.render();
  }

  handleStatus(e: InstructionStatusEvent): void {
    const p = applyStatus([this.pending, this.lastInstruction], e);
    if (!p) return;
    if (e.state === "sent" || e.state === "queued" || e.state === "waiting") {
      const how = e.state === "sent" ? "Sent to the agent: " : e.state === "queued" ? "Queued for the agent: " : "Saved for the agent: ";
      if (this.onBoardNote) this.onBoardNote(how + "your picture and question");
    }
    this.render();
  }

  // ---- Rendering ----------------------------------------------------------------

  private render(): void {
    if (!this.opened) {
      if (this.card.isOpen()) this.card.hide();
      return;
    }
    const picture = this.capture.getTexture();
    const rows: InfoRow[] = [];
    let buttons: { id: string; label: string; disabled?: boolean }[] = [];
    let fieldHidden = false;

    if (this.step === "compose") {
      if (!picture) {
        rows.push({ text: "Taking a picture…", accent: true });
        buttons = [{ id: "retake", label: "Retake", disabled: true }];
      } else {
        const words = this.currentWords();
        rows.push({ text: words ? "Send this picture and your words to the parent agent" : "Say or type what to ask, then Send", accent: true });
        rows.push({
          text: this.frameError ? "The picture could not be prepared: " + this.frameError : this.frame ? frameLine(this.frame, this.capture) : "Preparing the picture…",
          dim: !this.frameError, accent: !!this.frameError,
        });
        buttons = [
          { id: "send", label: "Send", disabled: !words || !this.frame },
          { id: "retake", label: "Retake" },
        ];
      }
    } else {
      const p = this.pending;
      fieldHidden = true;
      if (p) rows.push(...instructionStatusRows(p, STATUS_OPTS));
      buttons = [{ id: "new", label: "New picture", disabled: !!p && p.state === "sending" }];
    }

    this.card.show({
      title: "Show the agent",
      rows: rows,
      image: picture,
      imageAspect: this.capture.getAspect(),
      fieldHidden: fieldHidden,
      buttons: buttons,
    });
    // [no-box] The card's height follows its step: keep its bottom edge on the stand, facing the same way.
    this.poseCard(); // [front-cards]
  }

  /** [front-cards] Card position: bottom on standWorld() (in front of the wearer, see SideViews), upright toward the wearer. */
  private poseCard(): void {
    const bottom = this.deps.standWorld();
    this.card.setPose(bottom, new vec3(this.poseLookAt.x, bottom.y, this.poseLookAt.z));
  }

  /** The city (and so the stand) moved or changed size: put the open card back on the stand, facing the wearer. */
  repose(): void {
    if (!this.isOpen()) return;
    this.poseLookAt = this.deps.camera.getTransform().getWorldPosition();
    this.poseCard(); // [front-cards]
  }

  // ---- Test surface ----------------------------------------------------------------

  getCard(): ThinkingGlassesInfoCard {
    return this.card;
  }
  getRows(): string[] {
    return this.card.isOpen() ? this.card.getRowTexts() : [];
  }
  getStep(): string {
    return this.opened ? this.step : "";
  }
  isPictureReady(): boolean {
    return this.opened && this.capture.getTexture() !== null;
  }
  isPictureFromCamera(): boolean {
    return this.capture.isFromCamera();
  }
  /** What was measured at the centre of the picture (null before the picture). */
  getMeasurement(): Measurement | null {
    return this.measurement;
  }
  /** The whole picture is encoded: Send can go once there are words. */
  isFrameReady(): boolean {
    return !!this.frame;
  }
  /** The last instruction message built for sending (what the bridge was, or would have been, handed). */
  getLastMessage(): InstructionMessage | null {
    return this.lastMessage;
  }
  getInstructionText(): string {
    return this.lastInstruction ? this.lastInstruction.text : "";
  }
  getInstructionId(): string {
    return this.lastInstruction ? this.lastInstruction.id : "";
  }
  getInstructionState(): string {
    return this.lastInstruction ? this.lastInstruction.state : "";
  }
}

/** "With the whole picture 1024×768 (120 KB) · Preview's simulated room". */
function frameLine(frame: InstructionAttachment, capture: RoomCapture): string {
  const kb = Math.round((frame.data.length * 3) / 4 / 1024);
  const from = !capture.isFromCamera() ? "sample picture" : capture.source === "preview" ? "Preview's simulated room" : "glasses camera";
  return "With the whole picture " + frame.width + "×" + frame.height + " (" + kb + " KB) · " + from;
}
