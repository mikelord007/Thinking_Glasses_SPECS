/**
 * Replay demonstrates each event animation on cue, as a labelled script:
 *  - clone and pull early (rain), before any worker has finished;
 *  - after the answer: two workers leave through the portal, one is cancelled and leaves
 *    differently, then a commit (nothing happens) and only then the push (bolt to "origin").
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {AGENTS, TGInteractor, getMain, startReplay} from "./ThinkingGlassesLeafHelpers"
import {waitForRequest} from "./TGResolveScenarios"

@component
export class TGReplayCuesScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    const views = main.getViews()
    views.applySettings({sound: "all", reducedEffects: false})
    await startReplay(interactor, main)
    const fx = views.getEffects()
    const count = (name: string) => fx.getEffectLog().filter((x) => x === name).length

    await waitForRequest(main)
    expect(count("clone:ok"), "the script opens with a clone").toBe(1)
    expect(count("pull:ok"), "then a pull").toBe(1)
    expect(count("exit:success"), "nobody has left yet").toBe(0)

    await interactor.pinch("Bubble_" + AGENTS.api)
    await waitUntil(() => main.isCardOpen(), 2000, () => "card did not open")
    await interactor.pinch("AnswerButton0")

    await waitUntil(() => count("exit:success") === 2, 20000, () => `two successful exits (${fx.getEffectLog().join(",")})`)
    await waitUntil(() => count("exit:cancelled") === 1, 5000, () => `one cancelled exit (${fx.getEffectLog().join(",")})`)
    await waitUntil(() => views.getOpLog().indexOf("commit:ok") >= 0, 5000, () => "commit was not observed")
    expect(count("push:ok"), "a commit alone pushes nothing").toBe(0)
    await waitUntil(() => count("push:ok") === 1, 3000, () => "push never played")
    expect(fx.getCloudLabel(), "the cloud is the script's remote").toBe("origin")
    print("[TG-LEAF] c13 done")
  }
}
