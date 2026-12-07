/**
 * Showcase, not a check: opens "Show the agent" on the Preview's simulated room and stops on
 * one step of it, with the view stepped up to the card (same direction, ~55 cm away) so it
 * can be read. Each run shows the next step (stored between runs):
 *   0 mark      the picture, nothing marked yet
 *   1 words     a box marked, the words typed, measurements shown
 *   2 review    "Send this to the parent agent?"
 *   3 handoff   the bridge's long "Claude is idle..." detail after Send
 *   4 waiting   a state this Lens may not know yet ("waiting"), shown neutrally
 * The next scenario run resets the Lens.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {CameraPin, TGInteractor, getMain} from "./ThinkingGlassesLeafHelpers"
import {IDLE_DETAIL, SHOW_WORDS, openShowAgent, toReview} from "./TGShowAgentScenario"

const STAGES = ["mark", "words", "review", "handoff", "waiting"]
const STAGE_KEY = "tg.showAgentStage"

@component
export class ShowAgentReviewShowcase extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    const store = global.persistentStorageSystem.store
    const index = store.has(STAGE_KEY) ? store.getInt(STAGE_KEY) % STAGES.length : 0
    store.putInt(STAGE_KEY, index + 1)
    const stage = STAGES[index]
    const show = main.getViews().getShowAgent()

    if (stage === "mark") {
      await openShowAgent()
    } else if (stage === "words") {
      await openShowAgent()
      show.setBoxSize("M")
      show.markAt(0.5, 0.3)
      await waitUntil(() => show.getCard().getField() !== null, 3000, () => "field never initialised")
      show.getCard().getField()!.simulateVoiceResult(SHOW_WORDS, true)
      await sleep(1200)
    } else {
      await toReview(interactor)
      if (stage !== "review") {
        await interactor.pinch("ShowAgentCardButton0")
        await sleep(300)
        const id = show.getInstructionId()
        const status = stage === "handoff"
          ? {state: "handoff", detail: IDLE_DETAIL}
          : {state: "waiting", detail: "Saved. Claude gets it with the pictures when its next turn starts."}
        main.injectEvent(JSON.stringify({type: "instruction_status", id: id, text: SHOW_WORDS, seq: 0, ...status}))
        await sleep(300)
      }
    }
    const card = show.getCard().root.getTransform()
    const centre = card.getWorldPosition()
    const eye = main.camera.getSceneObject().getTransform().getWorldPosition()
    const pin = new CameraPin(this, main.camera)
    pin.set(centre, centre.add(eye.sub(centre).normalize().uniformScale(55)))
    print(`[TG-LEAF] show-agent-review ${stage}: ${show.getRows().join(" | ")} | lines ${show.getCard().getRowLineCounts().join(",")}`)
  }
}
