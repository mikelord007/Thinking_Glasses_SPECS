/**
 * Not a check: sets up a small city, fires one event animation and holds it mid-flight so it
 * can be looked at (and captured) in the Preview. Each run shows the next one:
 * success exit, failed exit, push, pull.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {sleep} from "Leaf.lspkg/Utils/common/Utils"
import {getMain, waitFiguresSettled, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"

const STAGES = ["exit:success", "exit:failed", "push", "pull"]
const STAGE_KEY = "tg.showStage"

@component
export class TGEffectsShowcaseScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    await waitForMainStarted(main)
    const views = main.getViews()
    const fx = views.getEffects()
    const send = (e: object) => main.injectEvent(JSON.stringify(e))
    views.applySettings({sound: "all", reducedEffects: false})

    const store = global.persistentStorageSystem.store
    const index = store.has(STAGE_KEY) ? store.getInt(STAGE_KEY) % STAGES.length : 0
    store.putInt(STAGE_KEY, index + 1)
    const stage = STAGES[index]

    const files = ["a.ts", "b.ts", "c.ts"].map((name, i) => ({path: "src/" + name, name: name, plot: i, tier: 2 + i, lines: 60}))
    send({type: "session_start", provider: "claude", sessionId: "leaf-show", task: "t", repo: "r", districts: [
      {id: "src", name: "src", path: "src", lot: 5, side: 2, files: files},
      {id: "web", name: "web", path: "web", lot: 2, side: 2, files: [{path: "web/index.html", name: "index.html", plot: 0, tier: 3, lines: 80}]},
    ], buildings: [], seq: 0})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})
    send({type: "agent_spawn", agentId: "w1", role: "worker", label: "Worker", seq: 0})
    send({type: "agent_activity", agentId: "w1", building: "web", action: "edit", path: "web/index.html", file: "index.html", seq: 0})
    await waitFiguresSettled(main, ["w1"], 10000)
    await sleep(500)

    let holdAfterMs = 700
    if (stage === "exit:success") send({type: "agent_done", agentId: "w1", outcome: "success", seq: 0})
    else if (stage === "exit:failed") {
      send({type: "agent_done", agentId: "w1", outcome: "failed", seq: 0})
      holdAfterMs = 450
    } else if (stage === "push") {
      send({type: "repo_op", op: "push", ok: true, remote: "origin", district: "", seq: 0})
      holdAfterMs = 420
    } else {
      send({type: "repo_op", op: "pull", ok: true, remote: "origin", district: "src", seq: 0})
      holdAfterMs = 900
    }
    await sleep(holdAfterMs)
    fx.timeScale = 0
    print("[TG-LEAF] showing " + stage)
  }
}
