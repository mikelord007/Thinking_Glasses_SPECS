/**
 * Talk to any agent from its card (no companion; the bridge's answers are injected):
 *  - a worker's card has a Talk button; Talk opens a compose card in its place;
 *  - words come in through the field (the same dictation hook Show agent's scenario uses);
 *  - Send builds one `instruction` naming that worker's agentId, with the words and nothing else;
 *  - with no companion it says plainly that nothing was sent (Replay is a script);
 *  - the bridge's `waiting` shows as saved (pending, not failed) with its detail, then `sent`
 *    with the routing detail ("Given to the parent to pass on to …"), wrapped at row size;
 *  - a state this Lens does not know is shown neutrally;
 *  - an agent with a pending "?" offers its question first, Talk second;
 *  - the parent's Talk names agentId "parent";
 *  - a worker that finishes while the card is open can still be addressed.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, getMain, waitFiguresSettled, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"
import {InstructionMessage} from "../Scripts/ThinkingGlassesProtocol"
import {REPLAY_NOT_SENT, ThinkingGlassesTalkToAgent} from "../Scripts/ThinkingGlassesTalkToAgent"

const WORKER = "w-tests"
const WORKER_LABEL = "Tests"
const WORDS_WORKER = "Also cover the case where the waitlist is empty."
const WORDS_PARENT = "Pause the API worker until I have looked at the schema."
const WORDS_DONE = "Thanks, please summarise what you changed."
const WAIT_DETAIL_WORKER =
  "Saved. Claude is idle, so it will be given to the parent to pass on to Tests when the next turn starts."
const SENT_DETAIL_WORKER =
  "Given to the parent to pass on to Tests (only the parent can message a running subagent). Claude is starting on it."
const WAIT_DETAIL_PARENT = "Saved. Claude gets it with the next prompt typed in its terminal."
const SENT_DETAIL_PARENT = "Claude is starting on it."
const DONE_DETAIL = "Tests has finished and cannot take messages, so it went to the parent instead. Claude is starting on it."

@component
export class TGTalkToAgentScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const talk = main.getTalk()
    const send = (e: object) => main.injectEvent(JSON.stringify(e))
    const status = (id: string, state: string, text: string, detail: string) =>
      send({type: "instruction_status", id: id, state: state, text: text, detail: detail, seq: 0})
    const rows = () => talk.getRows().join(" | ")

    const files = [{path: "tests/waitlist.test.ts", name: "waitlist.test.ts", plot: 0, tier: 2, lines: 80}]
    send({type: "session_start", provider: "claude", sessionId: "leaf-talk", task: "Add a waitlist", repo: "r", districts: [{id: "tests", name: "tests", path: "tests", lot: 4, side: 2, files: files}], buildings: [], seq: 0})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", task: "Add a waitlist", seq: 0})
    send({type: "agent_spawn", agentId: WORKER, role: "worker", label: WORKER_LABEL, task: "Write the waitlist tests", seq: 0})
    send({type: "agent_activity", agentId: WORKER, building: "tests", action: "edit", path: files[0].path, file: files[0].name, seq: 0})
    await waitFiguresSettled(main, [WORKER], 10000)

    // --- A worker's card: Talk ------------------------------------------------------------------
    await interactor.pinch("FigurePick", "Figure_" + WORKER)
    await waitUntil(() => main.getOpenAgent() === WORKER, 2000, () => "the worker's card did not open")
    expect(main.getAgentCardButtons().join(","), "a worker with no question offers Talk").toBe("talk")
    await interactor.pinch("AgentCardButton0")
    await waitUntil(() => talk.getStep() === "compose", 2000, () => "Talk did not open its compose step")
    expect(talk.getAgentId(), "the Talk card is for that worker").toBe(WORKER)
    expect(main.getOpenAgent(), "the Talk card takes the agent card's place").toBe("")
    expect(talk.getTitle(), "title names the worker").toBe("Talk to " + WORKER_LABEL)
    expect(talk.getInstructionId(), "nothing sent before Send").toBe("")

    let msg = await say(talk, interactor, WORDS_WORKER)
    expect(msg.type, "type").toBe("instruction")
    expect(msg.agentId, "addressed to the worker").toBe(WORKER)
    expect(msg.text, "the wearer's words").toBe(WORDS_WORKER)
    expect(msg.attachments === undefined && msg.context === undefined, "words only: no pictures, no context").toBe(true)
    expect(Object.keys(msg).sort().join(","), "only contract fields").toBe("agentId,id,text,type")

    // --- No companion: honest ---------------------------------------------------------------------
    expect(talk.getInstructionState(), "nothing left the glasses").toBe("not_sent")
    expect(rows().indexOf("Not sent") >= 0 && rows().indexOf(REPLAY_NOT_SENT) >= 0, `says Replay sent nothing (${rows()})`).toBe(true)

    // --- The bridge: waiting (pending, not failed), then sent, each with its detail ------------------
    status(msg.id, "waiting", WORDS_WORKER, WAIT_DETAIL_WORKER)
    await sleep(200)
    expect(talk.getInstructionState(), "waiting kept").toBe("waiting")
    expect(talk.getRows()[0], "waiting reads as saved").toBe("Saved: the agent gets it at the next opportunity")
    expect(rows().indexOf(WAIT_DETAIL_WORKER) >= 0 && rows().indexOf("did not take it") < 0, `waiting shows its detail, not a failure (${rows()})`).toBe(true)

    status(msg.id, "sent", WORDS_WORKER, SENT_DETAIL_WORKER)
    await sleep(200)
    expect(talk.getInstructionState(), "sent kept").toBe("sent")
    expect(talk.getRows()[0], "a worker's sent does not claim where it went").toBe("Sent")
    const detailRow = talk.getRows().indexOf(SENT_DETAIL_WORKER)
    expect(detailRow >= 0, `the routing detail is shown whole (${rows()})`).toBe(true)
    const lines = talk.getCard().getRowLineCounts()
    expect(lines[detailRow] >= 2, `the routing detail wraps at row size, not small print (${lines.join(",")})`).toBe(true)

    status(msg.id, "parked", WORDS_WORKER, "Parked until the session is back.")
    await sleep(200)
    expect(rows().indexOf("Parked until the session is back.") >= 0 && rows().indexOf("did not take it") < 0, `an unknown state is shown neutrally (${rows()})`).toBe(true)
    await interactor.pinch("TalkCardButton1") // Close
    await waitUntil(() => !talk.isOpen(), 2000, () => "Talk card did not close")

    // --- A pending "?" keeps its question first ----------------------------------------------------------
    send({type: "input_request", requestId: "q-talk", agentId: WORKER, question: "Snapshot or assertions?", options: ["Snapshot", "Assertions"], seq: 0})
    await waitUntil(() => main.isBubbleVisible(WORKER), 3000, () => "question bubble never appeared")
    await interactor.pinch("FigurePick", "Figure_" + WORKER)
    await waitUntil(() => main.getOpenAgent() === WORKER, 2000, () => "the asking worker's card did not open")
    expect(main.getAgentCardButtons().join(","), "question first, Talk second").toBe("question,talk")
    await interactor.pinch("AgentCardButton0")
    await waitUntil(() => main.isCardOpen(), 2000, () => "See question did not open the question card")
    expect(main.getCardQuestionText().indexOf("Snapshot or assertions?") >= 0, "the worker's question").toBe(true)
    send({type: "resume", requestId: "q-talk", agentId: WORKER, seq: 0})
    await sleep(300)

    // --- The parent: agentId "parent" ------------------------------------------------------------------
    await interactor.pinch("FigurePick", "Figure_parent")
    await waitUntil(() => main.getOpenAgent() === "parent", 3000, () => "the parent's card did not open")
    expect(main.getAgentCardButtons().join(","), "the parent offers Talk").toBe("talk")
    await interactor.pinch("AgentCardButton0")
    await waitUntil(() => talk.getStep() === "compose" && talk.getAgentId() === "parent", 2000, () => "Talk did not open for the parent")
    expect(talk.getTitle(), "title").toBe("Talk to the parent agent")
    msg = await say(talk, interactor, WORDS_PARENT)
    expect(msg.agentId, "addressed to the parent").toBe("parent")
    expect(msg.text, "the words").toBe(WORDS_PARENT)
    status(msg.id, "waiting", WORDS_PARENT, WAIT_DETAIL_PARENT)
    await sleep(200)
    expect(talk.getRows()[0], "parent waiting").toBe("Saved: the agent gets it at the next opportunity")
    expect(rows().indexOf(WAIT_DETAIL_PARENT) >= 0, `parent waiting detail (${rows()})`).toBe(true)
    status(msg.id, "sent", WORDS_PARENT, SENT_DETAIL_PARENT)
    await sleep(200)
    expect(talk.getRows()[0], "parent sent").toBe("Sent to the parent agent")
    expect(rows().indexOf(SENT_DETAIL_PARENT) >= 0, `parent sent detail (${rows()})`).toBe(true)

    // --- A worker that finishes while its Talk card is open can still be addressed ----------------------------
    await interactor.pinch("TalkCardButton0") // New message
    await sleep(200)
    expect(talk.getStep(), "New message goes back to compose").toBe("compose")
    await interactor.pinch("TalkCardButton1") // Cancel
    await interactor.pinch("FigurePick", "Figure_" + WORKER)
    await waitUntil(() => main.getOpenAgent() === WORKER, 2000, () => "the worker's card did not open again")
    await interactor.pinch("AgentCardButton0")
    await waitUntil(() => talk.getStep() === "compose" && talk.getAgentId() === WORKER, 2000, () => "Talk did not open for the worker")
    send({type: "agent_done", agentId: WORKER, outcome: "success", seq: 0})
    await sleep(300)
    expect(talk.isOpen(), "the Talk card stays open when its worker finishes").toBe(true)
    expect(rows().indexOf("It has finished") >= 0, `says it has finished (${rows()})`).toBe(true)
    msg = await say(talk, interactor, WORDS_DONE)
    expect(msg.agentId, "still addressed to the finished worker (the bridge re-routes)").toBe(WORKER)
    status(msg.id, "sent", WORDS_DONE, DONE_DETAIL)
    await sleep(200)
    expect(rows().indexOf(DONE_DETAIL) >= 0, `the bridge's re-routing is shown (${rows()})`).toBe(true)

    print("[TG-LEAF] c18 done")
  }
}

/** Dictate `words` into the Talk field (the Show-agent test hook) and pinch Send; the message built. */
async function say(talk: ThinkingGlassesTalkToAgent, interactor: TGInteractor, words: string): Promise<InstructionMessage> {
  await waitUntil(() => talk.getCard().getField() !== null, 3000, () => "Talk field never initialised")
  const before = talk.getInstructionId()
  talk.getCard().getField()!.simulateVoiceResult(words, true)
  await sleep(300)
  expect(talk.getRows().join(" | ").indexOf("Send gives it exactly these words") >= 0, `compose sees the words (${talk.getRows().join(" | ")})`).toBe(true)
  await interactor.pinch("TalkCardButton0") // Send
  await waitUntil(() => talk.getInstructionId() !== before, 2000, () => "Send built no instruction")
  expect(talk.getStep(), "status step after Send").toBe("status")
  return talk.getLastMessage() as InstructionMessage
}
