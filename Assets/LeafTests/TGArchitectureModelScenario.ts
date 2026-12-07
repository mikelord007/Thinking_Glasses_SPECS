/**
 * The Architecture view from a v2 `architecture` event (bridge/PROTOCOL.md's example):
 *  - opening it replaces the city with the model; the session keeps running;
 *  - before any pinch: the four parts are named on their slabs and the main relation
 *    ("sends session events") is drawn with its label; the quiet "tests" link is not;
 *  - pinching a part shows its modules inside it and a card with its purpose, where that
 *    came from, its modules and its links; pinching a link label shows the evidence line;
 *  - nothing moves while inspecting;
 *  - a question asked meanwhile shows a badge on the board;
 *  - Back returns to the same city: same buildings, same agents, same name plates.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, fmt, getMain, waitFiguresSettled, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"
import {ArchitectureNames} from "../Scripts/ThinkingGlassesArchitectureView"

/** bridge/PROTOCOL.md, "architecture" example (version 2), verbatim. */
export const EXAMPLE = {
  "type": "architecture",
  "edges": [
    {
      "from": "bridge-test",
      "to": "bridge-lib",
      "kind": "import",
      "count": 35,
      "example": "bridge/test/architecture.test.js imports bridge/lib/architecture.js"
    }
  ],
  "version": 2,
  "repo": "Thinking_Glasses_SPECS",
  "summary": "4 main parts: Bridge, Spectacles Lens, Web page, Coding session",
  "headline": "Bridge sends session events → Spectacles Lens; Coding session posts hook events → Bridge",
  "components": [
    {
      "id": "c-bridge",
      "name": "Bridge",
      "purpose": "Local companion that turns one coding-agent session into Thinking Glasses city events",
      "purposeFrom": {
        "file": "bridge/package.json",
        "line": 5,
        "excerpt": "\"description\": \"Local companion that turns one coding-agent session into Thinking Glasses city events.\","
      },
      "role": "server",
      "tier": "primary",
      "platform": "Node.js",
      "folders": [
        "bridge"
      ],
      "files": [],
      "districts": [
        "bridge",
        "bridge-lib"
      ],
      "fileCount": 23,
      "entryFiles": [
        {
          "path": "bridge/server.js",
          "why": "package.json \"start\": \"node server.js\""
        }
      ],
      "modules": [
        {
          "path": "bridge/server.js",
          "name": "server.js",
          "kind": "file",
          "purpose": "Thinking Glasses bridge: a thin local companion between one coding-agent session and the…",
          "purposeFrom": {
            "line": 2
          },
          "lines": 295,
          "importedBy": 0,
          "entry": true,
          "carries": [
            "c-bridge>c-lens",
            "x-coding-session>c-bridge",
            "c-lens>c-bridge"
          ]
        },
        {
          "path": "bridge/lib/codex.js",
          "name": "codex.js",
          "kind": "file",
          "purpose": "Codex adapter. The bridge owns a codex app-server on a local WebSocket and joins as a…",
          "purposeFrom": {
            "line": 1
          },
          "lines": 412,
          "importedBy": 3,
          "carries": [
            "c-bridge>x-coding-session"
          ]
        }
      ],
      "moreModules": 9,
      "incoming": [
        "x-coding-session>c-bridge",
        "c-lens>c-bridge",
        "s-tests>c-bridge"
      ],
      "outgoing": [
        "c-bridge>c-lens",
        "c-bridge>x-coding-session"
      ],
      "collapsedConnections": 0
    },
    {
      "id": "c-lens",
      "name": "Spectacles Lens",
      "purpose": "Lens Studio project; runs on Spectacles glasses",
      "purposeFrom": {
        "file": "Thinking.esproj",
        "line": 28,
        "excerpt": "- Spectacles"
      },
      "role": "lens",
      "tier": "primary",
      "platform": "Spectacles (Lens Studio)",
      "folders": [
        "Assets"
      ],
      "files": [],
      "districts": [
        "assets-scripts",
        "assets-scripts-meshes"
      ],
      "fileCount": 36,
      "entryFiles": [
        {
          "path": "Assets/Scripts/ThinkingGlassesMain.ts",
          "why": "Lens Studio @component"
        }
      ],
      "modules": [
        {
          "path": "Assets/Scripts/ThinkingGlassesMain.ts",
          "name": "ThinkingGlassesMain.ts",
          "kind": "file",
          "purpose": "Entry point of the Thinking Glasses Lens",
          "purposeFrom": {
            "line": 1
          },
          "lines": 813,
          "importedBy": 3,
          "entry": true,
          "carries": [
            "c-bridge>c-lens",
            "c-lens>c-bridge"
          ]
        },
        {
          "path": "Assets/Scripts/ThinkingGlassesLiveFeed.ts",
          "name": "ThinkingGlassesLiveFeed.ts",
          "kind": "file",
          "purpose": "The Live transport for session events",
          "purposeFrom": {
            "line": 1
          },
          "lines": 398,
          "importedBy": 1,
          "carries": [
            "c-bridge>c-lens",
            "c-lens>c-bridge"
          ]
        }
      ],
      "moreModules": 26,
      "incoming": [
        "c-bridge>c-lens",
        "s-tests>c-lens"
      ],
      "outgoing": [
        "c-lens>c-bridge"
      ],
      "collapsedConnections": 0
    },
    {
      "id": "x-coding-session",
      "name": "Coding session",
      "tier": "external",
      "role": "external",
      "external": true,
      "platform": "Claude Code, Codex",
      "purpose": "Claude Code or Codex working in this repo, on this computer",
      "purposeFrom": {
        "derived": "hook configs, MCP setup lines and agent processes found in the repo"
      },
      "folders": [],
      "files": [],
      "districts": [],
      "fileCount": 0,
      "entryFiles": [],
      "modules": [],
      "moreModules": 0,
      "evidence": [
        {
          "file": "bridge/hooks/claude-settings.example.json",
          "line": 4,
          "excerpt": "\"UserPromptSubmit\": [{ \"hooks\": [{ \"type\": \"http\", \"url\": \"http://127.0.0.1:8787/hook/claude\", \"timeout\": 5 }] }],"
        },
        {
          "file": ".claude/settings.json",
          "line": 4,
          "excerpt": "\"UserPromptSubmit\": [{ \"hooks\": [{ \"type\": \"http\", \"url\": \"http://127.0.0.1:8787/hook/claude\", \"timeout\": 5 }] }],"
        },
        {
          "file": "bridge/lib/codex.js",
          "line": 47,
          "excerpt": "this.server = spawn(\"codex\", [\"app-server\", \"--listen\", this.url], { shell: true, stdio: [\"ignore\", \"pipe\", \"pipe\"] });"
        }
      ],
      "incoming": [
        "c-bridge>x-coding-session"
      ],
      "outgoing": [
        "x-coding-session>c-bridge"
      ],
      "collapsedConnections": 0
    },
    {
      "id": "s-tests",
      "name": "Tests",
      "purpose": "Checks Spectacles Lens, Bridge",
      "purposeFrom": {
        "derived": "what the test files import"
      },
      "role": "tests",
      "tier": "supporting",
      "platform": "TypeScript",
      "folders": [
        "Assets/LeafTests",
        "bridge/test"
      ],
      "files": [],
      "districts": [
        "assets-leaftests",
        "bridge-test"
      ],
      "fileCount": 39,
      "entryFiles": [],
      "modules": [
        {
          "path": "Assets/LeafTests",
          "name": "LeafTests",
          "kind": "folder",
          "purpose": "26 files",
          "lines": 0,
          "carries": []
        },
        {
          "path": "bridge/test",
          "name": "test",
          "kind": "folder",
          "purpose": "13 files",
          "lines": 0,
          "carries": []
        }
      ],
      "moreModules": 0,
      "incoming": [],
      "outgoing": [
        "s-tests>c-bridge",
        "s-tests>c-lens"
      ],
      "collapsedConnections": 0
    }
  ],
  "connections": [
    {
      "id": "c-bridge>c-lens",
      "from": "c-bridge",
      "to": "c-lens",
      "label": "sends session events",
      "kind": "websocket",
      "basis": "source",
      "strength": 3,
      "count": 1,
      "also": [],
      "evidence": [
        {
          "file": "Assets/Scripts/ThinkingGlassesLiveFeed.ts",
          "line": 220,
          "excerpt": "const socket = this.internetModule.createWebSocket(url);"
        },
        {
          "file": "bridge/server.js",
          "line": 88,
          "excerpt": "for (const ws of clients) if (ws.readyState === 1) ws.send(text);"
        },
        {
          "file": "Assets/Scripts/ThinkingGlassesMain.ts",
          "line": 84,
          "excerpt": "bridgeAddress: string = \"127.0.0.1:8787\";"
        }
      ],
      "prominent": true
    },
    {
      "id": "x-coding-session>c-bridge",
      "from": "x-coding-session",
      "to": "c-bridge",
      "label": "posts hook events",
      "kind": "hook",
      "basis": "config",
      "strength": 3,
      "count": 4,
      "also": [
        {
          "kind": "mcp",
          "label": "calls MCP tools",
          "count": 2
        }
      ],
      "evidence": [
        {
          "file": "bridge/hooks/claude-settings.example.json",
          "line": 4,
          "excerpt": "\"UserPromptSubmit\": [{ \"hooks\": [{ \"type\": \"http\", \"url\": \"http://127.0.0.1:8787/hook/claude\", \"timeout\": 5 }] }],"
        },
        {
          "file": "bridge/server.js",
          "line": 222,
          "excerpt": "if (req.method === \"POST\" && url.pathname === \"/hook/claude\") {"
        },
        {
          "file": ".claude/settings.json",
          "line": 4,
          "excerpt": "\"UserPromptSubmit\": [{ \"hooks\": [{ \"type\": \"http\", \"url\": \"http://127.0.0.1:8787/hook/claude\", \"timeout\": 5 }] }],"
        }
      ],
      "prominent": true
    },
    {
      "id": "s-tests>c-bridge",
      "from": "s-tests",
      "to": "c-bridge",
      "label": "tests",
      "kind": "tests",
      "basis": "import",
      "strength": 1,
      "count": 35,
      "also": [],
      "evidence": [
        {
          "file": "bridge/test/architecture.test.js",
          "line": 9,
          "excerpt": "const { readArchitecture } = require(\"../lib/architecture\");"
        },
        {
          "file": "bridge/test/architecture.test.js",
          "line": 10,
          "excerpt": "const { Inventory } = require(\"../lib/inventory\");"
        },
        {
          "file": "bridge/test/archmodel.test.js",
          "line": 9,
          "excerpt": "const { buildArchitectureModel, submitArchitectureClaims, clearArchitectureClaims, loadClaims, verifyEvidence, LIMITS }…"
        }
      ],
      "prominent": false
    }
  ],
  "limits": {
    "truncated": true,
    "components": {
      "primary": 3,
      "supporting": 3,
      "external": 1,
      "foldedIntoOther": 0
    },
    "connections": {
      "total": 6,
      "shown": 6,
      "collapsed": 0
    },
    "filesScanned": 111,
    "filesTooLarge": 0,
    "agentClaims": {
      "applied": 0,
      "dropped": 0
    },
    "notScanned": "Only the files in the city are read (no dependencies, build output, hidden or very large files). Imports: relative JS/TS/Python and workspace packages."
  },
  "seq": 0
}

