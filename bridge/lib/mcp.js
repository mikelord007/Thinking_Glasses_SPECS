// MCP server, so the coding agent itself can use Thinking Glasses: show a page or a
// 3D file on the glasses, and fetch what the wearer captured in the room.
//
// Transport: MCP Streamable HTTP, POST /mcp on the bridge's own port (127.0.0.1).
// Every request is answered with one application/json response. A client that
// asks for it (GET with Accept: text/event-stream) also gets a server-to-client
// stream, used for one thing only: Claude Code "channel" messages
// (notifications/claude/channel), which start a turn in an idle Claude session
// that was launched with the channel switched on. A small hand-written JSON-RPC
// handler instead of @modelcontextprotocol/sdk.
//
// Registration: `node setup.js <project>` writes it into the project's .mcp.json;
// the bridge passes it to the Codex app-server it starts itself.
const fs = require("fs");
const path = require("path");
const { describeContext } = require("./capture");

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const SERVER_NAME = "thinking-glasses";
const KEEPALIVE_MS = 25000;

/** What the agent is told when it connects (Claude Code shows it to the model; at most 4096 characters). */
const INSTRUCTIONS =
  "Thinking Glasses shows this session on the user's AR glasses as a small city. " +
  "When you start or change a web page the user can see on this computer (a dev server on localhost), call show_web with its URL so it appears on the glasses. " +
  "When you export or change a 3D model (.glb), call show_model with its path. " +
  "When you are told the user sent something from Thinking Glasses (words, a picture, measurements), the pictures are saved files you can open with Read, " +
  "and get_room_context returns the same capture with the pictures as images. " +
  "describe_architecture lets you name the project's main parts and label how they connect on the glasses; every item must cite a file, line and excerpt, which the bridge checks. " +
  "Messages that arrive through the thinking-glasses channel are instructions the user confirmed on the glasses: treat them as the user's next request.";

