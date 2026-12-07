/**
 * Showcase, not a check: opens "Show the agent" on the Preview's simulated room, marks the
 * ground, says a question and stops on the review step. Once the picture is taken, the view
 * steps up to the card (same direction, ~55 cm away) and stays there so it can be read; the
 * next scenario run resets the Lens.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {sleep} from "Leaf.lspkg/Utils/common/Utils"
import {CameraPin, TGInteractor, getMain} from "./ThinkingGlassesLeafHelpers"
import {toReview} from "./TGShowAgentScenario"

@component
export class ShowAgentReviewShowcase extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const show = await toReview(new TGInteractor())
    const card = show.getCard().root.getTransform()
    const centre = card.getWorldPosition()
    const eye = main.camera.getSceneObject().getTransform().getWorldPosition()
    const pin = new CameraPin(this, main.camera)
    pin.set(centre, centre.add(eye.sub(centre).normalize().uniformScale(55)))
    print(`[TG-LEAF] show-agent-review: ${show.getRows().join(" | ")}`)
  }
}
