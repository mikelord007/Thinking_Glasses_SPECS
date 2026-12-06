/**
 * Shared helpers for the Thinking Glasses LEAF scenarios (test code only).
 *
 * - getMain(): the ThinkingGlassesMain component on ThinkingGlassesRoot (read-only test getters).
 * - TGInteractor: pinches real IK Interactables through LEAF's DefaultLeafInteractor
 *   (an IK interactor that hovers + triggers the Interactable, same event path as the
 *   preview mouse / a hand pinch).
 * - CameraPin: holds the world camera at a chosen pose every Update and LateUpdate,
 *   the same way LEAF's own IK head controller drives the camera transform.
 */
import {Interactable} from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable"
import {DefaultLeafInteractor} from "Leaf.lspkg/Interactors/interactor/DefaultLeafInteractor"
import {findInteractables} from "Leaf.lspkg/Interactors/InteractableUtils"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {ThinkingGlassesMain} from "../Scripts/ThinkingGlassesMain"

export const AGENTS = {
  parent: "parent",
  web: "worker-web",
  api: "worker-api",
  tests: "worker-tests",
}
export const BUILDINGS = ["web", "api", "tests"]
export const WORKERS = [AGENTS.web, AGENTS.api, AGENTS.tests]
export const QUESTION =
  "When a spot opens, should I book the next person automatically or ask them to confirm?"
export const ANSWER_CONFIRM = "Ask them to confirm"
export const WAITLIST_FILE = "waitlist.service.ts"

/** City-local building footprints (ThinkingGlassesCityLayout.BUILDING_SLOTS): x, z, depth. */
export const SLOT_LAYOUT = [
  {x: -11.5, z: -6.5, depth: 7},
  {x: 0, z: -8.5, depth: 7},
  {x: 11.5, z: -6.5, depth: 7},
]
export const TOWN_SQUARE_LOCAL = new vec3(0, 0, 7)
/** The design's seated eye position (world origin, facing -Z toward the desk). */
export const EYE_WORLD = new vec3(0, 0, 0)

export function getMain(): ThinkingGlassesMain {
  const root = findSceneObjectByName("ThinkingGlassesRoot")
  if (!root) throw new Error("ThinkingGlassesRoot not found")
  const main = root.getComponent(ThinkingGlassesMain.getTypeName()) as ThinkingGlassesMain
  if (!main || isNull(main)) throw new Error("ThinkingGlassesMain component not found on ThinkingGlassesRoot")
  return main
}

export function findChild(parent: SceneObject, name: string): SceneObject | null {
  if (!parent || isNull(parent)) return null
  for (let i = 0; i < parent.getChildrenCount(); i++) {
    const c = parent.getChild(i)
    if (c.name === name) return c
  }
  return null
}

/** Children of FiguresRoot named Figure_*. */
export function figureObjects(): SceneObject[] {
  const root = findSceneObjectByName("FiguresRoot")
  const out: SceneObject[] = []
  for (let i = 0; i < root.getChildrenCount(); i++) {
    const c = root.getChild(i)
    if (c.name.indexOf("Figure_") === 0) out.push(c)
  }
  return out
}

export function figureObject(agentId: string): SceneObject | null {
  return findChild(findSceneObjectByName("FiguresRoot"), "Figure_" + agentId)
}

export function bubbleObject(agentId: string): SceneObject | null {
  return findChild(findSceneObjectByName("BubblesRoot"), "Bubble_" + agentId)
}

export function buildingSlot(i: number): SceneObject {
  return findSceneObjectByName("BuildingSlot" + i)
}

/** World -> CityRoot-local (cm). */
export function toCityLocal(world: vec3): vec3 {
  return findSceneObjectByName("CityRoot").getTransform().getInvertedWorldTransform().multiplyPoint(world)
}

export function fmt(v: vec3): string {
  return "(" + v.x.toFixed(2) + ", " + v.y.toFixed(2) + ", " + v.z.toFixed(2) + ")"
}

/** True when `world` is inside the camera frustum with the same margins Main uses. */
export function isWorldPointInView(camera: Camera, world: vec3): boolean {
  const local = camera.getSceneObject().getTransform().getInvertedWorldTransform().multiplyPoint(world)
  if (!(local.z < 0)) return false
  const s = camera.worldSpaceToScreenSpace(world)
  return s.x >= 0.03 && s.x <= 0.97 && s.y >= 0.03 && s.y <= 0.97
}

/** Rotation that points a camera (which looks down its local -Z) from `from` toward `to`. */
export function lookRotation(from: vec3, to: vec3): quat {
  const back = from.sub(to).normalize()
  return quat.lookAt(back, vec3.up())
}

