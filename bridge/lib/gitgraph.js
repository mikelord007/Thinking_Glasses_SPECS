// A bounded commit graph for the Lens's railway: stations are commits, signs
// are branch pointers, a merge has two incoming tracks. Git is only read.
const { execFileSync } = require("child_process");

const MAX_LANES = 6;
const MAX_FILES = 12;
const SUBJECT_MAX = 60;

function git(root, args) {
  // quotepath=off keeps non-ASCII paths readable instead of octal-escaped.
  return execFileSync("git", ["-c", "core.quotepath=off", ...args], {
    cwd: root, encoding: "utf8", timeout: 5000, windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024,
  });
}

function tryGit(root, args) {
  try {
    return git(root, args);
  } catch {
    return null;
  }
}

function empty(state, head = { branch: null, detached: false, sha: "" }) {
  return { state, head, truncated: false, lanes: 0, commits: [] };
}

function clip(s) {
  return s.length <= SUBJECT_MAX ? s : s.slice(0, SUBJECT_MAX - 1) + "…";
}

/** Branch names from a %D decoration ("HEAD -> main, origin/main, tag: v1"). */
function parseRefs(deco) {
  const refs = [];
  for (let r of deco.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (r.startsWith("HEAD -> ")) r = r.slice(8);
    if (r === "HEAD" || r.endsWith("/HEAD") || r.startsWith("tag: ") || r.startsWith("refs/")) continue;
    refs.push(r);
  }
  return refs;
}

/**
 * Lanes: HEAD's first-parent chain is lane 0. Walking newest to oldest, each
 * lane waits for one sha; a commit takes the lowest lane waiting for it (else
 * the first free one), its first parent inherits that lane, other parents get
 * a free lane. Lanes past MAX_LANES clamp onto the last one.
 */
function assignLanes(commits, headSha) {
  const shown = new Set(commits.map((c) => c.sha));
  let waiters = []; // {sha, lane}
  if (shown.has(headSha)) waiters.push({ sha: headSha, lane: 0 });
  const freeLane = () => {
    const used = new Set(waiters.map((w) => w.lane));
    for (let i = 0; i < MAX_LANES; i++) if (!used.has(i)) return i;
    return MAX_LANES - 1;
  };
  let maxLane = 0;
  for (const c of commits) {
    const mine = waiters.filter((w) => w.sha === c.sha);
    let lane;
    if (mine.length) {
      lane = Math.min(...mine.map((w) => w.lane));
      waiters = waiters.filter((w) => w.sha !== c.sha);
    } else {
      lane = freeLane();
    }
    c.lane = lane;
    maxLane = Math.max(maxLane, lane);
    c.parentsShown.forEach((p, i) => {
      if (i === 0) waiters.push({ sha: p, lane });
      else if (!waiters.some((w) => w.sha === p)) waiters.push({ sha: p, lane: freeLane() });
    });
  }
  return commits.length ? maxLane + 1 : 0;
}

/** sha -> changed paths (relative to `root`), from one log call over the same range. */
function changedFiles(root, range) {
  const out = tryGit(root, ["log", ...range, "--relative", "--name-only", "-z", "--format=%x01%H"]);
  const map = new Map();
  if (!out) return map;
  for (const chunk of out.split("\x01")) {
    const m = /^([0-9a-f]{40,64})/.exec(chunk);
    if (!m) continue;
    map.set(m[1], chunk.slice(m[1].length).split(/[\0\n]/).map((s) => s.trim()).filter(Boolean));
  }
  return map;
}

/**
 * @param {string} root repository folder (or a folder inside one)
 * @param {{max?: number, districts?: Array<{id: string, files: Array<{path: string}>}>}} [opts]
 */
function readGitGraph(root, { max = 24, districts = [] } = {}) {
  try {
    if (tryGit(root, ["rev-parse", "--is-inside-work-tree"])?.trim() !== "true") return empty("no-git");
    const sym = tryGit(root, ["symbolic-ref", "-q", "--short", "HEAD"]);
    const branch = sym ? sym.trim() : null;
    const headSha = (tryGit(root, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]) || "").trim();
    const head = { branch, detached: branch === null, sha: headSha };
    if (!headSha) return empty("unborn", { ...head, detached: false });

    const n = Math.max(1, Math.floor(Number(max) || 24));
    const range = ["--branches", "--remotes", "HEAD", `--max-count=${n}`, "--topo-order", "--no-color"];
    const out = git(root, [
      "log", ...range, "--decorate-refs=refs/heads", "--decorate-refs=refs/remotes",
      "--format=%H%x09%P%x09%D%x09%s",
    ]);
    const commits = [];
    for (const line of out.split("\n")) {
      if (!line) continue;
      const [sha, parents = "", deco = "", ...rest] = line.split("\t");
      if (!/^[0-9a-f]{40,64}$/.test(sha)) continue;
      const ps = parents.split(" ").filter(Boolean);
      commits.push({
        sha, short: sha.slice(0, 7), subject: clip(rest.join("\t")),
        parents: ps, parentsShown: [], refs: parseRefs(deco),
        isHead: sha === headSha, isMerge: ps.length > 1,
        row: commits.length, lane: 0, files: [],
      });
    }
    const shown = new Set(commits.map((c) => c.sha));
    let truncated = false;
    for (const c of commits) {
      c.parentsShown = c.parents.filter((p) => shown.has(p));
      if (c.parentsShown.length < c.parents.length) truncated = true;
    }
    const lanes = Math.max(1, assignLanes(commits, headSha));

    const owner = new Map();
    for (const d of districts || []) for (const f of d.files || []) owner.set(f.path, d.id);
    if (owner.size) {
      const changed = changedFiles(root, range);
      for (const c of commits) {
        for (const p of changed.get(c.sha) || []) {
          if (c.files.length >= MAX_FILES) break;
          if (owner.has(p)) c.files.push({ district: owner.get(p), path: p });
        }
      }
    }
    return { state: "ok", head, truncated, lanes, commits };
  } catch {
    return empty("no-git");
  }
}

module.exports = { readGitGraph, MAX_LANES };
