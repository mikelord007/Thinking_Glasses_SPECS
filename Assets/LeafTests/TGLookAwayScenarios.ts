/**
 * Done criterion 2 - "Replay: I can find the worker while looking away."
 * Two passes (each scenario run starts from a reset Lens):
 *  a) TGLookAwayFadeScenario: keep looking at the laptop -> one chime, arrow shown, arrow gone
 *     after ~3 s, no second chime, bubble still at the worker.
 *  b) TGLookAwayTurnScenario: look at the laptop, then turn to the city -> arrow disappears as
 *     soon as the "?" bubble is in view, no second chime, bubble still at the worker.
 * All assertions read Lens state (chime play count, arrow state, bubble objects), never audio.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {findSceneObjectByName, nextFrame, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {ThinkingGlassesMain} from "../Scripts/ThinkingGlassesMain"
import {
  AGENTS,
  CameraPin,
  EYE_WORLD,
  TGInteractor,
  bubbleObject,
  fmt,
  getMain,
  isWorldPointInView,
  startReplay,
} from "./ThinkingGlassesLeafHelpers"

interface LookAwayContext {
  main: ThinkingGlassesMain
  pin: CameraPin
  tRequest: number
}

export function laptopWorld(): vec3 {
  return findSceneObjectByName("LaptopStandIn").getTransform().getWorldPosition()
}

export function bubbleCenter(): vec3 {
  const b = bubbleObject(AGENTS.api)
  if (!b) throw new Error("Bubble_worker-api does not exist")
  return b.getTransform().getWorldPosition()
}

/** The bubble exists, is enabled and sits right above the API worker. */
export function expectBubbleAtWorker(main: ThinkingGlassesMain, when: string): void {
  const b = bubbleObject(AGENTS.api)
  expect(b !== null, `Bubble_worker-api exists (${when})`).toBe(true)
  expect(b.enabled, `Bubble_worker-api enabled (${when})`).toBe(true)
  expect(main.isBubbleVisible(AGENTS.api), `isBubbleVisible(worker-api) (${when})`).toBe(true)
  const c = b.getTransform().getWorldPosition()
  const f = main.getAgentWorldPosition(AGENTS.api)
  const horiz = Math.hypot(c.x - f.x, c.z - f.z)
  expect(horiz < 1.0, `bubble ${fmt(c)} is above worker ${fmt(f)} (horizontal ${horiz.toFixed(2)} cm) (${when})`).toBe(true)
  expect(c.y > f.y, `bubble above worker (${when})`).toBe(true)
}

export async function lookAwayUntilRequest(scenario: ScriptComponent): Promise<LookAwayContext> {
  await sleep(1500)
  const main = getMain()
  const interactor = new TGInteractor()
  const tStart = await startReplay(interactor, main)

  // Turn toward the laptop BEFORE the API worker asks (request at replayRequestDelaySec = 8 s).
  const pin = new CameraPin(scenario, main.camera)
  pin.set(laptopWorld(), EYE_WORLD)
  await sleep(300)
  expect(main.getChimePlayCount(), "no chime before the request").toBe(0)
  expect(main.isArrowVisible(), "no arrow before the request").toBe(false)
  const lead = getTime() - tStart
  expect(lead < 7, `camera turned to the laptop ${lead.toFixed(2)} s after Start Replay (before the 8 s request)`).toBe(true)

  await waitUntil(() => main.getChimePlayCount() > 0, 15000, () => "no chime: the request never arrived")
  const tRequest = getTime()
  print(`[TG-LEAF] c2 request arrived ${(tRequest - tStart).toFixed(2)} s after Start Replay`)

  // Precondition: the bubble really is out of view while looking at the laptop.
  const inView = isWorldPointInView(main.camera, bubbleCenter())
  expect(inView, `bubble ${fmt(bubbleCenter())} out of view while looking at the laptop ${fmt(laptopWorld())}`).toBe(false)

  expect(main.getChimePlayCount(), "exactly one chime for the request").toBe(1)
  expect(main.isArrowVisible(), "arrow visible (attention state)").toBe(true)
  expect(main.offscreenArrow.isVisible(), "arrow UI visible").toBe(true)
  expect(findSceneObjectByName("OffscreenArrowRoot").enabled, "OffscreenArrowRoot enabled").toBe(true)
  expect(main.isHandRaised(AGENTS.api), "API worker hand raised").toBe(true)
  const audio = findSceneObjectByName("CityRoot").getComponent("Component.AudioComponent") as AudioComponent
  expect(audio !== null && !isNull(audio) && audio.audioTrack !== null, "chime AudioComponent on CityRoot has a track").toBe(true)
  expectBubbleAtWorker(main, "request arrived")
  return {main, pin, tRequest}
}

@component
export class TGLookAwayFadeScenario extends Scenario {
  async run(): Promise<void> {
    const ctx = await lookAwayUntilRequest(this)
    const main = ctx.main
    try {
      // Keep looking at the laptop.
      await sleep(1500)
      expect(main.isArrowVisible(), "arrow still visible 1.5 s after the request").toBe(true)
      await waitUntil(() => !main.isArrowVisible(), 5000, () => "arrow never faded while looking away")
      const fadedAfter = getTime() - ctx.tRequest
      print(`[TG-LEAF] c2a arrow gone ${fadedAfter.toFixed(2)} s after the request`)
      expect(fadedAfter > 2.4 && fadedAfter < 3.8, `arrow faded after ~3 s (was ${fadedAfter.toFixed(2)} s)`).toBe(true)
      expect(findSceneObjectByName("OffscreenArrowRoot").enabled, "OffscreenArrowRoot disabled after fade").toBe(false)
      expect(main.getChimePlayCount(), "still exactly one chime after the fade").toBe(1)

      await sleep(2000)
      expect(main.isArrowVisible(), "arrow does not come back while still looking away").toBe(false)
      expect(main.getChimePlayCount(), "no second chime").toBe(1)
      expectBubbleAtWorker(main, "after fade")
    } finally {
      ctx.pin.release()
    }
  }
}
