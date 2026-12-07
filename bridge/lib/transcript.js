// The model a Claude Code session is actually using, read from its transcript.
//
// Every hook payload names the session's transcript (`transcript_path`, JSONL).
// Each assistant entry in it carries the model that produced it
// (`message.model`), so the newest one is the model in use now, also when the
// bridge attached mid-session or the user switched models. Only the end of the
// file is read: the first time at most INITIAL_WINDOW bytes, afterwards only what
// was appended since. A half-written last line is left for the next read. Reading
// never throws: a missing or unreadable file simply yields no model.
const fs = require("fs");
const path = require("path");

const INITIAL_WINDOW = 1024 * 1024; // first look at a transcript: its last 1 MB at most
const MAX_APPEND = 1024 * 1024; // later looks: at most this much of what was appended
const NO_MODEL = new Set(["<synthetic>"]); // entries Claude Code writes itself, not a model's reply

class TranscriptModels {
  constructor() {
    this.files = new Map(); // absolute path -> {offset, model}
  }

  /** The newest model in the transcript at `file`, or "" when none is known. */
  latest(file, { sidechain = null } = {}) {
    if (!file || typeof file !== "string") return "";
    const key = path.resolve(expandHome(file));
    let entry = this.files.get(key);
    try {
      const size = fs.statSync(key).size;
      const first = !entry;
      if (entry && size < entry.offset) entry = { offset: 0, model: "" }; // rewritten from scratch
      if (!entry) entry = { offset: 0, model: "" };
      if (size > entry.offset) {
        const start = Math.max(entry.offset, size - (first ? INITIAL_WINDOW : MAX_APPEND));
        // `offset` is always a line start; a read that begins after it begins mid-line.
        const { model, end } = readModel(key, start, size, start > entry.offset, sidechain);
        entry.offset = end;
        if (model) entry.model = model;
      }
      this.files.set(key, entry);
      return entry.model;
    } catch (e) {
      return entry ? entry.model : "";
    }
  }

  forget(file) {
    if (file) this.files.delete(path.resolve(expandHome(file)));
  }
}

/**
 * Read [start, size) of `file` and return the newest model among its complete
 * lines and the offset just after the last complete line. When `skipFirst`, the
 * read began mid-line and the first fragment is dropped.
 */
function readModel(file, start, size, skipFirst, sidechain) {
  const fd = fs.openSync(file, "r");
  let buf;
  try {
    buf = Buffer.alloc(size - start);
    const n = fs.readSync(fd, buf, 0, buf.length, start);
    buf = buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
  const lastNl = buf.lastIndexOf(0x0a);
  if (lastNl < 0) return { model: "", end: skipFirst ? start + buf.length : start };
  const text = buf.subarray(0, lastNl).toString("utf8");
  const lines = text.split("\n");
  if (skipFirst) lines.shift();
  return { model: newestModel(lines, sidechain), end: start + lastNl + 1 };
}

/** Newest assistant model among JSONL lines (oldest first). Bad lines are skipped. */
function newestModel(lines, sidechain = null) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || line.indexOf('"assistant"') < 0) continue; // cheap filter before parsing
    let o;
    try {
      o = JSON.parse(line);
    } catch (e) {
      continue;
    }
    if (!o || o.type !== "assistant" || !o.message) continue;
    if (sidechain !== null && !!o.isSidechain !== sidechain) continue;
    const m = o.message.model;
    if (typeof m === "string" && m.trim() && !NO_MODEL.has(m)) return m.trim();
  }
  return "";
}

/** Where Claude Code keeps a subagent's own transcript, next to the session's. */
function subagentTranscriptPath(sessionTranscript, agentId) {
  if (!sessionTranscript || !agentId || !/^[A-Za-z0-9_-]+$/.test(String(agentId))) return "";
  const dir = String(sessionTranscript).replace(/\.jsonl$/i, "");
  if (dir === String(sessionTranscript)) return "";
  return path.join(dir, "subagents", `agent-${agentId}.jsonl`);
}

function expandHome(p) {
  return p.startsWith("~/") || p === "~" ? path.join(require("os").homedir(), p.slice(1)) : p;
}

module.exports = { TranscriptModels, newestModel, subagentTranscriptPath };