export class TGInteractor extends DefaultLeafInteractor {
  constructor() {
    super("TGLeafInteractor")
  }

  /** Pinch the enabled Interactable on the object named `name` (optionally under parent `parentName`). */
  async pinch(name: string, parentName?: string): Promise<void> {
    const matches = findInteractables(
      (so: SceneObject) => {
        if (so.name !== name) return undefined
        if (parentName !== undefined) {
          const p = so.getParent()
          if (!p || p.name !== parentName) return undefined
        }
        const it = so.getComponent(Interactable.getTypeName()) as Interactable
        return it && !isNull(it) ? it : undefined
      },
      undefined,
      true,
    )
    if (matches.length === 0) {
      throw new Error(`pinch: no enabled Interactable named "${name}"${parentName ? ` under "${parentName}"` : ""}`)
    }
    await this.trigger(matches[0])
    await sleep(200)
  }
}

export async function waitForMainStarted(main: ThinkingGlassesMain): Promise<void> {
  await waitUntil(() => main.getModeLabelText() !== "", 10000, () => "ThinkingGlassesMain never initialised")
}

/** Pinch Start Replay and wait until the three workers and the parent exist. */
export async function startReplay(interactor: TGInteractor, main: ThinkingGlassesMain): Promise<number> {
  await waitForMainStarted(main)
  await interactor.pinch("StartReplayButton")
  const t0 = getTime()
  await waitUntil(
    () => main.hasParent() && main.getWorkerCount() === 3,
    10000,
    () => `replay did not spawn agents: parent=${main.hasParent()} workers=${main.getWorkerCount()}`,
  )
  return t0
}

/** Wait until the given agents' figures have stopped walking (no motion across 3 samples 250 ms apart). */
export async function waitFiguresSettled(main: ThinkingGlassesMain, ids: string[], timeoutMs: number): Promise<void> {
  const t0 = getTime()
  let prev = ids.map((id) => main.getAgentWorldPosition(id))
  let still = 0
  while (still < 3) {
    if ((getTime() - t0) * 1000 > timeoutMs) throw new Error("figures never settled: " + ids.join(","))
    await sleep(250)
    const cur = ids.map((id) => main.getAgentWorldPosition(id))
    const moved = cur.some((p, i) => p.distance(prev[i]) > 0.01)
    still = moved ? 0 : still + 1
    prev = cur
  }
}

/**
 * Holds the world camera at a pose. Applied in Update and LateUpdate every frame so the
 * device-tracking pose of the preview does not win for the frames the Lens logic reads.
 */
export class CameraPin {
  private camT: Transform
  private pos: vec3 | null = null
  private rot: quat | null = null
  private origPos: vec3
  private origRot: quat
  private events: SceneEvent[] = []
  private tracking: DeviceTracking | null = null
  private trackingWasEnabled: boolean = false

  constructor(private script: ScriptComponent, camera: Camera) {
    this.camT = camera.getSceneObject().getTransform()
    this.origPos = this.camT.getWorldPosition()
    this.origRot = this.camT.getWorldRotation()
    // The preview's simulated head pose (DeviceTracking) overwrites the camera transform each
    // frame; hand the head to the test for the duration of the scenario.
    const dt = camera.getSceneObject().getComponent("Component.DeviceTracking") as DeviceTracking
    if (dt && !isNull(dt)) {
      this.tracking = dt
      this.trackingWasEnabled = dt.enabled
      dt.enabled = false
    }
    const apply = () => {
      if (this.pos) this.camT.setWorldPosition(this.pos)
      if (this.rot) this.camT.setWorldRotation(this.rot)
    }
    const u = script.createEvent("UpdateEvent")
    u.bind(apply)
    const l = script.createEvent("LateUpdateEvent")
    l.bind(apply)
    this.events.push(u, l)
  }

  get position(): vec3 {
    return this.camT.getWorldPosition()
  }

  /** Stand at `position` (or the current position) and look at `target`. */
  set(target: vec3, position?: vec3): void {
    this.pos = position ?? this.camT.getWorldPosition()
    this.rot = lookRotation(this.pos, target)
    this.camT.setWorldPosition(this.pos)
    this.camT.setWorldRotation(this.rot)
  }

  release(): void {
    for (const e of this.events) this.script.removeEvent(e)
    this.events = []
    this.camT.setWorldPosition(this.origPos)
    this.camT.setWorldRotation(this.origRot)
    if (this.tracking && !isNull(this.tracking)) this.tracking.enabled = this.trackingWasEnabled
  }
}
