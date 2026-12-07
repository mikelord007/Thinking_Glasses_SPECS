/**
 * Done criterion 1 - "Replay: I can read the city from my chair."
 * Start Replay -> "Replay" label, one parent at the town square, three workers on their
 * Web / API / Tests districts; walk the camera around the desk and the city stays put; pinch the API
 * district -> neighbourhood open + waitlist file highlighted; pinch again -> closed.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {
  AGENTS,
  BUILDINGS,
  CameraPin,
  TGInteractor,
  WAITLIST_FILE,
  WORKERS,
  districtObject,
  figureObject,
  figureObjects,
  findChild,
  fmt,
  getMain,
  startReplay,
  toCityLocal,
  waitFiguresSettled,
} from "./ThinkingGlassesLeafHelpers"
import {parentSpotLocal} from "../Scripts/ThinkingGlassesStreetsLayout"

const BUILDING_NAMES = ["Web", "API", "Tests"]

@component
export class TGReadCityScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()

    // --- Start Replay through the real menu: launcher, Session, Start Replay ------------
    await startReplay(interactor, main)
    expect(main.getModeLabelText(), "mode label").toBe("Replay")

    // --- One parent at the town square, three workers at their own buildings -------------
    expect(main.hasParent(), "parent exists").toBe(true)
    expect(main.getWorkerCount(), "worker count").toBe(3)
    for (let i = 0; i < 3; i++) {
      expect(main.getAgentBuilding(WORKERS[i]), `${WORKERS[i]} building`).toBe(BUILDINGS[i])
    }
    // The older three-building replay is mapped onto three districts, each with its name plate.
    expect(main.getDistrictCount(), "district count").toBe(3)
    expect(main.labels.getDistrictLabelTexts().join(","), "district name plates").toBe(BUILDING_NAMES.join(","))
    expect(main.getBuildingCount() >= 8, "at least eight file buildings (" + main.getBuildingCount() + ")").toBe(true)
    const figs = figureObjects()
    expect(figs.length, "Figure_* objects under FiguresRoot").toBe(4)
    expect(figs.filter((f) => f.name === "Figure_" + AGENTS.parent).length, "exactly one parent figure").toBe(1)

    // A worker stands on the roof of the file it works on: on one of its own district's
    // blocks, and on that file's building.
    const plan = main.getCity().getStreetsPlan()
    const workerAtOwnBuilding = (i: number): string => {
      const local = toCityLocal(main.getAgentWorldPosition(WORKERS[i]))
      const blocks = plan.getBlocks(BUILDINGS[i])
      if (blocks.length === 0) return `${BUILDINGS[i]} has no blocks`
      const onOwnBlock = blocks.some((b) => {
        const r = plan.getGrid().blocks[b]
        return Math.abs(local.x - r.x) <= r.w / 2 + 0.1 && Math.abs(local.z - r.z) <= r.d / 2 + 0.1
      })
      if (!onOwnBlock) return `${WORKERS[i]} at ${fmt(local)} is not on a block of ${BUILDINGS[i]} (${blocks.join(",")})`
      const others = BUILDINGS.filter((id) => id !== BUILDINGS[i])
      for (const other of others) {
        if (plan.getBlocks(other).some((b) => {
          const r = plan.getGrid().blocks[b]
          return Math.abs(local.x - r.x) <= r.w / 2 && Math.abs(local.z - r.z) <= r.d / 2
        })) return `${WORKERS[i]} at ${fmt(local)} stands on ${other}'s land`
      }
      return ""
    }
    const placementProblems = (): string => {
      const p = toCityLocal(main.getAgentWorldPosition(AGENTS.parent))
      const squareLocal = parentSpotLocal()
      const dParent = Math.hypot(p.x - squareLocal.x, p.z - squareLocal.z)
      const issues: string[] = []
      if (dParent > 1.5) issues.push(`parent ${fmt(p)} is ${dParent.toFixed(2)} cm from the town square spot ${fmt(squareLocal)}`)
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
    const slotWorld = BUILDINGS.map((id) => districtObject(id).getTransform().getWorldPosition())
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
          const sw = districtObject(BUILDINGS[i]).getTransform().getWorldPosition()
          expect(sw.distance(slotWorld[i]) < 0.05, `District_${BUILDINGS[i]} moved when standing at ${fmt(p)}`).toBe(true)
        }
        const ids = [AGENTS.parent, ...WORKERS]
        for (let i = 0; i < ids.length; i++) {
          const fw = figureObject(ids[i]).getTransform().getWorldPosition()
          // The parent stays put; a worker may walk to another roof of its own district as the replay goes on.
          const b = i === 0 ? null : plan.getBounds(BUILDINGS[i - 1])
          const reach = b ? Math.hypot(b.x1 - b.x0, b.z1 - b.z0) : 0.5
          expect(fw.distance(figureWorld[i]) < reach, `Figure_${ids[i]} moved ${fmt(figureWorld[i])} -> ${fmt(fw)} at ${fmt(p)}`).toBe(true)
        }
      }
    } finally {
      pin.release()
    }
    await sleep(300)

    // --- Pinch the API district: open + waitlist file highlighted ----------------------------
    const marker = findChild(districtObject("api"), "FocusMarker")
    const tagRoot = findSceneObjectByName("InteriorTagRoot")
    expect(main.isDistrictOpen("api"), "API district starts closed").toBe(false)

    await interactor.pinch("Pick", "District_api")
    await waitUntil(() => main.isDistrictOpen("api"), 2000, () => "API district did not open")
    await sleep(300)
    expect(marker.enabled, "FocusMarker enabled").toBe(true)
    expect(findSceneObjectByName("FocusRoot").enabled, "enlarged neighbourhood shown").toBe(true)
    // Every file of the district is its own selectable building in the neighbourhood.
    await interactor.pinch("FocusFile_0", "FocusRoot")
    await sleep(200)
    expect(main.getSelectedFile() !== "", "a file building can be selected").toBe(true)
    expect(main.isDistrictOpen("api"), "selecting a file keeps the district open").toBe(true)
    expect(main.labels.isInteriorTagVisible(), "interior tag visible").toBe(true)
    expect(tagRoot.enabled, "InteriorTagRoot enabled").toBe(true)
    expect(main.labels.getInteriorTagActiveFile(), "highlighted file in tag").toBe(WAITLIST_FILE)
    expect(main.getHighlightedFile("api"), "highlighted file in state").toBe(WAITLIST_FILE)
    expect(main.isDistrictOpen("web") || main.isDistrictOpen("tests"), "other districts closed").toBe(false)

    // --- Pinch it again: closed, tag hidden ----------------------------------------------
    await interactor.pinch("Pick", "District_api")
    await waitUntil(() => !main.isDistrictOpen("api"), 2000, () => "API district did not close")
    await sleep(300)
    expect(marker.enabled, "FocusMarker disabled").toBe(false)
    expect(main.labels.isInteriorTagVisible(), "interior tag hidden").toBe(false)
    expect(tagRoot.enabled, "InteriorTagRoot disabled").toBe(false)
    print("[TG-LEAF] c1 done")
  }
}
