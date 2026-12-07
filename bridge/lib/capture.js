// Context from the room: camera pictures and measurements a Lens instruction may
// carry. This module checks them, stores the pictures in the project the agent
// works on (so the agent can open them), and words them for the agent.
//
//   instruction.attachments?: [{kind: "frame"|"crop", mime: "image/jpeg", data: <base64>, width, height}]
//   instruction.context?: {region?, color?, distanceCm?, widthCm?, heightCm?, surface?, source, notes?}
//
// Pictures go to <project>/.thinking-glasses/captures/<id>-<kind>.jpg. That folder
// carries its own `.gitignore` ("*"), so it never shows up in the project's git status.
const fs = require("fs");
const path = require("path");

const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // decoded, per picture
const MAX_TOTAL_BYTES = 8 * 1024 * 1024; // decoded, all pictures of one instruction
const MAX_SIDE = 16384; // pixels
const KEEP_CAPTURES = 20; // instructions whose pictures are kept on disk
const KINDS = new Set(["frame", "crop"]);
const SURFACES = new Set(["horizontal", "vertical", "sloped"]);
const SOURCES = new Set(["glasses", "preview"]);

/**
 * Check what an instruction carries besides its words.
 * -> {ok: true, images: [{kind, data: Buffer, width, height}], context|null} | {ok: false, reason}
 * Any bad picture fails the whole instruction; a malformed measurement is dropped.
 */
function checkCapture(msg) {
  const list = msg && msg.attachments;
  const images = [];
  if (list !== undefined && list !== null) {
    if (!Array.isArray(list)) return fail("The pictures arrived in an unreadable form.");
    if (list.length > MAX_IMAGES) return fail(`Too many pictures (${list.length}); at most ${MAX_IMAGES} can be sent with one instruction.`);
    let total = 0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i] || {};
      const which = `Picture ${i + 1}`;
      if (!KINDS.has(a.kind)) return fail(`${which} is neither a camera frame nor a crop.`);
      if (a.mime !== "image/jpeg") return fail(`${which} is not a JPEG.`);
      const width = Number(a.width);
      const height = Number(a.height);
      if (!isSide(width) || !isSide(height)) return fail(`${which} has no valid width and height.`);
      if (typeof a.data !== "string" || !a.data) return fail(`${which} is empty.`);
      const b64 = a.data.replace(/\s+/g, "");
      if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return fail(`${which} is not valid base64.`);
      // Size from the text before decoding anything large.
      const size = (b64.length / 4) * 3 - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
      if (size > MAX_IMAGE_BYTES) return fail(`${which} is too large (${mb(size)}; the limit is ${mb(MAX_IMAGE_BYTES)}).`);
      total += size;
      if (total > MAX_TOTAL_BYTES) return fail(`The pictures are too large together (the limit is ${mb(MAX_TOTAL_BYTES)}).`);
      const data = Buffer.from(b64, "base64");
      if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff) return fail(`${which} is not a JPEG image.`);
      images.push({ kind: a.kind, data, width, height });
    }
  }
  return { ok: true, images, context: cleanContext(msg && msg.context) };
}

function fail(reason) {
  return { ok: false, reason };
}
const isSide = (n) => Number.isInteger(n) && n > 0 && n <= MAX_SIDE;
const mb = (n) => `${(n / (1024 * 1024)).toFixed(1)} MB`;

/** The measurements the Lens sent, keeping only well-formed values. null when nothing is left. */
function cleanContext(c) {
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  const out = {};
  const r = c.region;
  if (r && [r.x, r.y, r.w, r.h].every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1) && r.w > 0 && r.h > 0) {
    out.region = { x: r.x, y: r.y, w: Math.min(r.w, 1 - r.x), h: Math.min(r.h, 1 - r.y) };
  }
  if (typeof c.color === "string" && /^#[0-9a-f]{6}$/i.test(c.color)) out.color = c.color.toUpperCase();
  for (const k of ["distanceCm", "widthCm", "heightCm"]) {
    if (typeof c[k] === "number" && Number.isFinite(c[k]) && c[k] > 0 && c[k] < 1e5) out[k] = c[k];
  }
  if (SURFACES.has(c.surface)) out.surface = c.surface;
  if (Array.isArray(c.notes)) {
    const notes = c.notes.filter((n) => typeof n === "string").map((n) => n.replace(/\s+/g, " ").trim().slice(0, 200)).filter(Boolean).slice(0, 6);
    if (notes.length) out.notes = notes;
  }
  if (!Object.keys(out).length) return null;
  out.source = SOURCES.has(c.source) ? c.source : "unknown";
  return out;
}

/** An instruction id made safe as part of a file name: letters, digits, "-" and "_" only. */
function safeId(id) {
  const s = String(id == null ? "" : id).replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^[_-]+|[_-]+$/g, "").slice(0, 64);
  return s || `i-${Date.now()}`;
}

/**
 * Write the pictures into <root>/.thinking-glasses/captures and prune old ones.
 * -> [{kind, path (absolute), width, height}]; throws if the folder cannot be written.
 */
