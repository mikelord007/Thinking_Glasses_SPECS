/**
 * LIVE: needs the companion on 127.0.0.1:8799 attached to a project whose
 * .thinking-glasses.json names a model, e.g.
 *   node server.js --port 8799 --repo ../../tg-demo-booking      (with "model": "out/booking-kiosk.glb")
 * Not part of the self-contained regression set.
 *
 * Nothing injected: the companion announces the model, the Lens fetches the real file over
 * HTTP, builds it, fits it to the plinth and names it on the plate.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, getMain, waitForMainStarted, pinchMenu} from "./ThinkingGlassesLeafHelpers"
import {MODEL_FIT_CM} from "../Scripts/ThinkingGlassesPedestal"

const BRIDGE = "127.0.0.1:8799"

@component
export class TGLivePedestalScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const pedestal = main.getViews().getPedestal()

    main.goLiveAt(BRIDGE)
    await waitUntil(() => main.getDistrictCount() > 0 && main.hasParent(), 30000, () => `no live session from ${BRIDGE} (label: ${main.getModeLabelText()})`)

    await pinchMenu(interactor, "model")
    await waitUntil(() => pedestal.getShownVersion() >= 1 || pedestal.getPlateRows().join(" ").indexOf("did not load") >= 0, 30000, () => `the model never arrived (${pedestal.getPlateRows().join(" | ")})`)
    const rows = pedestal.getPlateRows()
    print(`[TG-LIVE] pedestal: ${pedestal.getPlateTitle()} | ${rows.join(" | ")}`)
    expect(pedestal.getShownVersion() >= 1, `the real file loaded (${rows.join(" | ")})`).toBe(true)
    expect(pedestal.hasModel(), "a model stands on the plinth").toBe(true)
    const size = pedestal.getModelSizeCm()
    print(`[TG-LIVE] fitted size ${size.toFixed(2)} cm`)
    expect(Math.abs(size - MODEL_FIT_CM) < 0.5, `fitted to desk scale (${size.toFixed(2)} cm)`).toBe(true)
    expect(rows[0].indexOf("Version " + pedestal.getShownVersion()) === 0, `plate names the version (${rows[0]})`).toBe(true)
    expect(rows[1].indexOf("From ") === 0, `plate names the source project (${rows[1]})`).toBe(true)
    await sleep(3000) // time to look at it turning
  }
}
