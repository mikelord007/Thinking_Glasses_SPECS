/**
 * c16: the head-locked radial menu that replaced the desk dashboard and dock.
 *  - closed by default: the launcher at the bottom centre of the display, Show agent on its left
 *    and Session on its right; no wheel entry can be pinched;
 *  - open, it is a wheel: five entries on one circle round the launcher, evenly spaced, fanning
 *    upward over a half circle, all of it below the view's centre;
 *  - Show agent and Session work with one pinch, without the wheel;
 *  - opening takes its own pinch, and that pinch selects nothing;
 *  - pointing at an entry highlights it before any pinch;
 *  - each entry runs its action exactly once and collapses the wheel;
 *  - the launcher again dismisses the wheel;
 *  - a question arriving, or a change of session state, leaves it closed;
 *  - turned away from the desk the launcher and every entry stay inside the SPECS display,
 *    the wheel still works, and on turning back the city has not moved.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {
  AGENTS,
  CameraPin,
  EYE_WORLD,
  MENU_ENTRY,
  TGInteractor,
  fmt,
  getMain,
  pinchMenu,
  startReplay,
  waitForMainStarted,
} from "./ThinkingGlassesLeafHelpers"
import {DISPLAY_HALF_H_CM, DISPLAY_HALF_W_CM, MENU_DISTANCE_CM} from "../Scripts/ThinkingGlassesRadialMenu"
import {SideViewId} from "../Scripts/ThinkingGlassesSideViews"

const VIEWS: SideViewId[] = ["web", "show", "git", "model", "architecture", "settings"]
/** Tangent half-angles of the SPECS display. */
const TAN_X = DISPLAY_HALF_W_CM / MENU_DISTANCE_CM
const TAN_Y = DISPLAY_HALF_H_CM / MENU_DISTANCE_CM

/** Where `world` falls in the view, as fractions of the display's half extents (|x|,|y| <= 1 inside). */
function displayFraction(camera: Camera, world: vec3): vec2 {
  const local = camera.getSceneObject().getTransform().getInvertedWorldTransform().multiplyPoint(world)
  if (!(local.z < 0)) return new vec2(99, 99)
  return new vec2(local.x / -local.z / TAN_X, local.y / -local.z / TAN_Y)
}

function insideDisplay(camera: Camera, world: vec3, margin: number): boolean {
  const f = displayFraction(camera, world)
  return Math.abs(f.x) <= margin && Math.abs(f.y) <= margin
}

