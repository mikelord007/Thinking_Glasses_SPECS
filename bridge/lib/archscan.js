// Facts about one file that the architecture model is built from: its header
// comment, whether it runs a server (and on which ports and routes), which
// local addresses it calls, which processes it starts, which folders it names.
// Every fact keeps the line it came from, so each claim in the model can point
// at code a person can open. Pure text heuristics: nothing is executed.

const CODE_EXT = new Set(["ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "java", "kt", "cs", "rb", "php", "swift", "vue", "svelte"]);
const EXCERPT_MAX = 120;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "0.0.0.0", "[::1]", "::1"]);
// Links in comments and docs that are not something the code talks to.
const NOT_A_SERVICE = /(^|\.)(github\.com|githubusercontent\.com|mozilla\.org|example\.(com|org)|w3\.org|schema\.org|json-schema\.org|npmjs\.(com|org)|stackoverflow\.com|wikipedia\.org|googleapis\.com\/css|fonts\.googleapis\.com|shields\.io|opensource\.org|creativecommons\.org)$/i;

const SERVER_RE = /\b(createServer|WebSocketServer|WebSocket\.Server|express\s*\(\s*\)|fastify\s*\(|Fastify\s*\(|new\s+Koa\b|new\s+Hono\b|Deno\.serve|Bun\.serve|FastAPI\s*\(|Flask\s*\(|uvicorn\.run|HTTPServer\s*\(|websockets\.serve|ListenAndServe|net\.Listen)/;
const WS_SERVER_RE = /\b(WebSocketServer|WebSocket\.Server|socket\.io|new\s+Server\s*\(|websockets\.serve|upgradeWebSocket)/;
const LISTEN_RE = /\.listen\s*\(|\bListenAndServe\b|uvicorn\.run|\bapp\.run\s*\(/;
const PORT_LINE_RE = /port|listen|ListenAndServe|uvicorn|app\.run/i;
const ROUTE_RES = [
  /pathname\s*===?\s*["'`](\/[^"'`\s]*)["'`]/g,
  /\b(?:app|router|server|api|r|fastify|route)\.(?:get|post|put|delete|patch|all|use|ws|route)\s*\(\s*["'`](\/[^"'`\s]*)["'`]/g,
  /@\w+\.(?:get|post|put|delete|patch|route|websocket)\s*\(\s*["'](\/[^"'\s]*)["']/g,
  /\bHandleFunc\s*\(\s*"(\/[^"\s]*)"/g,
  /\bcase\s+["'`](\/[^"'`\s]*)["'`]\s*:/g,
];
const WS_CLIENT_RE = /\bnew\s+WebSocket\s*\(|createWebSocket\s*\(|websockets\.connect|\bio\s*\(\s*["'`]/;
const HTTP_CLIENT_RE = /\bfetch\s*\(|\baxios\b|\bhttps?\.(?:request|get)\s*\(|\brequire\(\s*['"]https?['"]\s*\)\.request|\brequests\.(?:get|post|put|delete|patch)\s*\(|\bhttpx\.|urllib\.request|XMLHttpRequest|\bgot\s*\(|\bky\s*\(/;
const LISTENER_RE = /\bonmessage\b|\.on\s*\(\s*["']message["']|addEventListener\s*\(\s*["']message["']|\bonMessage\b/;
const SEND_RE = /\.send\s*\(|\.emit\s*\(/;
const URL_RE = /\b(wss?|https?):\/\/(\[::1\]|[A-Za-z0-9.-]+)(?::(\d{2,5}))?(\/[^\s"'`<>)\]},]*)?/g;
const HOSTPORT_RE = /["'`](127\.0\.0\.1|localhost|0\.0\.0\.0):(\d{2,5})["'`/]/g;
const SPAWN_RE = /\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|Popen|run)\s*\(\s*\[?\s*["'`]([\w.-]+)["'`]\s*(?:,\s*\[?\s*["'`]([\w.-]+)["'`])?/;
const FOLDER_LINE_RE = /path\.(?:join|resolve)|static|sendFile|serve|readFile|readdir|Path\s*\(|os\.path\.join|open\s*\(/i;
const QUOTED_RE = /["'`]([\w][\w./-]*)["'`]/g;

function extOf(rel) {
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

function isCode(rel) {
  return CODE_EXT.has(extOf(rel));
}

/** Hide anything that looks like a credential before a line leaves the bridge. */
function redact(s) {
  return String(s)
    .replace(/(bearer\s+)[\w.~+/=-]{8,}/gi, "$1<redacted>")
    .replace(/(["']?(?:token|secret|password|passwd|api[_-]?key|authorization|auth)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1<redacted>")
    .replace(/\b(sk|pk|ghp|gho|xox[abp])[-_][\w-]{12,}/g, "<redacted>");
}

/** One line, trimmed, redacted and capped: what a person reads as evidence. */
function excerpt(line) {
  const s = redact(String(line).replace(/\s+/g, " ").trim());
  return s.length > EXCERPT_MAX ? s.slice(0, EXCERPT_MAX - 1) + "…" : s;
}

function isCommentLine(line, ext) {
  const t = line.trimStart();
  if (ext === "py" || ext === "rb" || ext === "sh" || ext === "toml" || ext === "yaml" || ext === "yml") return t.startsWith("#");
  return t.startsWith("//") || t.startsWith("*") || t.startsWith("/*");
}

/** Shorten prose to one readable line of at most `max` characters. */
function summarize(text, max = 80) {
  let s = String(text || "")
    .replace(/`/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // markdown links
    .replace(/\s*\([^()]*\)/g, "") // parentheticals
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  const sentences = s.split(/(?<=[.!?])\s+(?=[A-Z0-9"'`])/);
  s = sentences[0];
  if (s.length < 28 && sentences[1]) s = s + " " + sentences[1];
  s = s.replace(/[.:;,]+$/, "").trim();
  if (s.length > max) {
    let cut = -1;
    for (const sep of ["; ", ", ", " - ", " — ", ": "]) {
      const i = s.lastIndexOf(sep, max - 1);
      if (i > cut) cut = i;
    }
    if (cut >= max * 0.55) s = s.slice(0, cut);
    else {
      const sp = s.lastIndexOf(" ", max - 1);
      s = s.slice(0, sp > max * 0.5 ? sp : max - 1).replace(/[.:;,]+$/, "") + "…";
    }
  }
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * The file's own description: its leading comment block (JS/TS/Go/Rust...), its
 * module docstring (Python), its first paragraph (Markdown) or its <title> (HTML).
 * -> {text, line} (line is 1-based) or null.
 */
function headerOf(rel, text) {
  const ext = extOf(rel);
  const lines = text.split(/\r?\n/);
  const stem = rel.slice(rel.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
  const clean = (s) => s.replace(new RegExp("^" + stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*[-:—]\\s*", "i"), "");
  if (ext === "md") {
    let i = 0;
    if (lines[0] && lines[0].trim() === "---") { // front matter
      i = 1;
      while (i < lines.length && lines[i].trim() !== "---") {
        const d = /^description:\s*["']?(.+?)["']?\s*$/.exec(lines[i]);
        if (d) return { text: d[1], line: i + 1 };
        i++;
      }
      i++;
    }
    for (; i < lines.length && i < 60; i++) {
      const t = lines[i].trim();
      if (!t || t.startsWith("#") || t.startsWith("```") || t.startsWith("|") || t.startsWith("<") || t.startsWith("!") || /^[-*>]\s/.test(t)) continue;
      let para = t;
      for (let j = i + 1; j < lines.length && lines[j].trim() && !lines[j].trim().startsWith("#"); j++) para += " " + lines[j].trim();
      return { text: para, line: i + 1 };
    }
    return null;
  }
  if (ext === "html") {
    for (let i = 0; i < lines.length && i < 40; i++) {
      const m = /<title>([^<]+)<\/title>/i.exec(lines[i]);
      if (m) return { text: m[1].trim(), line: i + 1 };
    }
    return null;
  }
  if (!isCode(rel)) return null;
  let i = 0;
  while (i < lines.length && (lines[i].startsWith("#!") || !lines[i].trim() || /^\s*["']use strict["'];?\s*$/.test(lines[i]))) i++;
  if (ext === "py") {
    const t = (lines[i] || "").trim();
    const q = t.startsWith('"""') ? '"""' : t.startsWith("'''") ? "'''" : null;
    if (q) {
      let body = t.slice(3);
      const start = i;
      if (body.includes(q)) return { text: body.slice(0, body.indexOf(q)), line: start + 1 };
      for (i++; i < lines.length && i < start + 30; i++) {
        if (lines[i].includes(q)) { body += " " + lines[i].slice(0, lines[i].indexOf(q)); break; }
        body += " " + lines[i].trim();
      }
      return body.trim() ? { text: body, line: start + 1 } : null;
    }
  }
  const startLine = i;
  const parts = [];
  if (/^\s*\/\*/.test(lines[i] || "")) {
    for (; i < lines.length && i < startLine + 40; i++) {
      const l = lines[i];
      const body = l.replace(/^\s*\/\*+/, "").replace(/\*+\/\s*$/, "").replace(/^\s*\*\s?/, "").trim();
      if (body) parts.push(body);
      else if (parts.length) break; // first paragraph only
      if (/\*\//.test(l)) break;
    }
  } else {
    const mark = ext === "py" || ext === "rb" ? "#" : "//";
    for (; i < lines.length && i < startLine + 30; i++) {
      const t = lines[i].trim();
      if (!t.startsWith(mark)) break;
      const body = t.slice(mark.length).replace(/^[/!]+/, "").trim();
      if (!body) { if (parts.length) break; continue; }
      parts.push(body);
    }
  }
  if (!parts.length) return null;
  const textOut = clean(parts.join(" "));
  if (/^(eslint|@ts-|prettier|copyright|license|spdx|generated|tslint)/i.test(textOut)) return null;
  return { text: textOut, line: startLine + 1 };
}

/** The line with string and regex literals blanked: what the code does, not what it mentions. */
function codeOnly(line) {
  return line
    .replace(/(^|[=(,:!&|?{};]\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n])+\/[dgimsuy]*/g, "$1/re/")
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, '""');
}

/** Everything the model needs to know about one file's text. */
function scanText(rel, text) {
  const ext = extOf(rel);
  const lines = text.split(/\r?\n/);
  const f = {
    header: headerOf(rel, text),
    server: [], wsServer: [], listen: [], ports: [], routes: [],
    wsClient: [], httpClient: [], listener: [], sends: [],
    urls: [], spawns: [], folderRefs: [], strings: [], h1: null, mcpAdd: [],
  };
  const code = isCode(rel);
  const at = (i) => ({ line: i + 1, excerpt: excerpt(lines[i]) });
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > 2000) continue;
    if (ext === "md") {
      if (f.h1 === null && /^#\s+\S/.test(line)) f.h1 = { text: line.replace(/^#\s+/, "").trim(), ...at(i) };
      const m = /\bmcp\s+add\b.*?\b(https?:\/\/[^\s`"']+)/i.exec(line);
      if (m) f.mcpAdd.push({ url: m[1], ...at(i) });
    }
    const comment = code && isCommentLine(line, ext);
    if (code && !comment) {
      const bare = codeOnly(line);
      if (SERVER_RE.test(bare)) f.server.push(at(i));
      if (WS_SERVER_RE.test(bare) && /WebSocketServer|WebSocket\.Server|socket\.io|websockets\.serve|upgradeWebSocket/.test(bare)) f.wsServer.push(at(i));
      if (LISTEN_RE.test(bare)) f.listen.push(at(i));
      if (PORT_LINE_RE.test(bare)) {
        for (const m of line.matchAll(/(?<![\w.])(\d{2,5})(?![\w.])/g)) {
          const p = Number(m[1]);
          if ((p >= 1024 && p <= 65535) || p === 80 || p === 443) f.ports.push({ port: p, ...at(i) });
        }
      }
      for (const re of ROUTE_RES) {
        re.lastIndex = 0;
        for (const m of line.matchAll(re)) f.routes.push({ route: m[1], ...at(i) });
      }
      // io("...") and require("http") keep their quotes in the bare line's shape check.
      if (WS_CLIENT_RE.test(bare) || /\bio\s*\(\s*["'`]/.test(line)) f.wsClient.push(at(i));
      if (HTTP_CLIENT_RE.test(bare) || /\brequire\(\s*['"]https?['"]\s*\)\.request/.test(line)) f.httpClient.push(at(i));
      if (LISTENER_RE.test(line) && /onmessage|\.on\s*\(|addEventListener\s*\(|onMessage/.test(bare)) f.listener.push(at(i));
      if (SEND_RE.test(bare)) f.sends.push(at(i));
      const sp = /\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|Popen|run)\s*\(/.test(bare) ? SPAWN_RE.exec(line) : null;
      if (sp && !/^(git|node|npm|npx|python3?|sh|bash|cmd|powershell|pwsh)$/.test(sp[1])) f.spawns.push({ cmd: sp[1], arg: sp[2] || "", ...at(i) });
      if (FOLDER_LINE_RE.test(line)) {
        QUOTED_RE.lastIndex = 0;
        for (const m of line.matchAll(QUOTED_RE)) f.folderRefs.push({ name: m[1].replace(/^\.\//, "").replace(/\/+$/, ""), serve: /static|serve|sendFile/i.test(line), ...at(i) });
      }
      // Relative routes in client calls: fetch(base + "/answer").
      if (HTTP_CLIENT_RE.test(line) || WS_CLIENT_RE.test(line)) {
        for (const m of line.matchAll(/["'`](\/[\w][\w/-]*)(?:\?[^"'`]*)?["'`]/g)) f.strings.push({ route: m[1], ...at(i) });
      }
    }
    // Addresses count in code (not comments) and in config; docs only through mcpAdd.
    if ((code && !comment) || (!code && ext !== "md" && ext !== "html")) {
      URL_RE.lastIndex = 0;
      for (const m of line.matchAll(URL_RE)) {
        f.urls.push({ scheme: m[1].toLowerCase(), host: m[2].toLowerCase(), port: m[3] ? Number(m[3]) : null, path: m[4] || "", ...at(i) });
      }
      HOSTPORT_RE.lastIndex = 0;
      for (const m of line.matchAll(HOSTPORT_RE)) {
        if (!f.urls.some((u) => u.line === i + 1 && u.port === Number(m[2]))) f.urls.push({ scheme: "", host: m[1], port: Number(m[2]), path: "", ...at(i) });
      }
    }
  }
  return f;
}

module.exports = { scanText, headerOf, summarize, excerpt, redact, extOf, isCode, LOOPBACK, NOT_A_SERVICE, CODE_EXT };
