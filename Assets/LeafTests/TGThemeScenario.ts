/**
 * Themes switch mid-question without disturbing the session:
 *  - a parent and two workers, a question pending (bubble + raised hand);
 *  - classic -> christmas -> halloween while it is pending; after each switch the
 *    districts, buildings, figures and their places, the bubble, the raised hand and
 *    the sound setting are all unchanged, and the figures wear the theme's variants;
 *  - christmas snows (none under reduced effects) and rings its bells once with all
 *    sounds on; halloween puts out its lanterns;
 *  - ends back on classic (settings persist between runs).
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {fmt, getMain, waitFiguresSettled, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"

const IDS = ["parent", "w1", "w2"]

@component
export class TGThemeScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    await waitForMainStarted(main)
    const views = main.getViews()
    const fx = views.getEffects()
    const send = (e: object) => main.injectEvent(JSON.stringify(e))
    const count = (log: string[], name: string) => log.filter((x) => x === name).length

    views.applySettings({sound: "all", reducedEffects: false, theme: "classic"})
    expect(main.getThemeId(), "starts classic").toBe("classic")

    const src = ["a.ts", "b.ts", "c.md"].map((name, i) => ({path: "src/" + name, name: name, plot: i, tier: 2 + i, lines: 60}))
    const web = [{path: "web/index.html", name: "index.html", plot: 0, tier: 3, lines: 80}, {path: "web/app.js", name: "app.js", plot: 1, tier: 2, lines: 40}]
    send({type: "session_start", provider: "claude", sessionId: "leaf-theme", task: "t", repo: "r", districts: [
      {id: "src", name: "src", path: "src", lot: 5, side: 2, files: src},
      {id: "web", name: "web", path: "web", lot: 2, side: 2, files: web},
    ], buildings: [], seq: 0})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})
    send({type: "agent_spawn", agentId: "w1", role: "worker", label: "Worker one", seq: 0})
    send({type: "agent_activity", agentId: "w1", building: "src", action: "edit", path: "src/a.ts", file: "a.ts", seq: 0})
    send({type: "agent_spawn", agentId: "w2", role: "worker", label: "Worker two", seq: 0})
    send({type: "agent_activity", agentId: "w2", building: "web", action: "read", path: "web/index.html", file: "index.html", seq: 0})
    await waitFiguresSettled(main, IDS, 10000)

    send({type: "input_request", requestId: "q-theme", agentId: "w1", question: "Keep the old API?", options: ["Yes", "No"], replyChannel: "lens", seq: 0})
    await waitUntil(() => main.isBubbleVisible("w1"), 3000, () => "the question bubble never showed")
    expect(main.isHandRaised("w1"), "w1 raises its hand").toBe(true)
    expect(main.getFigureVariant("parent"), "classic parent").toBe("classic-parent")
    expect(main.getFigureVariant("w1"), "classic worker").toBe("classic-worker")

    const districts = main.getDistrictCount()
    const buildings = main.getBuildingCount()
    const places = IDS.map((id) => main.getAgentWorldPosition(id))
    const chip = main.getChipText("w2")

    const checkPreserved = async (label: string) => {
      await sleep(400)
      expect(main.getDistrictCount(), label + ": districts").toBe(districts)
      expect(main.getBuildingCount(), label + ": buildings").toBe(buildings)
      expect(main.getWorkerCount(), label + ": workers").toBe(2)
      expect(main.hasParent(), label + ": parent").toBe(true)
      IDS.forEach((id, i) => {
        const p = main.getAgentWorldPosition(id)
        expect(p.distance(places[i]) < 0.01, `${label}: ${id} stays at ${fmt(places[i])} (now ${fmt(p)})`).toBe(true)
      })
      expect(main.isBubbleVisible("w1"), label + ": the question bubble stays").toBe(true)
      expect(main.isHandRaised("w1"), label + ": the hand stays raised").toBe(true)
      expect(main.getChipText("w2"), label + ": w2 still shows its activity").toBe(chip)
      expect(views.getSettings().sound, label + ": sound setting unchanged").toBe("all")
      expect(views.getSettings().reducedEffects, label + ": effects setting unchanged").toBe(false)
    }

    // --- Christmas ------------------------------------------------------------------------------
    const bellsBefore = count(fx.getSoundLog(), "Bells")
    views.applySettings({theme: "christmas"})
    expect(main.getThemeId(), "christmas applied").toBe("christmas")
    await checkPreserved("christmas")
    expect(main.getFigureVariant("parent"), "Santa parent").toBe("santa")
    expect(main.getFigureVariant("w1"), "reindeer worker").toBe("reindeer")
    expect(main.getFigureVariant("w2"), "reindeer worker 2").toBe("reindeer")
    expect(main.getSnowflakeCount() > 0, "it snows").toBe(true)
    expect(main.getLanternCount(), "no lanterns at Christmas").toBe(0)
    expect(count(fx.getSoundLog(), "Bells"), "bells ring once").toBe(bellsBefore + 1)

    views.applySettings({reducedEffects: true})
    await sleep(200)
    expect(main.getSnowflakeCount(), "no snowfall under reduced effects").toBe(0)
    expect(main.getFigureVariant("parent"), "still Santa").toBe("santa")
    views.applySettings({reducedEffects: false})
    await sleep(200)
    expect(main.getSnowflakeCount() > 0, "snow returns").toBe(true)

    // --- Halloween ------------------------------------------------------------------------------
    views.applySettings({theme: "halloween"})
    expect(main.getThemeId(), "halloween applied").toBe("halloween")
    await checkPreserved("halloween")
    expect(main.getFigureVariant("parent"), "ghost parent").toBe("ghost")
    expect(main.getFigureVariant("w1"), "spectral worker").toBe("spectre")
    expect(main.getSnowflakeCount(), "no snow at Halloween").toBe(0)
    expect(main.getLanternCount() >= 4, "lanterns are out").toBe(true)
    expect(count(fx.getSoundLog(), "Bells"), "no bells for Halloween").toBe(bellsBefore + 1)

    // A muted switch to Christmas stays silent.
    views.applySettings({sound: "mute"})
    views.applySettings({theme: "christmas"})
    await sleep(200)
    expect(count(fx.getSoundLog(), "Bells"), "muted: no bells").toBe(bellsBefore + 1)
    expect(main.isBubbleVisible("w1"), "muted: question still showing").toBe(true)

    // --- Back to classic --------------------------------------------------------------------------
    views.applySettings({sound: "all", reducedEffects: false, theme: "classic"})
    await checkPreserved("classic again")
    expect(main.getFigureVariant("parent"), "classic parent again").toBe("classic-parent")
    expect(main.getFigureVariant("w2"), "classic worker again").toBe("classic-worker")
    expect(main.getSnowflakeCount(), "no snow").toBe(0)
    expect(main.getLanternCount(), "no lanterns").toBe(0)

    print("[TG-LEAF] c11 done")
  }
}
