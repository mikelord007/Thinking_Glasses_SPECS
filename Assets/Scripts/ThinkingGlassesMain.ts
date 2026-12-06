/**
 * ThinkingGlassesMain - entry point of the Thinking Glasses Lens (on ThinkingGlassesRoot).
 *
 * Owns: lifecycle, @input validation, the mode (replay | live) and the single
 * active SessionFeed. Every feed event goes through ONE handleEvent() into
 * CityState; the effects are then pushed to the city view, the bubbles, the
 * attention cues and the UI modules. Also exposes the LEAF test getters.
 *
 * Expects: the four UI modules, the authored city objects, the camera, the
 * city's AudioComponent and the vertex-colour material, all wired by bootstrap.
 *
 * Must not: build geometry, open sockets, or hold domain state of its own.
 * Replay and Live differ ONLY in which SessionFeed is held here.
 *
 * Size reason: the only @component of the experience - 22 @inputs, the event
 * path and the 16 LEAF getters live together so the test surface is one class.
 */

import { ThinkingGlassesModeBarUI } from "./ThinkingGlassesModeBarUI";
import { ThinkingGlassesQuestionCardUI } from "./ThinkingGlassesQuestionCardUI";
import { ThinkingGlassesLabelsUI } from "./ThinkingGlassesLabelsUI";
import { ThinkingGlassesOffscreenArrowUI } from "./ThinkingGlassesOffscreenArrowUI";
import { FeedEvent, FeedStatus, SessionFeed, parseEvent } from "./ThinkingGlassesProtocol";
import { CityEffect, RequestState, ThinkingGlassesCityState } from "./ThinkingGlassesCityState";
import { ThinkingGlassesCityController } from "./ThinkingGlassesCityController";
import { ThinkingGlassesBubbleController } from "./ThinkingGlassesBubbleController";
import { ThinkingGlassesAttentionController } from "./ThinkingGlassesAttentionController";
import { ThinkingGlassesReplayFeed } from "./ThinkingGlassesReplayFeed";
import { ThinkingGlassesLiveFeed } from "./ThinkingGlassesLiveFeed";
import { CARD_BOTTOM_Y_CM, SQUARE_SLOT, cardBottomLocal, tagCenterLocal } from "./ThinkingGlassesCityLayout";
import { DEFAULT_BUILDING_NAMES, ModeLabels } from "./ThinkingGlassesSceneContracts";

const requestChime = requireAsset("../GeneratedSFX/RequestChime.wav") as AudioTrackAsset;

/** Bubble key for a request nobody on the city owns (shown at the parent spot). */
const NO_OWNER_KEY = "square";

@component
export class ThinkingGlassesMain extends BaseScriptComponent {
  @input
  @hint("Wireframe every collider under CityRoot (takes effect on preview restart)")
  debugColliders: boolean = false;

  // ---- UI modules (ui step) ----
  @input
  modeBar!: ThinkingGlassesModeBarUI;
  @input
  questionCard!: ThinkingGlassesQuestionCardUI;
  @input
  labels!: ThinkingGlassesLabelsUI;
  @input
  offscreenArrow!: ThinkingGlassesOffscreenArrowUI;

  // ---- Authored scene objects ----
  @input
  cityRoot!: SceneObject;
  @input
  buildingSlot0!: SceneObject;
  @input
  buildingSlot1!: SceneObject;
  @input
  buildingSlot2!: SceneObject;
  @input
  @hint("Anchor for the parent agent; cards for square/parent requests open above it")
  townSquare!: SceneObject;
  @input
  figuresRoot!: SceneObject;
  @input
  bubblesRoot!: SceneObject;
  @input
  @hint("Disabled object holding the QuestionBubble.glb instance; cloned per request")
  bubbleTemplate!: SceneObject;
  @input
  camera!: Camera;
  @input
  @hint("Spatial AudioComponent on CityRoot (RequestChime)")
  chimeAudio!: AudioComponent;
  @input
  @hint("Unlit vertex-colour material used by the code-authored buildings and figures")
  vertexColorMaterial!: Material;

