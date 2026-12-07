/**
 * The AR output pedestal, without a companion (events injected, no file loaded over HTTP):
 *  - the 3D dock control opens a plinth to the right of the city, clear of the web board;
 *  - with nothing known it says "No 3D output yet" (not an empty, unexplained plinth);
 *  - a project that names no model, and one whose model file does not exist yet, say so;
 *  - a model that has loaded (stood in for by a test mesh) is fitted to ~8 cm and sits on
 *    the plinth; the plate names the file, the version and the project it came from;
 *  - a broken, too-large or deleted file keeps the last good model and the plate says why;
 *  - a newer version that fails to load here keeps the older one, with the reason;
 *  - a replayed snapshot of the version already shown changes nothing (no reload, no pop);
 *  - closing from the plate hides it; a new session clears it.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, fmt, getMain, toCityLocal, waitForMainStarted, pinchMenu} from "./ThinkingGlassesLeafHelpers"
import {CITY_W} from "../Scripts/ThinkingGlassesCityLayout"
import {MODEL_FIT_CM} from "../Scripts/ThinkingGlassesPedestal"

const REPO = "tg-demo-booking"
const PATH = "out/bike.glb"

function model(extra: object): object {
  return Object.assign({type: "model_update", configured: true, state: "ok", repo: REPO, path: PATH, file: "bike.glb", size: 1258291, maxBytes: 26214400, version: 1, url: "/model/1.glb?t=1", format: "glb", changedAt: 1, error: "", seq: 0}, extra)
}

@component
export class TGPedestalScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const views = main.getViews()
    const pedestal = views.getPedestal()
    const send = (e: object) => main.injectEvent(JSON.stringify(e))
    const row = (i: number) => pedestal.getPlateRows()[i] || ""
    const rows = () => pedestal.getPlateRows().join(" | ")

    send({type: "session_start", provider: "claude", sessionId: "leaf-pedestal", task: "Bike configurator", repo: REPO, districts: [{id: "web", name: "web", path: "web", lot: 5, side: 2, files: [{path: "web/app.ts", name: "app.ts", plot: 0, tier: 2, lines: 50}]}], buildings: [], seq: 0})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})

    // --- Open it: nothing known yet -------------------------------------------------------------
    await pinchMenu(interactor, "model")
    await waitUntil(() => pedestal.getPlateRows().length > 0, 3000, () => "pedestal plate did not open")
    expect(views.isViewOn("model"), "dock shows the 3D view as on").toBe(true)
    expect(row(0), `nothing known (rows: ${rows()})`).toBe("No 3D output yet")
    expect(pedestal.hasModel(), "no model").toBe(false)
    const where = toCityLocal(pedestal.getRoot().getTransform().getWorldPosition())
    print(`[TG-LEAF] pedestal at city-local ${fmt(where)}`)
    expect(where.x > CITY_W / 2 + 4, `the pedestal stands right of the city, away from the web board on the left (${fmt(where)})`).toBe(true)

    // --- The project names no model --------------------------------------------------------------
    send({type: "model_update", configured: false, state: "none", repo: REPO, path: "", file: "", size: 0, maxBytes: 0, version: 0, url: "", format: "", changedAt: 0, error: "", seq: 0})
    await sleep(100)
    expect(row(0), "no model named").toBe("No 3D output yet")
    expect(row(1).indexOf(".thinking-glasses.json") >= 0, `says where to name one (rows: ${rows()})`).toBe(true)

    // --- Named, but not exported yet ------------------------------------------------------------
    send(model({state: "missing", version: 0, url: "", size: 0, error: "No file at out/bike.glb yet"}))
    await sleep(100)
    expect(row(0), "waiting for the file").toBe("No 3D output yet: waiting for " + PATH)
    expect(pedestal.getPlateTitle(), "title names the file").toBe("3D output · bike.glb")
    expect(row(1), "names the target project and path").toBe("From " + REPO + " · " + PATH)

    // --- Version 1 is announced; with no companion it cannot be fetched ---------------------------
    send(model({}))
    await sleep(100)
    expect(row(0).indexOf("Not connected") >= 0, `honest about not loading it (rows: ${rows()})`).toBe(true)
    expect(pedestal.getShownVersion(), "nothing shown yet").toBe(0)

    // --- Version 1 "loaded": a 4 x 8 x 2 cm stand-in mesh, fitted to the plinth ------------------
    const stand = pedestal.makeStandInForTest("LeafModelStandIn", 4, 8, 2)
    pedestal.showLoadedForTest(1, "bike.glb", stand, true)
    await sleep(700)
    expect(pedestal.hasModel(), "the model stands on the plinth").toBe(true)
    expect(pedestal.getShownVersion(), "version 1 shown").toBe(1)
    const size = pedestal.getModelSizeCm()
    expect(Math.abs(size - MODEL_FIT_CM) < 0.2, `fitted to desk scale: largest side ${size.toFixed(2)} cm`).toBe(true)
    expect(row(0), "plate: version and size").toBe("Version 1 · 1.2 MB")
    expect(pedestal.wasLastAppearAnimated(), "a new model pops in").toBe(true)
    const bottom = toCityLocal(stand.getTransform().getWorldPosition())
    print(`[TG-LEAF] model holder at city-local ${fmt(bottom)}`)

    // --- A reconnect snapshot of the version already shown changes nothing -----------------------
    send(Object.assign(model({}), {replayed: true}))
    await sleep(200)
    expect(pedestal.getLoadingVersion(), "a replayed snapshot of the shown version loads nothing").toBe(0)
    expect(pedestal.getShownVersion(), "same version").toBe(1)
    expect(pedestal.getModelObject() === stand, "the same model stays on the plinth").toBe(true)
    expect(row(0), "plate unchanged").toBe("Version 1 · 1.2 MB")

    // --- Broken, too large, deleted: the last good model stays, the plate says why ---------------
    send(model({state: "error", error: "Not a GLB file (no glTF header)"}))
    await sleep(100)
    expect(row(0), "broken file").toBe("Showing version 1. Can't show it: Not a GLB file (no glTF header)")
    expect(pedestal.hasModel() && pedestal.getShownVersion() === 1, "still shows version 1").toBe(true)

    send(model({state: "too_large", size: 40000000, error: "38.1 MB is over the 25.0 MB limit"}))
    await sleep(100)
    expect(row(0), "too large").toBe("Showing version 1. New file too large: 38.1 MB is over the 25.0 MB limit")
    expect(pedestal.getShownVersion(), "still version 1").toBe(1)

    send(model({state: "missing", error: "No file at out/bike.glb yet"}))
    await sleep(100)
    expect(row(0), "deleted").toBe("File is gone. Showing version 1.")
    expect(pedestal.hasModel(), "model kept").toBe(true)

    // --- Version 2 fails to load here: version 1 stays -------------------------------------------
    send(model({version: 2, url: "/model/2.glb?t=2"}))
    pedestal.failLoadForTest(2, "unsupported glTF extension")
    await sleep(100)
    expect(row(0), "failed load").toBe("Showing version 1. Version 2 did not load: unsupported glTF extension")
    expect(pedestal.getShownVersion(), "still version 1").toBe(1)

    // A reconnect re-sends version 2: it is not retried in a loop, version 1 stays, the reason stays.
    send(Object.assign(model({version: 2, url: "/model/2.glb?t=2"}), {replayed: true}))
    await sleep(200)
    expect(pedestal.getLoadingVersion(), "the failed version is not retried by a snapshot").toBe(0)
    expect(pedestal.getModelObject() === stand, "version 1's model is still the one shown").toBe(true)
    expect(row(0).indexOf("Version 2 did not load") >= 0, `reason kept (rows: ${rows()})`).toBe(true)

    // --- Version 3 arrives (stand-in for a successful load), with no pop for a replayed one --------
    const flat = pedestal.makeStandInForTest("LeafModelStandIn3", 30, 2, 12)
    pedestal.showLoadedForTest(3, "bike.glb", flat, false)
    send(model({version: 3, url: "/model/3.glb?t=3", replayed: true}))
    await sleep(200)
    expect(pedestal.getShownVersion(), "version 3 shown").toBe(3)
    expect(isNull(stand), "the old model was removed").toBe(true)
    expect(Math.abs(pedestal.getModelSizeCm() - MODEL_FIT_CM) < 0.2, `a wide model is fitted by its widest side (${pedestal.getModelSizeCm().toFixed(2)} cm)`).toBe(true)
    expect(row(0), "plate back to normal").toBe("Version 3 · 1.2 MB")

    // --- Close from the plate; a new session clears it --------------------------------------------
    await interactor.pinch("ModelPlateClose")
    await sleep(200)
    expect(pedestal.isOpen(), "closed from the plate").toBe(false)
    expect(views.isViewOn("model"), "dock shows it off").toBe(false)
    expect(pedestal.getRoot().enabled, "plinth hidden").toBe(false)

    send({type: "session_start", provider: "claude", sessionId: "leaf-pedestal-2", task: "", repo: REPO, districts: [], buildings: [], seq: 0})
    await sleep(200)
    expect(pedestal.hasModel(), "a new session clears the old model").toBe(false)
    expect(pedestal.getShownVersion(), "and its version").toBe(0)

    print(`[TG-LEAF] c12 done: pedestal at ${fmt(where)}, fitted ${size.toFixed(2)} cm`)
  }
}
