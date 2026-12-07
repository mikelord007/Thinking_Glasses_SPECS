/**
 * Not a check: stages the Enlarged (floor) city for a screenshot: Replay running, the API worker
 * asking, the view from the seat pinned on the map. Leaves the size on Enlarged (scenarios that
 * check things switch back to Compact when they start).
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {AGENTS, CameraPin, EYE_WORLD, TGInteractor, getMain, startReplay, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"

@component
export class TGEnlargedShowcaseScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    main.getViews().applySettings({sound: "mute", reducedEffects: false, theme: "classic", size: "compact"})
    await startReplay(interactor, main)
    main.setCitySizeSetting("enlarged")
    await sleep(800)
    // Standing (about 40 cm above the seated eye), looking at the map on the floor.
    const pin = new CameraPin(this, main.camera)
    pin.set(findSceneObjectByName("CityRoot").getTransform().getWorldPosition(), EYE_WORLD.add(new vec3(0, 40, 0)))
    await waitUntil(() => main.isBubbleVisible(AGENTS.api), 30000, () => "the API worker never asked")
    await sleep(1500)
    print(`[TG-LEAF] enlarged showcase: size ${main.getCity().getCitySize()}`)
  }
}
