/**
 * ThinkingGlassesShowAgent - "Show the agent": freeze what the glasses see, mark a part of
 * it, ask or instruct in your own words, check what will be sent, send.
 *
 * Owns: the card and its steps (mark -> review -> status), the box size, the words, the
 * instruction it builds (text + the whole picture + the marked part + measurements) and
 * what became of it. "Page colour" is the one quick action: it turns the measured colour
 * into the page-background sentence of the colour -> website loop.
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
import { Measurement, Region, RoomCapture } from "./ThinkingGlassesRoomCapture";
import { instructionFor } from "./ThinkingGlassesColorSampler";

const roomFixture = requireAsset("../Textures/RoomFixture.png") as Texture;

const CARD_W = 21;
const IMAGE_H = 12.9;
const SENT_HOLD_SEC = 2.6;
/** Box side as a fraction of the picture's shorter side. */
const BOX_SIZES: { id: BoxSize; label: string; side: number }[] = [
  { id: "S", label: "Box: S", side: 0.05 },
  { id: "M", label: "Box: M", side: 0.14 },
  { id: "L", label: "Box: L", side: 0.3 },
];
export type BoxSize = "S" | "M" | "L";

type Step = "mark" | "review" | "status";

interface Draft {
  kind: "ask" | "color";
  text: string;
  /** Measured colour when the draft was made (the board compares the page with it). */
  hex: string;
  attachments: InstructionAttachment[] | null;
  cropTexture: Texture | null;
  error: string;
}

