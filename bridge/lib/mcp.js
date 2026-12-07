// MCP server, so the coding agent itself can use Thinking Glasses: show a page or a
// 3D file on the glasses, and fetch what the wearer captured in the room.
//
// Transport: MCP Streamable HTTP, POST /mcp on the bridge's own port (127.0.0.1).
// Every request is answered with one application/json response; there is no
// server-initiated stream (GET answers 405, which the spec allows) and no
// session state. A small hand-written JSON-RPC handler instead of
// @modelcontextprotocol/sdk: four tools and four methods need no dependency tree.
//
//   claude mcp add --transport http thinking-glasses http://127.0.0.1:8787/mcp
//   codex mcp add thinking-glasses --url http://127.0.0.1:8787/mcp
const fs = require("fs");
const path = require("path");
const { describeContext } = require("./capture");

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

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
  }

  /** The HTTP side: POST /mcp with a JSON-RPC message (or a batch). */
  async handleHttp(req, res, body) {
    const origin = req.headers.origin;
    // DNS-rebinding guard: a browser page from elsewhere must not drive the bridge.
    if (origin && !isLoopbackOrigin(origin)) return send(res, 403, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Origin not allowed" } });
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" });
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
    for (const m of list) {
      const r = await this.dispatch(m);
      if (r) out.push(r);
    }
    if (!out.length) {
      res.writeHead(202);
      return res.end();
    }
    send(res, 200, Array.isArray(msg) ? out : out[0]);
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
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "thinking-glasses", title: "Thinking Glasses", version: this.version },
          instructions:
            "Thinking Glasses shows this session on AR glasses. show_web / show_model put your web page or exported 3D model " +
            "in front of the wearer; get_room_context returns what the wearer pointed at in the room (pictures and measurements).",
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
function send(res, code, body) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}
function isLoopbackOrigin(origin) {
  try {
    return LOOPBACK.has(new URL(origin).hostname.toLowerCase());
  } catch {
    return false;
  }
}

module.exports = { McpServer, TOOLS };
