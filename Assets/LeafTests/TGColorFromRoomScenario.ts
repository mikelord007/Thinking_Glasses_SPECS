/**
 * Colour from the room, through "Show the agent", without a companion:
 *  - the dock's "Show agent" control opens the card with a frozen picture (the Preview's camera);
 *    the test then puts the labelled sample room in its place (known pixels);
 *  - marking a box reads the average colour of that box (window pane, door panel: two colours).
 *    A sample picture is not a camera frame, so nothing but its colour is measured;
 *  - the object's name is spoken into the field; "Page colour" builds the page-background
 *    sentence and the review shows it before anything is sent;
 *  - one pinch on Send. With nothing to send it to, the card says so and shows the words to
 *    type (an honest handoff) instead of pretending it was sent;
 *  - when the session reports it as sent, the card says so and steps aside, and the board
 *    confirms once the page's measured background matches the colour.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, getMain, waitForMainStarted, pinchMenu} from "./ThinkingGlassesLeafHelpers"

const roomFixture = requireAsset("../Textures/RoomFixture.png") as Texture

/** Fixture colours (flat pixel art): the right window pane and the door's lower panel. */
const WINDOW = "#7FB7E6"
const DOOR_PANEL = "#7D5B45"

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
    const show = views.getShowAgent()
    const send = (e: object) => main.injectEvent(JSON.stringify(e))

    send({type: "session_start", provider: "claude", sessionId: "leaf-color", task: "Booking page", repo: "r", districts: [{id: "web", name: "web", path: "web", lot: 5, side: 2, files: [{path: "web/styles.css", name: "styles.css", plot: 0, tier: 2, lines: 50}]}], buildings: [], seq: 0})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})

    // --- Open the card: a frozen picture, nothing marked yet ---------------------------------
    await pinchMenu(interactor, "show")
    await waitUntil(() => show.isPictureReady(), 5000, () => `no picture (rows: ${show.getRows().join(" | ")})`)
    expect(show.getCard().hasImage(), "the card shows the picture").toBe(true)
    expect(show.getMarkedHex(), "nothing marked yet").toBe("")
    expect(show.getCard().getButtonIds().join(","), "buttons before marking").toBe("box,retake")

    // The labelled sample room: known pixels.
    show.useTestPicture(roomFixture, "Test picture: the sample room, not the camera")
    show.setBoxSize("S")

    // --- Real pixels: the window and the door are different colours ---------------------------
    show.markAt(461 / 768, 1 - 170 / 512)
    await sleep(100)
    const window = show.getMarkedHex()
    expect(near(window, WINDOW, 6), `window pane marked as ${window}`).toBe(true)
    show.markAt(141 / 768, 1 - 295 / 512)
    await sleep(100)
    const door = show.getMarkedHex()
    print(`[TG-LEAF] c8 door panel ${door}`)
    expect(near(door, DOOR_PANEL, 6), `door panel marked as ${door}`).toBe(true)
    expect(door === window, "two places give two colours").toBe(false)
    const m = show.getMeasurement()!
    expect(m.distanceCm === undefined && m.widthCm === undefined && m.surface === undefined, "a sample picture gets no distance, size or surface").toBe(true)
    expect(show.getCard().getButtonIds().join(","), "buttons after marking").toBe("review,box,color,retake")

    // --- The object's name, by voice ------------------------------------------------------------
    await waitUntil(() => show.getCard().getField() !== null, 3000, () => "field never initialised")
    show.getCard().getField()!.simulateVoiceResult("door", true)
    await sleep(300)
    let rows = show.getRows().join(" | ")
    expect(rows.indexOf(door) >= 0, `the card shows the colour (rows: ${rows})`).toBe(true)

    // --- Page colour: the sentence is reviewed before anything is sent --------------------------
    const expected = `Change the page background to ${door}, sampled from the door.`
    await interactor.pinch("ShowAgentCardButton2")
    expect(show.getStep(), "review step").toBe("review")
    rows = show.getRows().join(" | ")
    expect(rows.indexOf(expected) >= 0, `the review shows the exact instruction (rows: ${rows})`).toBe(true)
    await waitUntil(() => show.isDraftReady(), 5000, () => "picture never prepared")
    rows = show.getRows().join(" | ")
    expect(rows.indexOf("sample picture") >= 0, `the review says what picture goes with it (rows: ${rows})`).toBe(true)
    expect(show.getInstructionText(), "nothing is sent before Send").toBe("")

    // --- One pinch on Send. Nothing to send it to: an honest handoff --------------------------
    await interactor.pinch("ShowAgentCardButton0")
    await sleep(300)
    expect(show.getInstructionText(), "instruction text").toBe(expected)
    expect(show.getInstructionState(), "with no companion it is handed back, not 'sent'").toBe("handoff")
    rows = show.getRows().join(" | ")
    expect(rows.indexOf("Not sent") >= 0, `the card says it was not sent (rows: ${rows})`).toBe(true)
    expect(rows.indexOf(expected) >= 0, "and shows the words to type").toBe(true)
    const msg = show.getLastMessage()!
    expect(msg.context!.color, "context colour").toBe(door)
    expect(msg.context!.distanceCm === undefined, "no distance claimed for a sample picture").toBe(true)
    expect((msg.attachments || []).map((a) => a.kind).join(","), "picture and marked part attached").toBe("frame,crop")

    // --- The session reports it as sent: the card says so, then steps aside for the board -----
    send({type: "instruction_status", id: show.getInstructionId(), state: "sent", text: expected, detail: "Claude is starting on it.", seq: 0})
    await sleep(200)
    rows = show.getRows().join(" | ")
    expect(rows.indexOf("Sent to the parent agent") >= 0, `the card says sent (rows: ${rows})`).toBe(true)
    expect(rows.indexOf("Claude is starting on it.") >= 0, `the card shows the bridge's detail (rows: ${rows})`).toBe(true)
    send({type: "preview_update", configured: true, status: "ok", version: 1, image: "/preview/1.png", pageUrl: "http://127.0.0.1:5173/", width: 960, height: 640, capturedAt: 1, error: "", selector: "body", background: "#f4efe6", seq: 0})
    await waitUntil(() => show.getRows().length === 0, 5000, () => "card stayed open after 'sent'")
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
