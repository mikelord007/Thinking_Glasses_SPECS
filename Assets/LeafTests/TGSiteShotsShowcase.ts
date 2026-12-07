/**
 * Not a check: "show-site-shots" stages the website's feature screenshots from the seated pose
 * and leaves the view pinned there for a capture. Each run shows the next stage (stored between
 * runs). The "live" ones need the companion on 127.0.0.1:8799 attached to the demo project
 * (node server.js --port 8799 --repo ../../tg-demo-booking).
 *   question    Replay, the API worker's question card open
 *   web         live: the web board with the page screenshot
 *   pedestal    live: the 3D output turning on its plinth
 *   arch        live: the Architecture blueprint board, nothing pinched
 *   push        a push bolt held mid-flight
 *   christmas / halloween / classic   a small city in that theme (the theme is saved; classic last)
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {AGENTS, CameraPin, EYE_WORLD, TGInteractor, getMain, pinchMenu, startReplay, waitFiguresSettled, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"
import {ThinkingGlassesMain} from "../Scripts/ThinkingGlassesMain"

const BRIDGE = "127.0.0.1:8799"
let pin: CameraPin | null = null

/** Look at `target` from a point `closer` of the way from the seated eye towards it. */
async function frame(target: vec3, closer: number): Promise<void> {
  pin!.set(target, EYE_WORLD.add(target.sub(EYE_WORLD).uniformScale(closer)))
  await sleep(600)
}
const at = (name: string) => findSceneObjectByName(name).getTransform().getWorldPosition()

async function setup(script: Scenario, theme: "classic" | "christmas" | "halloween" = "classic"): Promise<ThinkingGlassesMain> {
  await sleep(1500)
  const main = getMain()
  await waitForMainStarted(main)
  main.getViews().applySettings({sound: "mute", reducedEffects: false, theme: theme})
  pin = new CameraPin(script, main.camera)
  pin.set(findSceneObjectByName("CityRoot").getTransform().getWorldPosition(), EYE_WORLD)
  await sleep(300)
  return main
}

async function goLive(main: ThinkingGlassesMain): Promise<void> {
  main.goLiveAt(BRIDGE)
  await waitUntil(() => main.getDistrictCount() > 0 && main.hasParent(), 30000, () => `no live session from ${BRIDGE}`)
  await sleep(1500)
}

async function TGShotQuestion(script: Scenario): Promise<void> {
  const main = await setup(script)
  const interactor = new TGInteractor()
  await startReplay(interactor, main)
  await waitUntil(() => main.isBubbleVisible(AGENTS.api), 30000, () => "the API worker never asked")
  await sleep(800)
  await interactor.pinch("Bubble_" + AGENTS.api)
  await waitUntil(() => main.isCardOpen(), 3000, () => "card did not open")
  await sleep(1200)
  await frame(at("QuestionCardRoot").add(at("CityRoot")).uniformScale(0.5), 0.12)
}

async function TGShotWeb(script: Scenario): Promise<void> {
  const main = await setup(script)
  const interactor = new TGInteractor()
  await goLive(main)
  const views = main.getViews()
  await pinchMenu(interactor, "web")
  await waitUntil(() => views.getBoardVersion() > 0, 30000, () => `no page picture (${views.getBoardStatus()})`)
  await sleep(1500)
  await frame(at("CityRoot").add(new vec3(-22, 6, 0)), 0)
  print("[TG-LEAF] web board: " + views.getBoardStatus())
}

async function TGShotPedestal(script: Scenario): Promise<void> {
  const main = await setup(script)
  const interactor = new TGInteractor()
  await goLive(main)
  const pedestal = main.getViews().getPedestal()
  await pinchMenu(interactor, "model")
  await waitUntil(() => pedestal.getShownVersion() >= 1, 30000, () => `no model (${pedestal.getPlateRows().join(" | ")})`)
  await frame(pedestal.getRoot().getTransform().getWorldPosition().add(at("CityRoot")).uniformScale(0.5).add(new vec3(0, 10, 0)), 0.12)
  await sleep(2000)
}

async function TGShotArchitecture(script: Scenario): Promise<void> {
  const main = await setup(script)
  await goLive(main)
  const arch = main.getViews().getArchitecture()
  main.setArchitectureOpen(true)
  await waitUntil(() => arch.isSettled(), 5000, () => "architecture did not open")
  await sleep(1500)
  print("[TG-LEAF] architecture: " + arch.getComponentNames().join(", "))
}

