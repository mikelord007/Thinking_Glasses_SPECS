/**
 * Done criterion 3 - "Replay: I can resolve the question with two clicks."
 *  - TGResolveTwoClicksScenario: API roof open -> request -> pinch Bubble_worker-api (roof detail
 *    closes, card shows the waitlist question) -> pinch "Ask them to confirm" -> "Sent" -> card
 *    closes with the hand STILL raised -> hand lowers at the resume event, bubble gone.
 *  - TGDismissCardScenario: pinch the bubble, close the card without answering -> bubble returns.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {ThinkingGlassesMain} from "../Scripts/ThinkingGlassesMain"
import {
  AGENTS,
  ANSWER_CONFIRM,
  QUESTION,
  TGInteractor,
  bubbleObject,
  districtObject,
  figureObject,
  findChild,
  getMain,
  startReplay,
} from "./ThinkingGlassesLeafHelpers"

export function collectTexts(obj: SceneObject, out: string[]): void {
  const t = obj.getComponent("Component.Text") as Text
  if (t && !isNull(t)) out.push(t.text)
  for (let i = 0; i < obj.getChildrenCount(); i++) collectTexts(obj.getChild(i), out)
}

export function handMarkerEnabled(): boolean {
  const marker = findChild(figureObject(AGENTS.api), "HandRaised")
  return marker !== null && marker.enabled
}

export function bubbleShown(main: ThinkingGlassesMain): boolean {
  const b = bubbleObject(AGENTS.api)
  return main.isBubbleVisible(AGENTS.api) && b !== null && b.enabled
}

export async function waitForRequest(main: ThinkingGlassesMain): Promise<void> {
  await waitUntil(() => bubbleShown(main), 15000, () => "Bubble_worker-api never appeared")
  expect(main.isHandRaised(AGENTS.api), "API worker hand raised with the request").toBe(true)
  expect(handMarkerEnabled(), "HandRaised marker enabled").toBe(true)
  expect(main.getChimePlayCount(), "one chime for the request").toBe(1)
}

@component
export class TGResolveTwoClicksScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await startReplay(interactor, main)
    await sleep(1500)

    // Open the API district first, so the bubble pinch has a detail to close.
    await interactor.pinch("Pick", "District_api")
    await waitUntil(() => main.isDistrictOpen("api"), 2000, () => "API district did not open")
    expect(main.labels.isInteriorTagVisible(), "interior tag visible before the request").toBe(true)

    await waitForRequest(main)
    expect(main.isDistrictOpen("api"), "district stays open when the request arrives").toBe(true)

    // Click 1: the bubble.
    await interactor.pinch("Bubble_" + AGENTS.api)
    await waitUntil(() => main.isCardOpen(), 2000, () => "card did not open on bubble pinch")
    await sleep(200)
    const marker = findChild(districtObject("api"), "FocusMarker")
    expect(main.isDistrictOpen("api"), "district detail closed by the bubble pinch").toBe(false)
    expect(marker.enabled, "FocusMarker disabled").toBe(false)
    expect(main.labels.isInteriorTagVisible(), "interior tag hidden").toBe(false)
    expect(findSceneObjectByName("InteriorTagRoot").enabled, "InteriorTagRoot disabled").toBe(false)
    expect(findSceneObjectByName("QuestionCardRoot").enabled, "QuestionCardRoot enabled").toBe(true)
    expect(main.getCardQuestionText(), "card question").toBe(QUESTION)
    expect(main.getCardStatusText(), "no status before answering").toBe("")

    const answerTexts: string[] = []
    collectTexts(findSceneObjectByName("AnswerButton0"), answerTexts)
    expect(answerTexts.indexOf(ANSWER_CONFIRM) >= 0, `AnswerButton0 reads "${ANSWER_CONFIRM}" (texts: ${answerTexts.join(" | ")})`).toBe(true)

    // Click 2: "Ask them to confirm".
    await interactor.pinch("AnswerButton0")
    await waitUntil(() => main.getCardStatusText() === "Sent", 3000, () => `status never became "Sent" (was "${main.getCardStatusText()}")`)
    const tSent = getTime()
    expect(main.isCardOpen(), "card still open while showing Sent").toBe(true)
    expect(main.isHandRaised(AGENTS.api), "hand still raised at Sent").toBe(true)

    await waitUntil(() => !main.isCardOpen(), 3000, () => "card did not close after Sent")
    expect(findSceneObjectByName("QuestionCardRoot").enabled, "QuestionCardRoot disabled").toBe(false)
    expect(main.isHandRaised(AGENTS.api), "hand STILL raised after the card closed (before resume)").toBe(true)
    expect(handMarkerEnabled(), "HandRaised marker still enabled after the card closed").toBe(true)

    await waitUntil(() => !main.isHandRaised(AGENTS.api), 6000, () => "hand never lowered")
    const lowerAfter = getTime() - tSent
    print(`[TG-LEAF] c3 hand lowered ${lowerAfter.toFixed(2)} s after "Sent"`)
    expect(lowerAfter > 2.0 && lowerAfter < 3.5, `hand lowered at the resume event ~2.5 s after Sent (was ${lowerAfter.toFixed(2)} s)`).toBe(true)
    await sleep(200)
    expect(handMarkerEnabled(), "HandRaised marker disabled").toBe(false)
    expect(main.isBubbleVisible(AGENTS.api), "bubble gone").toBe(false)
    const b = bubbleObject(AGENTS.api)
    expect(b === null || !b.enabled, "Bubble_worker-api removed or disabled").toBe(true)
    expect(main.isCardOpen(), "card stays closed").toBe(false)
    expect(main.getAgentBuilding(AGENTS.api), "API worker back at work in the API building").toBe("api")
  }
}