interface PendingInstruction {
  id: string;
  kind: "ask" | "color";
  text: string;
  hex: string;
  state: string; // sending | sent | queued | waiting | handoff | failed, or a newer bridge's own state
  detail: string;
}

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
  /** A page-colour instruction was sent and the card stepped aside: show the page. */
  onSteppedAside: (() => void) | null = null;
  /** A line for the web board about the last instruction. */
  onBoardNote: ((note: string) => void) | null = null;

  private deps: ShowAgentDeps;
  private card: ThinkingGlassesInfoCard;
  private capture: RoomCapture = new RoomCapture();
  private opened: boolean = false;
  private step: Step = "mark";
  private boxSize: BoxSize = "M";
  private region: Region | null = null;
  private measurement: Measurement | null = null;
  private words: string = "";
  private draft: Draft | null = null;
  private draftSeq: number = 0;
  private pending: PendingInstruction | null = null;
  private lastInstruction: PendingInstruction | null = null;
  private lastMessage: InstructionMessage | null = null;
  private sentTimer: number = 0;
  private seq: number = 0;
  private poseLookAt: vec3 = vec3.zero();

  constructor(deps: ShowAgentDeps) {
    this.deps = deps;
    this.card = new ThinkingGlassesInfoCard(deps.uiRoot, "ShowAgentCard", {
      width: CARD_W, rows: 4, buttons: 4, viewDistanceCm: 85,
      image: { height: IMAGE_H, pinchable: true }, field: { placeholder: "Ask or instruct: is this the page's colour?" },
    });
    this.card.onClose = () => this.close();
    this.card.onImagePinched = (u, v) => this.markAt(u, v);
    this.card.onFieldChanged = (text) => {
      this.words = text;
      if (this.step === "mark") this.render();
    };
    this.card.onButton = (id) => this.onButton(id);
    this.capture.onChange = () => {
      if (this.region) this.measurement = this.capture.measure(this.region);
      this.render();
    };
  }

  // ---- Open / close -----------------------------------------------------------

  isOpen(): boolean {
    return this.opened;
  }

  open(): void {
    if (this.opened) return;
    this.opened = true;
    this.sentTimer = 0;
    this.pending = null;
    // Posed toward where the wearer is now, then it stays put; render() keeps its bottom on the stand as it grows.
    this.poseLookAt = this.deps.camera.getTransform().getWorldPosition();
    this.retake();
    if (this.onOpenChanged) this.onOpenChanged();
  }

  close(): void {
    if (!this.opened) return;
    this.opened = false;
    this.sentTimer = 0;
    this.capture.release();
    this.render();
    if (this.onOpenChanged) this.onOpenChanged();
  }

  /** A new session: forget what belonged to the old one. */
  reset(): void {
    this.pending = null;
    this.lastInstruction = null;
    this.sentTimer = 0;
    this.render();
  }

  update(dt: number): void {
    if (this.opened) this.capture.update(dt);
    if (this.sentTimer > 0) {
      this.sentTimer -= dt;
      if (this.sentTimer <= 0) {
        this.close();
        if (this.onSteppedAside) this.onSteppedAside();
      }
    }
  }

  // ---- Steps ------------------------------------------------------------------

  private onButton(id: string): void {
    if (id === "retake" || id === "new") this.retake();
    else if (id === "box") this.cycleBox();
    else if (id === "review") this.toReview("ask");
    else if (id === "color") this.toReview("color");
    else if (id === "back") this.toMark();
    else if (id === "send") this.send();
  }

  /** Freeze a new picture: the camera (the simulated room in the Preview), else a labelled sample. */
  retake(): void {
    this.capture.freeze(roomFixture);
    this.toMarkFresh();
  }

  /** Test hook: show this picture instead of the camera's (only its colour is measured). */
  useTestPicture(texture: Texture, note: string): void {
    this.capture.useSample(texture, note);
    this.toMarkFresh();
  }

  private toMarkFresh(): void {
    this.step = "mark";
    this.region = null;
    this.measurement = null;
    this.draft = null;
    this.pending = null;
    this.sentTimer = 0;
    this.render();
  }

  private toMark(): void {
    this.step = "mark";
    this.draft = null;
    this.render();
  }

  /** Mark a box centred on (u, v) of the picture (0..1, v up). */
  markAt(u: number, v: number): void {
    if (!this.opened || this.step !== "mark" || !this.capture.getTexture()) return;
    const size = this.capture.getPixelSize();
    const spec = BOX_SIZES.filter((b) => b.id === this.boxSize)[0];
    const side = spec.side * Math.min(size.x, size.y);
    const w = Math.min(1, side / size.x);
    const h = Math.min(1, side / size.y);
    this.region = {
      u: Math.max(w / 2, Math.min(1 - w / 2, u)),
      v: Math.max(h / 2, Math.min(1 - h / 2, v)),
      w: w,
      h: h,
    };
    this.measurement = this.capture.measure(this.region);
    this.render();
  }

  setBoxSize(size: BoxSize): void {
    this.boxSize = size;
    if (this.region) this.markAt(this.region.u, this.region.v);
    else this.render();
  }

  private cycleBox(): void {
    const i = BOX_SIZES.map((b) => b.id).indexOf(this.boxSize);
    this.setBoxSize(BOX_SIZES[(i + 1) % BOX_SIZES.length].id);
  }

  private toReview(kind: "ask" | "color"): void {
    const m = this.measurement;
    const region = this.region;
    if (!m || !region) return;
    const words = this.card.getFieldText() || this.words;
    if (kind === "ask" && !words) return;
    const draft: Draft = {
      kind: kind,
      text: kind === "color" ? instructionFor(m.hex, words) : words,
      hex: m.hex,
      attachments: null,
      cropTexture: null,
      error: "",
    };
    this.draft = draft;
    this.step = "review";
    const seq = ++this.draftSeq;
    this.render();
    this.capture
      .encode(region)
      .then((encoded) => {
        if (seq !== this.draftSeq) return;
        draft.attachments = [encoded.frame, encoded.crop];
        draft.cropTexture = encoded.cropTexture;
        this.render();
      })
      .catch((err) => {
        if (seq !== this.draftSeq) return;
        draft.error = "" + err;
        print("[ThinkingGlasses] picture could not be encoded: " + err);
        this.render();
      });
  }

  /** What the agent receives about the marked part: only what was measured. */
  private buildContext(): InstructionContext {
    const r = this.region as Region;
    const m = this.measurement as Measurement;
    const context: InstructionContext = {
      source: this.capture.source,
      region: { x: round4(r.u - r.w / 2), y: round4(1 - r.v - r.h / 2), w: round4(r.w), h: round4(r.h) },
      color: m.hex,
    };
    if (m.distanceCm !== undefined) context.distanceCm = m.distanceCm;
    if (m.widthCm !== undefined) context.widthCm = m.widthCm;
    if (m.heightCm !== undefined) context.heightCm = m.heightCm;
    if (m.surface !== undefined) context.surface = m.surface;
    const notes = m.notes.slice();
    if (m.surfacePending) notes.push("Surface not measured: the world query had not answered yet");
    if (notes.length > 0) context.notes = notes;
    return context;
  }

  private send(): void {
    const d = this.draft;
    if (this.step !== "review" || !d || !d.attachments) return;
    const id = "lens-" + Date.now() + "-" + ++this.seq;
    const message: InstructionMessage = {
      type: "instruction", id: id, agentId: "parent", text: d.text,
      attachments: d.attachments, context: this.buildContext(),
    };
    this.lastMessage = message;
    const pending: PendingInstruction = { id: id, kind: d.kind, text: d.text, hex: d.hex, state: "sending", detail: "" };
    this.pending = pending;
    this.lastInstruction = pending;
    this.step = "status";
    const feed = this.deps.getFeed();
    const sent = !!feed && feed.send(message);
    const kb = Math.round(d.attachments.reduce((n, a) => n + (a.data.length * 3) / 4, 0) / 1024);
    print("[ThinkingGlasses] instruction " + id + (sent ? " handed to the bridge" : " not sent (no feed)") + ": \"" + d.text + "\" + " +
      d.attachments.map((a) => a.kind + " " + a.width + "x" + a.height).join(" + ") + " (" + kb + " KB) " + JSON.stringify(message.context));
    if (!sent) {
      pending.state = "handoff";
      pending.detail = this.deps.isLive() ? "The companion is not connected. Type it in the agent's terminal (the picture cannot go that way)." : "Replay sends nothing. In Live this goes to the parent agent with the picture.";
    }
    if (this.onBoardNote) this.onBoardNote("");
    this.render();
  }

  handleStatus(e: InstructionStatusEvent): void {
    const p = this.pending && this.pending.id === e.id ? this.pending : this.lastInstruction && this.lastInstruction.id === e.id ? this.lastInstruction : null;
    if (!p) return;
    p.state = e.state;
    p.detail = e.detail || "";
    if (e.text) p.text = e.text;
    if (e.state === "sent" || e.state === "queued" || e.state === "waiting") {
      const what = p.kind === "color" ? p.hex + " as page background" : "your picture and question";
      const how = e.state === "sent" ? "Sent to the agent: " : e.state === "queued" ? "Queued for the agent: " : "Saved for the agent: ";
      if (this.onBoardNote) this.onBoardNote(how + what);
      // A page-colour change steps aside for the page; a question keeps its card so the answer's detail stays readable.
      if (e.state === "sent" && p.kind === "color" && this.opened && this.pending === p) this.sentTimer = SENT_HOLD_SEC;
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
    const m = this.measurement;
    const r = this.region;
    const rows: InfoRow[] = [];
    let buttons: { id: string; label: string; disabled?: boolean }[] = [];
    let fieldHidden = false;
    let image: Texture | null = picture;

    if (this.step === "mark") {
      const box = BOX_SIZES.filter((b) => b.id === this.boxSize)[0];
      if (!picture) {
        rows.push({ text: "Taking a picture…", accent: true });
        buttons = [{ id: "retake", label: "Retake", disabled: true }];
      } else if (!m) {
        rows.push({ text: "Pinch the thing you want to show the agent", accent: true });
        rows.push({ text: this.capture.getPictureNote(), dim: true });
        buttons = [{ id: "box", label: box.label }, { id: "retake", label: "Retake" }];
      } else {
        const words = this.card.getFieldText() || this.words;
        rows.push({ text: words ? "Review shows exactly what will be sent" : "Now say or type what to ask, then Review", accent: true });
        rows.push({ text: measurementLine(m) });
        rows.push({ text: notesLine(m, this.capture), dim: true });
        buttons = [
          { id: "review", label: "Review", disabled: !words },
          { id: "box", label: box.label },
          { id: "color", label: "Page colour" },
          { id: "retake", label: "Retake" },
        ];
      }
    } else if (this.step === "review") {
      const d = this.draft as Draft;
      fieldHidden = true;
      rows.push({ text: "Send this to the parent agent?", accent: true });
      rows.push({ text: "“" + d.text + "”" });
      if (m) rows.push({ text: measurementLine(m) });
      rows.push({ text: d.error ? "The picture could not be prepared: " + d.error : d.attachments ? attachmentLine(d.attachments, this.capture) : "Preparing the picture…", dim: true, accent: !!d.error });
      buttons = [{ id: "send", label: "Send", disabled: !d.attachments }, { id: "back", label: "Back" }];
    } else {
      const p = this.pending;
      fieldHidden = true;
      if (p) {
        const headline = statusLine(p.state);
        // A state this Lens does not know is not a failure: say what the bridge said, plainly.
        if (headline) rows.push({ text: headline, accent: true });
        rows.push({ text: "“" + p.text + "”" });
        if (p.detail) rows.push({ text: p.detail, dim: !!headline });
        else if (!headline) rows.push({ text: "Bridge status: " + p.state });
        if (p.state === "handoff") rows.push({ text: "Nothing left the glasses", dim: true });
      }
      buttons = [{ id: "new", label: "Retake", disabled: !!p && p.state === "sending" }];
    }

    this.card.show({
      title: "Show the agent",
      rows: rows,
      image: image,
      imageAspect: this.capture.getAspect(),
      marker: r ? { u: r.u, v: r.v, w: r.w, h: r.h } : null,
      swatch: m && this.step !== "status" ? m.rgb : null,
      fieldHidden: fieldHidden,
      buttons: buttons,
    });
    // The card's height follows its step: keep its bottom edge on the stand, facing the same way.
    this.card.setPose(this.deps.standWorld(), this.poseLookAt);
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
  getMarkedHex(): string {
    return this.opened && this.measurement ? this.measurement.hex : "";
  }
  getMeasurement(): Measurement | null {
    return this.measurement;
  }
  isDraftReady(): boolean {
    return !!this.draft && !!this.draft.attachments;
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
  /** Colour of the last page-colour instruction ("" when the last one was a question). */
  getLastPageColor(): string {
    return this.lastInstruction && this.lastInstruction.kind === "color" ? this.lastInstruction.hex : "";
  }
}

function round4(x: number): number {
  return Math.round(x * 10000) / 10000;
}

function distanceText(cm: number): string {
  return cm < 100 ? cm + " cm away" : (cm / 100).toFixed(1) + " m away";
}

/** "45.5 × 30 cm", or "0.46 × 1.31 m" when either side is a metre or more. */
function sizeText(w: number, h: number): string {
  if (w >= 100 || h >= 100) return (w / 100).toFixed(2) + " × " + (h / 100).toFixed(2) + " m";
  const cm = (x: number) => (x % 1 === 0 ? x + "" : x.toFixed(1));
  return cm(w) + " × " + cm(h) + " cm";
}

/** "#8C6851 · 3.3 m away · 42 × 30 cm · horizontal": only what was measured. */
export function measurementLine(m: Measurement): string {
  const parts = [m.hex];
  if (m.distanceCm !== undefined) parts.push(distanceText(m.distanceCm));
  if (m.widthCm !== undefined && m.heightCm !== undefined) parts.push(sizeText(m.widthCm, m.heightCm));
  if (m.surface) parts.push(m.surface + " surface");
  else if (m.surfacePending) parts.push("surface…");
  return parts.join("  ·  ");
}

function notesLine(m: Measurement, capture: RoomCapture): string {
  return m.notes.length > 0 ? m.notes.join(". ") : capture.getPictureNote();
}

function attachmentLine(attachments: InstructionAttachment[], capture: RoomCapture): string {
  const frame = attachments.filter((a) => a.kind === "frame")[0];
  const crop = attachments.filter((a) => a.kind === "crop")[0];
  const kb = Math.round(attachments.reduce((n, a) => n + (a.data.length * 3) / 4, 0) / 1024);
  const from = !capture.isFromCamera() ? "sample picture" : capture.source === "preview" ? "Preview's simulated room" : "glasses camera";
  return "With: picture " + frame.width + "×" + frame.height + " + marked part " + crop.width + "×" + crop.height + " (" + kb + " KB) · " + from;
}

function statusLine(state: string): string {
  if (state === "sending") return "Sending…";
  if (state === "sent") return "Sent to the parent agent";
  if (state === "queued") return "Queued: the agent gets it after its current turn";
  if (state === "waiting") return "Saved: the agent gets it at the next opportunity";
  if (state === "handoff") return "Not sent. Type this in the agent's terminal:";
  if (state === "failed") return "The agent did not take it";
  return "";
}
