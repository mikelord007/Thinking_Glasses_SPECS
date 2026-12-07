/**
 * The git railway and the architecture links, from injected companion events:
 *  - Git shows one station per commit, a merge as two incoming tracks, and branch signs;
 *  - pinching a station marks the buildings that commit changed in the city; again clears;
 *  - Architecture marks the districts that have relations; choosing a district shows at most
 *    two labelled links (a verified import and a folder relation read differently) and does
 *    not open the district; a district without relations says so;
 *  - with Architecture off, a district pinch opens the district as before.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, getMain, waitForMainStarted, pinchMenu} from "./ThinkingGlassesLeafHelpers"

const file = (path: string, plot: number) => ({path: path, name: path.split("/").pop(), plot: plot, tier: 2, lines: 40})

@component
export class TGGitAndArchitectureScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const views = main.getViews()
    const send = (e: object) => main.injectEvent(JSON.stringify(e))

    send({type: "session_start", provider: "codex", sessionId: "leaf-git", task: "Booking page", repo: "tg-demo-booking", buildings: [], seq: 0, districts: [
      {id: "root", name: "tg-demo-booking", path: "", lot: 1, side: 2, files: [file("server.js", 0), file("package.json", 1)]},
      {id: "lib", name: "Lib", path: "lib", lot: 6, side: 2, files: [file("lib/static.js", 0)]},
      {id: "web", name: "Web", path: "web", lot: 2, side: 2, files: [file("web/index.html", 0), file("web/styles.css", 1)]},
      {id: "web-src", name: "web/src", path: "web/src", lot: 5, side: 2, files: [file("web/src/booking.js", 0), file("web/src/slots.js", 1)]},
      {id: "test", name: "Test", path: "test", lot: 0, side: 2, files: [file("test/slots.test.mjs", 0)]},
      {id: "docs", name: "Docs", path: "docs", lot: 3, side: 2, files: [file("docs/notes.md", 0)]},
    ]})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})

    // The demo project's real history: a branch with one commit, merged back.
    const c = (sha: string, subject: string, parents: string[], row: number, lane: number, extra: object) =>
      Object.assign({sha: sha + "0000000000000000000000000000000000", short: sha.substring(0, 7), subject: subject, parents: parents.map((p) => p + "0000000000000000000000000000000000"), parentsShown: parents.map((p) => p + "0000000000000000000000000000000000"), refs: [], isHead: false, isMerge: false, row: row, lane: lane, files: []}, extra)
    send({type: "git_graph", state: "ok", head: {branch: "main", detached: false, sha: "f45ae43"}, truncated: false, lanes: 2, seq: 0, commits: [
      c("f45ae43", "Mark the web sources as ES modules", ["f9f068e"], 0, 0, {isHead: true, refs: ["HEAD -> main"], files: [{district: "web", path: "web/package.json"}]}),
      c("f9f068e", "Merge slot tests", ["60ee0f1", "703edb3"], 1, 0, {isMerge: true}),
      c("703edb3", "Test the evening slots", ["1392599"], 2, 1, {refs: ["slot-tests"], files: [{district: "test", path: "test/slots.test.mjs"}]}),
      c("60ee0f1", "Tighten the booking copy", ["1392599"], 3, 0, {files: [{district: "web", path: "web/index.html"}]}),
      c("1392599", "Booking page with evening slots", [], 4, 0, {files: [{district: "web", path: "web/index.html"}, {district: "web", path: "web/styles.css"}, {district: "web-src", path: "web/src/booking.js"}, {district: "root", path: "server.js"}]}),
    ]})
    send({type: "architecture", seq: 0, edges: [
      {from: "root", to: "lib", kind: "import", count: 1, example: "server.js imports lib/static.js"},
      {from: "test", to: "web-src", kind: "import", count: 1, example: "test/slots.test.mjs imports web/src/slots.js"},
      {from: "web-src", to: "web", kind: "folder", count: 1, example: "web/src is inside web"},
    ]})
    await sleep(500)

    // --- Git railway -----------------------------------------------------------------------------
    const railway = views.getRailway()
    expect(railway.isVisible(), "the railway is on demand").toBe(false)
    await pinchMenu(interactor, "git")
    await waitUntil(() => railway.isVisible(), 2000, () => "railway did not appear")
    expect(railway.getStationCount(), "one station per commit").toBe(5)
    expect(railway.getMergeCount(), "the merge has two incoming tracks").toBe(1)
    const signs = railway.getSignTexts().join(" | ")
    expect(signs.indexOf("main") >= 0 && signs.indexOf("slot-tests") >= 0, `branch signs (${signs})`).toBe(true)

    // A station's commit lights up its files in the city.
    await interactor.pinch("Pick", "Station_1392599")
    await waitUntil(() => railway.getSelected().indexOf("1392599") === 0, 2000, () => "station was not selected")
    expect(railway.getInfoText().indexOf("Booking page with evening slots") >= 0, `info plate (${railway.getInfoText()})`).toBe(true)
    expect(views.getCommitMarkCount(), "four files of that commit stand in the city").toBe(4)
    await interactor.pinch("Pick", "Station_703edb3")
    await sleep(300)
    expect(views.getCommitMarkCount(), "another commit, another set of files").toBe(1)
    await interactor.pinch("Pick", "Station_703edb3")
    await sleep(300)
    expect(railway.getSelected(), "pinching the station again clears it").toBe("")
    expect(views.getCommitMarkCount(), "and its marks").toBe(0)

    // --- Architecture -----------------------------------------------------------------------------
    const overlay = views.getOverlay()
    await pinchMenu(interactor, "architecture")
    await waitUntil(() => overlay.isActive(), 2000, () => "architecture did not turn on")
    expect(overlay.getHintDistricts().slice().sort().join(","), "districts with relations are marked, the others are not").toBe("lib,root,test,web,web-src")

    await interactor.pinch("Pick", "District_web-src")
    await waitUntil(() => overlay.getSelectedDistrict() === "web-src", 2000, () => "district was not chosen")
    expect(main.getOpenDetail(), "choosing a district for its links does not open it").toBe("none")
    const links = overlay.getShownLinks()
    expect(links.length, "web/src has two relations").toBe(2)
    expect(links[0].kind + ":" + links[0].label, "the verified import comes first").toBe("import:used by Test")
    expect(links[1].kind + ":" + links[1].label, "the folder relation reads differently").toBe("folder:inside Web")

    await interactor.pinch("Pick", "District_docs")
    await waitUntil(() => overlay.getSelectedDistrict() === "docs", 2000, () => "docs was not chosen")
    expect(overlay.getShownLinks().length, "no relation is invented").toBe(0)
    expect(overlay.getNoticeText(), "and the overlay says so").toBe("No verified links")

    await interactor.pinch("Pick", "District_root")
    await sleep(300)
    const rootLinks = overlay.getShownLinks()
    expect(rootLinks.length === 1 && rootLinks[0].label === "imports Lib", `root imports lib (${rootLinks.map((l) => l.label).join(", ")})`).toBe(true)

    // Off again: the layer goes, and a district pinch opens the district.
    await pinchMenu(interactor, "architecture")
    await waitUntil(() => !overlay.isActive(), 2000, () => "architecture did not turn off")
    expect(overlay.getShownLinks().length, "links go with the layer").toBe(0)
    await interactor.pinch("Pick", "District_web")
    await waitUntil(() => main.getOpenDetail() === "district:web", 3000, () => `district did not open (${main.getOpenDetail()})`)

    // Leave the scene showing both layers at once: a chosen commit and a chosen district.
    await interactor.pinch("Pick", "District_web")
    await waitUntil(() => main.getOpenDetail() === "none", 3000, () => "district did not close")
    await pinchMenu(interactor, "architecture")
    await interactor.pinch("Pick", "District_web-src")
    await interactor.pinch("Pick", "Station_1392599")
    await sleep(400)
    expect(overlay.getShownLinks().length, "links and commit marks can show together").toBe(2)
    expect(views.getCommitMarkCount(), "commit marks").toBe(4)

    print("[TG-LEAF] c9 done")
  }
}