async function TGShotPush(script: Scenario): Promise<void> {
  const main = await setup(script)
  const fx = main.getViews().getEffects()
  const send = (e: object) => main.injectEvent(JSON.stringify(e))
  const files = ["a.ts", "b.ts", "c.ts"].map((name, i) => ({path: "src/" + name, name: name, plot: i, tier: 2 + i, lines: 60}))
  send({type: "session_start", provider: "claude", sessionId: "leaf-shot-push", task: "t", repo: "r", districts: [
    {id: "src", name: "src", path: "src", lot: 5, side: 2, files: files},
    {id: "web", name: "web", path: "web", lot: 2, side: 2, files: [{path: "web/index.html", name: "index.html", plot: 0, tier: 3, lines: 80}]},
  ], buildings: [], seq: 0})
  send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})
  send({type: "agent_spawn", agentId: "w1", role: "worker", label: "Worker", seq: 0})
  send({type: "agent_activity", agentId: "w1", building: "web", action: "edit", path: "web/index.html", file: "index.html", seq: 0})
  await waitFiguresSettled(main, ["w1"], 10000)
  await sleep(500)
  await frame(at("CityRoot").add(new vec3(0, 12, 0)), 0)
  send({type: "repo_op", op: "push", ok: true, remote: "origin", district: "", seq: 0})
  await sleep(420)
  fx.timeScale = 0
}

async function themeCity(script: Scenario, theme: "classic" | "christmas" | "halloween"): Promise<void> {
  const main = await setup(script, theme)
  const send = (e: object) => main.injectEvent(JSON.stringify(e))
  const src = ["a.ts", "b.ts", "c.md", "d.json"].map((name, i) => ({path: "src/" + name, name: name, plot: i, tier: 2 + (i % 3), lines: 60}))
  const web = ["index.html", "app.js", "style.css"].map((name, i) => ({path: "web/" + name, name: name, plot: i, tier: 3 - (i % 2), lines: 80}))
  const api = ["server.py", "routes.py"].map((name, i) => ({path: "api/" + name, name: name, plot: i, tier: 4 - i, lines: 80}))
  send({type: "session_start", provider: "claude", sessionId: "leaf-shot-theme", task: "t", repo: "r", districts: [
    {id: "src", name: "src", path: "src", lot: 5, side: 2, files: src},
    {id: "web", name: "web", path: "web", lot: 2, side: 2, files: web},
    {id: "api", name: "api", path: "api", lot: 6, side: 2, files: api},
  ], buildings: [], seq: 0})
  send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})
  send({type: "agent_spawn", agentId: "w1", role: "worker", label: "Worker one", seq: 0})
  send({type: "agent_activity", agentId: "w1", building: "web", action: "edit", path: "web/index.html", file: "index.html", seq: 0})
  send({type: "agent_spawn", agentId: "w2", role: "worker", label: "Worker two", seq: 0})
  send({type: "agent_activity", agentId: "w2", building: "src", action: "read", path: "src/a.ts", file: "a.ts", seq: 0})
  await waitFiguresSettled(main, ["parent", "w1", "w2"], 10000)
  send({type: "input_request", requestId: "q-show", agentId: "w2", question: "Keep the old API?", options: ["Yes", "No"], replyChannel: "lens", seq: 0})
  await sleep(1500)
}

async function TGShotChristmas(script: Scenario): Promise<void> {
  await themeCity(script, "christmas")
}

async function TGShotHalloween(script: Scenario): Promise<void> {
  await themeCity(script, "halloween")
}

async function TGShotClassic(script: Scenario): Promise<void> {
  await themeCity(script, "classic")
}

const STAGES: [string, (s: Scenario) => Promise<void>][] = [
  ["question", TGShotQuestion], ["web", TGShotWeb], ["pedestal", TGShotPedestal], ["arch", TGShotArchitecture],
  ["push", TGShotPush], ["christmas", TGShotChristmas], ["halloween", TGShotHalloween], ["question", TGShotQuestion], ["web", TGShotWeb], ["push", TGShotPush], ["pedestal", TGShotPedestal], ["web", TGShotWeb], ["classic", TGShotClassic],
]
const STAGE_KEY = "tg.siteShotStage"

/** Each run stages the next shot (stored between runs) in the order above. */
@component
export class TGSiteShotsShowcase extends Scenario {
  async run(): Promise<void> {
    const store = global.persistentStorageSystem.store
    const index = store.has(STAGE_KEY) ? store.getInt(STAGE_KEY) % STAGES.length : 0
    store.putInt(STAGE_KEY, index + 1)
    print("[TG-LEAF] site shot " + STAGES[index][0])
    await STAGES[index][1](this)
  }
}
