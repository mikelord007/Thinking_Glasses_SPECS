// Derives a small number of stable landmarks (buildings) from a repository's
// real folder structure, and maps repo-relative paths onto them.
const fs = require("fs");
const path = require("path");

const SKIP = new Set([
  "node_modules", "dist", "build", "out", "target", "coverage", "vendor",
  "__pycache__", "venv", "bin", "obj", "Cache", "Support",
]);
const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|cs|cpp|c|h|rb|php|swift|vue|svelte|html|css|scss|sql|json|md)$/i;
const WRAPPERS = new Set(["src", "packages", "apps", "lib", "services", "crates"]);
const ACRONYMS = new Set(["api", "ui", "cli", "sdk", "db", "ci", "vr", "ar", "ml"]);
const MAX_BUILDINGS = 3;
const MAX_FILES = 4;

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

function collectFiles(dir, root, depth, out) {
  if (depth > 4 || out.length > 400) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") || SKIP.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) collectFiles(full, root, depth + 1, out);
    else if (SOURCE_EXT.test(e.name)) out.push(toPosix(path.relative(root, full)));
  }
}

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function displayName(dirName) {
  const lower = dirName.toLowerCase();
  if (ACRONYMS.has(lower)) return lower.toUpperCase();
  return dirName.charAt(0).toUpperCase() + dirName.slice(1);
}

function slug(relDir) {
  return relDir.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/**
 * @returns {{id:string,name:string,dir:string,files:string[]}[]} up to three
 * landmarks, largest first. An optional `.thinking-glasses.json`
 * (`{"buildings":[{"name":"Web","path":"web"}]}`) pins them explicitly.
 */
function deriveLandmarks(root) {
  const pinned = readPinned(root);
  let candidates;
  if (pinned) {
    candidates = pinned;
  } else {
    let dirs = listDirs(root).map((d) => d);
    // A repo that is only a wrapper folder (src/, packages/...) is described
    // better by what is inside the wrapper.
    const expanded = [];
    for (const d of dirs) {
      const inner = WRAPPERS.has(d.toLowerCase()) ? listDirs(path.join(root, d)) : [];
      if (inner.length >= 2) inner.forEach((i) => expanded.push(d + "/" + i));
      else expanded.push(d);
    }
    candidates = expanded.map((rel) => ({ name: displayName(path.posix.basename(rel)), dir: rel }));
  }
  const scored = candidates.map((c) => {
    const files = [];
    collectFiles(path.join(root, c.dir), root, 0, files);
    return { id: slug(c.dir), name: c.name, dir: c.dir, all: files };
  }).filter((c) => pinned || c.all.length > 0);
  if (!pinned) scored.sort((a, b) => b.all.length - a.all.length || a.dir.localeCompare(b.dir));
  return scored.slice(0, MAX_BUILDINGS).map((c) => ({
    id: c.id,
    name: c.name,
    dir: c.dir,
    files: c.all.slice(0, MAX_FILES).map((f) => path.posix.basename(f)),
  }));
}

function readPinned(root) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, ".thinking-glasses.json"), "utf8"));
    if (!Array.isArray(cfg.buildings) || cfg.buildings.length === 0) return null;
    return cfg.buildings.slice(0, MAX_BUILDINGS).map((b) => ({ name: String(b.name), dir: toPosix(String(b.path)) }));
  } catch {
    return null;
  }
}

/** Repo-relative posix path for a file a tool touched, or null when it is outside the repo. */
function relativeToRepo(root, filePath) {
  if (!filePath) return null;
  const abs = path.isAbsolute(filePath) ? filePath : path.join(root, filePath);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return toPosix(rel);
}

/** Landmark id for a repo-relative path, or "square" when no landmark owns it. */
function buildingFor(landmarks, relPath) {
  if (!relPath) return "square";
  let best = null;
  for (const l of landmarks) {
    if (relPath === l.dir || relPath.startsWith(l.dir + "/")) {
      if (!best || l.dir.length > best.dir.length) best = l;
    }
  }
  return best ? best.id : "square";
}

module.exports = { deriveLandmarks, relativeToRepo, buildingFor, MAX_FILES };
