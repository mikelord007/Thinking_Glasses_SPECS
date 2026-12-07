/**
 * ThinkingGlassesMain - entry point of the Thinking Glasses Lens (on ThinkingGlassesRoot).
 *
 * Owns: lifecycle, @input validation, the mode (replay | live) and the single
 * active SessionFeed. Every feed event goes through ONE handleEvent() into
 * CityState; the effects are then pushed to the city view, the bubbles, the
 * attention cues and the UI modules. Also exposes the LEAF test getters.
 *
 * Expects: the three UI modules, the authored city objects, the camera, the
 * city's AudioComponent and the vertex-colour material, all wired by bootstrap.
 *
 * Must not: build geometry, open sockets, or hold domain state of its own.
 * Replay and Live differ ONLY in which SessionFeed is held here.
 *
 * Size reason: the only @component of the experience - its @inputs, the event
 * path and the LEAF getters live together so the test surface is one class.
 */

import { ThinkingGlassesQuestionCardUI } from "./ThinkingGlassesQuestionCardUI";
import { ThinkingGlassesLabelsUI } from "./ThinkingGlassesLabelsUI";
import { ThinkingGlassesOffscreenArrowUI } from "./ThinkingGlassesOffscreenArrowUI";
import { FeedEvent, FeedStatus, SessionFeed, SideEvent, isSideEvent, parseEvent } from "./ThinkingGlassesProtocol";
import { ThinkingGlassesActivityChips } from "./ThinkingGlassesActivityChips";
import { ThinkingGlassesInfoCard } from "./ThinkingGlassesInfoCard";
import { activityPhrase, agentCardContent } from "./ThinkingGlassesAgentText";
import { Settings, SideViewId, ThinkingGlassesSideViews } from "./ThinkingGlassesSideViews";
import { ThinkingGlassesRadialMenu } from "./ThinkingGlassesRadialMenu";
import { themeDef } from "./ThinkingGlassesTheme";
import { CityEffect, DistrictState, FileState, RequestState, ThinkingGlassesCityState } from "./ThinkingGlassesCityState";
import { ThinkingGlassesCityController } from "./ThinkingGlassesCityController";
import { ThinkingGlassesBubbleController } from "./ThinkingGlassesBubbleController";
import { ThinkingGlassesAttentionController } from "./ThinkingGlassesAttentionController";
import { ThinkingGlassesReplayFeed } from "./ThinkingGlassesReplayFeed";
import { ThinkingGlassesLiveFeed } from "./ThinkingGlassesLiveFeed";
import { FOCUS_TAG_LOCAL } from "./ThinkingGlassesCityLayout";
import { ModeLabels } from "./ThinkingGlassesSceneContracts";
import { ThinkingGlassesTalkToAgent } from "./ThinkingGlassesTalkToAgent"; // [talk]
// [CitySize] Compact / Enlarged and moving the city.
import { SceneNames } from "./ThinkingGlassesSceneContracts";
import { ThinkingGlassesCityPlacement, findRootObject } from "./ThinkingGlassesCityPlacement";
import { cityFootprint } from "./ThinkingGlassesCityLayout";
import { CitySize } from "./ThinkingGlassesStreetsLayout";
import { sizeProfile } from "./ThinkingGlassesCitySize";
import { FrontCardOwner, frontBottom, frontLookAt, frontPose } from "./ThinkingGlassesFrontPlacement"; // [front-cards]

