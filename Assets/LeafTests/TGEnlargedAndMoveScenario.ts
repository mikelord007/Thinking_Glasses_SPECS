/**
 * c20 - Enlarged (floor) city and moving the city.
 *  - Replay repo, Compact -> Enlarged through the Settings size: every file has a plot,
 *    nothing stands on a road or another building, open blocks lie in the back half and
 *    in the front half, district clusters are further apart (world cm) than on the desk;
 *    the agents and the pending question survive the switch; the city is bigger and on
 *    the floor, the question card larger.
 *  - Moving the map through the grab bar's API moves buildings, figures, the "?" and the
 *    open card together; Reset position puts it back.
 *  - A large injected repo in Enlarged: every file placed, the same invariants, open land
 *    front and back.
 * Leaves the Lens in Compact at its default position (the size is a stored setting).
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, WORKERS, bubbleObject, fmt, getMain, startReplay, waitFiguresSettled} from "./ThinkingGlassesLeafHelpers"
import {SKYLINE_MAX_CM} from "../Scripts/ThinkingGlassesCityLayout"
import {StreetRect, StreetsPlan, streetRoads, streetShape} from "../Scripts/ThinkingGlassesStreetsLayout"
import {InteractableManipulation} from "InteractionKit.lspkg/Components/Interaction/InteractableManipulation/InteractableManipulation"
import {ThinkingGlassesMain} from "../Scripts/ThinkingGlassesMain"

const LINES = [12, 60, 140, 300, 620]

function overlaps(a: StreetRect, b: StreetRect): boolean {
  return Math.abs(a.x - b.x) * 2 < a.w + b.w - 1e-4 && Math.abs(a.z - b.z) * 2 < a.d + b.d - 1e-4
}

/** Every file of every district on its own block, off the roads, apart from the others, under the skyline. */
function checkPlots(label: string, main: ThinkingGlassesMain, plan: StreetsPlan, files: {district: string; path: string; tier: number; lines: number}[]): number {
  const grid = plan.getGrid()
  const roads = streetRoads()
  const feet: {r: StreetRect; who: string}[] = []
  for (const f of files) {
    const cell = plan.getCell(f.district, f.path)
    expect(!!cell, `${label}: ${f.path} has a plot`).toBe(true)
    if (!cell) continue
    const s = streetShape(f.path, f.tier, f.lines, cell.cellW, cell.cellD, grid.buildingScale)
    const r = {x: cell.x, z: cell.z, w: 2 * s.levels[0].hw, d: 2 * s.levels[0].hd}
    for (const road of roads) expect(overlaps(r, road), `${label}: ${f.path} ${fmt(new vec3(r.x, 0, r.z))} stands on a road`).toBe(false)
    const block = grid.blocks[parseInt(plan.getAddress(f.district, f.path).split(":")[0])]
    expect(plan.getBlocks(f.district).indexOf(block.index) >= 0, `${label}: ${f.path} on its own district's block`).toBe(true)
    expect(Math.abs(r.x - block.x) * 2 <= block.w - r.w + 1e-4 && Math.abs(r.z - block.z) * 2 <= block.d - r.d + 1e-4, `${label}: ${f.path} inside its block`).toBe(true)
    const roofY = s.roofY + (s.spire ? 1.1 * grid.buildingScale : 0)
    expect(roofY < SKYLINE_MAX_CM * grid.buildingScale, `${label}: ${f.path} under the skyline cap (${roofY.toFixed(2)})`).toBe(true)
    feet.push({r: r, who: f.path})
  }
  for (let i = 0; i < feet.length; i++) {
    for (let j = i + 1; j < feet.length; j++) {
      expect(overlaps(feet[i].r, feet[j].r), `${label}: ${feet[i].who} overlaps ${feet[j].who}`).toBe(false)
    }
  }
  return feet.length
}

/** Open blocks behind and in front of the city's middle line. */
function openBackFront(plan: StreetsPlan): {back: number; front: number} {
  const grid = plan.getGrid()
  let back = 0, front = 0
  for (const o of plan.getOpenBlocks()) {
    if (grid.blocks[o.block].z < 0) back++
    else front++
  }
  return {back: back, front: front}
}

/** Mean, over districts, of the edge-to-edge gap to the nearest other district's blocks, in world cm. */
function meanClusterGapWorld(plan: StreetsPlan, ids: string[], worldScale: number): number {
  const grid = plan.getGrid()
  const rects = (id: string) => plan.getBlocks(id).map((b) => grid.blocks[b])
  let sum = 0, n = 0
  for (const a of ids) {
    let best = Infinity
    for (const b of ids) {
      if (a === b) continue
      for (const ra of rects(a)) {
        for (const rb of rects(b)) {
          const dx = Math.max(0, Math.abs(ra.x - rb.x) - (ra.w + rb.w) / 2)
          const dz = Math.max(0, Math.abs(ra.z - rb.z) - (ra.d + rb.d) / 2)
          best = Math.min(best, Math.hypot(dx, dz))
        }
      }
    }
    if (best < Infinity) {
      sum += best
      n++
    }
  }
  return n > 0 ? (sum / n) * worldScale : 0
}