  // ---- Tunables ----
  @input
  @hint("Bridge host:port for Live (ws://<address>/, HTTP polling fallback)")
  bridgeAddress: string = "127.0.0.1:8787";
  @input
  @widget(new SliderWidget(3, 30, 0.5))
  @hint("Replay: seconds until the API worker asks its question")
  replayRequestDelaySec: number = 8;
  @input
  @widget(new SliderWidget(0.2, 3, 0.1))
  @hint("Replay: seconds from the answer to the acknowledgement ('Sent')")
  replayAckDelaySec: number = 0.8;
  @input
  @widget(new SliderWidget(1, 8, 0.1))
  @hint("Replay: seconds from the acknowledgement to the resume event (hand lowers)")
  replayResumeDelaySec: number = 2.5;
  @input
  @widget(new SliderWidget(1, 10, 0.5))
  @hint("Seconds before the out-of-view arrow fades")
  arrowFadeSec: number = 3;
  @input
  @widget(new SliderWidget(0, 1, 0.05))
  chimeVolume: number = 0.6;

  private state!: ThinkingGlassesCityState;
  private city!: ThinkingGlassesCityController;
  private bubbles!: ThinkingGlassesBubbleController;
  private attention!: ThinkingGlassesAttentionController;

  private started: boolean = false;
  private startPending: boolean = false;
  private mode: string = "replay";
  private feed: SessionFeed | null = null;
  private sentTimer: number = 0;
  private lastCardStatusKey: string = "";
  private lastTagKey: string = "";

  onAwake(): void {
    const missing = this.findMissingInputs();
    if (missing.length > 0) {
      print("[ThinkingGlassesMain] required @input not wired: " + missing.join(", ") + ". Check the bootstrap wiring.");
      return;
    }
    // Everything that touches another component waits for OnStartEvent.
    // The UI modules build themselves in their own OnStartEvent, in hierarchy
    // order; initialising on the first frame after it works for any order.
    this.createEvent("OnStartEvent").bind(() => {
      this.startPending = true;
    });
    this.createEvent("UpdateEvent").bind(() => this.onUpdate());
  }

  private findMissingInputs(): string[] {
    const refs: { [name: string]: any } = {
      modeBar: this.modeBar, questionCard: this.questionCard, labels: this.labels,
      offscreenArrow: this.offscreenArrow, cityRoot: this.cityRoot,
      buildingSlot0: this.buildingSlot0, buildingSlot1: this.buildingSlot1, buildingSlot2: this.buildingSlot2,
      townSquare: this.townSquare, figuresRoot: this.figuresRoot, bubblesRoot: this.bubblesRoot,
      bubbleTemplate: this.bubbleTemplate, camera: this.camera, chimeAudio: this.chimeAudio,
      vertexColorMaterial: this.vertexColorMaterial,
    };
    const missing: string[] = [];
    for (const name in refs) {
      if (!refs[name]) missing.push(name);
    }
    return missing;
  }

  private initialize(): void {
    this.state = new ThinkingGlassesCityState();
    this.city = new ThinkingGlassesCityController(
      {
        cityRoot: this.cityRoot,
        buildingSlots: [this.buildingSlot0, this.buildingSlot1, this.buildingSlot2],
        figuresRoot: this.figuresRoot,
        material: this.vertexColorMaterial,
      },
      this.state
    );
    this.bubbles = new ThinkingGlassesBubbleController(
      this.bubblesRoot, this.bubbleTemplate, this.camera.getSceneObject(), this.vertexColorMaterial
    );
    if (!this.chimeAudio.audioTrack) this.chimeAudio.audioTrack = requestChime;
    this.attention = new ThinkingGlassesAttentionController(this.chimeAudio, this.offscreenArrow, this.camera, this.cityRoot);
    this.attention.arrowFadeSec = this.arrowFadeSec;
    this.attention.chimeVolume = this.chimeVolume;

    // Pinches and hovers on the city.
    this.city.onRoofPinched = (buildingId) => this.applyEffects(this.state.toggleRoof(buildingId));
    this.bubbles.onBubblePinched = (_agentId, requestId) => this.applyEffects(this.state.openCard(requestId));
    this.bubbles.onBubbleHover = (agentId, hovered) => {
      const figure = this.city.getFigure(agentId);
      if (figure) figure.setOutline(hovered);
    };

    // UI events.
    this.modeBar.onStartReplay.add(() => this.startReplay());
    this.modeBar.onGoLive.add(() => this.goLive());
    this.questionCard.onAnswer.add((e) => this.onAnswerChosen(e.requestId, e.answer));
    this.questionCard.onClose.add(() => this.applyEffects(this.state.closeCard()));

    // Opening presentation: idle in Replay, three empty buildings, no figures.
    this.mode = "replay";
    this.questionCard.hide();
    this.labels.hideInteriorTag();
    this.offscreenArrow.hide();
    this.modeBar.setActiveMode("replay");
    this.modeBar.setModeLabel(ModeLabels.replay);
    this.refreshLabels();

    if (this.debugColliders) this.setColliderDebugAll(this.cityRoot, true);
    this.started = true;
  }

