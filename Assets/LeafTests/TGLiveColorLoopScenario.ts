/**
 * LIVE: needs the companion on 127.0.0.1:8799 attached to a real agent session in a project
 * with a web page (see bridge/README.md). Not part of the self-contained regression set.
 *
 * The whole loop with nothing injected:
 *   see the project's real page on the board -> sample the door's colour from the room
 *   picture -> say "door" -> confirm -> the instruction goes to the real parent agent ->
 *   the agent edits the page -> the companion takes a new screenshot -> the board shows the
 *   new page and its measured background equals the sampled colour.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, getMain, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"
import {sameColor} from "../Scripts/ThinkingGlassesColorSampler"

const BRIDGE = "127.0.0.1:8799"

@component
export class TGLiveColorLoopScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const views = main.getViews()

    main.goLiveAt(BRIDGE)
    await waitUntil(() => main.getDistrictCount() > 0 && main.hasParent(), 30000, () => `no live session from ${BRIDGE} (label: ${main.getModeLabelText()})`)
    print(`[TG-LIVE] city: ${main.getDistrictCount()} districts, ${main.getBuildingCount()} buildings`)

    // --- The project's real page ---------------------------------------------------------------
    await interactor.pinch("DockWeb")
    await waitUntil(() => views.getBoardVersion() >= 1, 30000, () => `the page's screenshot never arrived (${views.getBoardStatus()})`)
    const before = views.getPreviewBackground()
    const firstVersion = views.getBoardVersion()
    print(`[TG-LIVE] board shows capture #${firstVersion}, page background ${before} | ${views.getBoardStatus()}`)
    expect(before.length, "the companion measured the page background").toBe(7)
    await sleep(1500)

    // --- Sample the door, name it, confirm -----------------------------------------------------
    await interactor.pinch("WebBoardButton1")
    await waitUntil(() => views.getColorRows().length > 0, 3000, () => "colour card did not open")
    views.sampleAt(141 / 768, 1 - 227 / 512)
    await sleep(200)
    const door = views.getSampledHex()
    expect(sameColor(door, before), `the sampled colour ${door} differs from the page's ${before}`).toBe(false)
    await waitUntil(() => views.getColorCard().getField() !== null, 3000, () => "label field never initialised")
    views.getColorCard().getField()!.simulateVoiceResult("door", true)
    await sleep(1200)
    await interactor.pinch("ColorCardButton0")
    await waitUntil(() => ["sent", "queued", "handoff", "failed"].indexOf(views.getInstructionState()) >= 0, 20000, () => `no instruction_status (state: ${views.getInstructionState()})`)
    const state = views.getInstructionState()
    print(`[TG-LIVE] instruction "${views.getInstructionText()}" -> ${state}`)
    expect(state === "sent" || state === "queued", `the agent took the instruction (state: ${state})`).toBe(true)

    // --- The agent edits, the companion re-captures, the board shows it -------------------------
    await waitUntil(() => sameColor(views.getPreviewBackground(), door), 240000, () => `page background stayed ${views.getPreviewBackground()}, wanted ${door}`)
    await waitUntil(() => views.getBoardVersion() > firstVersion && views.getBoardStatus().indexOf("as sampled") >= 0, 30000, () => `board did not show the new page (${views.getBoardStatus()})`)
    print(`[TG-LIVE] done: page background ${before} -> ${views.getPreviewBackground()} (sampled ${door}), capture #${firstVersion} -> #${views.getBoardVersion()}`)
  }
}
