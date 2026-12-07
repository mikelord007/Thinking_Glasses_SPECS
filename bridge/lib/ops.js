// Recognise the repository operations the Lens animates (push, pull, clone,
// commit) in a shell command an agent ran. Only the command text is read here;
// whether it succeeded comes from the provider's own result for that command.

/** -> { op: "push"|"pull"|"clone"|"commit", remote: string } or null. */
function gitOpOf(command) {
  const text = String(command || "");
  // Each `git <verb>` in a compound command line is looked at; the last one that matters wins,
  // because `git add . && git commit -m x && git push` ends in the push.
  let found = null;
  const re = /\bgit(?:\.exe)?((?:\s+-[cC]\s+\S+|\s+--[\w-]+(?:=\S+)?)*)\s+(push|pull|clone|commit)\b([^&|;\n]*)/g;
  let m;
  while ((m = re.exec(text))) {
    const op = m[2];
    const rest = m[3] || "";
    if (/--dry-run\b|--help\b|\s-n\b/.test(rest) && op !== "commit") continue;
    let remote = "";
    if (op === "clone") {
      const url = rest.split(/\s+/).find((w) => /:\/\/|@[\w.-]+:/.test(w)) || "";
      const host = url.match(/(?:\/\/|@)([\w.-]+)[:/]/);
      remote = host ? host[1] : "";
    } else if (op !== "commit") {
      const words = rest.trim().split(/\s+/).filter((w) => w && !w.startsWith("-"));
      remote = words[0] || "origin";
    }
    found = { op, remote: remote.replace(/^['"]|['"]$/g, "") };
  }
  return found;
}

module.exports = { gitOpOf };
