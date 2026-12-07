/**
 * The git railway and the architecture links, from injected companion events:
 *  - Git shows one station per commit, a merge as two incoming tracks, and branch signs;
 *  - pinching a station marks the buildings that commit changed in the city; again clears;
 *  - Architecture from a bridge that sends only `edges` (v1): the city steps aside for a plain
 *    model of the folders with relations, imports and folder nesting read differently, a note
 *    says this bridge only reports imports; a part's card lists its links, a link's card the
 *    bridge's example; nothing is invented (docs has no relation and is not drawn);
 *  - Back returns to the same city: the railway still on, a district pinch opens the district.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, getMain, waitForMainStarted, pinchMenu} from "./ThinkingGlassesLeafHelpers"
import {ArchitectureNames} from "../Scripts/ThinkingGlassesArchitectureView"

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

    // --- Architecture (this bridge sent only v1 `edges`) ------------------------------------------
    const arch = views.getArchitecture()
    await pinchMenu(interactor, "architecture")
    await waitUntil(() => arch.isSettled(), 3000, () => "architecture did not open")
    expect(arch.isCityHidden(), "the city steps aside").toBe(true)
    expect(arch.isFallback(), "edges only: the plain fallback").toBe(true)
    expect(arch.getComponentIds().slice().sort().join(","), "every folder with a relation is a part, docs (none) is not").toBe("lib,root,test,web,web-src")
    expect(arch.getNoteText().indexOf("This bridge only reports imports") === 0, `honest note (${arch.getNoteText()})`).toBe(true)
    const v1Labels = arch.getVisibleLinkLabels().slice().sort().join(",")
    expect(v1Labels, "imports and folder nesting read differently").toBe("imports,imports,is inside")

    await interactor.pinch(ArchitectureNames.componentPrefix + "web-src")
    await waitUntil(() => arch.getSelectedComponent() === "web-src", 2000, () => "web/src was not selected")
    const rows = arch.getCardRows().join(" | ")
    expect(rows.indexOf("In: imports (from Test)") >= 0, `web/src is imported by Test (${rows})`).toBe(true)
    expect(rows.indexOf("Out: is inside (to Web)") >= 0, `web/src is inside Web (${rows})`).toBe(true)
    expect(main.getOpenDetail(), "inspecting a part opens nothing in the city").toBe("none")

    await interactor.pinch(ArchitectureNames.labelPrefix + "root>lib")
    await waitUntil(() => arch.getSelectedLink() === "root>lib", 2000, () => "the link was not selected")
    const ev = arch.getCardRows().join(" | ")
    expect(ev.indexOf("server.js imports lib/static.js") >= 0, `the bridge's example backs the link (${ev})`).toBe(true)

    // Back to city: the railway and its marks are where they were, a district pinch opens it.
    await interactor.pinch(ArchitectureNames.back)
    await waitUntil(() => !arch.isActive(), 2000, () => "Back did not return to the city")
    expect(railway.isVisible(), "the railway is still on").toBe(true)
    await interactor.pinch("Pick", "District_web")
    await waitUntil(() => main.getOpenDetail() === "district:web", 3000, () => `district did not open (${main.getOpenDetail()})`)
    await interactor.pinch("Pick", "District_web")
    await waitUntil(() => main.getOpenDetail() === "none", 3000, () => "district did not close")

    // Leave the scene with a chosen commit.
    await interactor.pinch("Pick", "Station_1392599")
    await sleep(400)
    expect(views.getCommitMarkCount(), "commit marks").toBe(4)

    print("[TG-LEAF] c9 done")
  }
}
