/**
 * Not a check: stages the head-locked menu for screenshots and leaves the view pinned there.
 * Each run shows the next stage (stored between runs):
 *   0 closed     seated, looking at the city, the waitlist Replay running, menu closed
 *   1 settings   looking straight ahead, the Settings card open in front
 *   2 web        looking straight ahead, the web board open in front
 *   3 open       the same as closed with the wheel open and Git pointed at (highlighted)
 *   4 away       turned away from the desk (left, a little up), wheel open
 *   5 session    seated, the Session card open
 *   6 overview   seated, the API worker's question up, menu closed (the city's front edge)
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {AGENTS, CameraPin, EYE_WORLD, MENU_ENTRY, TGInteractor, getMain, pinchMenu, startReplay, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"

const STAGES = ["closed", "settings", "web", "open", "away", "session", "overview"]
const STAGE_KEY = "tg.menuShowcaseStage"

@component
export class TGMenuShowcaseScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    main.getViews().applySettings({sound: "mute", reducedEffects: false, theme: "classic"})
    const store = global.persistentStorageSystem.store
    const index = store.has(STAGE_KEY) ? store.getInt(STAGE_KEY) % STAGES.length : 0
    store.putInt(STAGE_KEY, index + 1)
    const stage = STAGES[index]
    print("[TG-LEAF] menu showcase stage " + stage)

    const city = findSceneObjectByName("CityRoot").getTransform().getWorldPosition()
    // Seated: the eye looks at the city's centre.
    const pin = new CameraPin(this, main.camera)
    pin.set(city, EYE_WORLD)
    await sleep(500)
    await startReplay(interactor, main)
    const menu = main.getMenu()

    if (stage === "overview") {
      await waitUntil(() => main.isBubbleVisible(AGENTS.api), 30000, () => "the API worker never asked")
      await sleep(1500)
    } else if (stage === "open") {
      await interactor.pinch("MenuLauncher")
      await interactor.pointAt(MENU_ENTRY.git)
    } else if (stage === "away") {
      pin.set(EYE_WORLD.add(new vec3(-100, 10, 15)), EYE_WORLD)
      await sleep(1200)
      await interactor.pinch("MenuLauncher")
    } else if (stage === "session") {
      await pinchMenu(interactor, "session")
    } else if (stage === "settings" || stage === "web") {
      // Cards open in front of the wearer: look straight ahead (slightly down).
      pin.set(EYE_WORLD.add(new vec3(0, -8, -100)), EYE_WORLD)
      await sleep(600)
      await pinchMenu(interactor, stage)
    }
    await sleep(1200)
    print(`[TG-LEAF] menu showcase ${stage}: open ${menu.isOpen()}, session ${menu.isSessionOpen()}, highlighted "${menu.getHighlighted()}"`)
  }
}