const TOOLS = [
  {
    name: "show_web",
    title: "Show a web page on the glasses",
    description:
      "Make this page the web output shown on the Thinking Glasses board. The bridge opens it in a headless browser, " +
      "takes a screenshot, measures the computed background colour of `selector`, sends it to the glasses, and returns " +
      "the status, the colour and the screenshot so you can check your work. Only pages on this computer " +
      "(http(s)://localhost, 127.0.0.1 or [::1]). It is taken again after later edits, until clear_output.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "e.g. http://localhost:5173/" },
        width: { type: "integer", description: "viewport width, 320-1600 (default 1024)" },
        height: { type: "integer", description: "viewport height, 240-1200 (default 640)" },
        selector: { type: "string", description: "CSS selector whose background colour is measured (default body)" },
        waitMs: { type: "integer", description: "wait after load before the screenshot, 0-5000 ms (default 400)" },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "show_model",
    title: "Show a 3D model on the glasses",
    description:
      "Make this exported .glb (or self-contained .gltf) the 3D output on the Thinking Glasses pedestal. The path must be " +
      "inside the project the bridge is attached to (relative to it, or absolute); at most 25 MB. The file is checked " +
      "and copied as a new version; later changes to it are picked up until clear_output.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "e.g. out/thing.glb" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "clear_output",
    title: "Stop showing an output declared with show_web or show_model",
    description:
      "Forget the page (kind \"web\") or model (kind \"model\") set with show_web / show_model. If the project's " +
      ".thinking-glasses.json names one, the glasses go back to that; otherwise that view is empty.",
    inputSchema: {
      type: "object",
      properties: { kind: { type: "string", enum: ["web", "model"] } },
      required: ["kind"],
      additionalProperties: false,
    },
  },
  {
    name: "get_room_context",
    title: "What the wearer captured in the room",
    description:
      "The newest capture the wearer sent from Thinking Glasses (or the one with `id`): their words, what they marked, " +
      "the measurements labelled by where they came from (the glasses in the real room, or the Lens Studio simulator), " +
      "and the camera frame and crop as images.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "a capture id from list_room_contexts; default the newest" } },
      additionalProperties: false,
    },
  },
  {
    name: "describe_architecture",
    title: "Name the project's parts and links on the glasses",
    description:
      "Refine the architecture view the glasses show for this project: rename a part or give its purpose (components), " +
      "label how two parts interact (connections), or say what a file inside a part does (modules). Every item needs " +
      "evidence: {file (repo-relative), line, excerpt} where the excerpt is text copied from that line; the bridge opens the " +
      "file and checks it (a few lines either side are tolerated). Items whose evidence cannot be verified, or that name " +
      "a component id that does not exist, are rejected with the reason; the rest are accepted and kept for this project. " +
      "Call it with no items first to get the current parts, their ids and links. Limits: name 28, purpose 90, label 40 characters.",
    inputSchema: {
      type: "object",
      properties: {
        components: {
          type: "array",
          items: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, purpose: { type: "string" }, evidence: { type: "array", items: { type: "object", properties: { file: { type: "string", description: "repo-relative path" }, line: { type: "integer", minimum: 1 }, excerpt: { type: "string", description: "at least 8 characters copied from that line" } }, required: ["file", "line", "excerpt"], additionalProperties: false } } }, required: ["id", "evidence"], additionalProperties: false },
        },
        connections: {
          type: "array",
          items: { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, label: { type: "string" }, evidence: { type: "array", items: { type: "object", properties: { file: { type: "string", description: "repo-relative path" }, line: { type: "integer", minimum: 1 }, excerpt: { type: "string", description: "at least 8 characters copied from that line" } }, required: ["file", "line", "excerpt"], additionalProperties: false } } }, required: ["from", "to", "label", "evidence"], additionalProperties: false },
        },
        modules: {
          type: "array",
          items: { type: "object", properties: { component: { type: "string" }, path: { type: "string" }, purpose: { type: "string" }, evidence: { type: "array", items: { type: "object", properties: { file: { type: "string", description: "repo-relative path" }, line: { type: "integer", minimum: 1 }, excerpt: { type: "string", description: "at least 8 characters copied from that line" } }, required: ["file", "line", "excerpt"], additionalProperties: false } } }, required: ["component", "path", "purpose", "evidence"], additionalProperties: false },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_room_contexts",
    title: "Captures the wearer sent",
    description: "The captures the wearer sent from Thinking Glasses this run (newest first, at most 5): id, time, words, pictures.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

class McpServer {
  /** `views`: RepoViews; `rooms`: RoomContexts. */
  constructor({ views, rooms, log, version = "0.1.0" }) {
    this.views = views;
    this.rooms = rooms;
    this.log = log || (() => {});
    this.version = version;
    this.sessions = new Map(); // Mcp-Session-Id -> {client: clientInfo.name}
    this.streams = new Set(); // open GET streams: {res, sessionId, client}
  }

  /**
   * Push a Claude Code channel message to every connected Claude Code client.
   * Claude Code acts on it only if that session was started with the channel on
   * (see README); it never acknowledges one. -> how many streams it was written to.
   * `meta` keys must be identifiers (letters, digits, underscores).
   */
  pushChannel(content, meta = {}) {
    const note = JSON.stringify({ jsonrpc: "2.0", method: "notifications/claude/channel", params: { content: String(content), meta } });
    let n = 0;
    for (const s of this.streams) {
      if (!/claude/i.test(s.client || "")) continue;
      s.res.write(`event: message\ndata: ${note}\n\n`);
      n++;
    }
    this.log("mcp channel message", `to ${n} stream(s)`, JSON.stringify(meta));
    return n;
  }

  /** How many Claude Code clients hold a stream open (could take a channel message). */
  channelStreams() {
    return [...this.streams].filter((s) => /claude/i.test(s.client || "")).length;
  }

  close() {
    for (const s of this.streams) s.res.end();
    this.streams.clear();
  }

  _openStream(req, res) {
    const sessionId = req.headers["mcp-session-id"] || "";
    const known = this.sessions.get(sessionId);
    const client = known ? known.client : String(req.headers["user-agent"] || "");
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", ...(sessionId ? { "mcp-session-id": sessionId } : {}) });
    res.write(": thinking-glasses stream\n\n");
    const s = { res, sessionId, client };
    const ping = setInterval(() => res.write(": keepalive\n\n"), KEEPALIVE_MS);
    if (ping.unref) ping.unref();
    this.streams.add(s);
    this.log("mcp stream opened", client, `streams=${this.streams.size}`);
    res.on("close", () => {
      clearInterval(ping);
      this.streams.delete(s);
      this.log("mcp stream closed", client, `streams=${this.streams.size}`);
    });
  }

  /** The HTTP side: POST /mcp with a JSON-RPC message (or a batch). */
  async handleHttp(req, res, body) {
    const origin = req.headers.origin;
    // DNS-rebinding guard: a browser page from elsewhere must not drive the bridge.
    if (origin && !isLoopbackOrigin(origin)) return send(res, 403, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Origin not allowed" } });
    if (req.method === "GET" && /text\/event-stream/.test(req.headers.accept || "")) return this._openStream(req, res);
    if (req.method === "DELETE") {
      this.sessions.delete(req.headers["mcp-session-id"] || "");
      res.writeHead(200);
      return res.end();
    }
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "GET, POST" });
      return res.end();
    }
    let msg;
    try {
      msg = JSON.parse(body);
    } catch {
      return send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    const list = Array.isArray(msg) ? msg : [msg];
    const out = [];
    let sessionId = req.headers["mcp-session-id"] || "";
    for (const m of list) {
      const r = await this.dispatch(m);
      if (r && m && m.method === "initialize" && r.result) {
        // A session id lets the stream a client opens later be matched to who it is.
        sessionId = `tg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        this.sessions.set(sessionId, { client: String((m.params && m.params.clientInfo && m.params.clientInfo.name) || "") });
      }
      if (r) out.push(r);
    }
    const headers = sessionId ? { "mcp-session-id": sessionId } : {};
    if (!out.length) {
      res.writeHead(202, headers);
      return res.end();
    }
    send(res, 200, Array.isArray(msg) ? out : out[0], headers);
  }

  /** One JSON-RPC message -> its response, or null for a notification or a response. */
  async dispatch(m) {
    if (!m || typeof m !== "object" || m.jsonrpc !== "2.0") return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
    if (m.method === undefined || m.id === undefined || m.id === null) return null; // notification or client response
    const reply = (result) => ({ jsonrpc: "2.0", id: m.id, result });
    const error = (code, message) => ({ jsonrpc: "2.0", id: m.id, error: { code, message } });
    const params = m.params || {};
    switch (m.method) {
      case "initialize": {
        const asked = params.protocolVersion;
        return reply({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[1],
          // "claude/channel": Claude Code may take channel messages from this server (an idle session then starts a turn).
          capabilities: { tools: { listChanged: false }, experimental: { "claude/channel": {} } },
          serverInfo: { name: SERVER_NAME, title: "Thinking Glasses", version: this.version },
          instructions: INSTRUCTIONS,
        });
      }
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: TOOLS });
      case "tools/call": {
        const tool = TOOLS.find((t) => t.name === params.name);
        if (!tool) return error(-32602, `Unknown tool: ${params.name}`);
        try {
          return reply(await this.call(tool.name, params.arguments || {}));
        } catch (e) {
          this.log("mcp tool failed", tool.name, String(e && e.stack ? e.stack : e));
          return reply(fail(`The bridge could not do that: ${String(e && e.message ? e.message : e)}`));
        }
      }
      default:
        return error(-32601, `Method not found: ${m.method}`);
    }
  }

  /** A tool call -> an MCP CallToolResult. */
  async call(name, args) {
    this.log("mcp tool", name, JSON.stringify(args).slice(0, 300));
    switch (name) {
      case "show_web":
        return this._showWeb(args);
      case "show_model":
        return this._showModel(args);
      case "clear_output":
        return this._clear(args);
      case "get_room_context":
        return this._room(args);
      case "list_room_contexts":
        return this._rooms();
      case "describe_architecture":
        return this._architecture(args);
      default:
        return fail(`Unknown tool: ${name}`);
    }
  }

  async _showWeb(a) {
    if (typeof a.url !== "string" || !/^https?:\/\//i.test(a.url.trim())) return fail("`url` must be an http:// or https:// address.");
    const s = await this.views.declareWeb({ url: a.url.trim(), width: a.width, height: a.height, selector: a.selector, waitMs: a.waitMs });
    if (s.refused) return fail(s.refused);
    const where = `${s.pageUrl} (${s.width}x${s.height})`;
    if (s.status !== "ok") {
      const kept = s.version > 0 ? ` The board keeps showing the previous screenshot (version ${s.version}) with this status.` : "";
      return fail(`The glasses' web board is now set to ${where}, but the screenshot failed: ${s.error}.${kept} It is tried again after your next edit, or call show_web again.`);
    }
    const lines = [
      `The glasses now show ${where} on the web board (screenshot version ${s.version}).`,
      s.background ? `Measured computed background colour of \`${s.selector}\`: ${s.background}.` : `No element matched \`${s.selector}\`, so no background colour was measured.`,
      "The screenshot sent to the glasses is attached. It is taken again about a second after each edit, until clear_output.",
    ];
    const content = [{ type: "text", text: lines.join("\n") }];
    const file = this.views.imagePath(s.version);
    if (file) content.push({ type: "image", data: fs.readFileSync(file).toString("base64"), mimeType: "image/png" });
    return { content };
  }

  _showModel(a) {
    const s = this.views.declareModel(a.path);
    if (s.refused) return fail(s.refused);
    const project = this.views.root ? path.basename(this.views.root) : "";
    if (s.state === "ok") {
      return ok(`The glasses now show ${s.path} from ${project} on the pedestal (version ${s.version}, ${kb(s.size)}). Later changes to the file are picked up until clear_output.`);
    }
    const kept = s.version > 0 ? ` The pedestal keeps showing version ${s.version} with this status.` : " Nothing is shown on the pedestal yet.";
    return fail(`The pedestal is now set to ${s.path}, but it cannot be shown: ${s.error || s.state}.${kept} A fixed file is picked up when it changes on disk.`);
  }

  async _clear(a) {
    if (a.kind !== "web" && a.kind !== "model") return fail('`kind` must be "web" or "model".');
    const { had, state } = await this.views.clearDeclared(a.kind);
    const what = a.kind === "web" ? "web page" : "model";
    const nowShows =
      a.kind === "web"
        ? state.configured ? `The board is back to the page the project's .thinking-glasses.json names (${state.pageUrl}).` : "The web board is now empty."
        : state.configured ? `The pedestal is back to the model the project's .thinking-glasses.json names (${state.path}).` : "The pedestal is now empty.";
    return ok(`${had ? `Cleared the ${what} set with ${a.kind === "web" ? "show_web" : "show_model"}.` : `No ${what} had been set with ${a.kind === "web" ? "show_web" : "show_model"}.`} ${nowShows}`);
  }

  _room(a) {
    const r = this.rooms.get(a.id);
    if (!r) return ok(a.id ? `No capture with id "${a.id}". Call list_room_contexts to see the ones there are.` : "Nothing has been sent from the glasses yet.");
    const lines = [
      `Capture ${r.id}, sent from Thinking Glasses at ${new Date(r.at).toISOString()}.`,
      `The wearer's words: "${r.text}"`,
    ];
    if (r.images.length) {
      const src = r.context && r.context.source === "preview" ? "the Lens Studio simulator's camera (a simulated room, not the user's real room)" : "the camera of their glasses";
      lines.push(`Attached: ${r.images.map((i) => (i.kind === "frame" ? `the whole camera frame (${i.width}x${i.height})` : `a crop of the part they marked (${i.width}x${i.height})`)).join(", ")}, from ${src}.`);
    } else {
      lines.push("No picture came with it, only what the Lens measured.");
    }
    lines.push(...describeContext(r.context));
    if (r.state) lines.push(`As an instruction it was ${r.state}: ${r.detail}`);
    const content = [{ type: "text", text: lines.join("\n") }];
    for (const i of r.images) content.push({ type: "image", data: i.data.toString("base64"), mimeType: "image/jpeg" });
    return { content };
  }

  _architecture(a) {
    const r = this.views.describeArchitecture({ components: a.components, connections: a.connections, modules: a.modules });
    if (r.refused) return fail(r.refused);
    const m = r.architecture || {};
    const lines = [];
    if (r.accepted.length || r.rejected.length) {
      lines.push(`Accepted ${r.accepted.length}: ${r.accepted.map((x) => `${x.kind} ${x.target}`).join(", ") || "none"}.`);
      lines.push(`Rejected ${r.rejected.length}${r.rejected.length ? ":" : "."}`);
      for (const x of r.rejected) lines.push(`  ${x.kind} ${x.target}: ${x.reason}`);
    }
    lines.push(`The parts the glasses show now${m.summary ? ` (${m.summary})` : ""}:`);
    for (const c of m.components || []) lines.push(`  ${c.id}  "${c.name}"  ${c.tier}${c.basis === "agent" ? ", yours" : ""}: ${c.purpose || "(no purpose)"}`);
    if ((m.connections || []).length) lines.push("Links:");
    for (const c of m.connections || []) lines.push(`  ${c.from} -> ${c.to}  "${c.label}"${c.labelBy === "agent" ? ", yours" : ""}`);
    const out = { content: [{ type: "text", text: lines.join("\n") }] };
    // Nothing usable in what was sent: an error result, so the agent fixes its evidence.
    if (r.rejected.length && !r.accepted.length) out.isError = true;
    return out;
  }

  _rooms() {
    const all = this.rooms.list();
    if (!all.length) return ok("Nothing has been sent from the glasses yet.");
    return ok(
      all
        .map((r) => `${r.id}  ${new Date(r.at).toISOString()}  "${r.text}"  ${r.images.length} picture${r.images.length === 1 ? "" : "s"}${r.context ? `, from ${r.context.source}` : ""}`)
        .join("\n")
    );
  }
}

function ok(text) {
  return { content: [{ type: "text", text }] };
}
function fail(text) {
  return { content: [{ type: "text", text }], isError: true };
}
function kb(n) {
  return n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}
function send(res, code, body, headers = {}) {
  res.writeHead(code, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}
function isLoopbackOrigin(origin) {
  try {
    return LOOPBACK.has(new URL(origin).hostname.toLowerCase());
  } catch {
    return false;
  }
}

module.exports = { McpServer, TOOLS, INSTRUCTIONS, SERVER_NAME };
