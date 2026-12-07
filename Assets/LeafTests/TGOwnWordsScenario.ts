/**
 * Answering in your own words:
 *  - a question that takes free text shows the reply field and every option (here three);
 *  - words in the field are sent with one pinch on Send, and shown back with "Sent";
 *  - an option is still one pinch;
 *  - a question that takes no free text shows no reply field.
 * The events are injected through the same path Replay and Live use. Speech itself needs a
 * microphone, so the transcript is fed through UIKit's simulated speech result.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TextInputField} from "UIKit.lspkg/Scripts/Components/TextInputField/TextInputField"
import {TGInteractor, getMain, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"

const OPTIONS = ["Orbiting satellites", "Branching tree", "Side-by-side lanes"]

@component
export class TGOwnWordsScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const send = (e: object) => main.injectEvent(JSON.stringify(e))
    const card = main.questionCard
    const answers: string[] = []
    card.onAnswer.add((e) => answers.push(e.answer))

    const files = [{path: "src/a.ts", name: "a.ts", plot: 0, tier: 2, lines: 90}]
    send({type: "session_start", provider: "claude", sessionId: "leaf-words", task: "", repo: "r", districts: [{id: "src", name: "src", path: "src", lot: 0, side: 2, files: files}], buildings: [], seq: 0})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})

    // --- Own words -------------------------------------------------------------------------
    send({type: "input_request", requestId: "q1", agentId: "parent", question: "How should subagents be shown?", options: OPTIONS, replyChannel: "lens", freeText: true, seq: 0})
    await waitUntil(() => main.isBubbleVisible("parent"), 3000, () => "question bubble never appeared")
    await interactor.pinch("Bubble_parent")
    await waitUntil(() => main.isCardOpen(), 2000, () => "card did not open")
    await sleep(600)
    expect(card.takesFreeText(), "card takes free text").toBe(true)
    expect(card.getOptionCount(), "options on the card").toBe(3)
    expect(findSceneObjectByName("ReplyRow").enabled, "reply row shown").toBe(true)
    expect(findSceneObjectByName("AnswerButton2").enabled, "third option shown").toBe(true)

    // Send cannot be pinched while the field is empty.
    let emptySend = false
    try {
      await interactor.pinch("SendButton")
      emptySend = true
    } catch (e) {
      emptySend = false
    }
    await sleep(200)
    expect(emptySend && answers.length > 0, "Send on an empty field sent something").toBe(false)

    // Dictation, through UIKit's own speech path (no microphone in a test run).
    const field = findSceneObjectByName("ReplyField").getComponent(TextInputField.getTypeName()) as TextInputField
    field.setVoiceListening(true)
    await sleep(300)
    expect(card.isListening(), "listening after the microphone is switched on").toBe(true)
    field.simulateVoiceResult("Show them as", false)
    await sleep(200)
    field.simulateVoiceResult("Show them as  small moons", true)
    await waitUntil(() => card.getDraft().indexOf("small moons") >= 0, 4000, () => `dictated words never reached the field (draft "${card.getDraft()}")`)
    await sleep(300)
    await interactor.pinch("SendButton")
    await sleep(300)
    expect(answers.join("|"), "answer sent").toBe("Show them as small moons")
    // No bridge in this scenario: play its part.
    send({type: "input_ack", requestId: "q1", answer: "Show them as small moons", seq: 0})
    await waitUntil(() => main.getCardStatusText() === "Sent", 2000, () => "no 'Sent' after the acknowledgement")
    expect(card.getDraft(), "the sent words stay in the field").toBe("Show them as small moons")
    send({type: "resume", requestId: "q1", agentId: "parent", seq: 0})
    await waitUntil(() => !main.isCardOpen(), 4000, () => "card stayed open after resume")

    // --- An option is still one pinch on the card ----------------------------------------
    send({type: "input_request", requestId: "q2", agentId: "parent", question: "And the parent?", options: OPTIONS, replyChannel: "lens", freeText: true, seq: 0})
    await waitUntil(() => main.isBubbleVisible("parent"), 3000, () => "second bubble never appeared")
    await interactor.pinch("Bubble_parent")
    await waitUntil(() => main.isCardOpen(), 2000, () => "card did not open again")
    await sleep(600)
    expect(card.getDraft(), "field is empty for a new question").toBe("")
    await interactor.pinch("AnswerButton2")
    await sleep(300)
    expect(answers[answers.length - 1], "option answer").toBe(OPTIONS[2])
    send({type: "input_ack", requestId: "q2", answer: OPTIONS[2], seq: 0})
    send({type: "resume", requestId: "q2", agentId: "parent", seq: 0})
    await waitUntil(() => !main.isCardOpen(), 4000, () => "card stayed open after the second resume")

    // --- No free text: no reply field ----------------------------------------------------
    send({type: "input_request", requestId: "q3", agentId: "parent", question: "Ship it?", options: ["Yes", "No"], replyChannel: "lens", seq: 0})
    await waitUntil(() => main.isBubbleVisible("parent"), 3000, () => "third bubble never appeared")
    await interactor.pinch("Bubble_parent")
    await waitUntil(() => main.isCardOpen(), 2000, () => "card did not open a third time")
    await sleep(600)
    expect(card.takesFreeText(), "plain question takes no free text").toBe(false)
    expect(findSceneObjectByName("ReplyRow").enabled, "reply row hidden").toBe(false)

    await interactor.pinch("CloseButton")
    await waitUntil(() => !main.isCardOpen(), 2000, () => "card did not close")
    send({type: "resume", requestId: "q3", agentId: "parent", seq: 0})

    // Left open at the end so the card can be looked at: four options and a draft.
    send({type: "input_request", requestId: "q4", agentId: "parent", question: "For the AR view, how should subagents be shown relative to the main agent?", options: OPTIONS.concat(["Stacked floors"]), replyChannel: "lens", freeText: true, seq: 0})
    await waitUntil(() => main.isBubbleVisible("parent"), 3000, () => "fourth bubble never appeared")
    await interactor.pinch("Bubble_parent")
    await waitUntil(() => main.isCardOpen(), 2000, () => "card did not open a fourth time")
    await sleep(600)
    expect(card.getOptionCount(), "four options").toBe(4)
    card.setDraft("Show them as small moons around the parent")

    print("[TG-LEAF] c6 done")
  }
}