function districtFiles(main: ThinkingGlassesMain): {district: string; path: string; tier: number; lines: number}[] {
  const out: {district: string; path: string; tier: number; lines: number}[] = []
  const ds = main.getState().getDistricts()
  for (const d of ds) for (const f of d.files) out.push({district: d.id, path: f.path, tier: f.tier, lines: f.lines})
  return out
}

@component
export class TGEnlargedAndMoveScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    const cityRoot = findSceneObjectByName("CityRoot")
    try {
      main.getViews().applySettings({sound: "mute", reducedEffects: false, theme: "classic", size: "compact"})
      await sleep(200)
      await startReplay(interactor, main)
      await waitFiguresSettled(main, WORKERS, 12000)

      // --- Compact baseline -------------------------------------------------------------------------
      const compactPlan = main.getCity().getStreetsPlan()
      const ids = main.getState().getDistricts().map((d) => d.id)
      const compactGap = meanClusterGapWorld(compactPlan, ids, cityRoot.getTransform().getWorldScale().x)
      const compactCityPos = cityRoot.getTransform().getWorldPosition()

      // A pending question to carry over.
      await waitUntil(() => WORKERS.some((w) => main.isBubbleVisible(w)), 20000, () => "the replay question never came")
      const asker = WORKERS.filter((w) => main.isBubbleVisible(w))[0]

      // --- Switch to Enlarged through Settings -------------------------------------------------------
      main.setCitySizeSetting("enlarged")
      await sleep(400)
      expect(main.getCity().getCitySize(), "city size").toBe("enlarged")
      expect(main.getViews().getSettings().size, "stored size setting").toBe("enlarged")
      const scale = cityRoot.getTransform().getWorldScale().x
      expect(scale > 2, `the floor city is drawn larger (scale ${scale.toFixed(2)})`).toBe(true)
      const floorPos = cityRoot.getTransform().getWorldPosition()
      expect(floorPos.y < compactCityPos.y - 40, `the floor city is below the desk (${fmt(floorPos)} vs ${fmt(compactCityPos)})`).toBe(true)

      const plan = main.getCity().getStreetsPlan()
      const files = districtFiles(main)
      const placed = checkPlots("replay enlarged", main, plan, files)
      expect(plan.getUnplacedCount(), "every file placed").toBe(0)
      const bf = openBackFront(plan)
      expect(bf.back > 0 && bf.front > 0, `open blocks back ${bf.back} and front ${bf.front}`).toBe(true)
      const enlargedGap = meanClusterGapWorld(plan, ids, scale)
      expect(enlargedGap > compactGap, `districts further apart: ${compactGap.toFixed(1)} -> ${enlargedGap.toFixed(1)} world cm`).toBe(true)

      // Agents and the question carried over.
      expect(main.hasParent(), "parent still there").toBe(true)
      expect(main.getWorkerCount(), "workers still there").toBe(3)
      await waitFiguresSettled(main, WORKERS, 12000)
      expect(main.isBubbleVisible(asker), "the question bubble is still up").toBe(true)
      const figureLocal = cityRoot.getTransform().getInvertedWorldTransform().multiplyPoint(main.getAgentWorldPosition(asker))
      const fp = plan.getGrid()
      expect(Math.abs(figureLocal.x) <= fp.cityW / 2 && Math.abs(figureLocal.z) <= fp.cityD / 2, `the asking worker stands on the floor city ${fmt(figureLocal)}`).toBe(true)
      print("[TG-LEAF] c20 replay enlarged: grid " + fp.id + " (" + (fp.cityW * scale).toFixed(0) + " x " + (fp.cityD * scale).toFixed(0) +
        " cm), " + placed + " plots, open back/front " + bf.back + "/" + bf.front + ", cluster gap " + compactGap.toFixed(1) + " -> " + enlargedGap.toFixed(1) + " cm")

      // Open the card on the floor city: it is larger than on the desk.
      await interactor.pinch("Bubble_" + asker)
      await waitUntil(() => main.isCardOpen(), 3000, () => "card did not open on the floor city")
      const card0 = main.getQuestionCardPose()
      expect(!!card0 && card0.scale > 1.2, `the question card is larger on the floor city (${card0 ? card0.scale.toFixed(2) : "none"})`).toBe(true)

      // --- Move it through the grab bar's API -----------------------------------------------------------
      const placement = main.getPlacement()
      expect(!!placement, "placement exists").toBe(true)
      if (!placement) return
      const handle = placement.getHandle()
      expect(!!handle && handle.getParent() === cityRoot, "the grab bar is on the city").toBe(true)
      const manip = handle ? (handle.getComponent(InteractableManipulation.getTypeName()) as InteractableManipulation) : null
      expect(!!manip && !isNull(manip), "the grab bar carries InteractableManipulation").toBe(true)

      const file0 = files[0]
      const roofBefore = main.getFileRoofWorld(file0.district, file0.path)
      const figBefore = main.getAgentWorldPosition("parent")
      const cardBefore = main.getQuestionCardPose()
      const delta = new vec3(35, 0, -25)
      placement.moveBy(delta)
      await sleep(200)
      const moved = (a: vec3, b: vec3) => b.sub(a).sub(delta).length
      const roofErr = moved(roofBefore, main.getFileRoofWorld(file0.district, file0.path))
      const figErr = moved(figBefore, main.getAgentWorldPosition("parent"))
      const cardAfter = main.getQuestionCardPose()
      const cardErr = cardBefore && cardAfter ? moved(cardBefore.position, cardAfter.position) : 999
      expect(roofErr < 0.5, `a building moved with the map (off by ${roofErr.toFixed(2)} cm)`).toBe(true)
      expect(figErr < 0.5, `the parent moved with the map (off by ${figErr.toFixed(2)} cm)`).toBe(true)
      expect(cardErr < 0.5, `the open card moved with the map (off by ${cardErr.toFixed(2)} cm)`).toBe(true)
      expect(placement.isMoved(), "the city counts as moved").toBe(true)
      const bubble = bubbleObject(asker)
      if (bubble && bubble.enabled) {
        const b = bubble.getTransform().getWorldPosition()
        const f = main.getAgentWorldPosition(asker)
        expect(Math.hypot(b.x - f.x, b.z - f.z) < 1, "the bubble stays over its worker").toBe(true)
      }

      // A turn (Enlarged only) keeps everything on the map.
      placement.turnBy(45)
      await sleep(200)
      const roofTurned = cityRoot.getTransform().getInvertedWorldTransform().multiplyPoint(main.getFileRoofWorld(file0.district, file0.path))
      const roofLocal0 = plan.getCell(file0.district, file0.path)
      expect(!!roofLocal0 && Math.hypot(roofTurned.x - roofLocal0.x, roofTurned.z - roofLocal0.z) < 0.5, "a turned map keeps its buildings on their plots").toBe(true)

      // --- Reset position ---------------------------------------------------------------------------------
      main.getViews().pressSetting("resetPosition")
      await sleep(200)
      const back = cityRoot.getTransform().getWorldPosition()
      const want = placement.getDefaultPosition()
      expect(back.distance(want) < 0.5, `Reset position puts the map back (${fmt(back)} vs ${fmt(want)})`).toBe(true)
      expect(placement.isMoved(), "no longer moved").toBe(false)
      main.getViews().refreshSettings()

      // --- A large repo on the floor -------------------------------------------------------------------------
      const send = (e: object) => main.injectEvent(JSON.stringify(e))
      const big: object[] = []
      const bigFiles: {district: string; path: string; tier: number; lines: number}[] = []
      // A session holds at most MAX_DISTRICTS (10) districts: a large repo is 10 big ones.
      for (let d = 0; d < 10; d++) {
        const id = "pkg" + d
        const n = 14 + ((d * 7) % 31)
        const fs: object[] = []
        for (let i = 0; i < n; i++) {
          const tier = 1 + ((i * 3 + d) % 5)
          const name = "f" + i + ".ts"
          fs.push({path: id + "/" + name, name: name, plot: i, tier: tier, lines: LINES[tier - 1] + i})
          bigFiles.push({district: id, path: id + "/" + name, tier: tier, lines: LINES[tier - 1] + i})
        }
        big.push({id: id, name: "Package " + d, path: id, lot: d, side: 3, files: fs})
      }
      send({type: "session_start", provider: "repo", sessionId: "leaf-enlarged-big", task: "", repo: "big", districts: big, buildings: [], seq: 0})
      send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})
      await sleep(600)
      const bigPlan = main.getCity().getStreetsPlan()
      expect(bigPlan.getSize(), "the large repo is laid out for the floor").toBe("enlarged")
      expect(bigPlan.getUnplacedCount(), "every file of the large repo placed").toBe(0)
      const bigPlaced = checkPlots("large enlarged", main, bigPlan, bigFiles)
      const bigBF = openBackFront(bigPlan)
      expect(bigBF.back > 0 && bigBF.front > 0, `large repo: open blocks back ${bigBF.back} and front ${bigBF.front}`).toBe(true)
      const g = bigPlan.getGrid()
      print("[TG-LEAF] c20 large enlarged: grid " + g.id + ", " + bigPlaced + " plots, open back/front " + bigBF.back + "/" + bigBF.front +
        ", " + main.getFrameStats())
    } finally {
      // Leave the Lens as the other scenarios expect it: Compact, at the desk.
      main.setCitySizeSetting("compact")
      const placement = main.getPlacement()
      if (placement) placement.resetPosition()
      await sleep(200)
    }
  }
}