@component
export class TGRadialMenuScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    await waitForMainStarted(main)
    const interactor = new TGInteractor()
    const menu = main.getMenu()
    const views = main.getViews()
    const pin = new CameraPin(this, main.camera)
    const cityT = findSceneObjectByName("CityRoot").getTransform()
    try {
      // Seated, looking at the city.
      pin.set(cityT.getWorldPosition(), EYE_WORLD)
      await sleep(600)

      // --- Closed by default ------------------------------------------------------------------
      expect(menu.isOpen(), "closed at start").toBe(false)
      expect(menu.isSessionOpen(), "no Session card at start").toBe(false)
      expect(findSceneObjectByName("MenuWheel").enabled, "the wheel is hidden").toBe(false)
      let threw = false
      try {
        await interactor.pinch("MenuWeb")
      } catch (e) {
        threw = true
      }
      expect(threw, "no entry can be pinched while closed").toBe(true)
      const launcher = displayFraction(main.camera, menu.getLauncherWorld())
      print(`[TG-LEAF] c16 launcher at ${launcher.x.toFixed(2)}, ${launcher.y.toFixed(2)} of the display's half extents`)
      expect(Math.abs(launcher.x) < 0.15 && launcher.y < -0.5 && launcher.y > -0.85, `launcher at the bottom centre, inset (${launcher.x.toFixed(2)}, ${launcher.y.toFixed(2)})`).toBe(true)
      const showW = menu.getSideButtonWorld("show")
      const sessionW = menu.getSideButtonWorld("session")
      expect(showW !== null && sessionW !== null, "both side buttons exist").toBe(true)
      const showF = displayFraction(main.camera, showW!)
      const sessionF = displayFraction(main.camera, sessionW!)
      expect(showF.x < launcher.x && Math.abs(showF.y - launcher.y) < 0.02, `Show agent sits left of the launcher (${showF.x.toFixed(2)}, ${showF.y.toFixed(2)})`).toBe(true)
      expect(sessionF.x > launcher.x && Math.abs(sessionF.y - launcher.y) < 0.02, `Session sits right of the launcher (${sessionF.x.toFixed(2)}, ${sessionF.y.toFixed(2)})`).toBe(true)
      expect(Math.abs(showF.x) < 0.9 && Math.abs(sessionF.x) < 0.9, "both side buttons inside the display").toBe(true)

      // --- Opening takes its own pinch and selects nothing ---------------------------------------
      await interactor.pinch("MenuLauncher")
      expect(menu.isOpen(), "the launcher opens the wheel").toBe(true)
      for (const id of VIEWS) {
        expect(menu.getSelectCount(id), `opening selected nothing (${id})`).toBe(0)
        expect(views.isViewOn(id), `opening opened no view (${id})`).toBe(false)
      }
      expect(menu.getSelectCount("session"), "opening selected nothing (session)").toBe(0)

      // --- It is a wheel: entries on one circle round the launcher, evenly spaced, a wide sweep ---------
      const wheel = menu.getWheelLayout()
      const radii = wheel.entries.map((p) => p.distance(wheel.launcher))
      const angles = wheel.entries.map((p) => (Math.atan2(p.y - wheel.launcher.y, p.x - wheel.launcher.x) * 180) / Math.PI)
      const steps = angles.slice(1).map((a, i) => Math.abs(a - angles[i]))
      print(`[TG-LEAF] c16 wheel radii ${radii.map((r) => r.toFixed(2)).join(",")} angles ${angles.map((a) => a.toFixed(0)).join(",")}`)
      expect(wheel.ids.join(","), "five wheel entries, left to right").toBe("web,git,model,architecture,settings")
      expect(Math.max(...radii) - Math.min(...radii) < 0.01, "every entry on one circle").toBe(true)
      expect(Math.max(...steps) - Math.min(...steps) < 0.5 && steps[0] > 20, `even angular spacing (${steps.map((x) => x.toFixed(1)).join(",")})`).toBe(true)
      expect(Math.abs(angles[angles.length - 1] - angles[0]) >= 180 - 0.01, "the wheel sweeps a half circle").toBe(true)
      expect(wheel.entries.every((p) => p.y >= wheel.launcher.y - 0.01), "every entry is level with or above the launcher").toBe(true)

      // --- Pointing highlights before the pinch ----------------------------------------------------
      await interactor.pointAt(MENU_ENTRY.git)
      expect(menu.getHighlighted(), "pointing at Git highlights it").toBe("git")
      expect(menu.getSelectCount("git"), "pointing does not select").toBe(0)
      await interactor.stopPointing()
      expect(menu.getHighlighted(), "the highlight goes when the pointer leaves").toBe("")

      // --- The launcher again dismisses ---------------------------------------------------------------
      await interactor.pinch("MenuLauncher")
      expect(menu.isOpen(), "the launcher closes the wheel").toBe(false)
      expect(findSceneObjectByName("MenuWheel").enabled, "the wheel is hidden again").toBe(false)

      // --- Each entry (and Show agent, beside the launcher) runs its action once and leaves the wheel closed ---
      for (const id of VIEWS) {
        await pinchMenu(interactor, id)
        await sleep(200)
        expect(menu.getSelectCount(id), `${id} ran once`).toBe(1)
        expect(menu.isOpen(), `the wheel collapsed after ${id}`).toBe(false)
        expect(views.isViewOn(id), `${id} is showing`).toBe(true)
        views.toggle(id) // put it away again (the same action, through the test hook)
        await sleep(200)
        expect(views.isViewOn(id), `${id} closed again`).toBe(false)
      }

      // --- Session: mode and controls ------------------------------------------------------------------
      await pinchMenu(interactor, "session")
      expect(menu.getSelectCount("session"), "Session ran once").toBe(1)
      expect(menu.isOpen(), "Session does not open the wheel").toBe(false)
      expect(menu.isSessionOpen(), "the Session card is open").toBe(true)
      const rows = menu.getSessionCard().getRowTexts().join(" | ")
      expect(rows.indexOf("Replay") >= 0, `the Session card shows the mode (${rows})`).toBe(true)
      expect(menu.getSessionCard().getButtonIds().join(","), "Start Replay and Go Live").toBe("replay,live")
      await interactor.pinch("MenuLauncher")
      expect(menu.isSessionOpen(), "the launcher closes the Session card").toBe(false)
      expect(menu.isOpen(), "and does not open the wheel in the same pinch").toBe(false)

      // --- A session change and a question leave it closed ------------------------------------------------
      await startReplay(interactor, main)
      expect(menu.isOpen() || menu.isSessionOpen(), "closed after Start Replay").toBe(false)
      await waitUntil(() => main.isBubbleVisible(AGENTS.api), 20000, () => "the replay question never came")
      expect(menu.isOpen(), "a question does not open the wheel").toBe(false)
      expect(menu.isSessionOpen(), "a question does not open the Session card").toBe(false)
      main.injectEvent(JSON.stringify({type: "session_end", seq: 0, sessionId: "replay"}))
      await sleep(300)
      expect(menu.isOpen() || menu.isSessionOpen(), "a session ending does not open the menu").toBe(false)

      // --- Turn away from the desk: the menu comes along and fits in the display ---------------------------
      const cityPos = cityT.getWorldPosition()
      const cityRot = cityT.getWorldRotation()
      pin.set(EYE_WORLD.add(new vec3(-100, 10, 15)), EYE_WORLD) // to the left, a little up
      await sleep(1200)
      expect(insideDisplay(main.camera, cityPos, 1), "the city is out of view").toBe(false)
      expect(insideDisplay(main.camera, menu.getLauncherWorld(), 0.9), `the launcher stays in view (${fmt(menu.getLauncherWorld())})`).toBe(true)
      await interactor.pinch("MenuLauncher")
      expect(menu.isOpen(), "the wheel opens while turned away").toBe(true)
      await sleep(300)
      for (const r of menu.getEntryWorldRects()) {
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            const corner = r.centre.add(r.right.uniformScale(sx)).add(r.up.uniformScale(sy))
            const f = displayFraction(main.camera, corner)
            expect(Math.abs(f.x) <= 0.95 && Math.abs(f.y) <= 0.95, `${r.id} corner inside the display (${f.x.toFixed(2)}, ${f.y.toFixed(2)})`).toBe(true)
            expect(f.y < 0.05, `${r.id} stays in the lower half of the view (${f.y.toFixed(2)})`).toBe(true)
          }
        }
      }
      await interactor.pinch(MENU_ENTRY.git)
      expect(views.isViewOn("git"), "Git works while turned away").toBe(true)
      expect(menu.isOpen(), "and the wheel collapsed").toBe(false)

      // --- Turn back: the city is where it was ------------------------------------------------------------
      pin.set(cityPos, EYE_WORLD)
      await sleep(800)
      const moved = cityT.getWorldPosition().distance(cityPos)
      const turned = Math.abs(cityT.getWorldRotation().dot(cityRot))
      print(`[TG-LEAF] c16 city moved ${moved.toFixed(4)} cm, rotation dot ${turned.toFixed(5)}`)
      expect(moved < 0.01, `the city did not move (${moved} cm)`).toBe(true)
      expect(turned > 0.99999, "the city did not turn").toBe(true)
      expect(insideDisplay(main.camera, cityPos, 1), "the city is in view again").toBe(true)
      expect(insideDisplay(main.camera, menu.getLauncherWorld(), 0.9), "the launcher is in view").toBe(true)
      print("[TG-LEAF] c16 done")
    } finally {
      pin.release()
    }
  }
}

