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
| `architecture` | `edges[]` {`from`, `to` (district ids), `kind` (`import`\|`folder`), `count`, `example`} | Relations between districts. `import` is a verified import/require between files; `folder` is one folder inside another. Unresolved relations are not sent. |
| `repo_op` | `op` (`push`\|`pull`\|`clone`\|`commit`), `ok`, `remote`, `district` | An agent ran that git operation and this was its result. Sent once, never replayed. A `commit` is not a `push`. |
| `instruction_status` | `id`, `state` (`sent`\|`queued`\|`handoff`\|`failed`), `text`, `detail` | What became of an `instruction`. `handoff`: it could not be delivered; the Lens shows `text` to type in the terminal. |

Events sent in answer to `hello` (the snapshot) carry `replayed: true`, except `session_start`.
The Lens rebuilds state from them and plays no sound or animation for them.

## Transports (Live)

- Primary: WebSocket `ws://127.0.0.1:8787/`, JSON text frames. The Lens sends `hello` on open and
  receives the current state as ordinary events.
- Fallback: `GET http://127.0.0.1:8787/poll?since=<seq>` -> `{seq, events[]}`, and
  `POST http://127.0.0.1:8787/answer` with a City -> feed message as JSON body -> `{ok, replies[]}`.
- Images: `GET /preview/<version>.png` -> the screenshot named by `preview_update.image`.
- Models: `GET /model/<version>.glb` (or `.gltf`) -> the bridge's own copy of that version of the model named by `model_update.url` (`model/gltf-binary` / `model/gltf+json`). Only the last 3 versions are kept.
- Agent tools: `POST /mcp` -> an MCP server (Streamable HTTP, JSON responses only; `GET` answers 405) with `show_web`, `show_model`, `clear_output`, `get_room_context`, `list_room_contexts`. See README.
- Debugging: `GET /city` -> the current `session_start` object; `GET /preview` -> the current `preview_update`; `GET /model` -> the current `model_update`; `GET /health`.
- Both need Lens Studio's Project Settings -> "Allow Experimental API" (plain `ws://`/`http://`).

## City -> feed

| type | fields | meaning |
|------|--------|---------|
| `hello` | `client` | Sent on connect; the bridge replays current session state. |
| `answer` | `requestId`, `answer` | The option the user pinched. Delivered to the session exactly once. |
| `instruction` | `id`, `agentId`, `text` | A fresh instruction the user confirmed in the Lens, for the parent agent. Answered by `instruction_status` with the same `id`. Optional `attachments`, `context`: see below. |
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
  measurements." On `handoff` it says the pictures and measurements were not passed on (nothing is stored).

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
