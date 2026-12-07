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
3. In the Lens, pinch **Live**.
4. Start `claude` in that repo. The first session that reports in owns the city
   until it ends.

Sub-agents appear as workers in the district that owns the file they touch.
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
most 100). The Lens shows it on a pedestal to the right of the city (dock: **Model**),
scaled to about 10 cm and turning slowly. The path must be relative and stay inside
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

## Logs

`logs/bridge.log` records every event sent to the Lens (`-> lens`) and every
message received from it (`<- lens`).
