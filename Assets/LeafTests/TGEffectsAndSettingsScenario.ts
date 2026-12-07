/**
 * Event animations, sounds and Settings, from injected session events:
 *  - a worker that succeeds leaves through the portal (arrow, portal); one that fails leaves
 *    differently; neither replays for a snapshot after a reconnect;
 *  - a commit alone triggers nothing; a confirmed push throws the bolt to the cloud named
 *    after the real remote; a pull rains;
 *  - muted: the push animation still plays, silently, and a pending question still shows;
 *    "requests only" keeps just the request chime;
 *  - reduced effects: the cue remains, with no particles.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, getMain, waitFiguresSettled, waitForMainStarted, pinchMenu} from "./ThinkingGlassesLeafHelpers"

@component
export class TGEffectsAndSettingsScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const views = main.getViews()
    const fx = views.getEffects()
    const send = (e: object) => main.injectEvent(JSON.stringify(e))
    const count = (log: string[], name: string) => log.filter((x) => x === name).length

    // Settings persist between runs: start from known ones.
    views.applySettings({sound: "all", reducedEffects: false, theme: "classic"})

    const files = ["a.ts", "b.ts"].map((name, i) => ({path: "src/" + name, name: name, plot: i, tier: 2, lines: 60}))
    send({type: "session_start", provider: "claude", sessionId: "leaf-fx", task: "t", repo: "r", districts: [{id: "src", name: "src", path: "src", lot: 5, side: 2, files: files}], buildings: [], seq: 0})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})
    for (const id of ["w1", "w2"]) {
      send({type: "agent_spawn", agentId: id, role: "worker", label: "Worker " + id, seq: 0})
      send({type: "agent_activity", agentId: id, building: "src", action: "edit", path: "src/a.ts", file: "a.ts", seq: 0})
    }
    // A reconnect snapshot: a worker that had already finished. Nothing may replay for it.
    send({type: "agent_spawn", agentId: "old", role: "worker", label: "Old", seq: 0, replayed: true})
    send({type: "agent_done", agentId: "old", outcome: "success", seq: 0, replayed: true})
    send({type: "repo_op", op: "push", ok: true, remote: "origin", district: "", seq: 0, replayed: true})
    await waitFiguresSettled(main, ["w1", "w2"], 10000)
    expect(fx.getEffectLog().length, "a snapshot replays no effect").toBe(0)
    expect(fx.getSoundLog().length, "and no sound").toBe(0)

    // --- A worker succeeds: arrow and portal -----------------------------------------------------
    send({type: "agent_done", agentId: "w1", outcome: "success", seq: 0})
    await sleep(200)
    expect(fx.getEffectLog().join(","), "success exit").toBe("exit:success")
    expect(fx.getSoundLog()[0], "the arrow is heard").toBe("ArrowShot")
    expect(fx.getParticleCount() > 0, "the arrow is in the air").toBe(true)
    await waitUntil(() => count(fx.getSoundLog(), "PortalOpen") === 1, 3000, () => `portal never opened (${fx.getSoundLog().join(",")})`)

    // --- A worker fails: a different exit ---------------------------------------------------------
    send({type: "agent_done", agentId: "w2", outcome: "failed", seq: 0})
    await sleep(200)
    expect(fx.getEffectLog().join(","), "failed exit is its own effect").toBe("exit:success,exit:failed")
    expect(count(fx.getSoundLog(), "WorkerFizzle"), "and its own sound").toBe(1)
    expect(count(fx.getSoundLog(), "ArrowShot"), "no arrow for a failure").toBe(1)

    // --- A commit is not a push --------------------------------------------------------------------
    send({type: "repo_op", op: "commit", ok: true, remote: "", district: "", seq: 0})
    await sleep(200)
    expect(views.getOpLog().join(","), "the commit was observed").toBe("commit:ok")
    expect(count(fx.getEffectLog(), "push:ok"), "but nothing was pushed").toBe(0)
    expect(fx.getCloudLabel(), "no cloud for a commit").toBe("")

    // --- A confirmed push: the bolt to the cloud, named after the real remote ---------------------
    send({type: "repo_op", op: "push", ok: true, remote: "upstream", district: "", seq: 0})
    await sleep(200)
    expect(count(fx.getEffectLog(), "push:ok"), "push effect").toBe(1)
    expect(fx.getCloudLabel(), "the cloud carries the remote's name").toBe("upstream")
    expect(count(fx.getSoundLog(), "PushZap"), "push sound").toBe(1)
    send({type: "repo_op", op: "pull", ok: true, remote: "origin", district: "src", seq: 0})
    await sleep(200)
    expect(count(fx.getEffectLog(), "pull:ok"), "pull effect").toBe(1)
    expect(count(fx.getSoundLog(), "PullRain"), "rain sound").toBe(1)
    await sleep(2500)

    // --- Muted: the animation still plays, silently; a question still shows ------------------------
    views.applySettings({sound: "mute"})
    const soundsBefore = fx.getSoundLog().length
    send({type: "repo_op", op: "push", ok: true, remote: "origin", district: "", seq: 0})
    await sleep(300)
    expect(count(fx.getEffectLog(), "push:ok"), "muted push still animates").toBe(2)
    expect(fx.getActiveCount() > 0, "and is on screen").toBe(true)
    expect(fx.getSoundLog().length, "with no sound").toBe(soundsBefore)
    expect(main.getChimeVolume(), "the request chime is muted too").toBe(0)
    send({type: "input_request", requestId: "q1", agentId: "parent", question: "Ship it?", options: ["Yes", "No"], replyChannel: "lens", seq: 0})
    await waitUntil(() => main.isBubbleVisible("parent"), 3000, () => "the pending marker must stay visible when muted")
    expect(main.isHandRaised("parent"), "hand raised").toBe(true)

    // --- Requests only ------------------------------------------------------------------------------
    views.applySettings({sound: "requests"})
    send({type: "repo_op", op: "pull", ok: true, remote: "origin", district: "", seq: 0})
    await sleep(300)
    expect(fx.getSoundLog().length, "effect sounds stay silent in requests-only").toBe(soundsBefore)
    expect(main.getChimeVolume() > 0, "the request chime is back").toBe(true)
    // Effects run on the Lens clock (capped per frame): on a slow preview the rain lasts
    // longer in wall time. Wait for the earlier particles to land before counting again.
    await waitUntil(() => fx.getParticleCount() === 0, 15000, () => `earlier particles never settled (${fx.getParticleCount()})`)

    // --- Reduced effects: the cue without particles --------------------------------------------------
    views.applySettings({sound: "all", reducedEffects: true})
    send({type: "repo_op", op: "push", ok: true, remote: "origin", district: "", seq: 0})
    await sleep(300)
    expect(count(fx.getEffectLog(), "push:ok"), "reduced push is still shown").toBe(3)
    expect(fx.getParticleCount(), "with no particles").toBe(0)
    expect(fx.getCloudLabel().indexOf("origin") >= 0, `and a plain label (${fx.getCloudLabel()})`).toBe(true)
    expect(main.isBubbleVisible("parent"), "the question is still showing").toBe(true)

    // --- The Settings card ------------------------------------------------------------------------------
    views.applySettings({sound: "all", reducedEffects: false})
    await pinchMenu(interactor, "settings")
    await waitUntil(() => views.getSettingsRows().length === 3, 2000, () => "settings card did not open")
    expect(views.getSettingsRows()[0], "sound row").toBe("Sound: All sounds")
    await interactor.pinch("SettingsCardButton0")
    await sleep(300)
    expect(views.getSettingsRows()[0], "one pinch: requests only").toBe("Sound: Requests only")
    await interactor.pinch("SettingsCardButton0")
    await sleep(300)
    expect(views.getSettings().sound, "next pinch: mute").toBe("mute")
    await interactor.pinch("SettingsCardButton1")
    await sleep(300)
    expect(views.getSettings().reducedEffects, "effects button reduces").toBe(true)
    views.applySettings({sound: "all", reducedEffects: false, theme: "classic"})

    print("[TG-LEAF] c10 done")
  }
}
