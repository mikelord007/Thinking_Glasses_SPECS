/**
 * c15 - the Streets layout, from injected session events:
 *  - every file has a cell; no building overlaps a road or another building;
 *  - files added to a small city fill free cells, then an open block, and no existing
 *    building moves;
 *  - the same repo laid out twice (two sessions) gives the same addresses;
 *  - a waiting worker's "?" floats above the skyline and is pickable; the two-pinch
 *    reply completes.
 * Ends back on the Classic layout (the setting persists).
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, bubbleObject, fmt, getMain, waitFiguresSettled, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"
import {SKYLINE_MAX_CM} from "../Scripts/ThinkingGlassesCityLayout"
import {STREET_BLOCKS, StreetRect, streetRoads, streetShape} from "../Scripts/ThinkingGlassesStreetsLayout"

interface File {
  path: string
  name: string
  plot: number
  tier: number
  lines: number
}

const LINES = [12, 60, 140, 300, 620]

function filesFor(dir: string, n: number, salt: number): File[] {
  const out: File[] = []
  for (let i = 0; i < n; i++) {
    const tier = 1 + ((i * 3 + salt) % 5)
    const name = "f" + i + (i % 2 ? ".ts" : ".md")
    out.push({path: dir + "/" + name, name: name, plot: i, tier: tier, lines: LINES[tier - 1] + i})
  }
  return out
}

function overlaps(a: StreetRect, b: StreetRect): boolean {
  return Math.abs(a.x - b.x) * 2 < a.w + b.w - 1e-4 && Math.abs(a.z - b.z) * 2 < a.d + b.d - 1e-4
}

@component
export class TGStreetsLayoutScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const send = (e: object) => main.injectEvent(JSON.stringify(e))
    main.getViews().applySettings({sound: "mute", reducedEffects: false, theme: "classic", layout: "streets"})
    expect(main.getLayoutId(), "layout switched").toBe("streets")
    const plan = () => main.getCity().getStreetsPlan()

    // --- A small repo -----------------------------------------------------------------------
    const small = [
      {id: "web", name: "Web", path: "web", lot: 0, side: 3, files: filesFor("web", 5, 0)},
      {id: "api", name: "API", path: "api", lot: 1, side: 3, files: filesFor("api", 4, 1)},
      {id: "tests", name: "Tests", path: "tests", lot: 2, side: 2, files: filesFor("tests", 3, 2)},
    ]
    const start = (sessionId: string) =>
      send({type: "session_start", provider: "repo", sessionId: sessionId, task: "", repo: "small", districts: small, buildings: [], seq: 0})
    start("leaf-streets-1")
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})
    await sleep(300)
    expect(!!plan(), "a Streets plan exists").toBe(true)

    const all: {district: string; file: File}[] = []
    for (const d of small) for (const f of d.files) all.push({district: d.id, file: f})

    const check = (label: string) => {
      const p = plan()
      const roads = streetRoads()
      const feet: {r: StreetRect; who: string}[] = []
      for (const a of all) {
        const cell = p.getCell(a.district, a.file.path)
        expect(!!cell, `${label}: ${a.file.path} has a cell`).toBe(true)
        if (!cell) continue
        const s = streetShape(a.file.path, a.file.tier, a.file.lines, cell.cellW, cell.cellD)
        const r = {x: cell.x, z: cell.z, w: 2 * s.levels[0].hw, d: 2 * s.levels[0].hd}
        for (const road of roads) expect(overlaps(r, road), `${label}: ${a.file.path} ${fmt(new vec3(r.x, 0, r.z))} stands on a road`).toBe(false)
        // ...and inside one of its own district's blocks.
        const block = STREET_BLOCKS[parseInt(p.getAddress(a.district, a.file.path).split(":")[0])]
        expect(p.getBlocks(a.district).indexOf(block.index) >= 0, `${label}: ${a.file.path} is on its own district's block`).toBe(true)
        expect(Math.abs(r.x - block.x) * 2 <= block.w - r.w && Math.abs(r.z - block.z) * 2 <= block.d - r.d, `${label}: ${a.file.path} inside its block`).toBe(true)
        feet.push({r: r, who: a.file.path})
        const roofY = s.roofY + (s.spire ? 1.1 : 0)
        expect(roofY < SKYLINE_MAX_CM, `${label}: ${a.file.path} lower than the skyline cap (${roofY.toFixed(2)})`).toBe(true)
      }
      for (let i = 0; i < feet.length; i++) {
        for (let j = i + 1; j < feet.length; j++) {
          expect(overlaps(feet[i].r, feet[j].r), `${label}: ${feet[i].who} overlaps ${feet[j].who}`).toBe(false)
        }
      }
    }
    check("small city")
    const openBefore = plan().getOpenBlocks().length
    expect(openBefore >= 10, `a small repo leaves open land (${openBefore} open blocks)`).toBe(true)
    const kinds = plan().getOpenBlocks().map((o) => o.kind)
    expect(kinds.indexOf("park") >= 0 && kinds.indexOf("lawn") >= 0, `open land has a park and plain lawns (${kinds.join(",")})`).toBe(true)

    // --- Same repo again: same addresses --------------------------------------------------------
    const addresses1 = all.map((a) => plan().getAddress(a.district, a.file.path))
    start("leaf-streets-2")
    await sleep(300)
    const addresses2 = all.map((a) => plan().getAddress(a.district, a.file.path))
    expect(addresses2.join(" "), "the same repo gets the same addresses").toBe(addresses1.join(" "))
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})

    // --- Growth: free cells first, then an open block; nobody moves ------------------------------
    const roofsBefore = all.map((a) => main.getFileRoofWorld(a.district, a.file.path))
    const webBlocks = plan().getBlocks("web").length
    const extra: File[] = []
    for (let i = 0; i < 12; i++) {
      const f: File = {path: "web/new" + i + ".ts", name: "new" + i + ".ts", plot: 5 + i, tier: 2, lines: 70 + i}
      extra.push(f)
      send({type: "file_added", district: "web", file: f, side: 5, seq: 0})
    }
    await sleep(300)
    for (const f of extra) all.push({district: "web", file: f})
    const webBlocksAfter = plan().getBlocks("web").length
    expect(webBlocksAfter > webBlocks, `Web grew into an open block (${webBlocks} -> ${webBlocksAfter})`).toBe(true)
    expect(plan().getOpenBlocks().length, "one open block became building land").toBe(openBefore - (webBlocksAfter - webBlocks))
    let worst = 0
    for (let i = 0; i < roofsBefore.length; i++) {
      const now = main.getFileRoofWorld(all[i].district, all[i].file.path)
      worst = Math.max(worst, Math.hypot(now.x - roofsBefore[i].x, now.z - roofsBefore[i].z))
    }
    expect(worst < 0.001, `an existing building moved ${worst.toFixed(4)} cm`).toBe(true)
    check("grown city")
    print("[TG-LEAF] c15 " + all.length + " buildings, Web " + webBlocks + " -> " + webBlocksAfter + " blocks, open " +
      openBefore + " -> " + plan().getOpenBlocks().length + ", worst move " + worst.toFixed(4) + " cm")

    // --- A waiting worker among the rooftops --------------------------------------------------------
    const target = all[all.length - 1]
    send({type: "agent_spawn", agentId: "w1", role: "worker", label: "Web worker", seq: 0})
    send({type: "agent_activity", agentId: "w1", building: target.district, action: "edit", file: target.file.name, path: target.file.path, seq: 0})
    await waitFiguresSettled(main, ["w1"], 10000)
    const roof = main.getFileRoofWorld(target.district, target.file.path)
    const stand = main.getAgentWorldPosition("w1")
    expect(stand.distance(roof) < 0.3, `worker at ${fmt(stand)} stands on its roof ${fmt(roof)}`).toBe(true)
    send({type: "input_request", requestId: "leaf-s1", agentId: "w1", question: "Streets or Classic?", options: ["Streets", "Classic"], replyChannel: "lens", seq: 0})
    await waitUntil(() => main.isBubbleVisible("w1"), 3000, () => "question bubble never appeared")
    const cityY = findSceneObjectByName("CityRoot").getTransform().getWorldPosition().y
    const bubbleY = bubbleObject("w1").getTransform().getWorldPosition().y
    expect(bubbleY > cityY + SKYLINE_MAX_CM, `bubble (y ${bubbleY.toFixed(1)}) floats above the skyline`).toBe(true)

    // --- Pinch a district: the enlarged neighbourhood shows every file --------------------------------
    await interactor.pinch("Pick", "District_web")
    await waitUntil(() => main.isDistrictOpen("web"), 2000, () => "district did not open")
    await sleep(500)
    const focus = findSceneObjectByName("FocusRoot")
    let fileObjects = 0
    for (let i = 0; i < focus.getChildrenCount(); i++) if (focus.getChild(i).name.indexOf("FocusFile_") === 0) fileObjects++
    expect(fileObjects, "selectable buildings in the Streets neighbourhood").toBe(17)

    // --- Two pinches: bubble, then answer ------------------------------------------------------------
    await interactor.pinch("Bubble_w1")
    await waitUntil(() => main.isCardOpen(), 2000, () => "card did not open on bubble pinch")
    expect(main.getCardQuestionText(), "card question").toBe("Streets or Classic?")
    await interactor.pinch("AnswerButton0")
    send({type: "input_ack", requestId: "leaf-s1", answer: "Streets", seq: 0})
    await waitUntil(() => main.getCardStatusText() !== "", 2000, () => "no status after the acknowledgement")
    send({type: "resume", requestId: "leaf-s1", agentId: "w1", seq: 0})
    await waitUntil(() => !main.isHandRaised("w1"), 3000, () => "hand still raised after resume")

    // --- Switch back: the same city in Classic ----------------------------------------------------------
    main.getViews().applySettings({layout: "classic"})
    await sleep(300)
    expect(main.getLayoutId(), "back on Classic").toBe("classic")
    expect(!!main.getCity().getStreetsPlan(), "no Streets plan in Classic").toBe(false)
    expect(main.getBuildingCount(), "every building is still there").toBe(all.length)
    print("[TG-LEAF] c15 " + main.getFrameStats())
  }
}
