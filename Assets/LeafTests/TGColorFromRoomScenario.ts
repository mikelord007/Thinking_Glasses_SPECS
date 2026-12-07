/**
 * Colour from the room, without a companion:
 *  - the Color control opens a card with one frozen picture of the room (in Lens Studio: the
 *    labelled sample room, real pixels);
 *  - sampling a point reads that patch's real colour (door, window: two different colours);
 *  - the object's name is spoken into the field; the card shows the colour, the target and
 *    the exact instruction;
 *  - one pinch confirms. With nothing to send it to, the card says so and shows the words
 *    to type (an honest handoff) instead of pretending it was sent;
 *  - when the session reports the instruction as sent, the card says so and steps aside, and
 *    the board confirms once the page's measured background matches the sampled colour.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, getMain, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"

function near(hex: string, target: string, tolerance: number): boolean {
  const a = parseInt(hex.replace("#", ""), 16)
  const b = parseInt(target.replace("#", ""), 16)
  for (let shift = 16; shift >= 0; shift -= 8) {
    if (Math.abs(((a >> shift) & 255) - ((b >> shift) & 255)) > tolerance) return false
  }
  return true
}

@component
export class TGColorFromRoomScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const views = main.getViews()
    const send = (e: object) => main.injectEvent(JSON.stringify(e))

    send({type: "session_start", provider: "claude", sessionId: "leaf-color", task: "Booking page", repo: "r", districts: [{id: "web", name: "web", path: "web", lot: 5, side: 2, files: [{path: "web/styles.css", name: "styles.css", plot: 0, tier: 2, lines: 50}]}], buildings: [], seq: 0})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})

    // --- Open the card: a frozen picture, nothing sampled yet ---------------------------------
    await interactor.pinch("DockColor")
    await waitUntil(() => views.getColorRows().length > 0, 3000, () => "colour card did not open")
    expect(views.getColorCard().hasImage(), "the card shows the room picture").toBe(true)
    expect(views.getSampledHex(), "nothing sampled yet").toBe("")
    expect(views.getColorCard().getButtonIds().join(","), "buttons").toBe("use,frame")

    // --- Real pixels: the door and the window are different colours ---------------------------
    // The door's middle rail is #8C6851 in the picture, the window pane #7FB7E6.
    views.sampleAt(0.6, 0.6875 - 0.02)
    await sleep(100)
    const window = views.getSampledHex()
    expect(near(window, "#7FB7E6", 10), `window pane sampled as ${window}`).toBe(true)
    views.sampleAt(141 / 768, 1 - 227 / 512)
    await sleep(100)
    const door = views.getSampledHex()
    expect(near(door, "#8C6851", 10), `door sampled as ${door}`).toBe(true)
    expect(door === window, "two places give two colours").toBe(false)

    // --- The object's name, by voice ------------------------------------------------------------
    await waitUntil(() => views.getColorCard().getField() !== null, 3000, () => "label field never initialised")
    views.getColorCard().getField()!.simulateVoiceResult("door", true)
    await sleep(300)
    const expected = `Change the page background to ${door}, sampled from the door.`
    let rows = views.getColorRows().join(" | ")
    expect(rows.indexOf(expected) >= 0, `the card shows the exact instruction (rows: ${rows})`).toBe(true)
    expect(rows.indexOf("page background") >= 0, "the card names the target").toBe(true)
    expect(views.getInstructionText(), "nothing is sent before the confirmation").toBe("")

    // --- One confirmation. Nothing to send it to: an honest handoff ---------------------------
    await interactor.pinch("ColorCardButton0")
    await sleep(300)
    expect(views.getInstructionText(), "instruction text").toBe(expected)
    expect(views.getInstructionState(), "with no companion it is handed back, not 'sent'").toBe("handoff")
    rows = views.getColorRows().join(" | ")
    expect(rows.indexOf("Not sent") >= 0, `the card says it was not sent (rows: ${rows})`).toBe(true)
    expect(rows.indexOf(expected) >= 0, "and shows the words to type").toBe(true)

    // --- The session reports it as sent: the card says so, then steps aside for the board -----
    send({type: "instruction_status", id: views.getInstructionId(), state: "sent", text: expected, detail: "Claude is starting on it.", seq: 0})
    await sleep(200)
    rows = views.getColorRows().join(" | ")
    expect(rows.indexOf("Sent to the parent agent") >= 0, `the card says sent (rows: ${rows})`).toBe(true)
    send({type: "preview_update", configured: true, status: "ok", version: 1, image: "/preview/1.png", pageUrl: "http://127.0.0.1:5173/", width: 960, height: 640, capturedAt: 1, error: "", selector: "body", background: "#f4efe6", seq: 0})
    await waitUntil(() => views.getColorRows().length === 0, 5000, () => "colour card stayed open after 'sent'")
    await waitUntil(() => views.getBoardStatus() !== "", 2000, () => "board did not open after the instruction was sent")
    expect(views.getBoardStatus().indexOf("as sampled"), "no match is claimed while the page still has its old colour").toBe(-1)

    // --- The page's measured background now matches -------------------------------------------
    send({type: "preview_update", configured: true, status: "ok", version: 2, image: "/preview/2.png", pageUrl: "http://127.0.0.1:5173/", width: 960, height: 640, capturedAt: 2, error: "", selector: "body", background: door.toLowerCase(), seq: 0})
    await sleep(200)
    expect(views.getBoardStatus().indexOf("Page background is now " + door + ", as sampled") >= 0, `board confirms the match (${views.getBoardStatus()})`).toBe(true)

    // --- A failed capture keeps the board and says why ----------------------------------------
    send({type: "preview_update", configured: true, status: "failed", version: 2, image: "/preview/2.png", pageUrl: "http://127.0.0.1:5173/", width: 960, height: 640, capturedAt: 2, error: "the dev server is not answering", selector: "body", background: door.toLowerCase(), seq: 0})
    await sleep(200)
    expect(views.getBoardStatus().indexOf("Capture failed: the dev server is not answering") >= 0, `board shows the failure (${views.getBoardStatus()})`).toBe(true)

    print(`[TG-LEAF] c8 done: door ${door}, window ${window}`)
  }
}
