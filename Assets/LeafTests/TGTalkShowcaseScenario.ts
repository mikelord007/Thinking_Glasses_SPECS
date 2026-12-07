/**
 * Not a check: stages Talk for screenshots and leaves the view pinned there.
 * Each run shows the next stage (stored between runs):
 *   0 card     seated, Replay running, the API worker asking; its agent card open (See question + Talk)
 *   1 compose  the Talk card for the API worker with words dictated, ready to Send
 *   2 status   after Send, the bridge's "sent" with its routing detail
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {AGENTS, CameraPin, EYE_WORLD, TGInteractor, getMain, startReplay, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"

const STAGES = ["card", "compose", "status"]
const STAGE_KEY = "tg.talkShowcaseStage"
const WORDS = "Keep the old endpoint working until the web form ships."
const DETAIL =
  "Given to the parent to pass on to API (only the parent can message a running subagent). Claude is starting on it."

@component
export class TGTalkShowcaseScenario extends Scenario {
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
    print("[TG-LEAF] talk showcase stage " + stage)

    const city = findSceneObjectByName("CityRoot").getTransform().getWorldPosition()
    const pin = new CameraPin(this, main.camera)
    pin.set(city, EYE_WORLD)
    await sleep(500)
    await startReplay(interactor, main)
    await waitUntil(() => main.isBubbleVisible(AGENTS.api), 30000, () => "the API worker never asked")
    await sleep(1000)
    await interactor.pinch("FigurePick", "Figure_" + AGENTS.api)
    await waitUntil(() => main.getOpenAgent() === AGENTS.api, 2000, () => "the API worker's card did not open")
    const talk = main.getTalk()

    if (stage !== "card") {
      await interactor.pinch("AgentCardButton1") // Talk (See question is first while it asks)
      await waitUntil(() => talk.getStep() === "compose", 2000, () => "Talk did not open")
      await waitUntil(() => talk.getCard().getField() !== null, 3000, () => "Talk field never initialised")
      talk.getCard().getField()!.simulateVoiceResult(WORDS, true)
      await sleep(400)
      if (stage === "status") {
        await interactor.pinch("TalkCardButton0") // Send
        const msg = talk.getLastMessage()
        if (msg) main.injectEvent(JSON.stringify({type: "instruction_status", id: msg.id, state: "sent", text: WORDS, detail: DETAIL, seq: 0}))
      }
    }
    await sleep(1200)
    print(`[TG-LEAF] talk showcase ${stage}: step "${talk.getStep()}", rows ${talk.getRows().join(" | ")}, agent buttons ${main.getAgentCardButtons().join(",")}`)
  }
}
