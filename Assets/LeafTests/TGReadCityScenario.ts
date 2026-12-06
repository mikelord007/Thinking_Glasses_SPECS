/**
 * Done criterion 1 - "Replay: I can read the city from my chair."
 * Start Replay -> "Replay" label, one parent at the town square, three workers in front of
 * Web / API / Tests; walk the camera around the desk and the city stays put; pinch the API
 * roof -> open + waitlist file highlighted; pinch again -> closed.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {
  AGENTS,
  BUILDINGS,
  CameraPin,
  SLOT_LAYOUT,
  TGInteractor,
  WAITLIST_FILE,
  WORKERS,
  buildingSlot,
  figureObject,
  figureObjects,
  findChild,
  fmt,
  getMain,
  startReplay,
  toCityLocal,
  waitFiguresSettled,
} from "./ThinkingGlassesLeafHelpers"

const BUILDING_NAMES = ["Web", "API", "Tests"]

@component
export class TGReadCityScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()

    // --- Start Replay through the real StartReplayButton --------------------------------
    await startReplay(interactor, main)
    expect(main.getModeLabelText(), "mode label").toBe("Replay")

    // --- One parent at the town square, three workers at their own buildings -------------
    expect(main.hasParent(), "parent exists").toBe(true)
    expect(main.getWorkerCount(), "worker count").toBe(3)
    for (let i = 0; i < 3; i++) {
      expect(main.getAgentBuilding(WORKERS[i]), `${WORKERS[i]} building`).toBe(BUILDINGS[i])
      expect(main.labels.getBuildingLabelText(i), `building label ${i}`).toBe(BUILDING_NAMES[i])
    }
    const figs = figureObjects()
    expect(figs.length, "Figure_* objects under FiguresRoot").toBe(4)
    expect(figs.filter((f) => f.name === "Figure_" + AGENTS.parent).length, "exactly one parent figure").toBe(1)

    const squareLocal = toCityLocal(findSceneObjectByName("TownSquare").getTransform().getWorldPosition())
    const workerAtOwnBuilding = (i: number): string => {
      const local = toCityLocal(main.getAgentWorldPosition(WORKERS[i]))
      const s = SLOT_LAYOUT[i]
      const front = s.z + s.depth / 2
      if (Math.abs(local.x - s.x) > 3) return `${WORKERS[i]} x=${local.x.toFixed(2)} not within 3 cm of building x ${s.x}`
      if (local.z < front || local.z > front + 5) return `${WORKERS[i]} z=${local.z.toFixed(2)} not in front of building (front z ${front})`
      for (let j = 0; j < 3; j++) {
        if (j === i) continue
        const o = SLOT_LAYOUT[j]
        const dOwn = Math.hypot(local.x - s.x, local.z - s.z)
        const dOther = Math.hypot(local.x - o.x, local.z - o.z)
        if (dOther <= dOwn) return `${WORKERS[i]} is closer to building ${j} than to its own`
      }
      return ""
    }
    const placementProblems = (): string => {
      const p = toCityLocal(main.getAgentWorldPosition(AGENTS.parent))
      const dParent = Math.hypot(p.x - squareLocal.x, p.z - squareLocal.z)
      const issues: string[] = []
      if (dParent > 1.5) issues.push(`parent ${fmt(p)} is ${dParent.toFixed(2)} cm from TownSquare ${fmt(squareLocal)}`)
      for (let i = 0; i < 3; i++) {
        const w = workerAtOwnBuilding(i)
        if (w) issues.push(w)
      }
      return issues.join("; ")
    }
    // Workers walk to their spots after spawning; wait for them to stop, then judge where they stand.
    await waitFiguresSettled(main, [AGENTS.parent, ...WORKERS], 10000)
    const problems = placementProblems()
    expect(problems, "placement problems").toBe("")
    print("[TG-LEAF] c1 placement ok: parent " + fmt(toCityLocal(main.getAgentWorldPosition(AGENTS.parent))) +
      " web " + fmt(toCityLocal(main.getAgentWorldPosition(AGENTS.web))) +
      " api " + fmt(toCityLocal(main.getAgentWorldPosition(AGENTS.api))) +
      " tests " + fmt(toCityLocal(main.getAgentWorldPosition(AGENTS.tests))))

    // --- Walk around the virtual desk: the city stays put --------------------------------
    const cityRoot = findSceneObjectByName("CityRoot")
    const cityWorld = cityRoot.getTransform().getWorldPosition()
    const cityRot = cityRoot.getTransform().getWorldRotation()
    const slotWorld = [0, 1, 2].map((i) => buildingSlot(i).getTransform().getWorldPosition())
    const figureWorld = [AGENTS.parent, ...WORKERS].map((id) => figureObject(id).getTransform().getWorldPosition())

    const pin = new CameraPin(this, main.camera)
    const standPoints = [
      new vec3(0, 0, 0),
      new vec3(85, -5, -30),
      new vec3(90, -10, -125),
      new vec3(-10, -5, -145),
      new vec3(-45, 5, -45),
      new vec3(0, 0, 0),
    ]
    try {
      for (const p of standPoints) {
        pin.set(cityWorld, p)
        await sleep(600)
        expect(pin.position.distance(p) < 0.5, `camera reached ${fmt(p)} (at ${fmt(pin.position)})`).toBe(true)
        const cw = cityRoot.getTransform().getWorldPosition()
        expect(cw.distance(cityWorld) < 0.05, `CityRoot moved to ${fmt(cw)} when standing at ${fmt(p)}`).toBe(true)
        expect(quat.angleBetween(cityRoot.getTransform().getWorldRotation(), cityRot) < 0.001, "CityRoot rotated").toBe(true)
        for (let i = 0; i < 3; i++) {
          const sw = buildingSlot(i).getTransform().getWorldPosition()
          expect(sw.distance(slotWorld[i]) < 0.05, `BuildingSlot${i} moved when standing at ${fmt(p)}`).toBe(true)
        }
        const ids = [AGENTS.parent, ...WORKERS]
        for (let i = 0; i < ids.length; i++) {
          const fw = figureObject(ids[i]).getTransform().getWorldPosition()
          expect(fw.distance(figureWorld[i]) < 0.5, `Figure_${ids[i]} moved ${fmt(figureWorld[i])} -> ${fmt(fw)} at ${fmt(p)}`).toBe(true)
        }
      }
    } finally {
      pin.release()
    }
    await sleep(300)

    // --- Pinch the API roof: open + waitlist file highlighted ----------------------------
    const apiSlot = buildingSlot(1)
    const marker = findChild(apiSlot, "RoofOpenMarker")
    const tagRoot = findSceneObjectByName("InteriorTagRoot")
    expect(main.isRoofOpen("api"), "API roof starts closed").toBe(false)

    await interactor.pinch("Roof", "BuildingSlot1")
    await waitUntil(() => main.isRoofOpen("api"), 2000, () => "API roof did not open")
    await sleep(300)
    expect(marker.enabled, "RoofOpenMarker enabled").toBe(true)
    expect(main.labels.isInteriorTagVisible(), "interior tag visible").toBe(true)
    expect(tagRoot.enabled, "InteriorTagRoot enabled").toBe(true)
    expect(main.labels.getInteriorTagActiveFile(), "highlighted file in tag").toBe(WAITLIST_FILE)
    expect(main.getHighlightedFile("api"), "highlighted file in state").toBe(WAITLIST_FILE)
    expect(main.isRoofOpen("web") || main.isRoofOpen("tests"), "other roofs closed").toBe(false)

    // --- Pinch it again: closed, tag hidden ----------------------------------------------
    await interactor.pinch("Roof", "BuildingSlot1")
    await waitUntil(() => !main.isRoofOpen("api"), 2000, () => "API roof did not close")
    await sleep(300)
    expect(marker.enabled, "RoofOpenMarker disabled").toBe(false)
    expect(main.labels.isInteriorTagVisible(), "interior tag hidden").toBe(false)
    expect(tagRoot.enabled, "InteriorTagRoot disabled").toBe(false)
    print("[TG-LEAF] c1 done")
  }
}
