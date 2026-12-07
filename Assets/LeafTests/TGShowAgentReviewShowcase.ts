/**
 * Showcase, not a check: opens "Show the agent" on the Preview's simulated room and stops on
 * one step of it, with the view stepped up to the card (same direction, ~55 cm away) so it
 * can be read. Each run shows the next step (stored between runs):
 *   0 picture   the frozen picture, the empty words field, Send (disabled) and Retake
 *   1 words     the words typed, Send ready
 *   2 handoff   the bridge's long "Claude is idle..." detail after Send
 *   3 waiting   a state this Lens may not know yet ("waiting"), shown neutrally
 * The next scenario run resets the Lens.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {sleep} from "Leaf.lspkg/Utils/common/Utils"
import {CameraPin, TGInteractor, getMain} from "./ThinkingGlassesLeafHelpers"
import {IDLE_DETAIL, SHOW_WORDS, openShowAgent, withWords} from "./TGShowAgentScenario"

const STAGES = ["picture", "words", "handoff", "waiting"]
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

    if (stage === "picture") {
      await openShowAgent()
    } else {
      await withWords()
      await sleep(900)
      if (stage !== "words") {
        await interactor.pinch("ShowAgentCardButton0") // Send
        await sleep(300)
        const id = show.getInstructionId()
        const status = stage === "handoff"
          ? {state: "handoff", detail: IDLE_DETAIL}
          : {state: "waiting", detail: "Saved. Claude gets it with the picture when its next turn starts."}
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
