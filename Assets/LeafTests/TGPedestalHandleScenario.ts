/**
 * The 3D output can be handled (no companion; a test mesh stands in for a loaded model):
 *  - with a model on the plinth there is a grab box sized to it, and the turntable turns;
 *  - a real one-hand drag through InteractionKit's manipulation (LEAF drag on the model's
 *    Interactable) holds it, pauses the spin, moves it, and opens nothing in the city behind it;
 *  - carried somewhere else and let go, it stays there and does not spin;
 *  - - / + on the plate change its size in steps, inside 0.5x..6x of the fitted size;
 *  - a new version of the same model keeps where it was put and its size (the grab box follows);
 *  - Reset puts it back on the plinth at the fitted size, turning again; let go near the plinth,
 *    it is put back too;
 *  - a different model starts on the plinth;
 *  - two-hand scale is attempted with LEAF's two hands and only reported (feel unproven).
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {LeafTwoHandInteractor} from "Leaf.lspkg/Interactors/interactor/LeafTwoHandInteractor"
import {TGInteractor, fmt, getMain, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"
import {MODEL_FIT_CM, SCALE_MAX, SCALE_MIN, SCALE_STEP} from "../Scripts/ThinkingGlassesPedestal"

const REPO = "tg-demo-booking"

function model(extra: object): object {
  return Object.assign({type: "model_update", configured: true, state: "ok", repo: REPO, path: "out/bike.glb", file: "bike.glb", size: 1258291, maxBytes: 26214400, version: 1, url: "/model/1.glb?t=1", format: "glb", changedAt: 1, error: "", seq: 0}, extra)
}

function near(a: number, b: number, tol: number): boolean {
  return Math.abs(a - b) <= tol
}

@component
export class TGPedestalHandleScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const views = main.getViews()
    const pedestal = views.getPedestal()
    const send = (e: object) => main.injectEvent(JSON.stringify(e))
    const plateRow = (i: number) => pedestal.getPlateRows()[i] || ""
    const softFailures: string[] = []
    const soft = (ok: boolean, what: string) => {
      if (!ok) softFailures.push(what)
    }

    send({type: "session_start", provider: "claude", sessionId: "leaf-pedestal-handle", task: "Bike configurator", repo: REPO, districts: [{id: "web", name: "web", path: "web", lot: 5, side: 2, files: [{path: "web/app.ts", name: "app.ts", plot: 0, tier: 2, lines: 50}]}], buildings: [], seq: 0})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})
    if (!pedestal.isOpen()) views.toggle("model")
    await waitUntil(() => pedestal.getPlateRows().length > 0, 3000, () => "pedestal plate did not open")
    expect(pedestal.getPickObject().enabled, "nothing to grab before a model").toBe(false)

    // --- A model on the plinth: grab box sized to it, turning --------------------------------------
    send(model({}))
    const stand1 = pedestal.makeStandInForTest("LeafHandleStandIn1", 4, 8, 2)
    pedestal.showLoadedForTest(1, "bike.glb", stand1, false)
    await sleep(300)
    expect(pedestal.hasModel(), "model shown").toBe(true)
    expect(pedestal.getPickObject().enabled, "the model can be grabbed").toBe(true)
    const pick = pedestal.getPickSize()
    expect(near(pick.y, MODEL_FIT_CM, 0.2) && near(pick.x, 4, 0.2) && near(pick.z, 2, 0.2), `grab box fits the 4 x 8 x 2 model (${fmt(pick)})`).toBe(true)
    expect(pedestal.isAtHome() && pedestal.isSpinning(), "on the plinth, turning").toBe(true)
    let a0 = pedestal.getSpinAngle()
    await sleep(300)
    expect(pedestal.getSpinAngle() !== a0, "the turntable turns").toBe(true)
    expect(pedestal.getUserScale(), "fitted size").toBe(1)
    expect(plateRow(2), "the plate says how to handle it").toBe("Pinch the model to move it; − / + to resize")
    const home = pedestal.getHomeWorldPosition()
    expect(pedestal.getModelWorldPosition().distance(home) < 0.01, "it stands at home").toBe(true)

    // --- A real one-hand drag through the manipulation component -------------------------------------
    const interactable = pedestal.getPickInteractable()
    expect(interactable !== null && pedestal.getManipulation() !== null, "the model has an Interactable and InteractableManipulation").toBe(true)
    const detailBefore = main.getOpenDetail()
    const dragging = interactor.drag(interactable!, new vec3(-0.4, 0.2, 0), 900)
    await sleep(450)
    const heldDuring = pedestal.isHeld()
    const spinDuring = pedestal.isSpinning()
    a0 = pedestal.getSpinAngle()
    await sleep(200)
    const frozen = pedestal.getSpinAngle() === a0
    await dragging
    await sleep(300)
    const dragMoved = pedestal.getModelWorldPosition().distance(home)
    print(`[TG-LEAF] c19 real drag: held=${heldDuring} spinning=${spinDuring} frozen=${frozen} moved ${dragMoved.toFixed(1)} cm, atHome=${pedestal.isAtHome()}, detail ${main.getOpenDetail()}`)
    soft(heldDuring, "the model was not held during a LEAF drag")
    soft(!spinDuring && frozen, "the spin did not pause while held")
    soft(dragMoved > 2, `the drag moved it only ${dragMoved.toFixed(2)} cm`)
    expect(main.getOpenDetail(), "dragging opened nothing in the city behind it").toBe(detailBefore)
    expect(pedestal.isHeld(), "let go after the drag").toBe(false)

    // --- Carried somewhere else (test hook: what a hand does) and let go: it stays, not turning ---------
    pedestal.resetPlacement()
    const target = home.add(new vec3(-15, 6, 4))
    pedestal.moveForTest(target, false)
    await sleep(100)
    expect(pedestal.isHeld() && !pedestal.isSpinning(), "held: the spin pauses").toBe(true)
    a0 = pedestal.getSpinAngle()
    await sleep(300)
    expect(pedestal.getSpinAngle(), "no turning while held").toBe(a0)
    expect(plateRow(2).indexOf("Held") === 0, `the plate says it is held (${plateRow(2)})`).toBe(true)
    pedestal.releaseForTest()
    await sleep(300)
    expect(pedestal.isAtHome(), "left away from the plinth").toBe(false)
    expect(pedestal.getModelWorldPosition().distance(target) < 0.01, `it stays where it was left (${fmt(pedestal.getModelWorldPosition())})`).toBe(true)
    expect(pedestal.isSpinning(), "and does not turn there").toBe(false)
    expect(plateRow(2).indexOf("Moved off the plinth") === 0, `the plate says so (${plateRow(2)})`).toBe(true)

    // --- Size by pinches: - / + on the plate ------------------------------------------------------------
    await interactor.pinch("ModelPlateButton1") // +
    await interactor.pinch("ModelPlateButton1") // +
    expect(near(pedestal.getUserScale(), SCALE_STEP * SCALE_STEP, 0.001), `two + pinches (${pedestal.getUserScale()})`).toBe(true)
    await interactor.pinch("ModelPlateButton0") // -
    const placedScale = pedestal.getUserScale()
    expect(near(placedScale, SCALE_STEP, 0.001), `one - pinch (${placedScale})`).toBe(true)
    expect(pedestal.getModelWorldPosition().distance(target) < 0.01, "resizing keeps it where it is").toBe(true)
    expect(plateRow(2).indexOf("Size 1.3×") >= 0, `the plate shows the size (${plateRow(2)})`).toBe(true)

    // --- A new version of the same model keeps the placement and size; the grab box follows -------------
    send(model({version: 2, url: "/model/2.glb?t=2"}))
    const stand2 = pedestal.makeStandInForTest("LeafHandleStandIn2", 3, 8, 3)
    pedestal.showLoadedForTest(2, "bike.glb", stand2, true)
    await sleep(600)
    expect(pedestal.getShownVersion(), "version 2 shown").toBe(2)
    expect(pedestal.getModelWorldPosition().distance(target) < 0.01, "a new version stays where it was put").toBe(true)
    expect(near(pedestal.getUserScale(), placedScale, 0.001), "and keeps its size").toBe(true)
    expect(pedestal.isAtHome(), "still off the plinth").toBe(false)
    expect(near(pedestal.getPickSize().x, 3, 0.2) && near(pedestal.getPickSize().z, 3, 0.2), `the grab box follows the new version (${fmt(pedestal.getPickSize())})`).toBe(true)
    expect(Math.abs(pedestal.getModelSizeCm() - MODEL_FIT_CM) < 0.2, "the new version is fitted the same way").toBe(true)

    // --- Limits: 0.5x .. 6x -----------------------------------------------------------------------------
    for (let i = 0; i < 20; i++) pedestal.nudgeScale(1)
    expect(near(pedestal.getUserScale(), SCALE_MAX, 0.001), `largest ${SCALE_MAX}x (${pedestal.getUserScale()})`).toBe(true)
    for (let i = 0; i < 30; i++) pedestal.nudgeScale(-1)
    expect(near(pedestal.getUserScale(), SCALE_MIN, 0.001), `smallest ${SCALE_MIN}x (${pedestal.getUserScale()})`).toBe(true)

    // --- Reset: back on the plinth at the fitted size, turning ---------------------------------------------
    await interactor.pinch("ModelPlateButton2") // Reset
    await sleep(200)
    expect(pedestal.isAtHome() && pedestal.getUserScale() === 1, "Reset: on the plinth at the fitted size").toBe(true)
    expect(pedestal.getModelWorldPosition().distance(home) < 0.01, "exactly at home").toBe(true)
    a0 = pedestal.getSpinAngle()
    await sleep(300)
    expect(pedestal.getSpinAngle() !== a0, "turning again").toBe(true)

    // --- Let go near the plinth: put back ----------------------------------------------------------------
    pedestal.moveForTest(home.add(new vec3(1.5, 1, -1)), true)
    await sleep(100)
    expect(pedestal.isAtHome() && pedestal.getModelWorldPosition().distance(home) < 0.01, "let go near the plinth, it is put back").toBe(true)
    expect(pedestal.isSpinning(), "and turns").toBe(true)

    // --- A different model starts on the plinth ----------------------------------------------------------------
    pedestal.moveForTest(target, true)
    pedestal.nudgeScale(1)
    send(model({version: 3, url: "/model/3.glb?t=3", path: "out/chair.glb", file: "chair.glb"}))
    const stand3 = pedestal.makeStandInForTest("LeafHandleStandIn3", 6, 6, 6)
    pedestal.showLoadedForTest(3, "chair.glb", stand3, false)
    await sleep(200)
    expect(pedestal.isAtHome() && pedestal.getUserScale() === 1, "another model starts on the plinth at the fitted size").toBe(true)

    // --- Two-hand scale (reported only: the Preview mouse cannot do it; real hands are feel unproven) -----------
    try {
      const before = pedestal.getUserScale()
      await LeafTwoHandInteractor.get().drag(pedestal.getPickInteractable()!, new vec3(0.3, 0, 0), new vec3(-0.3, 0, 0), 900)
      await sleep(300)
      print(`[TG-LEAF] c19 two-hand drag: scale ${before.toFixed(2)} -> ${pedestal.getUserScale().toFixed(2)} (limits ${SCALE_MIN}..${SCALE_MAX})`)
    } catch (err) {
      print("[TG-LEAF] c19 two-hand drag could not run: " + err)
    }
    expect(pedestal.getUserScale() >= SCALE_MIN - 0.001 && pedestal.getUserScale() <= SCALE_MAX + 0.001, "two-hand scale stays inside the limits").toBe(true)

    pedestal.resetPlacement() // leave it on the plinth at the fitted size for a look
    expect(softFailures.join("; "), "the real IK drag").toBe("")
    print("[TG-LEAF] c19 done")
  }
}
