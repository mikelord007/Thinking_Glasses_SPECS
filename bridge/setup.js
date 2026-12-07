#!/usr/bin/env node
// One-step setup of a project for Thinking Glasses (see lib/setup.js):
//
//   node setup.js <project path> [--port 8787] [--dry-run]
//
// Writes the Claude Code hooks and the MCP server registration into the project's
// own .claude/settings.json and .mcp.json (merged; run it again any time), and
// prints how to start Claude Code and Codex with it.
const path = require("path");
const { setupProject, SERVER } = require("./lib/setup");

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const project = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--port");
if (!project || args.includes("--help")) {
  console.log("usage: node setup.js <project path> [--port 8787] [--dry-run]");
  process.exit(project ? 0 : 1);
}
const port = Number(opt("--port", process.env.TG_BRIDGE_PORT || 8787));
const dryRun = args.includes("--dry-run");

let result;
try {
  result = setupProject(project, { port, bridgeDir: __dirname, dryRun });
} catch (e) {
  console.error(String(e.message || e));
  process.exit(1);
}

for (const f of result.files) {
  console.log(`${dryRun ? "would write" : f.changed ? "wrote" : "unchanged"}  ${f.file}`);
  if (dryRun) console.log(f.text);
}
const bridge = path.join(__dirname, "server.js");
console.log(`
Start the bridge (it serves the MCP server at ${result.mcpUrl}):
  node "${bridge}"${port !== 8787 ? ` --port ${port}` : ""}

Claude Code, in ${result.root}:
  claude
    Hooks report the session; an instruction from the glasses wakes it even when idle
    (the wake-up hook); the MCP tools show_web, show_model, get_room_context are there.
  claude --dangerously-load-development-channels server:${SERVER}
    Optional: also lets the bridge reach it through the MCP channel (Claude Code asks
    you to confirm once per start; needs a claude.ai login).

Codex:
  node "${bridge}" --provider codex${port !== 8787 ? ` --port ${port}` : ""}
    registers the MCP server with the Codex app-server it starts; nothing to set up.
  For a Codex you start yourself, add it for that run only:
    codex -c 'mcp_servers.${SERVER}.url="${result.mcpUrl}"'
  or for good (this writes ~/.codex/config.toml, so setup does not do it for you):
    codex mcp add ${SERVER} --url ${result.mcpUrl}`);