  private onUpdate(): void {
    if (!this.started) {
      if (!this.startPending) return;
      this.startPending = false;
      this.initialize();
      return;
    }
    const dt = getDeltaTime();
    if (this.feed) this.feed.update(dt);
    this.city.update(dt);
    this.syncBubbleAnchors();
    this.bubbles.update(dt);
    this.attention.update(dt);

    if (this.sentTimer > 0) {
      this.sentTimer -= dt;
      if (this.sentTimer <= 0) {
        this.sentTimer = 0;
        this.applyEffects(this.state.closeCard());
      }
    }
  }

  // ------------------------------------------------------------------ modes

  /** Full reset shared by "Start Replay" and "Go Live". */
  private resetCity(): void {
    if (this.feed) {
      this.feed.onEvent = null;
      this.feed.onStatus = null;
      this.feed.onAnswerFailed = null;
      this.feed.stop();
      this.feed = null;
    }
    this.state.reset();
    this.city.syncAll();
    this.bubbles.removeAll();
    this.questionCard.hide();
    this.labels.hideInteriorTag();
    this.attention.reset();
    this.sentTimer = 0;
    this.lastCardStatusKey = "";
    this.lastTagKey = "";
  }

  private attachFeed(feed: SessionFeed): void {
    this.feed = feed;
    feed.onEvent = (e) => this.handleEvent(e);
    feed.onStatus = (s) => this.onFeedStatus(s);
    feed.onAnswerFailed = (requestId) => {
      this.state.revertAnswer(requestId);
      // Card already closed: put the request back to pending so its bubble returns.
      if (this.state.getOpenCardRequestId() !== requestId) {
        this.state.openCard(requestId);
        this.applyEffects(this.state.closeCard());
      }
      this.refreshBubbles();
      this.refreshDetail();
    };
    feed.start();
  }

  private startReplay(): void {
    if (!this.started) return;
    this.resetCity();
    this.mode = "replay";
    this.modeBar.setActiveMode("replay");
    this.modeBar.setModeLabel(ModeLabels.replay);
    this.refreshLabels();
    this.attachFeed(new ThinkingGlassesReplayFeed({
      requestDelaySec: this.replayRequestDelaySec,
      ackDelaySec: this.replayAckDelaySec,
      resumeDelaySec: this.replayResumeDelaySec,
    }));
  }

  private goLive(): void {
    if (!this.started) return;
    this.resetCity();
    this.mode = "live";
    this.modeBar.setActiveMode("live");
    this.modeBar.setModeLabel(ModeLabels.liveConnecting);
    this.refreshLabels();
    this.attachFeed(new ThinkingGlassesLiveFeed(this, this.bridgeAddress));
  }

  private onFeedStatus(status: FeedStatus): void {
    if (this.mode !== "live") return;
    // A lost connection is shown as such; the city keeps its last known state.
    if (status === "connected") this.modeBar.setModeLabel(ModeLabels.live);
    else if (status === "connecting") this.modeBar.setModeLabel(ModeLabels.liveConnecting);
    else if (status === "disconnected") this.modeBar.setModeLabel(ModeLabels.liveDisconnected);
    this.refreshDetail();
  }

  // ------------------------------------------------------------- event path

  /** The one entry for every session event, whichever feed produced it. */
  private handleEvent(e: FeedEvent): void {
    this.applyEffects(this.state.apply(e));
  }

