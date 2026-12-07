/**
 * Not a check: stages one city for a layout screenshot and leaves it on screen.
 * Each run shows the next stage (stored between runs):
 *   0 large-classic   this repo over the companion on 127.0.0.1:8799, Classic layout
 *   1 large-streets   the same city in the Streets layout
 *   2 large-nolabels  Streets, district name plates hidden
 *   3 small-classic   the waitlist Replay, Classic, once the API worker asks its question
 *   4 small-streets   the same in Streets
 *   5 worker-waiting  this repo in Streets with a worker on a roof in the busiest district, asking
 * Stages 0-2 and 5 need: node server.js --port 8799 --repo <this repo>.
 * The layout setting persists: pick Classic in Settings (or run c15) to go back.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, getMain, startReplay, waitFiguresSettled, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"

const STAGES = ["large-classic", "large-streets", "large-nolabels", "small-classic", "small-streets", "worker-waiting"]
const STAGE_KEY = "tg.layoutShowStage"
const BRIDGE = "127.0.0.1:8799"

@component
export class TGLayoutShowcaseScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const views = main.getViews()
    const send = (e: object) => main.injectEvent(JSON.stringify(e))

    const store = global.persistentStorageSystem.store
    const index = store.has(STAGE_KEY) ? store.getInt(STAGE_KEY) % STAGES.length : 0
    store.putInt(STAGE_KEY, index + 1)
    const stage = STAGES[index]
    const streets = stage !== "large-classic" && stage !== "small-classic"
    views.applySettings({sound: "mute", reducedEffects: false, theme: "classic", layout: streets ? "streets" : "classic"})
    print("[TG-LEAF] layout showcase stage " + stage)

    if (stage.indexOf("small") === 0) {
      await startReplay(interactor, main)
      await waitUntil(() => main.isBubbleVisible("worker-api"), 30000, () => "the API worker never asked")
      await sleep(1500)
    } else {
      main.goLiveAt(BRIDGE)
      await waitUntil(() => main.getDistrictCount() > 0 && main.hasParent(), 30000, () => `no live session from ${BRIDGE}`)
      await sleep(1500)
      if (stage === "large-nolabels") main.setLabelsHidden(true)
      if (stage === "worker-waiting") {
        // The busiest district: the one with the most buildings.
        const city = main.getCity()
        const plan = city.getStreetsPlan()
        let best = ""
        let most = -1
        const ids = ["assets-scripts", "assets-leaftests", "bridge-lib", "bridge-test"]
        for (const id of ids) {
          const n = plan ? plan.getBlocks(id).length : 0
          if (n > most) {
            most = n
            best = id
          }
        }
        const path = best === "assets-scripts" ? "Assets/Scripts/ThinkingGlassesCityController.ts" : ""
        send({type: "agent_spawn", agentId: "w-layout", role: "worker", label: "Layout worker", seq: 0})
        send({type: "agent_activity", agentId: "w-layout", building: best, action: "edit", path: path, file: path.split("/").pop(), seq: 0})
        await waitFiguresSettled(main, ["w-layout"], 10000)
        send({type: "input_request", requestId: "q-layout", agentId: "w-layout", question: "Keep the classic lots as the default?", options: ["Keep Classic", "Use Streets"], replyChannel: "lens", seq: 0})
        await waitUntil(() => main.isBubbleVisible("w-layout"), 3000, () => "no bubble")
        await sleep(1000)
      }
    }
    // Size of what the city draws, then the frame time over a settled window.
    let objects = 0
    let visuals = 0
    let vertices = 0
    const walk = (o: SceneObject) => {
      objects++
      const rmv = o.getComponent("Component.RenderMeshVisual") as RenderMeshVisual
      if (rmv && o.isEnabledInHierarchy && rmv.mesh) {
        visuals++
        vertices += rmv.mesh.extractVerticesForAttribute("position").length / 3
      }
      for (let i = 0; i < o.getChildrenCount(); i++) walk(o.getChild(i))
    }
    walk(findSceneObjectByName("CityRoot"))
    await sleep(6500)
    print("[TG-LEAF] layout showcase " + stage + ": CityRoot " + objects + " objects, " + visuals + " visible meshes, " +
      vertices + " vertices; " + main.getFrameStats())
  }
}
