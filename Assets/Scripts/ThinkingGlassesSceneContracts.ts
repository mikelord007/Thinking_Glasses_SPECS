/**
 * ThinkingGlassesSceneContracts - names and strings other steps rely on.
 *
 * Owns: authored SceneObject names, runtime name patterns (LEAF reads these),
 * asset paths, Replay ids and the fixed label strings.
 *
 * Expects: nothing (plain TypeScript, no @input, no scene access).
 * Must not: hold state or reach into the scene.
 */

/** Authored roots (created by the bootstrap step, wired into Main's @inputs). */
export const SceneNames = {
  mainRoot: "ThinkingGlassesRoot",
  deskRoot: "DeskRoot",
  cityRoot: "CityRoot",
  cityBase: "CityBase",
  buildingSlotPrefix: "BuildingSlot", // BuildingSlot0..2
  townSquare: "TownSquare",
  figuresRoot: "FiguresRoot",
  bubblesRoot: "BubblesRoot",
  bubbleTemplate: "BubbleTemplate",
  modeBarRoot: "ModeBarRoot",
  questionCardRoot: "QuestionCardRoot",
  interiorTagRoot: "InteriorTagRoot",
  buildingLabelPrefix: "BuildingLabel", // BuildingLabel0..2
  standInLabelRoot: "StandInLabelRoot",
  offscreenArrowRoot: "OffscreenArrowRoot",
};

/** Runtime children created by script. LEAF scenarios look these up by name. */
export const RuntimeNames = {
  figurePrefix: "Figure_", // CityRoot/FiguresRoot/Figure_<agentId>
  bubblePrefix: "Bubble_", // CityRoot/BubblesRoot/Bubble_<agentId>
  handRaisedMarker: "HandRaised", // child of a figure, enabled iff the hand is up
  outline: "Outline", // child of a figure, enabled iff hovered via its bubble
  roof: "Roof", // CityRoot/BuildingSlot<i>/Roof - Interactable pinch target
  roofOpenMarker: "RoofOpenMarker", // CityRoot/BuildingSlot<i>/RoofOpenMarker, enabled iff open
  bubbleGlow: "HoverGlow",
  bubbleConnector: "Connector",
};

export function figureName(agentId: string): string {
  return RuntimeNames.figurePrefix + agentId;
}

export function bubbleName(agentId: string): string {
  return RuntimeNames.bubblePrefix + agentId;
}

/** Asset paths, relative to Assets/Scripts (requireAsset needs the literal at the call site). */
export const AssetPaths = {
  virtualDesk: "../GeneratedMeshes/VirtualDesk.glb",
  laptopStandIn: "../GeneratedMeshes/LaptopStandIn.glb",
  cityBase: "../GeneratedMeshes/CityBase.glb",
  questionBubble: "../GeneratedMeshes/QuestionBubble.glb",
  requestChime: "../GeneratedSFX/RequestChime.wav",
  iconReplay: "../Icons/replay.png",
  iconLive: "../Icons/sensors.png",
  iconSent: "../Icons/check_circle.png",
  iconTerminal: "../Icons/terminal.png",
  iconArrow: "../Icons/arrow_forward.png",
  iconClose: "../Icons/close_wght700.png",
};

/** Fixed strings shown by the mode bar. */
export const ModeLabels = {
  replay: "Replay",
  live: "Live",
  liveConnecting: "Live: connecting...",
  liveDisconnected: "Live: disconnected",
};

/** Building names shown before any session has started in Replay. */
export const DEFAULT_BUILDING_NAMES: string[] = ["Web", "API", "Tests"];

/** Ids and copy of the Replay (waitlist) scenario. */
export const Replay = {
  sessionPrefix: "replay-",
  task: "Add a waitlist for sold-out events",
  parentId: "parent",
  workerWebId: "worker-web",
  workerApiId: "worker-api",
  workerTestsId: "worker-tests",
  buildingWeb: "web",
  buildingApi: "api",
  buildingTests: "tests",
  requestId: "req-waitlist-1",
  question: "When a spot opens, should I book the next person automatically or ask them to confirm?",
  options: ["Ask them to confirm", "Book automatically"],
  waitlistFile: "waitlist.service.ts",
  waitlistModule: "waitlist module",
};

/** Seconds the card keeps showing "Sent" before Main closes it. */
export const SENT_HOLD_SEC = 1.2;