  private applyEffects(effects: CityEffect[]): void {
    if (!effects || effects.length === 0) return;
    this.city.sync(effects);

    const newRequests: string[] = [];
    let labelsDirty = false;
    for (let i = 0; i < effects.length; i++) {
      const fx = effects[i];
      if (fx.kind === "reset") {
        this.bubbles.removeAll();
        this.sentTimer = 0;
        labelsDirty = true;
      } else if (fx.kind === "buildingsChanged" || fx.kind === "sessionRefreshed") {
        labelsDirty = true;
      } else if (fx.kind === "buildingFiles") {
        this.lastTagKey = "";
      } else if (fx.kind === "requestNew") {
        newRequests.push(fx.requestId);
      } else if (fx.kind === "requestAcked") {
        // "Sent" is shown only now, then the card closes after the hold.
        if (this.state.getOpenCardRequestId() === fx.requestId) this.sentTimer = Math.max(0.1, this.questionCard.getSentHoldSec());
      }
    }

    if (labelsDirty) this.refreshLabels();
    this.refreshBubbles();
    this.syncBubbleAnchors();
    this.refreshDetail();

    for (let i = 0; i < newRequests.length; i++) {
      const req = this.state.getRequest(newRequests[i]);
      if (!req || !this.state.markNotified(req.requestId)) continue;
      const key = req.ownerAgentId || NO_OWNER_KEY;
      this.attention.notify(req.requestId, () => this.bubbles.getCenterWorld(key));
    }
  }

  private onAnswerChosen(requestId: string, answer: string): void {
    if (!this.state.markAnswerSending(requestId, answer)) return;
    const sent = this.feed ? this.feed.sendAnswer(requestId, answer) : false;
    if (!sent) this.state.revertAnswer(requestId);
    this.refreshDetail();
  }

  // ------------------------------------------------------------ view pushes

  private refreshLabels(): void {
    const buildings = this.state.getBuildings();
    const idleReplay = this.mode === "replay" && this.state.getSession() === null;
    for (let slot = 0; slot < 3; slot++) {
      let name: string | null = null;
      if (slot < buildings.length) name = buildings[slot].name;
      else if (idleReplay) name = DEFAULT_BUILDING_NAMES[slot];
      this.labels.setBuildingLabel(slot, name);
    }
  }

  /** One bubble per owner: visible while its request is pending, hidden while the card is open or after an answer. */
  private refreshBubbles(): void {
    const wanted: { [key: string]: RequestState } = {};
    const requests = this.state.getRequests();
    for (let i = 0; i < requests.length; i++) {
      const r = requests[i];
      if (r.status === "cleared") continue;
      const key = r.ownerAgentId || NO_OWNER_KEY;
      if (!wanted[key]) wanted[key] = r;
    }
    const existing = this.bubbles.getAgentIds();
    for (let i = 0; i < existing.length; i++) {
      if (!wanted[existing[i]]) this.bubbles.remove(existing[i]);
    }
    for (const key in wanted) {
      const r = wanted[key];
      if (r.status === "pending") this.bubbles.show(key, r.requestId);
      else if (this.bubbles.has(key)) this.bubbles.hide(key);
    }
  }

  private syncBubbleAnchors(): void {
    const ids = this.bubbles.getAgentIds();
    for (let i = 0; i < ids.length; i++) {
      this.bubbles.setAnchorWorld(ids[i], this.city.getBubbleAnchorWorld(ids[i]));
    }
  }

  /** One detail at a time: the question card or one building's interior tag. */
  private refreshDetail(): void {
    const cardId = this.state.getOpenCardRequestId();
    const req = cardId ? this.state.getRequest(cardId) : null;
    if (req) {
      if (!this.questionCard.isOpen() || this.questionCard.getRequestId() !== req.requestId) {
        this.openCardFor(req);
      }
      this.pushCardStatus(req);
    } else if (this.questionCard.isOpen()) {
      // A fast session can resume before "Sent" has been readable: let the hold
      // finish (the timer closes the card) unless another detail wants the space.
      if (this.sentTimer > 0 && !this.state.getOpenRoofBuildingId()) return;
      this.questionCard.hide();
      this.lastCardStatusKey = "";
      this.sentTimer = 0;
    }

    const roofId = this.state.getOpenRoofBuildingId();
    const building = roofId ? this.state.getBuilding(roofId) : null;
    if (building && !req) {
      const key = building.id + "|" + building.module + "|" + building.activeFile + "|" + building.files.join(",");
      if (key !== this.lastTagKey || !this.labels.isInteriorTagVisible()) {
        this.lastTagKey = key;
        this.labels.showInteriorTag({
          slot: building.slot,
          module: building.module || building.name + " module",
          files: building.files,
          activeFile: building.activeFile || null,
        });
        this.labels.setInteriorTagPose(this.city.localToWorld(tagCenterLocal(building.slot)), this.cameraPosition());
      }
    } else if (this.labels.isInteriorTagVisible()) {
      this.labels.hideInteriorTag();
      this.lastTagKey = "";
    }
  }

