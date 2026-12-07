/**
 * Repository-scale city: a protocol-v2 session with dozens of files across six districts.
 *  - every file is a building, every district has a name plate;
 *  - a file added later takes its own plot (the district's grid even grows) and no existing
 *    building moves; the new file's exact plot is the one highlighted;
 *  - a worker stands on the roof of the file it edits, and its question bubble floats above
 *    the skyline; bubble -> answer is still two pinches;
 *  - pinching a district shows its enlarged neighbourhood with one selectable building per file.
 * The events are injected through the same path Replay and Live use.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {findSceneObjectByName, sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, bubbleObject, districtObject, findChild, fmt, getMain, waitFiguresSettled, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"
import {SKYLINE_MAX_CM} from "../Scripts/ThinkingGlassesCityLayout"

interface File {
  path: string
  name: string
  plot: number
  tier: number
  lines: number
}

const DISTRICTS = [
  {id: "src-app", name: "src/app", count: 14, side: 4},
  {id: "src-ui", name: "src/ui", count: 9, side: 4},
  {id: "server", name: "Server", count: 7, side: 3},
  {id: "tests", name: "Tests", count: 6, side: 3},
  {id: "docs", name: "Docs", count: 3, side: 3},
  {id: "root", name: "my-repo", count: 2, side: 2},
]
const TIER_LINES = [20, 90, 200, 400, 700]

function fileOf(d: {id: string; name: string}, i: number): File {
  const tier = 1 + ((i * 7 + d.id.length) % 5)
  const name = "file" + i + (i % 3 === 0 ? ".md" : ".ts")
  return {path: d.name.toLowerCase() + "/" + name, name: name, plot: i, tier: tier, lines: TIER_LINES[tier - 1]}
}

@component
export class TGRepoCityScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const send = (e: object) => main.injectEvent(JSON.stringify(e))

    // --- Dozens of files -> dozens of buildings across named districts -------------------
    const all: {district: string; file: File}[] = []
    const districts = DISTRICTS.map((d, lot) => {
      const files: File[] = []
      for (let i = 0; i < d.count; i++) {
        const f = fileOf(d, i)
        files.push(f)
        all.push({district: d.id, file: f})
      }
      return {id: d.id, name: d.name, path: d.name.toLowerCase(), lot: lot, side: d.side, files: files}
    })
    send({type: "session_start", provider: "repo", sessionId: "leaf-repo", task: "", repo: "my-repo", districts: districts, buildings: [], seq: 0})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})
    await sleep(300)

    expect(main.getDistrictCount(), "districts").toBe(6)
    expect(main.getBuildingCount(), "file buildings").toBe(41)
    expect(main.labels.getDistrictLabelTexts().join(","), "district name plates").toBe(DISTRICTS.map((d) => d.name).join(","))
    for (const d of DISTRICTS) expect(!!districtObject(d.id), "District_" + d.id + " exists").toBe(true)

    // No two buildings share a spot.
    const before = all.map((a) => main.getFileRoofWorld(a.district, a.file.path))
    const plotsBefore = all.map((a) => main.getFilePlot(a.district, a.file.path))
    for (let i = 0; i < before.length; i++) {
      for (let j = i + 1; j < before.length; j++) {
        const dx = before[i].x - before[j].x
        const dz = before[i].z - before[j].z
        expect(Math.hypot(dx, dz) > 0.5, `${all[i].file.path} and ${all[j].file.path} stand on the same spot`).toBe(true)
      }
    }

    // --- New files: each takes a free plot and no existing building moves ------------------
    const fresh: File = {path: "src/app/brand-new.ts", name: "brand-new.ts", plot: 14, tier: 1, lines: 4}
    const fresh2: File = {path: "src/app/another.ts", name: "another.ts", plot: 15, tier: 3, lines: 200}
    send({type: "file_added", district: "src-app", file: fresh, side: 4, seq: 0})
    send({type: "file_touch", district: "src-app", path: fresh.path, kind: "create", tier: 1, lines: 4, seq: 0})
    send({type: "file_added", district: "src-app", file: fresh2, side: 4, seq: 0})
    send({type: "file_touch", district: "src-app", path: fresh.path, kind: "edit", tier: 2, lines: 60, seq: 0})
    await sleep(300)

    expect(main.getBuildingCount(), "file buildings after two new files").toBe(43)
    expect(main.getFilePlot("src-app", fresh.path), "new file's plot").toBe("0:14")
    expect(main.getHighlightedFile("src-app"), "the edited file is the highlighted one").toBe(fresh.name)
    const worstMove = (): number => {
      let worst = 0
      for (let i = 0; i < all.length; i++) {
        expect(main.getFilePlot(all[i].district, all[i].file.path), all[i].file.path + " kept its plot").toBe(plotsBefore[i])
        const now = main.getFileRoofWorld(all[i].district, all[i].file.path)
        worst = Math.max(worst, Math.hypot(now.x - before[i].x, now.z - before[i].z))
      }
      return worst
    }
    const moved = worstMove()
    expect(moved < 0.01, `an existing building moved ${moved.toFixed(3)} cm when files were added`).toBe(true)

    // The 17th file does not fit a 4 x 4 grid: the bridge grows the district to 5 x 5. Every
    // file keeps its plot and its neighbours; the block only tightens.
    const fresh3: File = {path: "src/app/overflow.ts", name: "overflow.ts", plot: 16, tier: 2, lines: 90}
    send({type: "file_added", district: "src-app", file: fresh3, side: 5, seq: 0})
    await sleep(300)
    expect(main.getBuildingCount(), "file buildings after the grid grew").toBe(44)
    expect(main.getFilePlot("src-app", fresh3.path), "overflow file's plot").toBe("0:16")
    const tightened = worstMove()
    expect(tightened < 2, `a building moved ${tightened.toFixed(3)} cm when the grid grew`).toBe(true)
    // ...and nobody changes places: left/right and front/back order inside the block is kept.
    for (let i = 0; i < 14; i++) {
      for (let j = i + 1; j < 14; j++) {
        const ni = main.getFileRoofWorld("src-app", all[i].file.path)
        const nj = main.getFileRoofWorld("src-app", all[j].file.path)
        const sameX = Math.sign(Math.round((before[i].x - before[j].x) * 100)) === Math.sign(Math.round((ni.x - nj.x) * 100))
        const sameZ = Math.sign(Math.round((before[i].z - before[j].z) * 100)) === Math.sign(Math.round((ni.z - nj.z) * 100))
        expect(sameX && sameZ, `${all[i].file.path} and ${all[j].file.path} changed places when the grid grew`).toBe(true)
      }
    }
    print("[TG-LEAF] c4 44 buildings; existing buildings moved " + moved.toFixed(4) + " cm on add, at most " +
      tightened.toFixed(3) + " cm when one district's grid grew 4x4 -> 5x5")

    // --- A worker on its file's roof; its question floats above the skyline ---------------
    const edited = all[20] // a file in src/ui
    send({type: "agent_spawn", agentId: "w1", role: "worker", label: "UI worker", seq: 0})
    send({type: "agent_activity", agentId: "w1", building: edited.district, action: "edit", file: edited.file.name, path: edited.file.path, seq: 0})
    await waitFiguresSettled(main, ["w1"], 10000)
    const roof = main.getFileRoofWorld(edited.district, edited.file.path)
    const stand = main.getAgentWorldPosition("w1")
    expect(stand.distance(roof) < 0.3, `worker at ${fmt(stand)} stands on its file's roof ${fmt(roof)}`).toBe(true)
    expect(main.getHighlightedFile(edited.district), "worker's file highlighted").toBe(edited.file.name)

    send({type: "input_request", requestId: "leaf-q1", agentId: "w1", question: "Keep the old layout?", options: ["Keep it", "Replace it"], seq: 0})
    await waitUntil(() => main.isBubbleVisible("w1"), 3000, () => "question bubble never appeared")
    const cityY = findSceneObjectByName("CityRoot").getTransform().getWorldPosition().y
    const bubbleY = bubbleObject("w1").getTransform().getWorldPosition().y
    expect(bubbleY > cityY + SKYLINE_MAX_CM, `bubble (y ${bubbleY.toFixed(1)}) floats above the tallest possible building`).toBe(true)

    // --- Pinch a district: enlarged neighbourhood, one selectable building per file -------
    await interactor.pinch("Pick", "District_src-app")
    await waitUntil(() => main.isDistrictOpen("src-app"), 2000, () => "district did not open")
    await sleep(500)
    const focus = findSceneObjectByName("FocusRoot")
    let fileObjects = 0
    for (let i = 0; i < focus.getChildrenCount(); i++) if (focus.getChild(i).name.indexOf("FocusFile_") === 0) fileObjects++
    expect(fileObjects, "selectable buildings in the neighbourhood").toBe(17)
    expect(main.isBubbleVisible("w1"), "bubble still shown beside the open neighbourhood").toBe(true)
    await interactor.pinch("FocusFile_14", "FocusRoot")
    await sleep(200)
    expect(main.getSelectedFile(), "selected file").toBe(fresh.path)
    expect(!!findChild(focus, "FocusFile_14"), "selecting keeps the building objects").toBe(true)

    // --- Bubble -> answer is still two pinches ---------------------------------------------
    await interactor.pinch("Bubble_w1")
    await waitUntil(() => main.isCardOpen(), 2000, () => "card did not open on bubble pinch")
    expect(main.isDistrictOpen("src-app"), "the card replaces the open neighbourhood").toBe(false)
    expect(main.getCardQuestionText(), "card question").toBe("Keep the old layout?")
    await interactor.pinch("AnswerButton0")
    // No bridge in this scenario: play its part (the acknowledgement, then the resume).
    send({type: "input_ack", requestId: "leaf-q1", answer: "Keep it", seq: 0})
    await waitUntil(() => main.getCardStatusText() !== "", 2000, () => "no status after the answer was acknowledged")
    send({type: "resume", requestId: "leaf-q1", agentId: "w1", seq: 0})
    await waitUntil(() => !main.isHandRaised("w1"), 3000, () => "hand still raised after resume")

    // --- Frame time with the full city on screen -------------------------------------------
    await sleep(3500)
    print("[TG-LEAF] c4 " + main.getFrameStats())
  }
}
