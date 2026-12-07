// Registering a project with Thinking Glasses: the Claude Code hooks (observation,
// instructions, the wake-up hook) and the bridge's MCP server, merged into the
// project's own `.claude/settings.json` and `.mcp.json`. Entries that belong to
// Thinking Glasses are replaced; everything else in those files is left as it was.
// Nothing is written outside the project (never ~/.claude or ~/.codex).
const fs = require("fs");
const path = require("path");

const SERVER = "thinking-glasses";
const WAKE_SECONDS = 86000; // how long one wake-up hook keeps waiting while the session is idle
const WAKE_TIMEOUT = 86400; // its hook timeout (Claude Code enforces it on asyncRewake hooks)

/** Is this one hook (from a settings file) one of ours, whatever port or path it was set up with? */
function isOurs(h) {
  if (!h || typeof h !== "object") return false;
  const text = [h.url, h.command, ...(Array.isArray(h.args) ? h.args : [])].filter((x) => typeof x === "string").join(" ");
  return /\/hook\/claude\b/.test(text) || /claude-wake\.js/.test(text);
}

/** Our hooks for a bridge on `port`, with the wake-up hook at `<bridgeDir>/hooks/claude-wake.js`. */
function ourHooks(port, bridgeDir) {
  const url = `http://127.0.0.1:${port}/hook/claude`;
  const http = (timeout) => ({ type: "http", url, timeout });
  const wake = {
    type: "command",
    command: "node",
    args: [path.join(bridgeDir, "hooks", "claude-wake.js").replace(/\\/g, "/"), String(port), String(WAKE_SECONDS)],
    asyncRewake: true,
    timeout: WAKE_TIMEOUT,
  };
  // SessionStart runs only command hooks (an http hook there is skipped), so it forwards with node.
  const forward = {
    type: "command",
    command:
      `node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const r=require('http').request('${url}',{method:'POST',headers:{'content-type':'application/json'},timeout:3000},s=>s.resume());r.on('error',()=>{});r.on('timeout',()=>r.destroy());r.end(d)})"`,
    timeout: 5,
  };
  return {
    SessionStart: [{ hooks: [forward, wake] }],
    UserPromptSubmit: [{ hooks: [http(5)] }],
    SubagentStart: [{ hooks: [http(5)] }],
    SubagentStop: [{ hooks: [http(5)] }],
    PreToolUse: [
      { matcher: "AskUserQuestion", hooks: [http(600)] },
      { matcher: "Edit|Write|MultiEdit|NotebookEdit|Read|Grep|Glob|Bash|Agent|Task", hooks: [http(5)] },
    ],
    PostToolUse: [
      { matcher: "AskUserQuestion", hooks: [http(5)] },
      { matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash", hooks: [http(5)] },
    ],
    PostToolUseFailure: [{ matcher: "Bash", hooks: [http(5)] }],
    Stop: [{ hooks: [http(600), wake] }],
    PostModelSwitch: [{ hooks: [http(5)] }],
    SessionEnd: [{ hooks: [http(5)] }],
  };
}

/** `.claude/settings.json` content with our hooks in and old copies of them out. */
function mergeSettings(existing, { port, bridgeDir }) {
  const out = { ...(existing && typeof existing === "object" ? existing : {}) };
  const hooks = { ...(out.hooks && typeof out.hooks === "object" ? out.hooks : {}) };
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = groups
      .map((g) => (g && Array.isArray(g.hooks) ? { ...g, hooks: g.hooks.filter((h) => !isOurs(h)) } : g))
      .filter((g) => !(g && Array.isArray(g.hooks) && g.hooks.length === 0));
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  for (const [event, groups] of Object.entries(ourHooks(port, bridgeDir))) hooks[event] = [...(hooks[event] || []), ...groups];
  out.hooks = hooks;
  // Use the project's MCP server without a prompt (Claude Code ignores this in a folder it does not trust).
  const enabled = Array.isArray(out.enabledMcpjsonServers) ? out.enabledMcpjsonServers : [];
  if (!enabled.includes(SERVER)) out.enabledMcpjsonServers = [...enabled, SERVER];
  // Its tools run without a permission prompt: they only screenshot loopback pages, copy a model file
  // from the project, return the wearer's captures and record verified architecture labels.
  const perms = out.permissions && typeof out.permissions === "object" ? out.permissions : {};
  const allow = Array.isArray(perms.allow) ? perms.allow : [];
  if (!allow.includes(`mcp__${SERVER}`)) out.permissions = { ...perms, allow: [...allow, `mcp__${SERVER}`] };
  return out;
}

/** `.mcp.json` content with our server (http) in, other servers untouched. */
function mergeMcp(existing, { port }) {
  const out = { ...(existing && typeof existing === "object" ? existing : {}) };
  out.mcpServers = { ...(out.mcpServers && typeof out.mcpServers === "object" ? out.mcpServers : {}), [SERVER]: { type: "http", url: mcpUrl(port) } };
  return out;
}

function mcpUrl(port) {
  return `http://127.0.0.1:${port}/mcp`;
}

function readJson(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${file} is not valid JSON (${e.message}); fix or remove it and run setup again. Nothing was written.`);
  }
}

/**
 * Set up `project`. -> {files: [{file, changed}], mcpUrl}. Throws before writing
 * anything if a file there cannot be read as JSON.
 */
function setupProject(project, { port = 8787, bridgeDir = path.join(__dirname, ".."), dryRun = false } = {}) {
  const root = path.resolve(project);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`${root} is not a folder.`);
  const settingsFile = path.join(root, ".claude", "settings.json");
  const mcpFile = path.join(root, ".mcp.json");
  const plans = [
    { file: settingsFile, before: readJson(settingsFile), make: (j) => mergeSettings(j, { port, bridgeDir: path.resolve(bridgeDir) }) },
    { file: mcpFile, before: readJson(mcpFile), make: (j) => mergeMcp(j, { port }) },
  ];
  const files = [];
  for (const p of plans) {
    const text = JSON.stringify(p.make(p.before), null, 2) + "\n";
    const old = fs.existsSync(p.file) ? fs.readFileSync(p.file, "utf8") : null;
    const changed = old === null || JSON.stringify(JSON.parse(old.replace(/^﻿/, "") || "{}")) !== JSON.stringify(JSON.parse(text));
    if (changed && !dryRun) {
      fs.mkdirSync(path.dirname(p.file), { recursive: true });
      fs.writeFileSync(p.file, text);
    }
    files.push({ file: p.file, changed, text });
  }
  return { root, files, mcpUrl: mcpUrl(port) };
}

module.exports = { setupProject, mergeSettings, mergeMcp, ourHooks, isOurs, mcpUrl, SERVER };