/** [front-cards] The Talk card in front of the wearer: its width and a typical height (it grows upward). */
const TALK_W = 21;
const TALK_H = 20;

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
  questionCard!: ThinkingGlassesQuestionCardUI;
  @input
  labels!: ThinkingGlassesLabelsUI;
  @input
  offscreenArrow!: ThinkingGlassesOffscreenArrowUI;

  // ---- Authored scene objects ----
  @input
  cityRoot!: SceneObject;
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
  @input
  @hint("Print frame time and city size to the log every few seconds")
  logFrameStats: boolean = false;

  private state!: ThinkingGlassesCityState;
  private city!: ThinkingGlassesCityController;
  private bubbles!: ThinkingGlassesBubbleController;
  private attention!: ThinkingGlassesAttentionController;
  private chips!: ThinkingGlassesActivityChips;
  private agentCard!: ThinkingGlassesInfoCard;
  private lastAgentCardKey: string = "";
  private talk!: ThinkingGlassesTalkToAgent; // [talk]
  private views!: ThinkingGlassesSideViews;
  private menu!: ThinkingGlassesRadialMenu;
  private appliedThemeId: string = "";
  // [CitySize]
  private placement: ThinkingGlassesCityPlacement | null = null;
  private appliedSize: CitySize | "" = "";
  private lastPoseVersion: number = -1;
  private lastGridId: string = "";
  // [front-cards] One card at a time: every card's open path goes through this owner.
  private cards: FrontCardOwner = new FrontCardOwner();
  private detailWasOpen: boolean = false;

  private started: boolean = false;
  private startPending: boolean = false;
  private mode: string = "replay";
  private feed: SessionFeed | null = null;
  private sentTimer: number = 0;
  private lastCardStatusKey: string = "";
  private lastTagKey: string = "";
  private hoveredPath: string = "";
  private labelsHiddenByTest: boolean = false; // [arch-model] setLabelsHidden() and Architecture both hide the plates
  private frameCount: number = 0;
  private frameSum: number = 0;
  private frameMax: number = 0;
  private lastFrameAvgMs: number = 0;
  private lastFrameMaxMs: number = 0;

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
      questionCard: this.questionCard, labels: this.labels,
      offscreenArrow: this.offscreenArrow, cityRoot: this.cityRoot,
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

    this.chips = new ThinkingGlassesActivityChips(this.bubblesRoot, this.vertexColorMaterial);
    const uiRoot = this.questionCard.getSceneObject().getParent() || this.getSceneObject();
    this.agentCard = new ThinkingGlassesInfoCard(uiRoot, "AgentCard", { width: 21, rows: 4, buttons: 2, viewDistanceCm: 85 }); // [talk] buttons 0 -> 2
    this.agentCard.onClose = () => this.applyEffects(this.state.closeDetail());
    // [talk] begin: the agent card's buttons ("See question" when it asks, "Talk") and the Talk card.
    this.agentCard.onButton = (id) => this.onAgentCardButton(id);
    this.talk = new ThinkingGlassesTalkToAgent({
      uiRoot: uiRoot,
      getFeed: () => this.feed,
      isLive: () => this.mode === "live",
      describe: (agentId) => {
        const a = this.state.getAgent(agentId);
        return a ? { agentId: a.agentId, role: a.role, label: a.label || a.task, done: a.done } : null;
      },
    });
    this.talk.onOpenChanged = () => {
      if (this.talk.isOpen()) this.cards.opening("talk"); // [front-cards]
      this.refreshBubbles(); // its agent's bubble steps aside while it is open
    };
    // [talk] end
    // [front-cards] begin: the city's detail (agent card, question card, district focus) and Talk.
    this.cards.register("detail", () => {
      // closeDetail releases an open question: it goes back to pending and its "?" bubble returns.
      if (this.state.getOpenDetail() !== "none") this.applyEffects(this.state.closeDetail());
      if (this.questionCard.isOpen() && !this.state.getOpenCardRequestId()) {
        this.questionCard.hide(); // a "Sent" hold
        this.lastCardStatusKey = "";
        this.sentTimer = 0;
      }
    });
    this.cards.register("talk", () => {
      if (this.talk.isOpen()) this.talk.close();
    });
    // [front-cards] end
    const toggleAgent = (agentId: string) => this.applyEffects(this.state.toggleAgent(agentId));
    this.city.onFigurePinched = toggleAgent;
    this.chips.onChipPinched = toggleAgent;
    this.chips.onChipHover = (agentId, hovered) => {
      const figure = this.city.getFigure(agentId);
      if (figure) figure.setOutline(hovered);
    };

    this.views = new ThinkingGlassesSideViews({
      uiRoot: uiRoot,
      cityRoot: this.cityRoot,
      camera: this.camera.getSceneObject(),
      material: this.vertexColorMaterial,
      city: this.city,
      state: this.state,
      getFeed: () => this.feed,
      isLive: () => this.mode === "live",
      cards: this.cards, // [front-cards]
    });
    // [CitySize] before the first applySettings, which applies the stored size.
    this.placement = new ThinkingGlassesCityPlacement({
      cityRoot: this.cityRoot,
      camera: this.camera.getSceneObject(),
      material: this.vertexColorMaterial,
      deskRoot: findRootObject(SceneNames.deskRoot),
      getFootprint: () => cityFootprint(),
    });
    this.views.onResetPosition = () => {
      if (this.placement) this.placement.resetPosition();
    };
    this.views.isCityMoved = () => !!this.placement && this.placement.isMoved();
    this.views.onSettingsChanged = (settings) => this.applySettings(settings);
    this.applySettings(this.views.getSettings());
    // [arch-model] begin: Architecture replaces the city while open. The cards and name
    // plates above the city are put away (a pending question keeps its bubble, arrow and
    // the view's badge); the session keeps running underneath.
    this.views.onArchitectureChanged = (active) => {
      if (active) this.applyEffects(this.state.closeDetail());
      this.labels.setDistrictLabelsHidden(active || this.labelsHiddenByTest);
      if (!active) this.refreshLabels();
    };
    // [arch-model] end

    // The head-locked menu: opens the views beside the city and holds the session controls.
    this.menu = new ThinkingGlassesRadialMenu({ parent: uiRoot, camera: this.camera.getSceneObject() });
    this.menu.onSelect = (id) => this.views.toggle(id as SideViewId);
    this.menu.isOn = (id) => id !== "session" && this.views.isViewOn(id as SideViewId);
    this.menu.onStartReplay = () => this.startReplay();
    this.menu.onGoLive = () => this.goLive();
    // [front-cards] The Session card is one of the cards (it stays head-locked with the menu).
    this.menu.onSessionOpened = () => this.cards.opening("session");
    this.cards.register("session", () => this.menu.closeSession());

    // Pinches and hovers on the city.
    const toggleDistrict = (districtId: string) => {
      this.hoveredPath = "";
      this.applyEffects(this.state.toggleDistrict(districtId));
    };
    this.city.onDistrictPinched = toggleDistrict;
    this.labels.onDistrictLabelPinched = toggleDistrict;
    this.city.onFilePinched = (_districtId, path) => {
      // Pinching the selected building again clears the selection.
      this.city.setSelectedPath(this.city.getSelectedPath() === path ? "" : path);
      this.refreshDetail();
    };
    this.city.onFileHover = (_districtId, path, hovered) => {
      if (hovered) this.hoveredPath = path;
      else if (this.hoveredPath === path) this.hoveredPath = "";
      this.refreshDetail();
    };
    this.bubbles.onBubblePinched = (_agentId, requestId) => this.applyEffects(this.state.openCard(requestId));
    this.bubbles.onBubbleHover = (agentId, hovered) => {
      const figure = this.city.getFigure(agentId);
      if (figure) figure.setOutline(hovered);
    };

    // UI events.
    this.questionCard.onAnswer.add((e) => this.onAnswerChosen(e.requestId, e.answer));
    this.questionCard.onClose.add(() => this.applyEffects(this.state.closeCard()));

    // Opening presentation: idle in Replay, streets and parks, no figures.
    this.mode = "replay";
    this.questionCard.hide();
    this.labels.hideInteriorTag();
    this.offscreenArrow.hide();
    this.setSession(ModeLabels.replay);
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
    this.trackFrame(dt);
    if (this.feed) this.feed.update(dt);
    this.city.update(dt);
    this.syncCityPlacement(dt); // [CitySize]
    this.syncBubbleAnchors();
    this.bubbles.update(dt);
    this.syncChips();
    this.chips.update(dt, this.cameraPosition());
    this.attention.update(dt);
    this.views.update(dt);
    this.menu.update(dt);

    if (this.sentTimer > 0) {
      this.sentTimer -= dt;
      if (this.sentTimer <= 0) {
        this.sentTimer = 0;
        this.applyEffects(this.state.closeCard());
        // The session may have resumed during the hold: the request is already
        // cleared, closeCard() changes nothing, and the card still has to go.
        this.refreshDetail();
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
    this.chips.removeAll();
    this.agentCard.hide();
    this.lastAgentCardKey = "";
    this.detailWasOpen = false; // [front-cards]
    this.talk.reset(); // [talk]
    this.questionCard.hide();
    this.labels.hideInteriorTag();
    this.attention.reset();
    this.sentTimer = 0;
    this.lastCardStatusKey = "";
    this.lastTagKey = "";
    this.hoveredPath = "";
    this.refreshLabels();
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
    this.setSession(ModeLabels.replay);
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
    this.setSession(ModeLabels.liveConnecting);
    this.refreshLabels();
    this.attachFeed(new ThinkingGlassesLiveFeed(this, this.bridgeAddress));
  }

  /** Go Live against another companion address (tests run their own bridge on another port). */
  goLiveAt(address: string): void {
    this.bridgeAddress = address;
    this.goLive();
  }

  private onFeedStatus(status: FeedStatus): void {
    if (this.mode !== "live") return;
    // A lost connection is shown as such; the city keeps its last known state.
    if (status === "connected") this.setSession(ModeLabels.live);
    else if (status === "connecting") this.setSession(ModeLabels.liveConnecting);
    else if (status === "disconnected") this.setSession(ModeLabels.liveDisconnected);
    this.refreshDetail();
  }

  /** The session's mode and connection, shown in the menu's Session card (never opening it). */
  private setSession(label: string): void {
    let connection = "A recorded session, played on the glasses";
    if (this.mode === "live") {
      if (label === ModeLabels.live) connection = "Connected to the bridge at " + this.bridgeAddress;
      else if (label === ModeLabels.liveDisconnected) connection = "The bridge at " + this.bridgeAddress + " is not answering; the city keeps its last state";
      else connection = "Connecting to the bridge at " + this.bridgeAddress;
    }
    this.menu.setSession(label, this.mode === "live" ? "live" : "replay", connection);
  }

  // ------------------------------------------------------------- event path

  /** The one entry for every session event, whichever feed produced it. */
  private handleEvent(e: FeedEvent): void {
    if (isSideEvent(e)) {
      this.handleSideEvent(e);
      return;
    }
    this.applyEffects(this.state.apply(e));
  }

  /** Events that are not city state: boards, graphs, effects. */
  private handleSideEvent(e: SideEvent): void {
    if (e.type === "instruction_status") this.talk.handleStatus(e); // [talk] ids it did not send are ignored
    this.views.handle(e);
  }

  /** Sound and effect preferences. A pending question stays visible whatever they are. */
  private applySettings(settings: Settings): void {
    this.attention.chimeVolume = settings.sound === "mute" ? 0 : this.chimeVolume;
    // Theme: the city rebuilds its look in place; state, bubbles and cards are untouched.
    const first = this.appliedThemeId === "";
    const changed = settings.theme !== this.appliedThemeId;
    this.appliedThemeId = settings.theme;
    this.city.setTheme(settings.theme, settings.reducedEffects);
    // Its sound plays once when it is chosen (not for the stored theme at start).
    const sound = themeDef(settings.theme).sound;
    if (changed && !first && sound) this.views.getEffects().playSound(sound);
    if (settings.size !== this.appliedSize) this.setCitySize(settings.size); // [CitySize]
  }

  // ------------------------------------------------------- [CitySize] size and place

  /**
   * [CitySize] Compact (desk) or Enlarged (floor): lay the city out once for the
   * size, scale and place CityRoot, size the floating UI. State is untouched:
   * agents, bubbles, a pending question and the open detail carry over.
   */
  private setCitySize(size: CitySize): void {
    this.appliedSize = size;
    const p = sizeProfile(size);
    this.city.setCitySize(size);
    ThinkingGlassesInfoCard.cityUiScale = p.cardScale;
    this.questionCard.setUiScale(p.cardScale);
    this.labels.setUiScale(p.labelScale);
    if (this.placement) this.placement.setSize(size);
    this.lastGridId = this.city.getGridId();
    this.lastTagKey = "";
    this.views.cityChanged();
    this.reposeCityUi();
  }

  /** [CitySize] Per frame: the grab handle, a grown grid, and UI that follows a moved city. */
  private syncCityPlacement(dt: number): void {
    if (!this.placement) return;
    const gridId = this.city.getGridId();
    if (gridId !== this.lastGridId) {
      this.lastGridId = gridId;
      this.placement.footprintChanged();
    }
    this.placement.update(dt);
    const version = this.placement.getPoseVersion();
    if (version !== this.lastPoseVersion) {
      this.lastPoseVersion = version;
      this.reposeCityUi();
    }
  }

  /** [CitySize] Everything posed from the city in world space goes back to its place on the city. */
  private reposeCityUi(): void {
    this.lastPoseVersion = this.placement ? this.placement.getPoseVersion() : this.lastPoseVersion;
    this.refreshLabels();
    const cardId = this.state.getOpenCardRequestId();
    const req = cardId ? this.state.getRequest(cardId) : null;
    if (req && this.questionCard.isOpen()) {
      const owner = req.ownerAgentId ? this.state.getAgent(req.ownerAgentId) : null;
      this.questionCard.setPose(this.cardBottomWorld(owner ? owner.building : ""), this.cameraPosition());
    }
    const agentId = this.state.getOpenAgentId();
    const agent = agentId ? this.state.getAgent(agentId) : null;
    if (agent && this.agentCard.isOpen()) this.agentCard.setPose(this.cardBottomWorld(agent.building), this.cameraPosition());
    if (this.labels.isInteriorTagVisible()) this.poseInteriorTag();
    this.views.cityMoved();
    this.views.refreshSettings();
  }

  /** [CitySize] Bottom centre of a card for a district (Enlarged: at reading height over the floor map). */
  private cardBottomWorld(districtId: string): vec3 {
    return this.city.uiPointWorld(this.city.getCardBottomLocal(districtId));
  }

  private poseInteriorTag(): void {
    this.labels.setInteriorTagPose(
      this.city.localToWorld(new vec3(FOCUS_TAG_LOCAL.x, FOCUS_TAG_LOCAL.y, FOCUS_TAG_LOCAL.z)),
      this.cameraPosition()
    );
  }

  private applyEffects(effects: CityEffect[]): void {
    if (!effects || effects.length === 0) return;
    this.city.sync(effects);

    const newRequests: string[] = [];
    let labelsDirty = false;
    for (let i = 0; i < effects.length; i++) {
      const fx = effects[i];
      if (fx.kind === "agentDone") {
        this.views.workerDone(fx.agentId, fx.outcome);
        this.talk.refresh(); // [talk] an open Talk card says its worker has finished
      } else if (fx.kind === "reset") {
        this.views.reset();
        this.talk.reset(); // [talk]
        this.bubbles.removeAll();
        this.chips.removeAll();
        this.sentTimer = 0;
        labelsDirty = true;
      } else if (fx.kind === "districtsChanged" || fx.kind === "sessionRefreshed" || fx.kind === "districtFiles") {
        // A new or taller building moves its district's name plate.
        labelsDirty = true;
        this.lastTagKey = "";
      } else if (fx.kind === "districtHighlight") {
        this.lastTagKey = "";
      } else if (fx.kind === "requestNew") {
        newRequests.push(fx.requestId);
      } else if (fx.kind === "requestAcked") {
        // "Sent" is shown only now, then the card closes after the hold.
        if (this.state.getOpenCardRequestId() === fx.requestId) this.sentTimer = Math.max(0.1, this.questionCard.getSentHoldSec());
      }
    }

    if (labelsDirty) {
      this.refreshLabels();
      this.views.cityChanged();
    }
    this.refreshChipPhrases();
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

  /** One floating name plate per district, above its skyline. */
  private refreshLabels(): void {
    const districts = this.state.getDistricts();
    const items: { id: string; name: string; world: vec3 }[] = [];
    for (let i = 0; i < districts.length; i++) {
      const local = this.city.getDistrictLabelLocal(districts[i].id);
      if (!local) continue;
      items.push({ id: districts[i].id, name: shortDistrictName(districts[i].name), world: this.city.localToWorld(local) });
    }
    this.labels.setDistrictLabels(items, this.cameraPosition());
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
    // [talk] While an agent's card is open it offers "See question": its bubble would stand in front of the card's buttons.
    const cardAgent = this.state.getOpenAgentId() || this.talk.getAgentId();
    for (const key in wanted) {
      const r = wanted[key];
      if (r.status === "pending" && key !== cardAgent) this.bubbles.show(key, r.requestId);
      else if (this.bubbles.has(key)) this.bubbles.hide(key);
    }
  }

  /** The words on each agent's activity chip follow its latest observed activity. */
  private refreshChipPhrases(): void {
    const agents = this.state.getAgents();
    const seen: { [id: string]: boolean } = {};
    for (let i = 0; i < agents.length; i++) {
      seen[agents[i].agentId] = true;
      this.chips.setPhrase(agents[i].agentId, activityPhrase(agents[i]));
    }
    const ids = this.chips.getAgentIds();
    for (let i = 0; i < ids.length; i++) if (!seen[ids[i]]) this.chips.remove(ids[i]);
  }

  /** Per frame: chips follow their figures; the "?" bubble and an absent figure hide them. */
  private syncChips(): void {
    const ids = this.chips.getAgentIds();
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      this.chips.setSuppressed(id, this.bubbles.isVisible(id) || !this.city.isFigurePresent(id));
      this.chips.setAnchorWorld(id, this.city.getChipAnchorWorld(id), this.city.getBubbleAnchorWorld(id));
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
    // [front-cards] One card at a time: a question, an agent or a district opening closes every other card
    // (Talk, the web board, Settings, Show agent, Session, Architecture). Only on the opening itself.
    const detailOpen = this.state.getOpenDetail() !== "none";
    if (detailOpen && !this.detailWasOpen) {
      this.detailWasOpen = true;
      this.cards.opening("detail");
    }
    this.detailWasOpen = this.state.getOpenDetail() !== "none";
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
      if (this.sentTimer > 0 && !this.state.getOpenDistrictId()) return;
      this.questionCard.hide();
      this.lastCardStatusKey = "";
      this.sentTimer = 0;
    }

    this.refreshAgentCard();

    const districtId = this.state.getOpenDistrictId();
    const district = districtId ? this.state.getDistrict(districtId) : null;
    if (district && !req) {
      const shown = this.tagFile(district);
      const key = district.id + "|" + district.files.length + "|" + district.activeFile + "|" + (shown ? shown.path + shown.lines : "");
      if (key !== this.lastTagKey || !this.labels.isInteriorTagVisible()) {
        this.lastTagKey = key;
        this.labels.showFileTag(this.tagContent(district, shown));
        this.poseInteriorTag(); // [CitySize] same pose, shared with reposeCityUi
      }
    } else if (this.labels.isInteriorTagVisible()) {
      this.labels.hideInteriorTag();
      this.lastTagKey = "";
    }
  }

  /** The agent card follows state: open for the agent whose detail is open, kept current while it works. */
  private refreshAgentCard(): void {
    const agentId = this.state.getOpenAgentId();
    const agent = agentId ? this.state.getAgent(agentId) : null;
    if (!agent) {
      if (this.agentCard.isOpen()) this.agentCard.hide();
      this.lastAgentCardKey = "";
      return;
    }
    const content = agentCardContent(agent);
    // [talk] A pending "?" keeps its question as the first action; Talk is always there, also for a finished worker.
    const asking = this.state.getActiveRequestForAgent(agent.agentId) !== null;
    const buttons = asking ? [{ id: "question", label: "See question" }, { id: "talk", label: "Talk" }] : [{ id: "talk", label: "Talk" }];
    const key = agent.agentId + "|" + content.title + "|" + content.rows.map((r) => r.text).join("|") + "|" + buttons.map((b) => b.id).join(","); // [talk] + buttons
    if (key === this.lastAgentCardKey && this.agentCard.isOpen()) return;
    const opening = !this.agentCard.isOpen() || this.lastAgentCardKey.indexOf(agent.agentId + "|") !== 0;
    this.lastAgentCardKey = key;
    this.agentCard.show({ title: content.title, rows: content.rows, buttons: buttons }); // [talk] + buttons
    if (opening) {
      // Posed once on open, like the question card.
      this.agentCard.setPose(this.cardBottomWorld(agent.building), this.cameraPosition()); // [CitySize] was localToWorld
    }
  }

  // [talk] begin
  /** A button on the open agent card: its question (when it asks one), or Talk. */
  private onAgentCardButton(id: string): void {
    const agentId = this.state.getOpenAgentId();
    const agent = agentId ? this.state.getAgent(agentId) : null;
    if (!agent) return;
    if (id === "question") {
      const r = this.state.getActiveRequestForAgent(agent.agentId);
      if (r) this.applyEffects(this.state.openCard(r.requestId));
    } else if (id === "talk") {
      // [front-cards] The Talk card opens in front of the wearer; the agent card closes (one card at a time).
      const pose = frontPose(this.camera.getSceneObject(), TALK_W, TALK_H);
      const bottom = frontBottom(pose, TALK_H);
      // Open first so its agent's bubble stays aside when the agent detail closes.
      this.talk.open(agent.agentId, bottom, frontLookAt(pose, bottom));
      this.applyEffects(this.state.closeDetail());
    }
  }
  // [talk] end

  /** The file the tag describes: the one pointed at, else the selected one, else the one being worked on. */
  private tagFile(d: DistrictState): FileState | null {
    const want = this.hoveredPath || this.city.getSelectedPath() || d.activeFile;
    if (!want) return null;
    for (let i = 0; i < d.files.length; i++) if (d.files[i].path === want) return d.files[i];
    return null;
  }

  private tagContent(d: DistrictState, f: FileState | null): { title: string; rows: { text: string; accent: boolean }[]; activeFile: string } {
    const rows: { text: string; accent: boolean }[] = [];
    const activeName = this.state.getHighlightedFile(d.id);
    if (f) {
      const active = f.path === d.activeFile;
      rows.push({ text: (active ? "editing: " : "") + f.name, accent: active });
      if (f.path !== f.name) rows.push({ text: f.path, accent: false });
      if (f.lines > 0) rows.push({ text: f.lines + " lines", accent: false });
      if (this.city.getSelectedPath() === f.path) rows.push({ text: "selected", accent: false });
    } else {
      rows.push({ text: "Point at a building to see its file", accent: false });
      rows.push({ text: "Pinch the district again to close", accent: false });
    }
    const count = d.files.length + (d.files.length === 1 ? " file" : " files");
    return { title: d.name + "  -  " + count, rows: rows, activeFile: activeName };
  }

  private openCardFor(req: RequestState): void {
    const owner = req.ownerAgentId ? this.state.getAgent(req.ownerAgentId) : null;
    this.questionCard.showQuestion({
      requestId: req.requestId,
      title: (owner ? owner.label : "Agent") + " asks",
      question: req.question,
      options: req.options,
      replyChannel: req.replyChannel,
      freeText: req.freeText && req.replyChannel === "lens",
    });
    // Posed once on open, then it stays put: looking away never moves or closes it.
    const bottom = this.cardBottomWorld(owner ? owner.building : ""); // [CitySize] was localToWorld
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

  private trackFrame(dt: number): void {
    this.frameCount++;
    this.frameSum += dt;
    if (dt > this.frameMax) this.frameMax = dt;
    if (this.frameSum < 3) return;
    this.lastFrameAvgMs = (this.frameSum / this.frameCount) * 1000;
    this.lastFrameMaxMs = this.frameMax * 1000;
    if (this.logFrameStats) print("[ThinkingGlassesMain] " + this.getFrameStats());
    this.frameCount = 0;
    this.frameSum = 0;
    this.frameMax = 0;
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
    return this.started ? this.menu.getModeLabelText() : "";
  }
  /** The head-locked menu (launcher, wheel and Session card). */
  getMenu(): ThinkingGlassesRadialMenu {
    return this.menu;
  }
  getWorkerCount(): number {
    return this.started ? this.state.getWorkerCount() : 0;
  }
  hasParent(): boolean {
    return this.started && this.state.getParent() !== null;
  }
  /** Who reports the current session ("claude", "codex", "repo", "replay", ...), "" before one. */
  getSessionProvider(): string {
    const s = this.started ? this.state.getSession() : null;
    return s ? s.provider : "";
  }
  /** Activities observed for an agent in this session (0 when none or unknown). */
  getAgentActivityCount(agentId: string): number {
    const agent = this.started ? this.state.getAgent(agentId) : null;
    return agent ? agent.activitySeq : 0;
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
  /** True while that district's enlarged neighbourhood is open. */
  isDistrictOpen(districtId: string): boolean {
    return this.started && this.state.getOpenDistrictId() === districtId && this.city.isDistrictOpen(districtId);
  }
  /** Lot index of a district on the city grid, -1 when unknown. */
  getDistrictLot(districtId: string): number {
    return this.started ? this.state.getDistrictLot(districtId) : -1;
  }
  getDistrictCount(): number {
    return this.started ? this.state.getDistricts().length : 0;
  }
  /** Number of file buildings in the whole city. */
  getBuildingCount(): number {
    return this.started ? this.state.getFileCount() : 0;
  }
  /** "lot:plot" of a file, "" when the city does not have it. */
  getFilePlot(districtId: string, path: string): string {
    const d = this.started ? this.state.getDistrict(districtId) : null;
    const f = d ? this.state.findFile(d, path) : null;
    return d && f ? d.lot + ":" + f.plot : "";
  }
  /** World position of a file's roof at overview scale (zero when unknown). */
  getFileRoofWorld(districtId: string, path: string): vec3 {
    const local = this.started ? this.city.getFileRoofLocal(districtId, path) : null;
    return local ? this.city.localToWorld(local) : vec3.zero();
  }
  getSelectedFile(): string {
    return this.started ? this.city.getSelectedPath() : "";
  }
  /** Average and worst frame time over the last ~3 s window, plus the city's size. */
  getFrameStats(): string {
    return "frame avg " + this.lastFrameAvgMs.toFixed(1) + " ms, max " + this.lastFrameMaxMs.toFixed(1) + " ms, " +
      this.getDistrictCount() + " districts, " + this.getBuildingCount() + " buildings";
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
  /** Volume the request chime plays at right now (0 while muted). */
  getChimeVolume(): number {
    return this.started ? this.attention.chimeVolume : 0;
  }
  /** The theme the city is drawn in ("" before start). */
  getThemeId(): string {
    return this.started ? this.city.getThemeId() : "";
  }
  /** The figure look an agent shows (e.g. "santa", "reindeer"), "" when it has no figure. */
  getFigureVariant(agentId: string): string {
    return this.started ? this.city.getFigureVariant(agentId) : "";
  }
  /** Falling snowflakes over the city right now (0 under reduced effects). */
  getSnowflakeCount(): number {
    return this.started ? this.city.getSnowflakeCount() : 0;
  }
  getLanternCount(): number {
    return this.started ? this.city.getLanternCount() : 0;
  }
  /** The boards, graphs, effects and settings beside the city. */
  getViews(): ThinkingGlassesSideViews {
    return this.views;
  }
  /** Words on an agent's activity chip right now, "" when it shows none. */
  getChipText(agentId: string): string {
    return this.started ? this.chips.getShownPhrase(agentId) : "";
  }
  isChipReceded(agentId: string): boolean {
    return this.started && this.chips.isReceded(agentId);
  }
  /** The agent whose card is open, "" when none. */
  getOpenAgent(): string {
    return this.started && this.agentCard.isOpen() ? this.state.getOpenAgentId() : "";
  }
  getAgentCardTitle(): string {
    return this.started && this.agentCard.isOpen() ? this.agentCard.getTitle() : "";
  }
  getAgentCardRows(): string[] {
    return this.started && this.agentCard.isOpen() ? this.agentCard.getRowTexts() : [];
  }
  /** [talk] Button ids on the open agent card, in order ("question", "talk"). */
  getAgentCardButtons(): string[] {
    return this.started && this.agentCard.isOpen() ? this.agentCard.getButtonIds() : [];
  }
  /** [talk] The Talk card and its flow. */
  getTalk(): ThinkingGlassesTalkToAgent {
    return this.talk;
  }
  /** The city view (plan, roofs, labels) for layout checks. */
  getCity(): ThinkingGlassesCityController {
    return this.city;
  }
  /** [CitySize] The city state (districts and their files) for layout checks; read only. */
  getState(): ThinkingGlassesCityState {
    return this.state;
  }
  /** [CitySize] Where the city is and its grab handle (test surface). */
  getPlacement(): ThinkingGlassesCityPlacement | null {
    return this.placement;
  }
  /** [CitySize] Switch size through Settings, as the Size button does (stored like the other settings). */
  setCitySizeSetting(size: CitySize): void {
    if (this.started) this.views.applySettings({ size: size });
  }
  /** [CitySize] The question card's world position and scale (test surface). */
  getQuestionCardPose(): { position: vec3; scale: number } | null {
    if (!this.started || !this.questionCard.isOpen()) return null;
    const t = this.questionCard.getSceneObject().getTransform();
    return { position: t.getWorldPosition(), scale: t.getWorldScale().x };
  }
  /** Hide the district name plates (for looking at the city without reading). */
  setLabelsHidden(hidden: boolean): void {
    this.labelsHiddenByTest = hidden; // [arch-model]
    if (this.started) this.labels.setDistrictLabelsHidden(hidden || this.views.isArchitectureActive());
  }
  // [arch-model] begin: Architecture test surface.
  /** True while the Architecture view replaces the city. */
  isArchitectureOpen(): boolean {
    return this.started && this.views.isArchitectureActive();
  }
  /** Open or close Architecture through the same action as its menu entry. */
  setArchitectureOpen(open: boolean): void {
    if (this.started && this.views.isArchitectureActive() !== open) this.views.toggle("architecture");
  }
  /** Names of the district plates shown right now ([] while hidden). */
  getVisibleDistrictLabels(): string[] {
    return this.started && !this.labelsHiddenByTest && !this.views.isArchitectureActive() ? this.labels.getDistrictLabelTexts() : [];
  }
  // [arch-model] end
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

/** A plate has room for about 14 characters: keep the end of a long folder path. */
function shortDistrictName(name: string): string {
  if (name.length <= 14) return name;
  const parts = name.split("/");
  const last = parts[parts.length - 1];
  if (parts.length >= 2) {
    const two = parts[parts.length - 2] + "/" + last;
    if (two.length <= 14) return two;
  }
  return last;
}