  private openCardFor(req: RequestState): void {
    const owner = req.ownerAgentId ? this.state.getAgent(req.ownerAgentId) : null;
    const slot = owner ? this.state.getBuildingSlot(owner.building) : SQUARE_SLOT;
    this.questionCard.showQuestion({
      requestId: req.requestId,
      title: (owner ? owner.label : "Agent") + " asks",
      question: req.question,
      options: req.options,
      replyChannel: req.replyChannel,
    });
    // Posed once on open, then it stays put: looking away never moves or closes it.
    let bottom: vec3;
    if (slot === SQUARE_SLOT) {
      const up = this.cityRoot.getTransform().up;
      bottom = this.townSquare.getTransform().getWorldPosition().add(up.uniformScale(CARD_BOTTOM_Y_CM));
    } else {
      bottom = this.city.localToWorld(cardBottomLocal(slot));
    }
    this.questionCard.setPose(bottom, this.cameraPosition());
    this.lastCardStatusKey = "";
  }

  private pushCardStatus(req: RequestState): void {
    let status: "none" | "sending" | "sent" | "terminal" | "offline" = "none";
    if (req.replyChannel === "terminal") status = "terminal";
    else if (req.status === "acked") status = "sent";
    else if (req.status === "sending") status = "sending";
    else if (this.mode === "live" && !(this.feed && this.feed.isReady())) status = "offline";

    const key = req.requestId + "|" + status + "|" + req.answer;
    if (key === this.lastCardStatusKey) return;
    this.lastCardStatusKey = key;
    if (status === "sending" || status === "sent") this.questionCard.setStatus(status, req.answer);
    else this.questionCard.setStatus(status);
  }

  private cameraPosition(): vec3 {
    return this.camera.getSceneObject().getTransform().getWorldPosition();
  }

  private setColliderDebugAll(obj: SceneObject, enable: boolean): void {
    const c = obj.getComponent("Physics.ColliderComponent") as ColliderComponent | null;
    if (c) c.debugDrawEnabled = enable;
    const b = obj.getComponent("Physics.BodyComponent") as ColliderComponent | null;
    if (b) b.debugDrawEnabled = enable;
    for (let i = 0; i < obj.getChildrenCount(); i++) {
      this.setColliderDebugAll(obj.getChild(i), enable);
    }
  }

  // ------------------------------------------------------- LEAF test surface

  getModeLabelText(): string {
    return this.started ? this.modeBar.getModeLabelText() : "";
  }
  getWorkerCount(): number {
    return this.started ? this.state.getWorkerCount() : 0;
  }
  hasParent(): boolean {
    return this.started && this.state.getParent() !== null;
  }
  getAgentBuilding(agentId: string): string {
    const agent = this.started ? this.state.getAgent(agentId) : null;
    return agent ? agent.building : "";
  }
  getAgentWorldPosition(agentId: string): vec3 {
    return this.started ? this.city.getFigureWorldPosition(agentId) : vec3.zero();
  }
  isHandRaised(agentId: string): boolean {
    const agent = this.started ? this.state.getAgent(agentId) : null;
    return agent ? agent.handRaised : false;
  }
  isBubbleVisible(agentId: string): boolean {
    return this.started && this.bubbles.isVisible(agentId);
  }
  isCardOpen(): boolean {
    return this.started && this.questionCard.isOpen();
  }
  getCardQuestionText(): string {
    return this.started ? this.questionCard.getQuestionText() : "";
  }
  getCardStatusText(): string {
    return this.started ? this.questionCard.getStatusText() : "";
  }
  isRoofOpen(buildingId: string): boolean {
    return this.started && this.city.isRoofOpen(buildingId);
  }
  getHighlightedFile(buildingId: string): string {
    return this.started ? this.state.getHighlightedFile(buildingId) : "";
  }
  getOpenDetail(): string {
    return this.started ? this.state.getOpenDetail() : "none";
  }
  isArrowVisible(): boolean {
    return this.started && this.attention.isArrowVisible();
  }
  getChimePlayCount(): number {
    return this.started ? this.attention.getChimePlayCount() : 0;
  }
  /** Feed one protocol event (JSON text) through the same path as Replay and Live. */
  injectEvent(json: string): void {
    if (!this.started) return;
    const e = parseEvent(json);
    if (!e) {
      print("[ThinkingGlassesMain] injectEvent: not a protocol event: " + json);
      return;
    }
    this.handleEvent(e);
  }
}
