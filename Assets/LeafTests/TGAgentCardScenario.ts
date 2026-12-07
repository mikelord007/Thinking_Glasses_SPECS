/**
 * The people in the city:
 *  - a working figure has a small activity chip ("Editing WaitlistForm.tsx"); a burst of
 *    activity changes it at most once per hold, and an unchanged chip recedes;
 *  - pinching the chip (or the figure) opens the agent's card: task, model, what it is doing;
 *  - an idle agent's card says what it did last;
 *  - a "?" bubble takes the chip's place.
 * The events are injected through the same path Replay and Live use.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, getMain, waitFiguresSettled, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"

@component
export class TGAgentCardScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const send = (e: object) => main.injectEvent(JSON.stringify(e))
    const act = (agentId: string, action: string, path: string, detail?: string) =>
      send({type: "agent_activity", agentId: agentId, building: path ? "web-src" : "square", action: action, path: path, file: path.split("/").pop(), detail: detail || "", seq: 0})

    const files = ["WaitlistForm.tsx", "App.tsx", "api.ts"].map((name, i) => ({path: "web/src/" + name, name: name, plot: i, tier: 2 + i, lines: 90}))
    send({type: "session_start", provider: "claude", sessionId: "leaf-agents", task: "Add a waitlist", repo: "r", districts: [{id: "web-src", name: "web/src", path: "web/src", lot: 5, side: 2, files: files}], buildings: [], seq: 0})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", task: "Add a waitlist", seq: 0})
    send({type: "agent_info", agentId: "parent", model: "claude-test-1", modelScope: "session", seq: 0})
    send({type: "agent_spawn", agentId: "w1", role: "worker", label: "Build the waitlist form", task: "Build the waitlist form", seq: 0})
    act("w1", "edit", "web/src/WaitlistForm.tsx")
    await waitFiguresSettled(main, ["w1"], 10000)

    // --- Activity chip ---------------------------------------------------------------------
    await waitUntil(() => main.getChipText("w1") === "Editing WaitlistForm.tsx", 3000, () => `chip reads "${main.getChipText("w1")}"`)
    expect(main.getChipText("parent"), "an idle parent has no chip").toBe("")

    // A burst: three activities within a moment. The chip changes once, then holds, then
    // shows the newest; the one in between never appears.
    const seen: string[] = []
    act("w1", "read", "web/src/App.tsx")
    await sleep(120)
    seen.push(main.getChipText("w1"))
    act("w1", "read", "web/src/api.ts")
    await sleep(120)
    seen.push(main.getChipText("w1"))
    act("w1", "run", "", "npm test -- waitlist")
    for (let i = 0; i < 12; i++) {
      await sleep(100)
      seen.push(main.getChipText("w1"))
    }
    expect(seen.indexOf("Reading api.ts"), `the middle of a burst is skipped (saw: ${seen.join(", ")})`).toBe(-1)
    expect(seen[0], "first change shows at once").toBe("Reading App.tsx")
    expect(seen[seen.length - 1], "the newest activity wins").toBe("Running tests")

    // --- Pinch the chip: the agent's card ---------------------------------------------------
    await interactor.pinch("Chip_w1")
    await waitUntil(() => main.getOpenAgent() === "w1", 2000, () => "agent card did not open from the chip")
    expect(main.getAgentCardTitle(), "card title is the task").toBe("Build the waitlist form")
    let rows = main.getAgentCardRows().join(" | ")
    expect(rows.indexOf("Model unavailable") >= 0, `model line says unavailable (rows: ${rows})`).toBe(true)
    expect(rows.indexOf("Running: npm test -- waitlist") >= 0, `summary says what runs (rows: ${rows})`).toBe(true)

    // The card follows the agent while it is open.
    act("w1", "edit", "web/src/WaitlistForm.tsx")
    await sleep(300)
    rows = main.getAgentCardRows().join(" | ")
    expect(rows.indexOf("Editing web/src/WaitlistForm.tsx") >= 0, `summary follows the agent (rows: ${rows})`).toBe(true)

    // Idle: the card says what it did last.
    send({type: "agent_activity", agentId: "w1", building: "web-src", action: "idle", seq: 0})
    await sleep(300)
    rows = main.getAgentCardRows().join(" | ")
    expect(rows.indexOf("Last: edited web/src/WaitlistForm.tsx") >= 0, `past activity shown (rows: ${rows})`).toBe(true)

    // --- Pinch the parent figure itself -----------------------------------------------------
    await interactor.pinch("FigurePick", "Figure_parent")
    await waitUntil(() => main.getOpenAgent() === "parent", 2000, () => "agent card did not open from the figure")
    rows = main.getAgentCardRows().join(" | ")
    expect(rows.indexOf("claude-test-1 (session default)") >= 0, `session model is labelled as such (rows: ${rows})`).toBe(true)
    await interactor.pinch("AgentCardClose")
    await waitUntil(() => main.getOpenAgent() === "", 2000, () => "agent card did not close")

    // --- A question takes the chip's place ---------------------------------------------------
    act("w1", "edit", "web/src/api.ts")
    await waitUntil(() => main.getChipText("w1") === "Editing api.ts", 3000, () => `chip reads "${main.getChipText("w1")}"`)
    send({type: "input_request", requestId: "q1", agentId: "w1", question: "Keep it?", options: ["Yes", "No"], seq: 0})
    await waitUntil(() => main.isBubbleVisible("w1"), 3000, () => "question bubble never appeared")
    await sleep(200)
    expect(main.getChipText("w1"), "chip hidden while the question bubble shows").toBe("")
    send({type: "resume", requestId: "q1", agentId: "w1", seq: 0})
    act("w1", "edit", "web/src/api.ts")
    await waitUntil(() => main.getChipText("w1") === "Editing api.ts", 3000, () => "chip did not return after the question")

    // --- An unchanged chip recedes -----------------------------------------------------------
    expect(main.isChipReceded("w1"), "fresh chip is not receded").toBe(false)
    await waitUntil(() => main.isChipReceded("w1"), 8000, () => "chip never receded")

    print("[TG-LEAF] c7 done")
  }
}
