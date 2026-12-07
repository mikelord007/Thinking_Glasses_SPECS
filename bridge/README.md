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

## One Codex session

1. Start the bridge: `node server.js --provider codex`
   (it starts `codex app-server` on `ws://127.0.0.1:4500`).
2. In the Lens, pinch **Live**.
3. Attach your terminal: `codex --remote ws://127.0.0.1:4500 -C <your repo>`

For an unattended run, let the bridge start the thread itself:
`node server.js --provider codex --codex-cwd <repo> --codex-prompt "<task>"`
(add `--codex-plan` for Plan mode, the only mode where Codex asks questions).

Run one provider at a time.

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