const file = (path: string, plot: number) => ({path: path, name: path.split("/").pop(), plot: plot, tier: 2, lines: 40})

@component
export class TGArchitectureModelScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const main = getMain()
    const interactor = new TGInteractor()
    await waitForMainStarted(main)
    const views = main.getViews()
    const arch = views.getArchitecture()
    const send = (e: object) => main.injectEvent(JSON.stringify(e))
    if (main.isArchitectureOpen()) main.setArchitectureOpen(false)

    send({type: "session_start", provider: "claude", sessionId: "leaf-arch-model", task: "Explain the project", repo: "Thinking_Glasses_SPECS", buildings: [], seq: 0, districts: [
      {id: "bridge", name: "bridge", path: "bridge", lot: 1, side: 2, files: [file("bridge/server.js", 0), file("bridge/package.json", 1)]},
      {id: "assets-scripts", name: "Assets/Scripts", path: "Assets/Scripts", lot: 2, side: 2, files: [file("Assets/Scripts/ThinkingGlassesMain.ts", 0), file("Assets/Scripts/ThinkingGlassesLiveFeed.ts", 1)]},
    ]})
    send({type: "agent_spawn", agentId: "parent", role: "parent", label: "Parent", seq: 0})
    send({type: "agent_spawn", agentId: "w1", role: "worker", label: "Read the bridge", task: "Read the bridge", seq: 0})
    send({type: "agent_activity", agentId: "w1", building: "bridge", action: "read", path: "bridge/server.js", file: "server.js", detail: "", seq: 0})
    await waitFiguresSettled(main, ["w1"], 10000)
    send({type: "agent_activity", agentId: "w1", building: "bridge", action: "idle", seq: 0})
    await sleep(500)

    // The city as it was.
    const buildingsBefore = main.getBuildingCount()
    const districtsBefore = main.getDistrictCount()
    const platesBefore = main.getVisibleDistrictLabels().slice().sort().join(",")
    const agentBefore = {parent: main.getAgentWorldPosition("parent"), w1: main.getAgentWorldPosition("w1")}
    expect(buildingsBefore > 0 && platesBefore !== "", `a city to come back to (${buildingsBefore} buildings, plates ${platesBefore})`).toBe(true)

    send(EXAMPLE)
    await sleep(200)

    // --- Open: the model replaces the city --------------------------------------------------
    main.setArchitectureOpen(true)
    await waitUntil(() => arch.isSettled(), 3000, () => "architecture did not open")
    expect(arch.isCityHidden(), "the city steps aside").toBe(true)
    expect(main.getVisibleDistrictLabels().length, "and its name plates").toBe(0)
    expect(arch.isFallback(), "a v2 model, not the imports-only fallback").toBe(false)

    // Before any pinch: the parts and the main relation can be read.
    const names = arch.getComponentNames()
    expect(names.length, `four parts (${names.join(", ")})`).toBe(4)
    for (const n of ["Bridge", "Spectacles Lens", "Coding session", "Tests"]) {
      expect(names.indexOf(n) >= 0, `"${n}" is named on its slab (${names.join(", ")})`).toBe(true)
    }
    const bridgeFace = arch.getComponentFaceText("c-bridge")
    expect(bridgeFace.indexOf("Local companion") >= 0, `the Bridge says what it is for (${bridgeFace})`).toBe(true)
    let labels = arch.getVisibleLinkLabels()
    expect(labels.indexOf("sends session events") >= 0, `the main relation is drawn and labelled (${labels.join(", ")})`).toBe(true)
    expect(labels.indexOf("posts hook events") >= 0, `the coding session's relation too (${labels.join(", ")})`).toBe(true)
    expect(labels.indexOf("tests"), "the quiet tests link waits for a selection").toBe(-1)
    expect(arch.getShownModuleChips("c-bridge").length, "no module chips before a selection").toBe(0)
    expect(arch.getNoteText().indexOf("Scan cut:") === 0, `the scan's cuts are owned up to (${arch.getNoteText()})`).toBe(true)
    expect(arch.getTitleText().indexOf("Architecture · Thinking_Glasses_SPECS") === 0, `title (${arch.getTitleText()})`).toBe(true)

    const at = arch.getComponentWorldPositions()
    const unmoved = (what: string) => {
      const now = arch.getComponentWorldPositions()
      for (const id of Object.keys(at)) {
        const d = now[id] ? now[id].distance(at[id]) : 999
        expect(d < 0.01, `${what}: ${id} stays at ${fmt(at[id])} (now ${now[id] ? fmt(now[id]) : "gone"})`).toBe(true)
      }
    }

    // --- Pinch a part: its modules and its links ------------------------------------------------
    await interactor.pinch(ArchitectureNames.componentPrefix + "c-bridge")
    await waitUntil(() => arch.getSelectedComponent() === "c-bridge", 2000, () => "the Bridge was not selected")
    expect(arch.getCardTitle().indexOf("Bridge") === 0, `card title (${arch.getCardTitle()})`).toBe(true)
    let rows = arch.getCardRows().join(" | ")
    expect(rows.indexOf("From bridge/package.json:5") >= 0, `where the purpose came from (${rows})`).toBe(true)
    expect(rows.indexOf("server.js (entry)") >= 0, `its entry module (${rows})`).toBe(true)
    expect(rows.indexOf("+9 more modules") >= 0, `the modules not listed are counted (${rows})`).toBe(true)
    expect(rows.indexOf("Out: sends session events (to Spectacles Lens)") >= 0, `outgoing link (${rows})`).toBe(true)
    expect(rows.indexOf("posts hook events (from Coding session)") >= 0, `incoming link (${rows})`).toBe(true)
    const chips = arch.getShownModuleChips("c-bridge")
    expect(chips.length > 0 && chips[0] === "server.js", `module chips inside the slab (${chips.join(", ")})`).toBe(true)
    labels = arch.getVisibleLinkLabels()
    expect(labels.indexOf("tests") >= 0, `the Bridge's quiet link shows now (${labels.join(", ")})`).toBe(true)
    unmoved("after selecting a part")

    // --- Pinch a link label: its evidence ----------------------------------------------------------
    await interactor.pinch(ArchitectureNames.labelPrefix + "c-bridge>c-lens")
    await waitUntil(() => arch.getSelectedLink() === "c-bridge>c-lens", 2000, () => "the link was not selected")
    rows = arch.getCardRows().join(" | ")
    expect(rows.indexOf("sends session events") >= 0, `the link's label (${rows})`).toBe(true)
    expect(rows.indexOf("Assets/Scripts/ThinkingGlassesLiveFeed.ts:220  const socket = this.internetModule.createWebSocket(url);") >= 0, `the evidence line (${rows})`).toBe(true)
    expect(arch.getShownModuleChips("c-bridge").length, "the part's chips go with its selection").toBe(0)
    unmoved("after selecting a link")

    // --- The honest note -----------------------------------------------------------------------------
    await interactor.pinch(ArchitectureNames.note)
    await waitUntil(() => arch.getCardTitle() === "What the scan saw", 2000, () => `the note did not open (${arch.getCardTitle()})`)
    rows = arch.getCardRows().join(" | ")
    expect(rows.indexOf("111 files read") >= 0, `what was read (${rows})`).toBe(true)

    // --- A question meanwhile: the board says so --------------------------------------------------------
    send({type: "input_request", requestId: "q-arch", agentId: "w1", question: "Keep reading?", options: ["Yes", "No"], replyChannel: "lens", seq: 0})
    await waitUntil(() => arch.getBadgeText() !== "", 2000, () => "no badge for the question")
    expect(arch.getBadgeText().indexOf("Read the bridge asks") >= 0, `who asks (${arch.getBadgeText()})`).toBe(true)
    unmoved("after a question")

    // --- Back to the same city ---------------------------------------------------------------------
    await interactor.pinch(ArchitectureNames.back)
    await waitUntil(() => !main.isArchitectureOpen(), 2000, () => "Back did not return to the city")
    expect(arch.isCityHidden(), "the city is back").toBe(false)
    expect(arch.getCardTitle(), "the card went with the model").toBe("")
    expect(main.getBuildingCount(), "same buildings").toBe(buildingsBefore)
    expect(main.getDistrictCount(), "same districts").toBe(districtsBefore)
    expect(main.getVisibleDistrictLabels().slice().sort().join(","), "same name plates").toBe(platesBefore)
    for (const id of ["parent", "w1"]) {
      const before = id === "parent" ? agentBefore.parent : agentBefore.w1
      const now = main.getAgentWorldPosition(id)
      expect(now.distance(before) < 1, `${id} is where it was (${fmt(before)} -> ${fmt(now)})`).toBe(true)
    }
    await waitUntil(() => main.isBubbleVisible("w1"), 2000, () => "the question's bubble is not showing in the city")

    send({type: "resume", requestId: "q-arch", agentId: "w1", seq: 0})
    print("[TG-LEAF] c17 done")
  }
}
