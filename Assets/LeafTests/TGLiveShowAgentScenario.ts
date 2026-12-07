/**
 * LIVE: needs the companion on 127.0.0.1:8799 with a Claude Code session reporting to it
 * (hooks on port 8799), started with --claude-hold-stop so a finished turn waits for the
 * Lens; see bridge/README.md. Not part of the self-contained regression set.
 *
 * Nothing injected: go Live, wait for the Claude session to report in, open "Show agent",
 * freeze the Preview's real simulated-room camera frame, mark a box, ask in words, Review,
 * Send. The bridge saves the frame and crop in the agent's project and hands the session the
 * paths; the Lens waits for the bridge's instruction_status "sent" and shows its detail.
 * What the agent then does with the pictures is checked outside the Lens.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, getMain, waitForMainStarted, pinchMenu} from "./ThinkingGlassesLeafHelpers"

const BRIDGE = "127.0.0.1:8799"
const WORDS = "What do you see inside the box I marked, and what colour is it? Write one sentence into room-answer.txt"
/** Where the box goes (0..1 of the picture, v up): the left side of the wooden arches at the far end of the simulated plaza. */
const MARK_U = 0.36
const MARK_V = 0.91

@component
export class TGLiveShowAgentScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const show = main.getViews().getShowAgent()

    main.goLiveAt(BRIDGE)
    await waitUntil(() => main.getSessionProvider() === "claude" && main.hasParent(), 90000, () => `no Claude session from ${BRIDGE} (provider: "${main.getSessionProvider()}", label: ${main.getModeLabelText()})`)
    // SessionStart comes before the first prompt: until the turn has begun, Claude is idle and
    // an instruction is (rightly) handed back. Once it has, it is queued or taken at the held Stop.
    await waitUntil(() => main.getAgentActivityCount("parent") > 0, 60000, () => "the Claude session never started its first turn")
    print(`[TG-LIVE] claude session working: ${main.getDistrictCount()} districts, ${main.getBuildingCount()} buildings`)

    // --- The real simulated-room frame, a box, the words -----------------------------------------
    await pinchMenu(interactor, "show")
    await waitUntil(() => show.isPictureReady(), 5000, () => `no picture (rows: ${show.getRows().join(" | ")})`)
    expect(show.isPictureFromCamera(), "the Preview's camera gave the picture").toBe(true)
    show.setBoxSize("M")
    show.markAt(MARK_U, MARK_V)
    await waitUntil(() => {
      const m = show.getMeasurement()
      return !!m && !m.surfacePending && m.notes.join(" ").indexOf("Measuring depth") < 0
    }, 6000, () => `measurement never settled (rows: ${show.getRows().join(" | ")})`)
    const m = show.getMeasurement()!
    print(`[TG-LIVE] marked ${m.hex}, ${m.distanceCm} cm, ${m.widthCm} x ${m.heightCm} cm, ${m.surface}, notes: ${m.notes.join("; ")}`)
    await waitUntil(() => show.getCard().getField() !== null, 3000, () => "field never initialised")
    show.getCard().getField()!.simulateVoiceResult(WORDS, true)
    await sleep(300)
    await interactor.pinch("ShowAgentCardButton0") // Review
    await waitUntil(() => show.isDraftReady(), 5000, () => "picture never prepared")
    print(`[TG-LIVE] review: ${show.getRows().join(" | ")}`)

    // --- Send; the bridge says what became of it ------------------------------------------------
    await interactor.pinch("ShowAgentCardButton0") // Send
    const msg = show.getLastMessage()!
    print(`[TG-LIVE] sent ${msg.id}: ${(msg.attachments || []).map((a) => `${a.kind} ${a.width}x${a.height}`).join(", ")} | ${JSON.stringify(msg.context)}`)
    await waitUntil(() => ["sent", "handoff", "failed"].indexOf(show.getInstructionState()) >= 0, 240000, () => `never sent (state: ${show.getInstructionState()} | ${show.getRows().join(" | ")})`)
    const state = show.getInstructionState()
    const rows = show.getRows().join(" | ")
    print(`[TG-LIVE] instruction ${msg.id} -> ${state} | ${rows}`)
    expect(state, `the agent took the instruction (${rows})`).toBe("sent")
    expect(rows.indexOf("2 pictures") >= 0, `the bridge's detail names the pictures (${rows})`).toBe(true)
    await sleep(3000) // keep the card in view; the Lens stays connected while Claude starts
    print("[TG-LIVE] live-show-agent done")
  }
}
