/**
 * Not a check: sets up a small city with a parent, two workers and a pending question,
 * and leaves one theme applied so it can be looked at (and captured) in the Preview.
 * Each run shows the next theme: christmas, halloween, classic. The theme setting
 * persists, so run c11-themes (or pick Classic in Settings) to go back.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {sleep} from "Leaf.lspkg/Utils/common/Utils"
import {getMain, waitFiguresSettled, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"

const STAGES: ("christmas" | "halloween" | "classic")[] = ["christmas", "halloween", "classic"]
const STAGE_KEY = "tg.themeShowStage"

@component
export class TGThemeShowcaseScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    await waitForMainStarted(main)
    const views = main.getViews()
    const send = (e: object) => main.injectEvent(JSON.stringify(e))

    const store = global.persistentStorageSystem.store
    const index = store.has(STAGE_KEY) ? store.getInt(STAGE_KEY) % STAGES.length : 0
    store.putInt(STAGE_KEY, index + 1)
    const theme = STAGES[index]
    views.applySettings({sound: "all", reducedEffects: false, theme: theme})

    const src = ["a.ts", "b.ts", "c.md", "d.json"].map((name, i) => ({path: "src/" + name, name: name, plot: i, tier: 2 + (i % 3), lines: 60}))
    const web = ["index.html", "app.js", "style.css"].map((name, i) => ({path: "web/" + name, name: name, plot: i, tier: 3 - (i % 2), lines: 80}))
    const api = ["server.py", "routes.py"].map((name, i) => ({path: "api/" + name, name: name, plot: i, tier: 4 - i, lines: 80}))
    send({type: "session_start", provider: "claude", sessionId: "leaf-theme-show", task: "t", repo: "r", districts: [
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
    print("[TG-LEAF] showing theme " + theme)
  }
}
