/** Done criterion 3, dismiss path: close the card without answering -> the bubble comes back. */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {AGENTS, QUESTION, TGInteractor, getMain, startReplay} from "./ThinkingGlassesLeafHelpers"
import {bubbleShown, waitForRequest} from "./TGResolveScenarios"

@component
export class TGDismissCardScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await startReplay(interactor, main)
    await waitForRequest(main)

    await interactor.pinch("Bubble_" + AGENTS.api)
    await waitUntil(() => main.isCardOpen(), 2000, () => "card did not open on bubble pinch")
    expect(main.getCardQuestionText(), "card question").toBe(QUESTION)
    expect(main.isBubbleVisible(AGENTS.api), "bubble hidden while the card is open").toBe(false)

    await interactor.pinch("CloseButton")
    await waitUntil(() => !main.isCardOpen(), 2000, () => "card did not close on CloseButton")
    await sleep(200)
    expect(findSceneObjectByName("QuestionCardRoot").enabled, "QuestionCardRoot disabled").toBe(false)
    expect(bubbleShown(main), "bubble comes back after dismissing without answering").toBe(true)
    expect(main.isHandRaised(AGENTS.api), "hand still raised (question unanswered)").toBe(true)
    expect(main.getChimePlayCount(), "no second chime for the same question").toBe(1)
  }
}
