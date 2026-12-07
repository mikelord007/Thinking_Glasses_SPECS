const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, execFileSync } = require("child_process");

const { readGitGraph } = require("../lib/gitgraph");

const hasGit = spawnSync("git", ["--version"], { windowsHide: true }).status === 0;
const skip = !hasGit && "git not installed";

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** An empty repository on `main` with a local identity and no signing. */
function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tg-git-"));
  execFileSync("git", ["-c", "init.defaultBranch=main", "init", "-q"], { cwd: root, windowsHide: true });
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "commit.gpgsign", "false");
  return root;
}

function commit(root, msg, files = { [`${msg.replace(/\W+/g, "_")}.txt`]: msg }) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", msg);
  return git(root, "rev-parse", "HEAD");
}

const bySha = (g) => new Map(g.commits.map((c) => [c.sha, c]));

test("gitgraph: linear history is one lane, newest first", { skip }, () => {
  const root = makeRepo();
  const a = commit(root, "first");
  const b = commit(root, "second");
  const c = commit(root, "third");
  const g = readGitGraph(root);
  assert.equal(g.state, "ok");
  assert.deepEqual(g.head, { branch: "main", detached: false, sha: c });
  assert.equal(g.truncated, false);
  assert.equal(g.lanes, 1);
  assert.deepEqual(g.commits.map((x) => x.sha), [c, b, a]);
  assert.deepEqual(g.commits.map((x) => x.row), [0, 1, 2]);
  assert.ok(g.commits.every((x) => x.lane === 0 && !x.isMerge));
  assert.equal(g.commits[0].isHead, true);
  assert.deepEqual(g.commits[0].refs, ["main"]);
  assert.equal(g.commits[0].short, c.slice(0, 7));
  assert.equal(g.commits[0].subject, "third");
  assert.deepEqual(g.commits[0].parentsShown, [b]);
  assert.deepEqual(g.commits[2].parents, []);
});

test("gitgraph: a merge has two shown parents on different lanes", { skip }, () => {
  const root = makeRepo();
  commit(root, "base");
  git(root, "checkout", "-q", "-b", "feature");
  const f = commit(root, "feature work");
  git(root, "checkout", "-q", "main");
  const m1 = commit(root, "main work");
  git(root, "merge", "-q", "--no-ff", "-m", "merge feature", "feature");
  const merge = git(root, "rev-parse", "HEAD");

  const g = readGitGraph(root);
  const c = bySha(g);
  const mc = c.get(merge);
  assert.equal(mc.isMerge, true);
  assert.equal(mc.lane, 0);
  assert.deepEqual(mc.parentsShown, [m1, f]);
  assert.notEqual(c.get(m1).lane, c.get(f).lane);
  assert.equal(c.get(m1).lane, 0, "HEAD's first-parent chain stays on lane 0");
  assert.equal(g.lanes, 2);
  assert.deepEqual(mc.refs, ["main"]);
  assert.deepEqual(c.get(f).refs, ["feature"]);
  assert.equal(g.truncated, false);
});

test("gitgraph: a branch ahead of HEAD gets its own lane; HEAD keeps lane 0", { skip }, () => {
  const root = makeRepo();
  const base = commit(root, "base");
  git(root, "checkout", "-q", "-b", "ahead");
  const x = commit(root, "ahead work");
  git(root, "checkout", "-q", "main");
  const g = readGitGraph(root);
  const c = bySha(g);
  assert.equal(c.get(base).lane, 0);
  assert.equal(c.get(base).isHead, true);
  assert.equal(c.get(x).lane, 1);
  assert.equal(c.get(x).row, 0);
});

test("gitgraph: unborn repository", { skip }, () => {
  const root = makeRepo();
  const g = readGitGraph(root);
  assert.equal(g.state, "unborn");
  assert.equal(g.head.sha, "");
  assert.equal(g.head.branch, "main");
  assert.deepEqual(g.commits, []);
});

test("gitgraph: a plain folder is no-git", { skip }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tg-nogit-"));
  const g = readGitGraph(root);
  assert.equal(g.state, "no-git");
  assert.deepEqual(g.commits, []);
  assert.equal(readGitGraph(path.join(root, "missing")).state, "no-git");
});

test("gitgraph: detached HEAD", { skip }, () => {
  const root = makeRepo();
  const a = commit(root, "one");
  commit(root, "two");
  git(root, "checkout", "-q", "--detach", a);
  const g = readGitGraph(root);
  assert.equal(g.state, "ok");
  assert.deepEqual(g.head, { branch: null, detached: true, sha: a });
  assert.equal(bySha(g).get(a).isHead, true);
  assert.equal(bySha(g).get(a).lane, 0);
});

test("gitgraph: max smaller than history truncates", { skip }, () => {
  const root = makeRepo();
  for (let i = 0; i < 5; i++) commit(root, `c${i}`);
  const g = readGitGraph(root, { max: 3 });
  assert.equal(g.commits.length, 3);
  assert.equal(g.truncated, true);
  const last = g.commits[2];
  assert.equal(last.parents.length, 1);
  assert.deepEqual(last.parentsShown, []);
});

test("gitgraph: changed files map onto the supplied districts", { skip }, () => {
  const root = makeRepo();
  const a = commit(root, "add files", { "src/a.js": "a", "src/b.js": "b", "docs/notes.md": "n", "café/ü.js": "u" });
  const b = commit(root, "edit a", { "src/a.js": "a2" });
  const districts = [
    { id: "src", path: "src", files: [{ path: "src/a.js" }, { path: "src/b.js" }] },
    { id: "cafe", path: "café", files: [{ path: "café/ü.js" }] },
  ];
  const g = readGitGraph(root, { districts });
  const c = bySha(g);
  assert.deepEqual(c.get(b).files, [{ district: "src", path: "src/a.js" }]);
  const files = c.get(a).files.map((f) => `${f.district}:${f.path}`).sort();
  assert.deepEqual(files, ["cafe:café/ü.js", "src:src/a.js", "src:src/b.js"]);
});
