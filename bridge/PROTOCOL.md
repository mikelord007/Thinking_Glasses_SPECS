# Thinking Glasses session-event protocol (v2)

One JSON object per message. The Replay script inside the Lens and the Live
bridge (WebSocket, `ws://127.0.0.1:8787`) emit exactly the same event shapes,
so the city never knows which one is feeding it.

v2 turns the repository into the city: every folder group is a **district**
on a fixed **lot**, every eligible source file is a **building** on a fixed
**plot** inside its district.

## Shapes

```
District = { id, name, path, lot, side, files: File[] }
  id    string   slug of the folder path ("bridge/lib" -> "bridge-lib"; repo-root files -> "root")
  name  string   readable label ("bridge/lib", "API", or the repo folder name for root)
  path  string   repo-relative posix folder ("" for root)
  lot   int      0..9, unique per session, stable across bridge restarts
  side  int      2..10: the district is a side x side plot grid; it only ever grows
  files File[]   ordered by plot

File = { path, name, plot, tier, lines }
  path  string   repo-relative posix path (unique key of a building)
  name  string   basename
  plot  int      >= 0, unique inside its district, stable; < side*side
  tier  int      1..5 by lines: <=40 -> 1, <=120 -> 2, <=250 -> 3, <=450 -> 4, else 5
  lines int      newline count + 1
```

## Feed -> city

| type | fields | meaning |
|------|--------|---------|
| `session_start` | `provider` (`replay`\|`claude`\|`codex`\|`repo`\|`simulated`), `sessionId`, `task`, `repo` (repo folder name), `districts` (District[]), `buildings` (always `[]` in v2) | Reset the city for a new session. Zero workers is a valid city. |
| `district_added` | `district` (District; `files` may be empty) | A new district on a free lot. |
| `file_added` | `district` (id), `file` (File), `side` (the district's side after placing the file) | A new building. If `side` is larger than before, the district grew. |
| `file_touch` | `district`, `path`, `kind` (`edit`\|`create`), `tier`, `lines` | The file changed on disk with no agent attributed (file watcher, `--repo`). |
| `file_removed` | `district`, `path` | The file was deleted; its plot is free. |
| `agent_spawn` | `agentId`, `role` (`parent`\|`worker`), `label`, optional `task`, `model`, `modelScope` (`agent`\|`session`) | A figure appears. The parent stands in the town square. `task` is the name of what it was asked to do. `model` is present only when known; `modelScope: "session"` means it is the session's default model, not one reported for this agent, and the Lens labels it so. |
| `agent_info` | `agentId`, any of `task`, `model`, `modelScope` | A fact about an existing agent became known later, or changed (the model, after a switch). The snapshot sent on reconnect carries the latest values in `agent_spawn`. |

Where the bridge gets `model` (it never makes one up; with no source the field is absent and the
Lens says "Model unavailable"):

- Claude parent (`modelScope: "session"`): SessionStart's `model`, PostModelSwitch's `to_model`, and
  the newest assistant reply in the session transcript (`transcript_path`, read on every hook, so
  it works when the bridge joins mid-session and follows a model switch).
- Claude worker: the `model` its Agent call named (`agent`); else, once it has replied, the model
  in its own transcript (`agent`); else the session's model (`session`, sent as `agent_info` if it
  becomes known after the spawn).
- Codex parent: the thread's model (`session`). Codex worker: the model the app-server names for
  that thread (sub-agent item, `thread/started`, `thread/resume`) or the model its spawn requested
  (`agent`).
