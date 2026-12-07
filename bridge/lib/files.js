// Glue between the Inventory (what is on disk) and the City (what the Lens
// sees). Every path that reaches the Lens goes through here, which is what
// guarantees the ordering rule: `district_added` / `file_added` for a path is
// emitted before any `agent_activity` or `file_touch` that references it.
const fs = require("fs");
const { toPosix } = require("./inventory");

const AGENT_EDIT_QUIET_MS = 5000; // the watcher leaves agent-announced edits to the adapter
const WATCH_DEBOUNCE_MS = 300;

/** Emit district_added / file_added for a touch result that created them. */
function place(city, r) {
  if (r.newDistrict) city.addDistrict(r.newDistrict);
  if (r.added) city.addFile(r.district, r.added, r.side);
}

function activityFor(r, action) {
  const e = { building: r.district, action };
  if (r.file) Object.assign(e, { file: r.file.name, path: r.file.path, tier: r.file.tier, lines: r.file.lines });
  return e;
}

/**
 * An agent is about to edit, or is reading, a repo file.
 * @param rel repo-relative path, or null when the file is outside the repo
 * @param action "edit" | "read"
 */
function agentFile(city, inv, agentId, isParent, rel, action) {
  const fallback = { building: isParent ? "square" : null, action };
  if (!rel || !inv) return city.activity(agentId, fallback);
  if (action === "edit") inv.noteAgentEdit(rel);
  const r = action === "read" && inv.has(rel) ? inv.lookup(rel) : inv.touch(rel);
  if (r) {
    place(city, r);
    return city.activity(agentId, activityFor(r, action));
  }
  if (action === "edit") {
    // Usually a Write that creates the file: walk to the district now, the building appears after the write.
    const d = inv.districtFor(rel);
    if (d !== "square") return city.activity(agentId, { building: d, action });
  }
  city.activity(agentId, fallback);
}

/** The edit landed on disk: add the building if it is new, refresh its tier/lines. */
function agentFileDone(city, inv, agentId, rel) {
  if (!rel || !inv) return;
  inv.noteAgentEdit(rel);
  if (city.onEdited) city.onEdited(rel); // the edit is on disk now (views that show the result re-read)
  if (!inv.exists(rel)) {
    const gone = inv.remove(rel);
    if (gone) city.removeFile(gone.district, gone.path);
    return;
  }
  const r = inv.touch(rel);
  if (!r || !r.file) return;
  const grew = r.added || !r.prev || r.prev.lines !== r.file.lines;
  if (!grew) return;
  place(city, r);
  city.activity(agentId, activityFor(r, "edit"));
}

/** A change seen by the file watcher (no agent attributed). */
function diskChange(city, inv, rel, now = Date.now()) {
  if (!rel || !city.root || city.root !== inv.root) return; // the city shows another repo
  if (!inv.exists(rel)) {
    // A deleted file, or a deleted folder (then every tracked file under it).
    for (const p of inv.has(rel) ? [rel] : inv.trackedUnder(rel)) {
      if (inv.exists(p)) continue;
      const gone = inv.remove(p);
      if (gone) city.removeFile(gone.district, gone.path);
    }
    return;
  }
  if (!inv.pathEligible(rel)) return;
  if (inv.agentEditedWithin(rel, AGENT_EDIT_QUIET_MS, now)) return;
  const r = inv.touch(rel);
  if (!r || !r.file || !(r.added || r.changed)) return;
  place(city, r);
  city.touchFile(r.district, r.file.path, r.added ? "create" : "edit", r.file.tier, r.file.lines);
}

/** Recursive fs.watch on the repo root, debounced per path. Returns the watcher (or null). */
function watchRepo(city, inv, log) {
  const timers = new Map();
  let watcher;
  try {
    watcher = fs.watch(inv.root, { recursive: true }, (_event, filename) => {
      if (!filename) return;
      const rel = toPosix(String(filename));
      if (rel.split("/").some((s) => s.startsWith(".") || s === "node_modules")) return; // .git, .cache, ...
      clearTimeout(timers.get(rel));
      timers.set(rel, setTimeout(() => {
        timers.delete(rel);
        try {
          diskChange(city, inv, rel);
        } catch (e) {
          log("watch error", rel, String(e && e.message ? e.message : e));
        }
      }, WATCH_DEBOUNCE_MS));
    });
    watcher.on("error", (e) => log("watcher error (ignored)", String(e && e.message ? e.message : e)));
    log("watching", inv.root);
  } catch (e) {
    log("could not watch", inv.root, String(e && e.message ? e.message : e));
    return null;
  }
  return watcher;
}

module.exports = { agentFile, agentFileDone, diskChange, watchRepo, AGENT_EDIT_QUIET_MS };
