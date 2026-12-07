const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TG_CITY_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tg-cache-"));

const { readArchitecture } = require("../lib/architecture");
const { Inventory } = require("../lib/inventory");

function makeTree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tg-arch-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return root;
}

/** Districts by folder, built by hand: {"web": ["web/a.js"], ...}. */
function districtsOf(map) {
  return Object.entries(map).map(([dir, paths], lot) => ({
    id: dir === "" ? "root" : dir.replace(/\//g, "-"), name: dir, path: dir, lot, side: 2,
    files: paths.map((p, plot) => ({ path: p, name: p.split("/").pop(), plot, tier: 1, lines: 1 })),
  }));
}

const imports = (r) => r.edges.filter((e) => e.kind === "import");
const folders = (r) => r.edges.filter((e) => e.kind === "folder");

test("architecture: a verified cross-district import is an edge", () => {
  const files = {
    "web/App.tsx": 'import { get } from "../api/client";\nimport type { T } from "../api/client";\n',
    "api/client.ts": "export const get = 1;\n",
  };
  const root = makeTree(files);
  const r = readArchitecture(root, districtsOf({ web: ["web/App.tsx"], api: ["api/client.ts"] }));
  assert.deepEqual(imports(r), [{ from: "web", to: "api", kind: "import", count: 2, example: "web/App.tsx imports api/client.ts" }]);
});

test("architecture: same-district and unresolved imports produce nothing", () => {
  const root = makeTree({
    "web/a.js": 'import "./b";\nimport x from "../nowhere/y";\nimport React from "react";\n// import z from "../api/c";\n',
    "web/b.js": "",
    "api/c.js": "",
  });
  const r = readArchitecture(root, districtsOf({ web: ["web/a.js", "web/b.js"], api: ["api/c.js"] }));
  assert.deepEqual(r.edges, []);
});

test("architecture: index files, require, dynamic import and export-from resolve", () => {
  const root = makeTree({
    "app/main.js": [
      'const db = require("../db");',
      'const later = () => import("../ui/button.jsx");',
      'export { x } from "../lib/util.js";',
    ].join("\n"),
    "db/index.ts": "",
    "ui/button.jsx": "",
    "lib/util.ts": "", // ESM TypeScript: "./util.js" names util.ts
  });
  const r = readArchitecture(root, districtsOf({ app: ["app/main.js"], db: ["db/index.ts"], ui: ["ui/button.jsx"], lib: ["lib/util.ts"] }));
  assert.deepEqual(imports(r).map((e) => `${e.from}->${e.to}`).sort(), ["app->db", "app->lib", "app->ui"]);
  assert.equal(imports(r).find((e) => e.to === "db").example, "app/main.js imports db/index.ts");
});

test("architecture: relative Python imports", () => {
  const root = makeTree({
    "pkg/app/main.py": "from ..core import engine\nfrom ..util.helpers import f\nfrom . import local\n",
    "pkg/app/local.py": "",
    "pkg/core/__init__.py": "",
    "pkg/util/helpers.py": "",
  });
  const r = readArchitecture(root, districtsOf({
    "pkg/app": ["pkg/app/main.py", "pkg/app/local.py"], "pkg/core": ["pkg/core/__init__.py"], "pkg/util": ["pkg/util/helpers.py"],
  }));
  assert.deepEqual(imports(r).map((e) => `${e.from}->${e.to}`).sort(), ["pkg-app->pkg-core", "pkg-app->pkg-util"]);
});

test("architecture: workspace manifests depending on each other", () => {
  const root = makeTree({
    "web/package.json": JSON.stringify({ name: "@acme/web", dependencies: { "@acme/api": "*", react: "^18" } }),
    "api/package.json": JSON.stringify({ name: "@acme/api" }),
  });
  const r = readArchitecture(root, districtsOf({ web: ["web/package.json"], api: ["api/package.json"] }));
  assert.deepEqual(imports(r), [{ from: "web", to: "api", kind: "import", count: 1, example: "web/package.json depends on @acme/api" }]);
});

test("architecture: folder edge to the nearest district, never to the root", () => {
  const root = makeTree({});
  const r = readArchitecture(root, districtsOf({
    "": ["README.md"], web: ["web/a.js"], "web/src": ["web/src/b.js"], "web/src/deep/er": ["web/src/deep/er/c.js"], api: ["api/d.js"],
  }));
  assert.deepEqual(folders(r), [
    { from: "web-src", to: "web", kind: "folder", count: 1, example: "web/src is inside web" },
    { from: "web-src-deep-er", to: "web-src", kind: "folder", count: 1, example: "web/src/deep/er is inside web/src" },
  ]);
  assert.ok(!r.edges.some((e) => e.to === "root"));
});

test("architecture: imports sort before folder edges, by count", () => {
  const root = makeTree({
    "web/a.js": 'require("../api/x");\n',
    "web/src/b.js": 'require("../../api/x");\nrequire("../../api/x");\nrequire("../a");\n',
    "api/x.js": "",
  });
  const r = readArchitecture(root, districtsOf({ web: ["web/a.js"], "web/src": ["web/src/b.js"], api: ["api/x.js"] }));
  assert.deepEqual(r.edges.map((e) => `${e.kind}:${e.from}->${e.to}:${e.count}`), [
    "import:web-src->api:2", "import:web->api:1", "import:web-src->web:1", "folder:web-src->web:1",
  ]);
});

test("architecture: works on a real Inventory and never throws", () => {
  const root = makeTree({
    "web/App.tsx": 'import { get } from "../api/client";\n',
    "web/src/main.ts": 'import App from "../App";\n',
    "api/client.ts": "export const get = 1;\n",
    "README.md": "# hi\n",
  });
  const inv = new Inventory(root);
  const r = readArchitecture(root, inv.districts());
  const ids = Object.fromEntries(inv.districts().map((d) => [d.path, d.id]));
  const keys = r.edges.map((e) => `${e.kind}:${e.from}->${e.to}`);
  assert.ok(keys.includes(`import:${ids.web}->${ids.api}`));
  assert.ok(keys.includes(`import:${ids["web/src"]}->${ids.web}`));
  assert.ok(keys.includes(`folder:${ids["web/src"]}->${ids.web}`));
  assert.deepEqual(readArchitecture(root, null), { edges: [] });
  assert.deepEqual(readArchitecture(path.join(root, "missing"), inv.districts()).edges.filter((e) => e.kind === "import"), []);
});
