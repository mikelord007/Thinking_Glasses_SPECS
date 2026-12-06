/** Done criterion 2, pass (b): turn to the city -> the arrow disappears as soon as the bubble is in view. */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {findSceneObjectByName, nextFrame, sleep} from "Leaf.lspkg/Utils/common/Utils"
import {isWorldPointInView} from "./ThinkingGlassesLeafHelpers"
import {bubbleCenter, expectBubbleAtWorker, laptopWorld, lookAwayUntilRequest} from "./TGLookAwayScenarios"

@component
export class TGLookAwayTurnScenario extends Scenario {
  async run(): Promise<void> {
    const ctx = await lookAwayUntilRequest(this)
    const main = ctx.main
    try {
      await sleep(500)
      expect(main.isArrowVisible(), "arrow still visible before turning").toBe(true)

      // Turn toward the city: aim straight at the bubble.
      ctx.pin.set(bubbleCenter())
      const tTurn = getTime()
      let frames = 0
      while (main.isArrowVisible() && frames < 30) {
        await nextFrame()
        frames++
      }
      const hideSec = getTime() - tTurn
      print(`[TG-LEAF] c2b arrow hidden ${frames} frames (${hideSec.toFixed(3)} s) after the bubble came into view`)
      expect(isWorldPointInView(main.camera, bubbleCenter()), "bubble in view after turning").toBe(true)
      expect(main.isArrowVisible(), "arrow hidden once the bubble is in view").toBe(false)
      expect(frames <= 3, `arrow hid within 3 frames (took ${frames})`).toBe(true)
      expect(findSceneObjectByName("OffscreenArrowRoot").enabled, "OffscreenArrowRoot disabled").toBe(false)
      expect(main.getChimePlayCount(), "still exactly one chime").toBe(1)
      expectBubbleAtWorker(main, "after turning to the city")

      // Looking away again does not re-raise the arrow or the chime for the same question.
      ctx.pin.set(laptopWorld())
      await sleep(1000)
      expect(main.isArrowVisible(), "arrow does not return for the same question").toBe(false)
      expect(main.getChimePlayCount(), "no second chime for the same question").toBe(1)
    } finally {
      ctx.pin.release()
    }
  }
}