| `agent_activity` | `agentId`, `building` (district id or `square`), `action` (`edit`\|`read`\|`run`\|`think`\|`idle`), `file?` (basename), `path?` (repo-relative), `tier?`, `lines?`, `module?`, `detail?` | The figure stands in that district and works. When `path` is present that building is highlighted, and `tier`/`lines` are its current values (an agent's edit can change them). |
| `input_request` | `requestId`, `agentId`, `question`, `options` (string[], up to 4), `replyChannel` (`lens`\|`terminal`), optional `freeText` (true) | The worker raises its hand and gets a "?" bubble. `terminal` means the card shows "Reply in terminal" and no answer buttons. With `freeText` the card also has a reply field (speech-to-text or keyboard) and the `answer` may be any text up to 1000 characters; without it the answer must be one of `options`. |
| `input_ack` | `requestId`, `answer` | The session accepted the answer. The card shows "Sent" and closes. |
| `resume` | `requestId?`, `agentId` | Work resumed. The hand lowers and the bubble clears. |
| `agent_done` | `agentId`, `outcome` (`success`\|`failed`\|`cancelled`; absent = `success`) | The worker finished; it leaves the city and frees its place (it returns if it reports activity again). |
| `session_end` | `sessionId` | The session closed. The city keeps its last state. |

Every feed event also carries `seq`, a number that only grows. A `session_start` whose
`sessionId` equals the current one is a refresh after a reconnect: the city keeps its figures
and any open card. The `session_start` sent on reconnect always carries the *current* map,
including districts and files added since the session began.

`provider` values: `claude` / `codex` (a live coding agent), `repo` (`node server.js --repo
<path>`: the skyline with no agent attached, only the parent in the square), `simulated`
(`--simulate`), `replay` (the Lens's own script).

### Legacy (v1) events

`--simulate` and the Lens Replay still use v1: `session_start.buildings` (up to 3 of
`{id, name, files: string[]}`), no `districts`, `agent_activity.building` one of those ids, and
`building_files` (`building`, `files` string[] max 4: replace the files shown in one building).
`building_files` is never emitted for v2 sessions.

## Side events (feed -> Lens, not city state)

These describe what stands beside the city. They do not change districts, files or agents.

| type | fields | meaning |
|------|--------|---------|
| `preview_update` | `configured`, `status` (`idle`\|`capturing`\|`ok`\|`failed`), `version`, `image` (path on the bridge, `/preview/<version>.png?t=<capturedAt>`, unique per capture; `""` before the first capture), `pageUrl`, `width`, `height`, `capturedAt` (ms), `error`, `selector`, `background` (`#rrggbb` computed for `selector`), optional `declaredBy` (`agent`\|`config`\|`""`: who named the page) | The project's own web page, as a screenshot. `version` and `image` always name the last successful capture: on `failed` or `capturing` the Lens keeps showing it and adds the status. `configured: false` means the repository names no page. |
| `model_update` | `configured`, `state` (`none`\|`missing`\|`ok`\|`too_large`\|`error`), `repo` (folder name of the project it comes from), `path` (repo-relative), `file` (basename), `size` (bytes of the file now on disk), `maxBytes`, `version`, `url` (path on the bridge, `/model/<version>.<glb\|gltf>?t=<changedAt>`, unique per version; `""` before the first good file), `format` (`glb`\|`gltf`), `servedFile`, `changedAt` (ms, the file's mtime), `error`, optional `declaredBy` (`agent`\|`config`\|`""`) | The project's 3D output for the pedestal. `state` describes the file on disk now; `version`/`url` always name the last good file, so on `missing`, `too_large` or `error` the Lens keeps showing it and adds the status. A new version is made only when the bytes change. `configured: false` (`state: "none"`) means the project names no model. A `.gltf` is shown only when self-contained (data: URIs); otherwise `error` says so. |
| `git_graph` | `state` (`ok`\|`no-git`\|`unborn`), `head` {`branch`, `detached`, `sha`}, `truncated`, `lanes`, `commits[]` {`sha`, `short`, `subject`, `parents[]`, `parentsShown[]`, `refs[]`, `isHead`, `isMerge`, `row`, `lane`, `files[]` {`district`, `path`}} | The newest commits (24 at most), newest first. `row`/`lane` place a station; `parentsShown` are the parents inside the window (a merge has two); `files` are the files that commit changed that exist in the city. |
| `architecture` | `edges[]` {`from`, `to` (district ids), `kind` (`import`\|`folder`), `count`, `example`}; and (v2) `version: 2`, `repo`, `summary`, `headline`, `components[]`, `connections[]`, `limits` | Legacy `edges`: relations between districts (`import` is a verified import/require between files; `folder` is one folder inside another). The v2 fields are the **architecture model**: a few large named parts of the project and labelled, evidence-backed links between them. See [Architecture model](#architecture-model-architecture-v2). A Lens that ignores the v2 fields keeps working. |
| `repo_op` | `op` (`push`\|`pull`\|`clone`\|`commit`), `ok`, `remote`, `district` | An agent ran that git operation and this was its result. Sent once, never replayed. A `commit` is not a `push`. |
| `instruction_status` | `id`, `state` (`sent`|`queued`|`waiting`|`handoff`|`failed`), `text`, `detail` | What became of an `instruction`; a later status for the same `id` replaces the earlier one. `sent`: the agent has it and is starting on it. `queued`: the agent is busy and gets it when its current turn ends. `waiting` (new): the agent is idle and nothing could start it yet; the bridge keeps it, with its pictures, and gives it at the next opportunity (for Claude: the next prompt typed in its terminal, or a channel message being taken), then sends `sent` for the same `id` (or `handoff` if the session ends first). Show it as pending, not failed: words to type are not needed. `handoff`: it could not be delivered (no agent attached, or the session ended while it waited); the Lens shows `text` to type in the terminal. `detail` is always a complete sentence for the wearer and names any re-routing ("Given to the parent to pass on to Tests …"). |

Events sent in answer to `hello` (the snapshot) carry `replayed: true`, except `session_start`.
The Lens rebuilds state from them and plays no sound or animation for them.

## Architecture model (`architecture` v2)

The `architecture` event carries, next to the legacy `edges`, a model of the project for the
Architecture view: a few large **components** (what the parts are and what each is for), labelled
**connections** between them (how they interact), each backed by lines a person can open, and the
**limits** of what was found. It is sent with the snapshot on `hello` (as `replayed: true`) and again
whenever it changes (shortly after files change, or when the agent refines it). It is stable for an
unchanged repository: same ids, same order, same text. Typical size 5-20 KB; the bridge keeps it under
48 KB.

```
version     2
repo        string   repo folder name
summary     string   one line about the whole project (root manifest description or README, else
                     "N main parts: A, B, C"), at most 120 chars
headline    string   the one or two most important relations in words, e.g.
                     "Bridge sends session events → Spectacles Lens; Coding session posts hook events → Bridge"
components  Component[]   primary first, then external, then supporting; by id inside each tier
connections Connection[]  at most 16, strongest first (links touching a supporting group last)
limits      Limits

Component = {
  id          string   stable: "c-<folder slug>" (a part), "x-<name>" (outside the repo), "s-<kind>" (supporting)
  name        string   readable, at most 28 chars ("Bridge", "Spectacles Lens", "Web page", "Tests")
  purpose     string   one line, at most 90 chars
  purposeFrom {file, line, excerpt} | {derived: string}   where the purpose came from
              (a manifest description, a README, a header comment, a Lens Studio project file...), or how it
              was derived when no text says it; {..., by: "agent"} when the coding agent supplied it
  role        "server" | "web" | "lens" | "worker" | "cli" | "client" | "library" | "app" | "module"
              | "tests" | "docs" | "tooling" | "examples" | "external"
  tier        "primary" | "supporting" | "external"
              primary: the parts to show large (at most 7). supporting: tests, docs, tooling, examples,
              "Other parts" - draw them quiet but keep them inspectable. external: an actor outside the
              repo the code talks to (the coding session, a local or remote service); no buildings.
  external?   true for tier "external"
  platform    string   short: "Node.js", "browser", "Spectacles (Lens Studio)", "Python", "Claude Code, Codex"
  folders     string[] repo-relative folder prefixes (see "Buildings" below)
  files       string[] repo-relative files that belong here although a longer folder prefix of
                       another component contains them (at most 40; filesTruncated: n when more)
  districts   string[] city district ids holding at least one of its files (map to the city)
  fileCount   int      buildings in this component
  entryFiles  [{path, why}]   where it starts ("package.json \"start\": \"node server.js\"", "page the browser opens",
                       "Lens Studio @component", "named main.py", "starts the server"), at most 4
  modules     Module[] the drill-down: at most 10, most telling first
  moreModules int      modules not listed
  incoming    string[] connection ids ending here; outgoing: connection ids starting here
  collapsedConnections int   links of this component that did not fit in `connections`
  evidence?   Evidence[]     (external components) why the bridge believes the actor exists
  basis?      "agent"        set when the coding agent renamed it or gave its purpose
}

Module = {
  path, name   a file (or, in supporting groups, a folder) inside the component
  kind         "file" | "folder"
  purpose      one line from the file's own header comment / docstring / <title>; else "Used by x.js",
               "Imported by N files", "Starts the server on port N", or "" when nothing says
  purposeFrom? {line} the header line in `path` (absent when derived)
  lines, importedBy (files importing it), entry? (true for an entry file)
  carries      connection ids whose evidence lies in this file: "this is the code behind that arrow"
}

Connection = {
  id        "<from>><to>"   stable
  from, to  component ids; the arrow points the way things flow (for "sends ... events": server -> client)
  label     at most 40 chars: what happens. One of the detected labels below, or the agent's
  kind      "websocket" | "hook" | "mcp" | "process" | "http" | "serves" | "reads" | "config" | "imports"
            | "depends" | "tests" | "agent"
  basis     "source" | "config" | "docs" | "manifest" | "import" | "agent"   what kind of text backs the label
  strength  1..3    3 = a runtime link (network, hooks, a started process); 2 = serves/reads/depends,
                    5+ imports, or an agent label; 1 = a few imports, tests
  count     how many references were found (import lines, hook entries...)
  prominent true for the links to show before anything is selected (at most 6; both ends non-supporting)
  also      [{kind, label, count}] weaker relations between the same two components (e.g. "imports" under
            "calls /api/orders"; "calls MCP tools" under "posts hook events")
  evidence  Evidence[] 1-4, strongest first; always at least one
  labelBy?  "agent" when the coding agent's label replaced the detected one (the old one moves to `also`)
}

Evidence = { file (repo-relative; may be a hidden file such as .claude/settings.json), line (1-based),
             excerpt (that line, trimmed, at most 120 chars, credentials redacted) }

Limits = {
  truncated     true when anything was cut: modules (moreModules), connections (collapsed), files lists,
                parts folded into "Other parts", or the size budget
  components    {primary, supporting, external, foldedIntoOther}
  connections   {total, shown, collapsed}
  filesScanned, filesTooLarge
  agentClaims   {applied, dropped}   agent refinements in force / no longer verified (code changed)
  notScanned    string   what the scan cannot see (say it in the view's footer)
  bytesTrimmed? true when module details or evidence were cut to keep the frame small
}
```

**Detected labels** (a label stronger than `imports` is only produced when every part of it is in
the files; otherwise the link is `imports`, or there is no link):

| label | kind | backed by |
|-------|------|-----------|
| `sends <x> events` | websocket | the server part runs a WebSocket server and sends on it; the client part opens a WebSocket, listens for messages, and names the server's port; `<x>` is a word from the server part's own doc title ("# … session-event protocol"). Without such a doc: `sends events over WebSocket`. |
| `connects over WebSocket` | websocket | a WebSocket client naming the port of a WebSocket server in the repo (no send/listen pair found) |
| `posts hook events` | hook | a hooks config (`"hooks"` in a JSON file, also `.claude/settings.json`) with a URL on a port a part serves, and that part's route |
| `calls MCP tools` | mcp | an `… mcp add … http://127.0.0.1:<port>/mcp` line in the docs and the serving part's route |
| `starts <cmd> <arg>` | process | a part spawns a known coding agent CLI (`codex app-server`, `claude`, …) |
| `calls /a, /b` / `calls over HTTP` | http | an HTTP client in one part naming a port another part serves; the routes both sides name |
| `serves its files` | serves | a server part naming the other part's folder in a static/serve call (and a README line saying so) |
| `reads files from` / `reads configuration` | reads / config | a part naming another part's folder, or its config file, in a file read |
| `imports` | imports | relative JS/TS/Python imports and workspace package imports (`"@acme/shared"`) between the parts |
| `depends on` | depends | a workspace `package.json` dependency on another workspace package, with no import seen |
| `tests` | tests | test files importing the part |

**Buildings.** A building (city file) belongs to the component that lists its path in `files`, else
to the component with the longest `folders` prefix containing it (`a/b` contains `a/b/c.js`, not `a/bc.js`).
Every building of the city maps to exactly one component; external components have none.

**Refinement by the coding agent.** The bridge exposes `views.describeArchitecture(submission)` (to be
offered as an MCP tool, see README). Each item needs evidence `{file, line, excerpt}` that the bridge
finds in the file (the excerpt on that line or within 5 lines). Accepted items are stored per repo in
`bridge/.cache/architecture-<hash>.json` and re-checked on every scan; when the code no longer
contains the excerpt the claim is dropped (`limits.agentClaims.dropped`). The agent can rename a
component or give its purpose, label a connection (new or existing; existing labels move to `also`),
or give a module's purpose. It cannot add components.

Example (this repository, trimmed to 4 of 7 components, 3 of 6 connections and 2 modules each):

```json
{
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
      "folders": ["bridge"],
      "files": [],
      "districts": ["bridge","bridge-lib"],
      "fileCount": 23,
      "entryFiles": [{"path":"bridge/server.js","why":"package.json \"start\": \"node server.js\""}],
      "modules": [
        {
          "path": "bridge/server.js",
          "name": "server.js",
          "kind": "file",
          "purpose": "Thinking Glasses bridge: a thin local companion between one coding-agent session and the…",
          "purposeFrom": {"line":2},
          "lines": 295,
          "importedBy": 0,
          "entry": true,
          "carries": ["c-bridge>c-lens","x-coding-session>c-bridge","c-lens>c-bridge"]
        },
        {
          "path": "bridge/lib/codex.js",
          "name": "codex.js",
          "kind": "file",
          "purpose": "Codex adapter. The bridge owns a codex app-server on a local WebSocket and joins as a…",
          "purposeFrom": {"line":1},
          "lines": 412,
          "importedBy": 3,
          "carries": ["c-bridge>x-coding-session"]
        }
      ],
      "moreModules": 9,
      "incoming": ["x-coding-session>c-bridge","c-lens>c-bridge","s-tests>c-bridge"],
      "outgoing": ["c-bridge>c-lens","c-bridge>x-coding-session"],
      "collapsedConnections": 0
    },
    {
      "id": "c-lens",
      "name": "Spectacles Lens",
      "purpose": "Lens Studio project; runs on Spectacles glasses",
      "purposeFrom": {"file":"Thinking.esproj","line":28,"excerpt":"- Spectacles"},
      "role": "lens",
      "tier": "primary",
      "platform": "Spectacles (Lens Studio)",
      "folders": ["Assets"],
      "files": [],
      "districts": ["assets-scripts","assets-scripts-meshes"],
      "fileCount": 36,
      "entryFiles": [{"path":"Assets/Scripts/ThinkingGlassesMain.ts","why":"Lens Studio @component"}],
      "modules": [
        {
          "path": "Assets/Scripts/ThinkingGlassesMain.ts",
          "name": "ThinkingGlassesMain.ts",
          "kind": "file",
          "purpose": "Entry point of the Thinking Glasses Lens",
          "purposeFrom": {"line":1},
          "lines": 813,
          "importedBy": 3,
          "entry": true,
          "carries": ["c-bridge>c-lens","c-lens>c-bridge"]
        },
        {
          "path": "Assets/Scripts/ThinkingGlassesLiveFeed.ts",
          "name": "ThinkingGlassesLiveFeed.ts",
          "kind": "file",
          "purpose": "The Live transport for session events",
          "purposeFrom": {"line":1},
          "lines": 398,
          "importedBy": 1,
          "carries": ["c-bridge>c-lens","c-lens>c-bridge"]
        }
      ],
      "moreModules": 26,
      "incoming": ["c-bridge>c-lens","s-tests>c-lens"],
      "outgoing": ["c-lens>c-bridge"],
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
      "purposeFrom": {"derived":"hook configs, MCP setup lines and agent processes found in the repo"},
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
      "incoming": ["c-bridge>x-coding-session"],
      "outgoing": ["x-coding-session>c-bridge"],
      "collapsedConnections": 0
    },
    {
      "id": "s-tests",
      "name": "Tests",
      "purpose": "Checks Spectacles Lens, Bridge",
      "purposeFrom": {"derived":"what the test files import"},
      "role": "tests",
      "tier": "supporting",
      "platform": "TypeScript",
      "folders": ["Assets/LeafTests","bridge/test"],
      "files": [],
      "districts": ["assets-leaftests","bridge-test"],
      "fileCount": 39,
      "entryFiles": [],
      "modules": [
        {"path":"Assets/LeafTests","name":"LeafTests","kind":"folder","purpose":"26 files","lines":0,"carries":[]},
        {"path":"bridge/test","name":"test","kind":"folder","purpose":"13 files","lines":0,"carries":[]}
      ],
      "moreModules": 0,
      "incoming": [],
      "outgoing": ["s-tests>c-bridge","s-tests>c-lens"],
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
      "also": [{"kind":"mcp","label":"calls MCP tools","count":2}],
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
    "components": {"primary":3,"supporting":3,"external":1,"foldedIntoOther":0},
    "connections": {"total":6,"shown":6,"collapsed":0},
    "filesScanned": 111,
    "filesTooLarge": 0,
    "agentClaims": {"applied":0,"dropped":0},
    "notScanned": "Only the files in the city are read (no dependencies, build output, hidden or very large files). Imports: relative JS/TS/Python and workspace packages."
  }
}
```

## Transports (Live)

- Primary: WebSocket `ws://127.0.0.1:8787/`, JSON text frames. The Lens sends `hello` on open and
  receives the current state as ordinary events.
- Fallback: `GET http://127.0.0.1:8787/poll?since=<seq>` -> `{seq, events[]}`, and
  `POST http://127.0.0.1:8787/answer` with a City -> feed message as JSON body -> `{ok, replies[]}`.
- Images: `GET /preview/<version>.png` -> the screenshot named by `preview_update.image`.
- Models: `GET /model/<version>.glb` (or `.gltf`) -> the bridge's own copy of that version of the model named by `model_update.url` (`model/gltf-binary` / `model/gltf+json`). Only the last 3 versions are kept.
- Agent tools: `POST /mcp` -> an MCP server (Streamable HTTP, JSON responses) with `show_web`, `show_model`, `clear_output`, `get_room_context`, `list_room_contexts`, `describe_architecture`. `GET /mcp` with `Accept: text/event-stream` opens the server-to-client stream that carries Claude Code channel messages (`notifications/claude/channel`); other `GET`s answer 405. See README.
- Wake-up hook: `POST /hook/claude/wait` (hook payload as body) is held until it answers `{deliver: text}`, `{again: true}` (ask again, every 5 minutes) or `{stop: true}`.
- Debugging: `GET /city` -> the current `session_start` object; `GET /preview` -> the current `preview_update`; `GET /model` -> the current `model_update`; `GET /health`.
- Both need Lens Studio's Project Settings -> "Allow Experimental API" (plain `ws://`/`http://`).

## City -> feed

| type | fields | meaning |
|------|--------|---------|
| `hello` | `client` | Sent on connect; the bridge replays current session state. |
| `answer` | `requestId`, `answer` | The option the user pinched. Delivered to the session exactly once. |
| `instruction` | `id`, `agentId`, `text` | A fresh instruction the user confirmed in the Lens. `agentId`: who it is for, `"parent"` (or absent) or a worker's `agentId` from `agent_spawn` (see "Talking to one agent" below). Answered by `instruction_status` with the same `id`. Optional `attachments`, `context`: see below. |
| `preview_refresh` | | Take a new screenshot of the project's page now. |

### Context from the room (optional fields of `instruction`)

```
attachments?: [{ kind: "frame" | "crop", mime: "image/jpeg", data: "<base64, no data: prefix>", width, height }]
context?: {
  region?: { x, y, w, h },              // normalised 0..1 in the frame, origin top-left: what the wearer marked
  color?: "#RRGGBB",                    // average colour of the region, sampled on the glasses
  distanceCm?: number,                  // glasses to the marked surface
  widthCm?: number, heightCm?: number,  // real-world size of the marked region
  surface?: "horizontal" | "vertical" | "sloped",
  source: "glasses" | "preview",        // "preview" = Lens Studio simulator (a simulated room)
  notes?: string[]                      // short caveats from the Lens, passed on as written
}
```

- `frame` is the whole camera frame, `crop` the marked region; either, both or neither. At most 4 pictures,
  each at most 4 MB decoded and 8 MB together; each must be base64 of a JPEG (starts `FF D8 FF`), with integer
  `width`/`height` of 1..16384. Any bad picture makes the instruction `failed` (the `detail` says why) and
  nothing is delivered. A malformed `context` value is dropped; the rest is kept.
- The bridge stores the pictures in the project the session is bound to, as
  `.thinking-glasses/captures/<id>-frame.jpg` / `<id>-crop.jpg` (`id` reduced to letters, digits, `-`, `_`), with
  `.thinking-glasses/.gitignore` = `*` so they never appear in the project's git status. The pictures of the
  newest 20 instructions are kept.
- Claude gets the wearer's words, the absolute paths with a request to open them with the Read tool, the
  marked region and the measurements, each labelled "measured on the glasses" or "from the Lens Studio
  simulator" by `source`, and `notes`. Codex gets the same text plus the pictures as `localImage` inputs.
- `instruction_status.detail` says what went along, e.g. "Claude is starting on it, with 2 pictures and the
  measurements." Pictures are never dropped: whatever the state, the capture stays available to the agent through
  the MCP tool `get_room_context` (the newest 5 of this bridge run), and once a session is attached they are saved
  in its project; a `waiting` or `handoff` detail says so.

### Talking to one agent (`instruction.agentId`)

| Addressed to | Claude Code | Codex |
|---|---|---|
| the parent (`"parent"` or absent) | the parent, as below | a new turn on the root thread (queued behind a running one) |
| a running worker | the parent, asked to pass it on word for word with `SendMessage` (Claude Code lets only the parent message a running subagent). Detail: "Given to the parent to pass on to <label> (only the parent can message a running subagent). …" | that worker's thread itself: `turn/steer` into its current turn ("Given to <label> directly, in the work it is doing now."), or `turn/start` when it is idle ("<label> is starting on it.") |
| a finished worker | the parent, told the worker has finished. Detail: "<label> has finished and cannot take messages, so it went to the parent instead. …" | the parent ("<label> has finished, so it went to the parent instead. …") |
| an `agentId` the session does not know | the parent ("That agent is not in this Claude session, so it went to the parent. …") | the parent (same wording for Codex) |

### How an instruction reaches Claude Code

First match wins: a Stop hook held open (opt-in `--claude-hold-stop`) → `sent`; Claude working → `queued`, given at
the Stop that ends the turn; the wake-up hook (`hooks/claude-wake.js`, an `asyncRewake` hook `setup.js` installs)
waiting → `sent`, Claude starts a turn although it was idle; a Claude Code MCP client holding the bridge's stream →
a channel message, `waiting` until the session's next prompt hook shows it started (then `sent`; once a session has
taken one, later ones are `sent` at once), and if no turn starts within 20 s the detail says so and it stays
`waiting`; otherwise `waiting`, given with the next prompt typed in the terminal (UserPromptSubmit
`additionalContext`) or at the next Stop. No session attached → `handoff`.

Rules the city relies on:

- `agentId` is stable for the life of a child, also when two children share a role. `agent_spawn` for a known `agentId` is ignored (reconnects never duplicate workers).
- `building` is a district id from `session_start.districts` / `district_added`, or `square` for anything without an attributable path (the parent and shared work stay in the square).
- Ordering: a `district_added` precedes any event naming that district, and a `file_added` for a path is always emitted before any `agent_activity` or `file_touch` that references the path. A path is never referenced after its `file_removed` (until it is added again).
- `lot` and `plot` never change for an existing district/file, in a session or across bridge restarts. `side` can only grow (reported on `file_added`), and only when a district has no free plot left; a new district starts with spare plots (two at least, a quarter more when large) so this is rare. A plot's row and column in the grid do not depend on `side`, so growth keeps every building's neighbours; the Lens draws the block tighter to fit the new row and column.
- An `input_request` whose `agentId` is the parent shows the hand and bubble at the parent.
- A failed test or an idle worker is `agent_activity` / `agent_done`, never `input_request`. Only an explicit request for a decision raises a hand.
- `input_ack` and `resume` are always two separate events. "Sent" follows `input_ack`; the hand lowers on `resume`.
- The feed throttles moves: a worker changes district at most once every few seconds. Moving between files of the same district is not a move and is never held back.
- An `answer` carries its `requestId`; the feed delivers it to the session once and ignores repeats.

## How the bridge builds the map (Live)

Files: `git ls-files --cached --others --exclude-standard` when the repo is a git work tree
(otherwise a directory walk), keeping only source-like text (see README for the exact rules).
Districts: one per folder that directly holds files; while there are more than 10, the folder
with the fewest files folds into its nearest ancestor district (or `root`). Lots go to the
largest districts first; plots go in path order. Both are cached in `bridge/.cache/` so they
stay put across restarts; later files take the lowest free plot, later folders the lowest free
lot (or their nearest ancestor district when all 10 lots are taken).
