/**
 * Not a check: stages the Architecture view (bridge/PROTOCOL.md's v2 example) from the seated
 * pose with the Bridge part pinched, and leaves the view pinned there for a screenshot.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {CameraPin, EYE_WORLD, TGInteractor, getMain, waitFiguresSettled, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"
import {ArchitectureNames} from "../Scripts/ThinkingGlassesArchitectureView"
import {EXAMPLE} from "./TGArchitectureModelScenario"

const file = (path: string, plot: number) => ({path: path, name: path.split("/").pop(), plot: plot, tier: 2, lines: 40})

@component
export class TGArchitectureShowcaseScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const arch = main.getViews().getArchitecture()
    const send = (e: object) => main.injectEvent(JSON.stringify(e))
    if (main.isArchitectureOpen()) main.setArchitectureOpen(false)
    const pin = new CameraPin(this, main.camera)
    // The board opens in front of the wearer: look straight ahead (slightly down), not at the city.
    pin.set(EYE_WORLD.add(new vec3(0, -8, -100)), EYE_WORLD)

    send({type: "session_start", provider: "claude", sessionId: "leaf-arch-show", task: "Explain the project", repo: "Thinking_Glasses_SPECS", buildings: [], seq: 0, districts: [
      {id: "bridge", name: "bridge", path: "bridge", lot: 1, side: 2, files: [file("bridge/server.js", 0), file("bridge/package.json", 1)]},
      {id: "assets-scripts", name: "Assets/Scripts", path: "Assets/Scripts", lot: 2, side: 2, files: [file("Assets/Scripts/ThinkingGlassesMain.ts", 0), file("Assets/Scripts/ThinkingGlassesLiveFeed.ts", 1)]},
    ]})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})
    send({type: "agent_spawn", agentId: "w1", role: "worker", label: "Read the bridge", task: "Read the bridge", seq: 0})
    await waitFiguresSettled(main, ["w1"], 10000)
    send(EXAMPLE)
    await sleep(200)
    main.setArchitectureOpen(true)
    await waitUntil(() => arch.isSettled(), 3000, () => "architecture did not open")
    await interactor.pinch(ArchitectureNames.componentPrefix + "c-bridge")
    await sleep(1200)
    print(`[TG-LEAF] architecture showcase: ${arch.getComponentNames().join(", ")} | card ${arch.getCardTitle()}`)
  }
}