function storeImages(root, id, images, { keep = KEEP_CAPTURES } = {}) {
  if (!images || !images.length) return [];
  const base = path.join(path.resolve(root), ".thinking-glasses");
  const dir = path.join(base, "captures");
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(base, ".gitignore");
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "# Written by the Thinking Glasses bridge: nothing here belongs in git.\n*\n");
  const stem = safeId(id);
  const seen = new Map();
  const stored = images.map((img) => {
    const n = (seen.get(img.kind) || 0) + 1;
    seen.set(img.kind, n);
    const file = path.join(dir, `${stem}-${img.kind}${n > 1 ? "-" + n : ""}.jpg`);
    // The name is built from safe parts only; check anyway that it stays in the folder.
    if (path.dirname(file) !== dir) throw new Error("unsafe capture name");
    fs.writeFileSync(file, img.data);
    return { kind: img.kind, path: file, width: img.width, height: img.height };
  });
  pruneCaptures(dir, keep);
  return stored;
}

/** Keep the pictures of the newest `keep` instructions; a capture is every file sharing an id. */
function pruneCaptures(dir, keep = KEEP_CAPTURES) {
  let names;
  try {
    names = fs.readdirSync(dir).filter((n) => /-(frame|crop)(-\d+)?\.jpg$/.test(n));
  } catch {
    return;
  }
  const groups = new Map(); // id -> {files, newest}
  for (const name of names) {
    const id = name.replace(/-(frame|crop)(-\d+)?\.jpg$/, "");
    const file = path.join(dir, name);
    let mtime = 0;
    try {
      mtime = fs.statSync(file).mtimeMs;
    } catch {
      continue;
    }
    const g = groups.get(id) || { files: [], newest: 0 };
    g.files.push(file);
    g.newest = Math.max(g.newest, mtime);
    groups.set(id, g);
  }
  const old = [...groups.values()].sort((a, b) => b.newest - a.newest).slice(keep);
  for (const g of old) for (const f of g.files) fs.rmSync(f, { force: true });
}

// ---- wording ------------------------------------------------------------------

const pct = (v) => `${Math.round(v * 100)}%`;
const cm = (v) => (v >= 100 ? `${(v / 100).toFixed(v >= 1000 ? 0 : 1)} m` : `${v >= 10 ? Math.round(v) : v.toFixed(1)} cm`);

/** Plain sentences about what the wearer marked and what was measured, each labelled by where it came from. */
function describeContext(context) {
  if (!context) return [];
  const lines = [];
  const r = context.region;
  if (r) {
    lines.push(`The part they marked is the area from ${pct(r.x)} to ${pct(r.x + r.w)} across and ${pct(r.y)} to ${pct(r.y + r.h)} down the camera frame (measured from its top-left corner).`);
  }
  const facts = [];
  if (context.color) facts.push(`its average colour is ${context.color}`);
  if (context.distanceCm) facts.push(`it is about ${cm(context.distanceCm)} from the glasses`);
  if (context.widthCm && context.heightCm) facts.push(`it is about ${cm(context.widthCm)} wide and ${cm(context.heightCm)} high`);
  else if (context.widthCm) facts.push(`it is about ${cm(context.widthCm)} wide`);
  else if (context.heightCm) facts.push(`it is about ${cm(context.heightCm)} high`);
  if (context.surface) facts.push(`it is on a ${context.surface} surface`);
  if (facts.length) {
    const label =
      context.source === "glasses"
        ? "Measured on the glasses in the user's real room"
        : context.source === "preview"
          ? "From the Lens Studio simulator, not the user's real room (a simulated room, so these are not real-world measurements)"
          : "Reported by the Lens (it did not say whether from the glasses or the simulator)";
    lines.push(`${label}: ${facts.join("; ")}.`);
  } else if (context.source === "preview") {
    lines.push("This comes from the Lens Studio simulator, not the user's real room.");
  }
  if (context.notes) lines.push(`Caveats from the Lens: ${context.notes.join("; ")}.`);
  return lines;
}

function pictureWords(images) {
  return images.map((img) => `${img.path} (${img.kind === "frame" ? "the whole camera frame" : "a close-up crop of the part they marked"}, ${img.width}x${img.height})`);
}

/** Where the pictures come from, for the sentence that introduces them. */
function sourcePhrase(context) {
  return context && context.source === "preview" ? "the Lens Studio simulator's camera (a simulated room)" : "the camera of their glasses";
}

/** "with 2 pictures and the measurements" style tail for an instruction_status detail. */
function deliveredWhat(images, context) {
  const parts = [];
  if (images && images.length) parts.push(images.length === 1 ? "1 picture" : `${images.length} pictures`);
  if (context && Object.keys(context).some((k) => k !== "source" && k !== "notes")) parts.push("the measurements");
  return parts.length ? `with ${parts.join(" and ")}` : "";
}

module.exports = {
  checkCapture,
  cleanContext,
  safeId,
  storeImages,
  pruneCaptures,
  describeContext,
  pictureWords,
  sourcePhrase,
  deliveredWhat,
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_TOTAL_BYTES,
  KEEP_CAPTURES,
};
