/**
 * A finished worker leaves the city and frees its place:
 *  - after agent_done the figure shrinks away and is no longer counted;
 *  - a long session can spawn more workers in total than the city shows at once;
 *  - a finished worker that works again comes back.
 * The events are injected through the same path Replay and Live use.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {findSceneObjectByName, sleep} from "Leaf.lspkg/Utils/common/Utils"
import {getMain, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"
import {MAX_WORKERS} from "../Scripts/ThinkingGlassesCityLayout"

const LEAVE_WAIT_MS = 3000

function shown(agentId: string): boolean {
  const obj = findSceneObjectByName("Figure_" + agentId)
  return !!obj && obj.enabled
}

@component
export class TGWorkerLeavesScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    await waitForMainStarted(main)
    const send = (e: object) => main.injectEvent(JSON.stringify(e))

    const files = [{path: "src/a.ts", name: "a.ts", plot: 0, tier: 2, lines: 90}]
    send({type: "session_start", provider: "claude", sessionId: "leaf-leave", task: "", repo: "r", districts: [{id: "src", name: "src", path: "src", lot: 0, side: 2, files: files}], buildings: [], seq: 0})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})

    // Fill the city with workers.
    for (let i = 0; i < MAX_WORKERS; i++) {
      send({type: "agent_spawn", agentId: "w" + i, role: "worker", label: "Worker " + i, seq: 0})
      send({type: "agent_activity", agentId: "w" + i, action: "read", building: "src", path: "src/a.ts", file: "a.ts", seq: 0})
    }
    await sleep(500)
    expect(main.getWorkerCount(), "workers after spawning").toBe(MAX_WORKERS)
    expect(shown("w0"), "w0 shown while working").toBe(true)

    // They all finish: each one leaves; the parent stays.
    for (let i = 0; i < MAX_WORKERS; i++) send({type: "agent_done", agentId: "w" + i, seq: 0})
    await sleep(LEAVE_WAIT_MS)
    expect(main.getWorkerCount(), "workers after they finished").toBe(0)
    for (let i = 0; i < MAX_WORKERS; i++) expect(shown("w" + i), "w" + i + " left").toBe(false)
    expect(shown("parent"), "parent still shown").toBe(true)

    // A later worker still gets a place.
    send({type: "agent_spawn", agentId: "late", role: "worker", label: "Late", seq: 0})
    send({type: "agent_activity", agentId: "late", action: "edit", building: "src", path: "src/a.ts", file: "a.ts", seq: 0})
    await sleep(500)
    expect(shown("late"), "a worker spawned after the first six is shown").toBe(true)
    expect(main.getWorkerCount(), "workers with the late one").toBe(1)

    // A finished worker that works again comes back.
    send({type: "agent_activity", agentId: "w0", action: "edit", building: "src", path: "src/a.ts", file: "a.ts", seq: 0})
    await sleep(1000)
    expect(shown("w0"), "w0 back after new activity").toBe(true)
    expect(main.getWorkerCount(), "workers with w0 back").toBe(2)

    print("[TG-LEAF] c5 done")
  }
}
