# Thinking Glasses bridge

A small local companion that turns one coding-agent session into the events the
Thinking Glasses Lens draws as a city. Event shapes are in [PROTOCOL.md](PROTOCOL.md).

The Lens connects to `ws://127.0.0.1:8787/`. Lens Studio only allows that with
Project Settings → **Allow Experimental API** switched on.

```
npm install
npm test
```

## One Claude Code session

1. Start the bridge: `node server.js`
2. Copy `hooks/claude-settings.example.json` to `<your repo>/.claude/settings.json`.
   (Copies made before v2 lack the `PostToolUse` hook for `Edit|Write|...`, which
   is what adds a newly written file as a building; copy it again.)
   `SessionStart` is a `command` hook (a one-line `node -e` that forwards the
   payload to the bridge), because Claude Code runs only `command` and `mcp_tool`
   hooks on that event: an `http` hook there is silently skipped. Older copies had
   it as `http`; copy the file again. Running the bridge on another port means
   changing `8787` in every URL, including inside that command.
3. In the Lens, pinch **Live**.
4. Start `claude` in that repo. The first session that reports in owns the city
   until it ends.

Sub-agents appear as workers in the district that owns the file they touch.

Each agent card names the model in use. The bridge reads it from the session
transcript Claude Code names in every hook (the newest assistant reply), so it is
known even when the bridge started mid-session, and it follows `/model` switches
(also reported by the `PostModelSwitch` hook). A worker shows the model its Agent
call named, else the one in its own transcript once it has replied, else the
session's model marked "(session default)". With none of these the card says
"Model unavailable".
A single-select `AskUserQuestion` with one question is offered in the Lens: the
card shows its options (up to four) and a reply field for an answer in your own
words, spoken (the field's microphone) or typed. Several questions at once, or a
multi-select question, show "Reply in terminal". The card shows "Sent" only
after the session reports the answer back.

An instruction confirmed in the Lens (for example a sampled colour) reaches Claude
Code when a turn ends, because the Stop hook is the only place a terminal session
accepts one from outside:

- while Claude is working, the instruction is **queued** and starts the next turn
  as soon as the current one ends;
- with `node server.js --claude-hold-stop 120`, each finished turn is kept open
  for that many seconds, so an instruction sent in that window is **sent** at
  once (the terminal shows the turn as still running meanwhile);
- otherwise Claude is idle and cannot be started from here: the Lens shows the
  exact text as a **handoff** to type in the terminal.

`git push`, `git pull`, `git clone` and `git commit` run by an agent are reported
with their real result (this needs the `PostToolUse` hook for `Bash` from the
example settings).

## One Codex session

1. Start the bridge: `node server.js --provider codex`
   (it starts `codex app-server` on `ws://127.0.0.1:4500`).
2. In the Lens, pinch **Live**.
3. Attach your terminal: `codex --remote ws://127.0.0.1:4500 -C <your repo>`

For an unattended run, let the bridge start the thread itself:
`node server.js --provider codex --codex-cwd <repo> --codex-prompt "<task>"`
(add `--codex-plan` for Plan mode, the only mode where Codex asks questions).

An instruction confirmed in the Lens starts a new turn on the Codex thread
(`turn/start`): at once when Codex is idle, after the current turn otherwise.
This is the provider where a Lens instruction needs no terminal step.

Run one provider at a time.

## Context from the room

An instruction from the Lens can carry what the wearer is looking at: a picture of
the whole camera frame, a crop of the part they marked, and measurements (region,
average colour, distance, real-world width and height, surface). Field shapes and
limits are in [PROTOCOL.md](PROTOCOL.md#context-from-the-room-optional-fields-of-instruction).

- The bridge checks every picture (base64 of a JPEG, at most 4 per instruction, 4 MB
  each, 8 MB together). One bad picture fails the instruction with the reason, and
  nothing is delivered.
- Pictures are saved in the project the session works in, under
  `.thinking-glasses/captures/` (the newest 20 instructions' worth). That folder writes
  its own `.gitignore` (`*`), so it never appears in `git status`; the project's own
  `.gitignore` is not touched.
- **Claude** gets the words, the absolute picture paths with a request to open them with
  the Read tool before answering, the marked region and the measurements in plain words.
  **Codex** gets the same text and the pictures as image inputs (`localImage` in
  `turn/start`), so the model sees them directly.
- Every measurement is labelled by where it came from: "measured on the glasses" in the
  real room, or "from the Lens Studio simulator, not the user's real room" when the Lens
  ran in Preview. The Lens's own caveats (for example "size estimated from depth") are
  passed on as written. The bridge does not measure anything itself.
- The Lens sees what went along: "Claude is starting on it, with 2 pictures and the
  measurements." A handoff (no agent, or an idle Claude) says the pictures were not
  passed on.

## The agent's own tools (MCP)

The bridge is also an MCP server, on the same port: `http://127.0.0.1:8787/mcp`
(Streamable HTTP, loopback only). Register it once in the session's project:

```
claude mcp add --transport http thinking-glasses http://127.0.0.1:8787/mcp
codex mcp add thinking-glasses --url http://127.0.0.1:8787/mcp
```

(for Codex that writes `[mcp_servers.thinking-glasses]` / `url = "http://127.0.0.1:8787/mcp"`
to `~/.codex/config.toml`). With it the agent can:

| Tool | What it does |
|------|--------------|
| `show_web({url, width?, height?, selector?, waitMs?})` | Makes this page the web output on the glasses: same capture as below (loopback http(s) only), pushes `preview_update`, and returns the status, the measured background colour and the screenshot as an image. Taken again after later edits. |
| `show_model({path})` | Makes this `.glb` (or self-contained `.gltf`) the 3D output: same checks as below (inside the project, 25 MB), pushes `model_update`, returns the version or the plain reason it cannot be shown. |
| `clear_output({kind: "web" \| "model"})` | Forgets what `show_web` / `show_model` set; the `.thinking-glasses.json` choice applies again, if there is one. |
| `get_room_context({id?})` | The newest capture the wearer sent (or the one with `id`): their words, the measurements labelled as on Context from the room, and the frame and crop as images. "Nothing has been sent from the glasses yet." when there is none. |
| `list_room_contexts()` | The captures sent this run, newest first (the bridge keeps 5 in memory). |

What `show_web` / `show_model` set lasts until `clear_output` or until another session
attaches; the config file keeps working as before and is what applies when nothing was
declared. `preview_update` and `model_update` carry an optional `declaredBy`
(`"agent"`, `"config"` or `""`) that the Lens does not need. A capture is kept for
`get_room_context` whatever became of its instruction, so a session that was idle when it
arrived can still fetch it. Instructions themselves still arrive through the hooks: an MCP
server cannot start a turn.

## The project's own web page

Put this in the project the agent works on, as `.thinking-glasses.json`:

```json
{ "preview": { "url": "http://127.0.0.1:5173/", "width": 960, "height": 640, "selector": "body", "waitMs": 300 } }
```

(or start the bridge with `--preview-url http://127.0.0.1:5173/`). The bridge
opens that page in the Edge or Chrome already installed (through
`playwright-core`, no browser download), takes a screenshot at that viewport and
reads the computed background colour of `selector`. It takes a new one when the
session starts, about a second after any edit, and when the Lens asks (Refresh).
Only loopback addresses are accepted. If the page cannot be loaded, the last good
screenshot stays and the status says why. Screenshots live in `logs/preview/`.

## The project's 3D output

When the project exports a model, name it in the same `.thinking-glasses.json`:

```json
{ "model": "out/thing.glb" }
```

(or `{ "model": { "path": "out/thing.glb", "maxMB": 25 } }`; default limit 25 MB, at
most 100). The Lens shows it on a pedestal to the right of the city (dock: **3D**),
scaled to about 8 cm and turning slowly. The path must be relative and stay inside
the project (also after following links). `.glb` is preferred; a `.gltf` is shown only
when it is self-contained (buffers and images as `data:` URIs), otherwise the pedestal
says to export a `.glb`.

The bridge checks the file when the session starts, shortly after any agent edit
lands, and whenever it changes on disk (it polls the file once a second, so an
exporter that writes it outside any agent is seen too). Each new set of bytes is
copied to `logs/model/` and becomes a new version; a broken, missing or too-large
file leaves the last good version on the pedestal with the reason. Thinking
Glasses never renders or captures the target project itself: the pedestal shows the
file the project produced, and the plate says which project it came from.

## No coding agent

- `node server.js --repo <path>` shows that repo's skyline straight away (only
  the parent in the square) and watches the folder: files created, edited or
  deleted on disk reach the Lens as `file_added` / `file_touch` / `file_removed`.
  A Claude or Codex session that later reports in takes over the city with the
  same lots and plots.
- `node server.js --simulate` plays the waitlist scenario over the Live transport
  (legacy v1 `buildings`).
- `node server.js --print-inventory [<path>]` prints a repo's districts and exits.
- `node server.js --print-architecture [<path>]` prints a repo's architecture model (JSON) and exits.
- `GET http://127.0.0.1:8787/city` returns the current `session_start` snapshot.

## Districts and buildings

Every eligible file in the repo is a building; every folder is a district (at
most 10; small folders fold into their nearest ancestor, or into `root`).

Eligible files: listed by `git ls-files --cached --others --exclude-standard`
(so `.gitignore` applies and new untracked files count), or a directory walk
outside git; at most 512 KB; extension one of `ts tsx js jsx mjs cjs py rs go
java kt cs cpp c h rb php swift vue svelte html css scss sql json md yaml yml
toml sh ps1`. Excluded: any path segment starting with `.`; folders
`node_modules dist build out target coverage vendor __pycache__ venv bin obj
Cache Support Packages Plugins tempAssetGen` (exact case); lock files
(`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `*.lock`, `*-lock.json`,
`*-lock.yaml`); `*.meta`, `*.min.js`, `*.map`. A district holds at most 100
buildings (the largest by line count win).

Exclude more with a `.thinking-glasses.json` in the repo root:

```json
{ "exclude": ["agent", "docs/generated"] }
```

(path prefixes; the old `buildings` key is ignored).

Lots and plots are stored in `bridge/.cache/city-<hash of the repo path>.json`
so the city looks the same after a restart and when files are added. Delete
that file to lay the city out from scratch.

## Architecture model

Besides the city, the bridge describes how the project is put together: a few large
**components**, a one-line purpose for each, and labelled **connections** between them, every
label backed by lines of code, config or docs (`file:line` plus the line itself). It goes to the
Lens in the `architecture` event (shape and a real example in
[PROTOCOL.md](PROTOCOL.md#architecture-model-architecture-v2)); `--print-architecture` prints it.
No model or network calls: all of it is read from the files the city shows, plus manifests and
`.claude/settings.json`.

How the parts are chosen:

- A folder with a manifest is a part: `package.json`, `pyproject.toml`, `setup.py`, `Cargo.toml`,
  `go.mod` (so each workspace package is one). A Lens Studio project (`*.esproj`) makes its `Assets/`
  one part, "Spectacles Lens". Other top-level folders with code are parts; the repo root's own code
  is one ("Server", "CLI"…, by what it does).
- Tests (`test/`, `tests/`, `__tests__/`, `e2e/`, `*Tests/`, `*.test.*`, `*.spec.*`), docs (`docs/`,
  folders of only Markdown, root `*.md`), tooling (`scripts/`, `tools/`, `ci/`, root config) and
  examples go to quiet supporting groups, wherever they are.
- A small or helper-named folder (`lib`, `utils`, `common`…) used by exactly one other part joins it.
  When only one part is left, its subfolders (or `src/`'s) become the parts. More than 7 parts: the
  smallest fold into "Other parts" (and `limits` says so).
- Purpose, first found: the agent's (see below), the part's manifest `description`, its README's
  first paragraph, "Lens Studio project; runs on Spectacles glasses", what its server does ("Serves
  web/ over HTTP on port 5173"), its entry file's header comment, a page's `<title>`; else a file
  count. `purposeFrom` says which.
- Role: lens, server (`createServer`, `WebSocketServer`, express, FastAPI, `listen(port)`…), web
  (`index.html`, React/Vue/Vite…), worker, cli (`bin`), client (calls a local address), library
  (others import it).

How connections are labelled: see the table in PROTOCOL.md. A server's ports and routes are
matched with the addresses and routes its clients name (`127.0.0.1:8787` + `createWebSocket`, a hooks
file's `url`, `fetch("/api/orders")` with a Vite proxy to `localhost:3001`); the arrow of a WebSocket
feed points from the side that sends to the side that listens. Lines in comments, strings and regex
literals do not count as a server or a client. With nothing stronger, the label is `imports`.

Where it is wrong, plainly: names and purposes are only as good as manifests, READMEs and header
comments; a repo without them gets "12 TypeScript files". Ports must appear as literals (a port built
at runtime, from an env var only, or from a config file is not matched). Routes are matched as
strings, so a templated route is missed. Imports are resolved for relative JS/TS/Python paths and
workspace package names only (no Go/Rust/Java import graph, no tsconfig path aliases). "Which way the
data flows" is only known for WebSocket feeds; other arrows point from caller to callee.

**The coding agent can refine it.** `RepoViews.describeArchitecture(submission)` accepts:

```json
{ "components":  [{ "id": "c-bridge", "name": "Companion bridge", "purpose": "…", "evidence": [{ "file": "bridge/server.js", "line": 2, "excerpt": "Thinking Glasses bridge: a thin local companion" }] }],
  "connections": [{ "from": "c-bridge", "to": "c-lens", "label": "sends session events", "evidence": [{ "file": "…", "line": 0, "excerpt": "…" }] }],
  "modules":     [{ "component": "c-bridge", "path": "bridge/lib/inventory.js", "purpose": "Scans the repo into districts", "evidence": [ … ] }] }
```

and returns `{accepted, rejected: [{kind, target, reason}], architecture}`. Each item needs at
least one evidence line that the bridge finds in the file now (the excerpt, at least 8 characters,
on that line or within 5 lines; inside the repo; never `.env`, keys or `.mcp.json`). Accepted items
are kept in `bridge/.cache/architecture-<hash>.json`, re-checked on every scan, and dropped when the
code no longer says so. Intended MCP tool (to be wired in `lib/mcp.js`): `describe_architecture`,
input = that submission, result = the accepted/rejected lists and the new model's names and labels.

## In the Lens

Under the mode bar (Replay / Live) is a dock; each control opens or closes one view.

| Control | Opens |
|---------|-------|
| Web | The project's page as the last screenshot, its status and measured background. **Refresh** asks for a new one (Live only); **Show agent** opens the Show-the-agent card. |
| Show agent | The Show-the-agent card (below). |
| Git | The railway behind the city. |
| 3D | The pedestal to the right of the city. |
| Architecture | The links between districts, over the city. |
| Settings | Sound, effects and theme. Stored for the next session. |

**Agents.** Pinch a figure (or its activity chip) for its card: role, model (marked
when it is only the session's default), what it is doing now, what it did last.

**Show the agent.** Show the parent agent something you are looking at and ask or
instruct in your own words. Nothing is sent before **Send**.

1. **Picture.** Opening the card freezes one camera frame (**Retake** takes another). In
   Lens Studio's Preview this is the simulated room's camera; when no camera frame comes, a
   labelled sample picture stands in.
2. **Mark.** Pinch the thing in the picture: a box is drawn around that point (**Box: S / M /
   L** sets its size; M is 14% of the picture's shorter side). The card measures what it can
   and says what it could not: the average colour (`#RRGGBB`), the distance from depth, the
   real-world width and height (depth and the camera intrinsics), and whether the surface is
   horizontal, vertical or sloped (world query). A missing value is named ("No depth at the
   marked spot…", "Surface not measured…"), never guessed.
3. **Words.** Say (the field's microphone) or type the question or instruction, e.g. "What
   is this, and what colour is it?". **Review** needs words.
4. **Review.** "Send this to the parent agent?": the words, the measurements, and what goes
   with them ("With: picture 896×1024 + marked part 195×195 (63 KB) · Preview's simulated
   room"). **Back** returns to marking.
5. **Send.** One `instruction` with the words, the whole frame and the marked part as JPEG,
   and the measurements (`context`, labelled `source: "preview"` or `"glasses"`). The card
   then shows what the bridge reported, with its detail ("Claude is starting on it, with 2
   pictures and the measurements."):
   - **Sent**: the agent has it. A question keeps the card open so the detail stays readable.
   - **Queued**: the agent is busy and gets it when its current turn ends.
   - **Handoff**: nothing could take it (Replay, no companion, no agent attached, or an idle
     Claude session). The card shows the words to type in the agent's terminal; the picture
     cannot go that way.
   - **Failed**: the bridge refused it and says why (for example a picture too large).

**Page colour** is the one quick action on the mark step: it turns the measured colour (and
the words, as the name of the thing: "door") into "Change the page background to #8C6851,
sampled from the door." and goes to Review. When that is sent, the card steps aside after a
moment and the Web board opens; when a later screenshot's measured background matches, the
board says so.

Codex starts a new turn with an instruction at once, or queues it behind the current turn.
Claude gets it only at the end of a turn, through the Stop hook; an idle Claude session is
reachable only while `--claude-hold-stop` keeps its last turn open (see above), and a Claude
process that exits while its turn is held open takes nothing (the next instruction is a
handoff, not "sent").

**Git.** One station per commit (newest 24; oldest left, newest right), branch signs
above, a merge as two tracks joining. Pinch a station: amber pins mark the buildings that
commit changed and a plate gives its subject; pinch again to clear.

**Architecture.** Amber rings mark districts that have relations. While it is on,
pinching a district shows its links instead of opening it: at most two, imports first. A
verified **import** is a solid amber arc with an arrow to the imported district; a
**folder** relation (one folder inside another) is a thinner dashed blue arc. A district
with none says "No verified links". Pinch it again to clear.

**3D.** The model named in `.thinking-glasses.json`, about 8 cm, turning on a plinth.
The plate names the file, its version and the project; with nothing yet it says "No 3D
output yet", and a bad new file keeps the last good one with the reason.

**Event animations.** They play only for an operation observed as it happens:

| Observed | Animation |
|----------|-----------|
| worker done, success | a toy arrow from the parent, then an exit portal |
| worker done, failed or cancelled | a grey and coral puff, a drooping "X" |
| `git push` | a bolt from the parent to a cloud named after the remote (fails: half a bolt that drops) |
| `git pull` | rain on the district (or the city); fails: three drops stop mid-air |
| `git clone` | rain over the whole city |
| `git commit` | nothing |

The snapshot sent after a reconnect rebuilds the city and replays no animation or sound.

**Settings.** Sound: **All sounds** / **Requests only** (just the question chime) /
**Muted** (animations play silently; a pending question still shows). Effects:
**Reduced** makes each cue a short static marker (no particles, flashes or snowfall).
Theme: Classic; Christmas (Santa and reindeer, snowy roofs, pines, snowfall, bells once
when chosen with all sounds on); Halloween (ghost and spectres, crooked roofs, bare trees,
a pumpkin, lanterns). Switching theme keeps every agent, question and card in place.

### What is real

| Where | What it is |
|-------|------------|
| Live | Real events from the companion: the provider's session, the repo, its git history, page screenshots and model file. |
| Replay | A labelled script in the Lens: a three-district waitlist task, three workers, one question; a clone and a pull early; after the answer two workers leave, the Tests worker is cancelled, then a commit (nothing happens) and a push to "origin". It has no page, model, git graph or links, and sends nothing. |
| Show-agent picture | In Lens Studio's Preview: a real frame of the Preview's simulated-room camera, and the measurements are real for that simulated room (depth, intrinsics, world query), labelled "simulated room" on the card and to the agent. A labelled sample picture only when no camera frame comes (and in `c8` / `live-color-to-website`, which inject the sample room on purpose). On the glasses: one frozen camera frame (not yet tried on glasses). |
| Words with the picture | The text field's dictation on the glasses; in Preview, typed (the checks inject them as a voice result). |
| Room context with an instruction | The pictures and numbers the Lens sends, passed to the agent unchanged and labelled by `source` (glasses or simulator); the agent opens the real JPEG files. Verified end to end from the Lens (`live-show-agent`): the Preview's simulated-room frame and a box on the far arches went Lens → bridge → a headless Claude Code session, which opened both saved JPEGs with Read and wrote "the left side of a tunnel of curved wooden arches at the far end of the plaza … warm tan to reddish-brown". Codex 0.174.0 received pictures as image inputs, tested with a generated picture only (not from the Lens). Not yet tried with pictures from the glasses. |
| Agent tools (MCP) | Real: the agent's call captures its real page and copies its real model file, exactly as the config route does; `get_room_context` returns the pictures and numbers the Lens sent, unchanged. Verified with a headless Claude Code session (see the bridge report); not yet with Codex. |

### Checks

LEAF scenarios (`Assets/LeafTests/LeafIndex.ts`). `live-*` need a running companion on
`127.0.0.1:8799`; `show-*` are showcases, not checks; the rest are self-contained.

- `c1-read-city`: Replay city, figures in place, a district opens and closes.
- `c2a-look-away-arrow-fades`, `c2b-look-away-turn-to-city`: one chime; the arrow fades, or hides once the bubble is in view.
- `c3-resolve-two-clicks`, `c3-dismiss-card-bubble-returns`: answer in two pinches; closing unanswered brings the bubble back.
- `c4-repo-city-stable-plots`: a many-file city; new files never move existing ones.
- `c5-finished-worker-leaves`: a finished worker leaves and can come back.
- `c6-answer-in-own-words`: the reply field sends free text; options still one pinch.
- `c7-agent-card-and-chips`: activity chips and the agent card.
- `c8-color-from-room`: sample, name, confirm, honest handoff, sent, matching page.
- `c9-git-and-architecture`: stations, merge, commit pins; links and their limits.
- `c10-effects-and-settings`: which operation animates, sound modes, reduced effects.
- `c11-themes`: themes switch mid-question without disturbing the session.
- `c12-pedestal`: plinth states, fitting, keeping the last good model.
- `c13-replay-cues`: the Replay script plays each cue in order.
- `c14-show-agent`: on the Preview's simulated room: a real camera frame, a marked box with distance, size (agrees with the intrinsics) and surface, words, Review, and the outgoing `instruction` (two JPEGs, only measured context fields, `source: "preview"`); an honest handoff without a companion, the bridge's detail when it reports.
- `live-color-to-website`: (companion + a real agent with a web page) the full colour loop: Show agent from the Web board, the sample room's door, Page colour, Send; the agent edits the page and the board shows the sampled colour.
- `live-show-agent`: (companion + a Claude session reporting to it, with `--claude-hold-stop`) the Preview's real simulated-room frame, a box on the far arches, a question, Send; passes when the bridge reports `sent` with "2 pictures" in its detail. What the agent then does with the pictures is checked outside the Lens (the saved JPEGs, the session transcript, its answer).
- `live-pedestal`: (companion + a project that names a model) the real file on the plinth.
- `show-effects`: holds one animation mid-flight; each run shows the next.
- `show-theme`: leaves one theme applied; each run shows the next (the setting persists).
- `show-agent-review`: stops on the Show-agent Review step with the view stepped up to the card.

The `live-*` scenarios wait for the agent's session to report in and start its first turn
before sending, so start the agent within about a minute of the run, for example a headless
`claude -p "<small task>" --settings <hooks on port 8799> --permission-mode acceptEdits` in the
project, and the companion with `node server.js --port 8799 --repo <project> --claude-hold-stop 240`.

## Logs

`logs/bridge.log` records every event sent to the Lens (`-> lens`) and every
message received from it (`<- lens`).
