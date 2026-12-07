/**
 * LIVE: needs the companion on 127.0.0.1:8799 attached to a real agent session in a project
 * with a web page (see bridge/README.md). Not part of the self-contained regression set.
 *
 * The whole loop with nothing injected:
 *   see the project's real page on the board -> "Show agent" -> mark the door in the sample
 *   room picture -> say "door" -> "Page colour" -> Send -> the instruction (with the picture)
 *   goes to the real parent agent ->
 *   the agent edits the page -> the companion takes a new screenshot -> the board shows the
 *   new page and its measured background equals the sampled colour.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, getMain, waitForMainStarted, pinchMenu} from "./ThinkingGlassesLeafHelpers"
import {sameColor} from "../Scripts/ThinkingGlassesColorSampler"

const BRIDGE = "127.0.0.1:8799"
const roomFixture = requireAsset("../Textures/RoomFixture.png") as Texture

@component
export class TGLiveColorLoopScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const views = main.getViews()
    const show = views.getShowAgent()

    main.goLiveAt(BRIDGE)
    await waitUntil(() => main.getDistrictCount() > 0 && main.hasParent(), 30000, () => `no live session from ${BRIDGE} (label: ${main.getModeLabelText()})`)
    // A --repo companion has a parent with no agent behind it: wait for the real session's first turn.
    await waitUntil(() => ["claude", "codex"].indexOf(main.getSessionProvider()) >= 0 && main.getAgentActivityCount("parent") > 0, 90000, () => `no agent session working (provider: "${main.getSessionProvider()}")`)
    print(`[TG-LIVE] city: ${main.getDistrictCount()} districts, ${main.getBuildingCount()} buildings, ${main.getSessionProvider()} session`)

    // --- The project's real page ---------------------------------------------------------------
    await pinchMenu(interactor, "web")
    await waitUntil(() => views.getBoardVersion() >= 1, 30000, () => `the page's screenshot never arrived (${views.getBoardStatus()})`)
    const before = views.getPreviewBackground()
    const firstVersion = views.getBoardVersion()
    print(`[TG-LIVE] board shows capture #${firstVersion}, page background ${before} | ${views.getBoardStatus()}`)
    expect(before.length, "the companion measured the page background").toBe(7)
    await sleep(1500)

    // --- Mark the door, name it, Page colour, Send ---------------------------------------------
    await interactor.pinch("WebBoardButton1")
    await waitUntil(() => show.isPictureReady(), 5000, () => "Show-the-agent card has no picture")
    show.useTestPicture(roomFixture, "Test picture: the sample room, not the camera")
    show.setBoxSize("S")
    show.markAt(141 / 768, 1 - 295 / 512)
    await sleep(200)
    const door = show.getMarkedHex()
    expect(sameColor(door, before), `the marked colour ${door} differs from the page's ${before}`).toBe(false)
    await waitUntil(() => show.getCard().getField() !== null, 3000, () => "field never initialised")
    show.getCard().getField()!.simulateVoiceResult("door", true)
    await sleep(1200)
    await interactor.pinch("ShowAgentCardButton2")
    await waitUntil(() => show.isDraftReady(), 5000, () => "picture never prepared")
    await interactor.pinch("ShowAgentCardButton0")
    await waitUntil(() => ["sent", "queued", "handoff", "failed"].indexOf(show.getInstructionState()) >= 0, 20000, () => `no instruction_status (state: ${show.getInstructionState()})`)
    const state = show.getInstructionState()
    print(`[TG-LIVE] instruction "${show.getInstructionText()}" -> ${state} | ${show.getRows().join(" | ")}`)
    expect(state === "sent" || state === "queued", `the agent took the instruction (state: ${state})`).toBe(true)

    // --- The agent edits, the companion re-captures, the board shows it -------------------------
    await waitUntil(() => sameColor(views.getPreviewBackground(), door), 240000, () => `page background stayed ${views.getPreviewBackground()}, wanted ${door}`)
    await waitUntil(() => views.getBoardVersion() > firstVersion && views.getBoardStatus().indexOf("as sampled") >= 0, 30000, () => `board did not show the new page (${views.getBoardStatus()})`)
    print(`[TG-LIVE] done: page background ${before} -> ${views.getPreviewBackground()} (sampled ${door}), capture #${firstVersion} -> #${views.getBoardVersion()}`)
  }
}
