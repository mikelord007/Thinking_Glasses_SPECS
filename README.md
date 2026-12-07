# Thinking Glasses

A Lens for Snap SPECS glasses that shows your coding agent (Claude Code or Codex) as a small
city on your desk, plus a local Node bridge that connects the agent to the Lens.

## Run it

### 1. Prerequisites

- Lens Studio 5.25.1 (the project was made with 5.25.1).
- Node.js 20 or newer (the bridge's `playwright-core` dependency needs 20).
- For a live session: Claude Code (`claude`) and/or Codex (`codex`) on your PATH.
- Nothing else. The bridge needs no API keys.

Install the bridge's dependencies once:

```
cd bridge
npm install
npm test        # optional
```

### 2. Open the Lens

1. Open `Thinking.esproj` in Lens Studio.
2. The Preview panel runs the Lens on the SPECS simulation.
3. For Live mode, keep Project Settings → **Allow Experimental API** on. The Lens talks to the
   bridge over plain `ws://` / `http://` on `127.0.0.1:8787`, and Lens Studio allows that only
   with this setting. (The setting also blocks publishing the Lens.)

The bridge address is the `bridgeAddress` input on the `ThinkingGlassesMain` script
(default `127.0.0.1:8787`).

Not tried yet: running on physical glasses. The bridge listens on `127.0.0.1` only, so Live
mode from real glasses would not reach it as-is.

### 3. Try the demo (no agent needed)

- **In the Lens:** pinch the **Session** button (right of the menu launcher), then
  **Start Demo**. It plays a scripted session in the Lens: three workers, one question you can
  answer, a few git animations. It sends nothing anywhere.
- **In a browser:** https://thinking-glasses.vercel.app is a web simulation of the Lens
  (source in [`site/`](site/README.md); open `site/index.html` locally).
- **Through the bridge, without an agent:**

  ```
  node bridge/server.js --repo <your-project>   # that repo's city; file edits on disk show up live
  node bridge/server.js --simulate              # a scripted scenario over the Live connection
  ```

  Then pinch **Session** → **Go Live** in the Lens.

### 4. Start the bridge (it includes the MCP server)

```
node bridge/server.js
```

One process, one port (default 8787, change with `--port N` or `TG_BRIDGE_PORT`). It serves:

- the Lens feed: `ws://127.0.0.1:8787/` (HTTP polling fallback `GET /poll`, `POST /answer`);
- the Claude Code hook endpoint: `POST /hook/claude`;
- the MCP server: `http://127.0.0.1:8787/mcp` (Streamable HTTP, loopback only). It starts with
  the bridge; nothing to install or configure separately, no API keys.

MCP tools the agent gets:

- `show_web` — screenshot a local (loopback) web page and show it on the glasses.
- `show_model` — show a `.glb` (or self-contained `.gltf`) from the project on the pedestal.
- `clear_output` — forget what `show_web` / `show_model` set.
- `get_room_context` — the newest picture, words and measurements the wearer sent (or one by id).
- `list_room_contexts` — the captures sent this run, newest first.
- `describe_architecture` — name the project's parts and links, each backed by a cited code line.

Other flags: `--provider codex` (see step 6), `--repo <path>`, `--simulate`,
`--preview-url <http://127.0.0.1:...>`, `--claude-hold-stop <seconds>`,
`--print-inventory [<path>]`, `--print-architecture [<path>]`.

### 5. Hook up Claude Code

One step, from this repo's root:

```
node bridge/setup.js <your-project>                # add --port N if the bridge uses another port
node bridge/setup.js <your-project> --dry-run      # print what it would write, write nothing
```

It writes only inside `<your-project>` (never `~/.claude`), merging with what is there:

- `.claude/settings.json`:
  - hooks posting to `http://127.0.0.1:8787/hook/claude` for `SessionStart`,
    `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `PreToolUse`, `PostToolUse`,
    `PostToolUseFailure`, `Stop`, `PostModelSwitch` and `SessionEnd`;
  - a wake-up hook (`bridge/hooks/claude-wake.js`, on `SessionStart` and `Stop`) that lets an
    instruction from the glasses start a turn while Claude is idle;
  - `"enabledMcpjsonServers": ["thinking-glasses"]`;
  - `"permissions": { "allow": ["mcp__thinking-glasses"] }`.
- `.mcp.json`: `"thinking-glasses": { "type": "http", "url": "http://127.0.0.1:8787/mcp" }`.

Earlier Thinking Glasses entries are replaced; run it again after updating the bridge.

Manual alternative: register the MCP server with

```
claude mcp add --transport http thinking-glasses http://127.0.0.1:8787/mcp
```

and copy the hooks block from
[`bridge/hooks/claude-settings.example.json`](bridge/hooks/claude-settings.example.json) into
your settings (replace `/path/to/Thinking_Glasses_SPECS/bridge` with your path).

Then:

1. Start the bridge: `node bridge/server.js`.
2. In the Lens: **Session** → **Go Live**.
3. Start a **new** Claude Code session in `<your-project>` (`claude`; trust the folder when
   asked). A session that was already running does not pick up the new hooks or MCP server.

### 6. Hook up Codex

```
node bridge/server.js --provider codex
```

The bridge starts `codex app-server` on `ws://127.0.0.1:4500` (change with `--codex-port`) and
registers its MCP server for every thread there (`-c mcp_servers.thinking-glasses.url=...`).
Codex needs no hooks and no setup step. Then:

1. In the Lens: **Session** → **Go Live**.
2. Attach your terminal: `codex --remote ws://127.0.0.1:4500 -C <your-project>`

Unattended: `node bridge/server.js --provider codex --codex-cwd <your-project> --codex-prompt "<task>"`
(add `--codex-plan` for Plan mode).

For a Codex you start yourself (not through the bridge), add the MCP server with
`codex -c 'mcp_servers.thinking-glasses.url="http://127.0.0.1:8787/mcp"'` (one run) or
`codex mcp add thinking-glasses --url http://127.0.0.1:8787/mcp` (writes `~/.codex/config.toml`).

Run one provider at a time.

### 7. Check it works

- The bridge prints `bridge listening ws://127.0.0.1:8787/` and
  `MCP server running at http://127.0.0.1:8787/mcp`.
- When the Lens connects, the bridge log shows `lens connected`.
- `GET http://127.0.0.1:8787/health` returns `{"ok":true,...}` with `lensClients` and `session`.
- Once the agent's session reports in, its figure appears in the city. In Claude Code,
  `/mcp` lists `thinking-glasses`.
- Every event is logged in `bridge/logs/bridge.log`.

More detail: [`bridge/README.md`](bridge/README.md) (bridge, hooks, MCP) and
[`bridge/PROTOCOL.md`](bridge/PROTOCOL.md) (event shapes).
