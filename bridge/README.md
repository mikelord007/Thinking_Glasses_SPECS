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
3. In the Lens, pinch **Live**.
4. Start `claude` in that repo. The first session that reports in owns the city
   until it ends.

Sub-agents appear as workers at the building that owns the file they touch.
`AskUserQuestion` with one question and at most two options is offered in the
Lens; anything else shows "Reply in terminal". The card shows "Sent" only after
the session reports the answer back.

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

`node server.js --simulate` plays the waitlist scenario over the Live transport.

## Buildings

The three buildings are the repo's top-level folders with the most source
files. Pin them with a `.thinking-glasses.json` in the repo root if the guess
is wrong.

## Logs

`logs/bridge.log` records every event sent to the Lens (`-> lens`) and every
message received from it (`<- lens`).
