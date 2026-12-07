const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const { WebPreview, readPreviewConfig, cssColorToHex, launchBrowser } = require("../lib/preview");

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function repoWith(config) {
  const root = tmp("tg-preview-repo-");
  if (config !== undefined) fs.writeFileSync(path.join(root, ".thinking-glasses.json"), JSON.stringify(config));
  return root;
}

test("readPreviewConfig accepts loopback URLs and fills defaults", () => {
  const c = readPreviewConfig(repoWith({ preview: { url: "http://localhost:5173/" } }));
  assert.deepEqual(c, { url: "http://localhost:5173/", width: 1024, height: 640, selector: "body", waitMs: 400 });
  assert.equal(readPreviewConfig(repoWith({ preview: { url: "http://127.0.0.1:3000/app" } })).url, "http://127.0.0.1:3000/app");
  assert.equal(readPreviewConfig(repoWith({ preview: { url: "http://[::1]:8080/" } })).url, "http://[::1]:8080/");
});

test("readPreviewConfig rejects non-loopback, non-http and missing config", () => {
  assert.equal(readPreviewConfig(repoWith({ preview: { url: "https://example.com" } })), null);
  assert.equal(readPreviewConfig(repoWith({ preview: { url: "http://localhost.example.com/" } })), null);
  assert.equal(readPreviewConfig(repoWith({ preview: { url: "file:///C:/x.html" } })), null);
  assert.equal(readPreviewConfig(repoWith({ preview: { url: "http://user:pw@localhost/" } })), null);
  assert.equal(readPreviewConfig(repoWith({ other: 1 })), null);
  assert.equal(readPreviewConfig(repoWith()), null);
  const broken = repoWith();
  fs.writeFileSync(path.join(broken, ".thinking-glasses.json"), "{ not json");
  assert.equal(readPreviewConfig(broken), null);
});

test("readPreviewConfig clamps the viewport", () => {
  const c = readPreviewConfig(repoWith({ preview: { url: "http://localhost/", width: 99999, height: 10, waitMs: "x" } }));
  assert.equal(c.width, 1600);
  assert.equal(c.height, 240);
  assert.equal(c.waitMs, 400);
});

test("cssColorToHex", () => {
  assert.equal(cssColorToHex("rgb(140, 104, 81)"), "#8c6851");
  assert.equal(cssColorToHex("rgba(255, 0, 16, 0.5)"), "#ff0010");
  assert.equal(cssColorToHex("rgb(1 2 3 / 50%)"), "#010203");
  assert.equal(cssColorToHex("rgba(0, 0, 0, 0)"), "");
  assert.equal(cssColorToHex("color(srgb 1 0 0)"), "");
});

test("filePath only answers versions it issued", () => {
  const p = new WebPreview({ dir: tmp("tg-preview-out-") });
  assert.equal(p.filePath("../x"), null);
  assert.equal(p.filePath("1/../../x"), null);
  assert.equal(p.filePath(1), null);
  assert.equal(p.filePath(-1), null);
  assert.equal(p.filePath(1.5), null);
  assert.equal(p.isConfigured(), false);
  p.configure({ url: "https://example.com/" });
  assert.equal(p.isConfigured(), false, "a non-loopback URL never configures");
});

// ---- real browser ----------------------------------------------------------

let browserProblem = null;
test.before(async () => {
  try {
    const b = await launchBrowser(() => {});
    await b.close();
  } catch (err) {
    browserProblem = `no Edge or Chrome could be launched (${err.message})`;
  }
});

function startSite() {
  const site = { color: "#8c6851", transparentBody: false };
  const server = http.createServer((req, res) => {
    const body = site.transparentBody
      ? `<!doctype html><html style="background:${site.color}"><body><div id="x">hi</div></body></html>`
      : `<!doctype html><html><head><style>body{background:${site.color}}</style></head><body><div id="x">hi</div></body></html>`;
    res.writeHead(200, { "content-type": "text/html", "cache-control": "max-age=3600" });
    res.end(body);
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      site.server = server;
      site.url = `http://127.0.0.1:${server.address().port}/`;
      resolve(site);
    }),
  );
}
// The browser keeps keep-alive sockets open; drop them so close() is immediate.
function stopSite(site) {
  return new Promise((r) => {
    site.server.close(r);
    site.server.closeAllConnections();
  });
}

test("captures, versions, reports background, keeps the last good image on failure", async (t) => {
  if (browserProblem) return t.skip(browserProblem);
  const site = await startSite();
  const dir = tmp("tg-preview-out-");
  const preview = new WebPreview({ dir });
  t.after(() => preview.close());
  preview.configure({ url: site.url, width: 800, height: 500, waitMs: 50 });

  const t0 = Date.now();
  let s = await preview.capture("first");
  t.diagnostic(`first capture (incl. browser launch) ${Date.now() - t0}ms`);
  assert.equal(s.status, "ok", s.error);
  assert.equal(s.version, 1);
  assert.equal(s.background, "#8c6851");
  assert.equal(s.width, 800);
  assert.ok(s.capturedAt > 0);
  const f1 = preview.filePath(1);
  const png = fs.readFileSync(f1);
  assert.ok(png.subarray(0, 8).equals(PNG_SIGNATURE));
  assert.equal(png.readUInt32BE(16), 800, "PNG width is the viewport width");
  assert.equal(png.readUInt32BE(20), 500, "PNG height is the viewport height");

  site.color = "#123456"; // served with max-age: only a disabled cache sees the edit
  const t1 = Date.now();
  s = await preview.capture("edit");
  t.diagnostic(`warm capture ${Date.now() - t1}ms`);
  assert.equal(s.status, "ok", s.error);
  assert.equal(s.version, 2);
  assert.equal(s.background, "#123456");

  site.color = "#abcdef";
  site.transparentBody = true; // body transparent -> walks up to <html>
  s = await preview.capture("walk");
  assert.equal(s.background, "#abcdef");
  assert.equal(s.version, 3);

  await stopSite(site);
  s = await preview.capture("down");
  assert.equal(s.status, "failed");
  assert.equal(s.version, 3, "version kept");
  assert.equal(s.background, "#abcdef", "background kept");
  assert.match(s.error, /not answering/);
  assert.ok(fs.existsSync(preview.filePath(3)), "last good file kept");
  assert.deepEqual(preview.state(), s);
});

test("overlapping captures share one browser; only the newest 5 files are kept", async (t) => {
  if (browserProblem) return t.skip(browserProblem);
  const site = await startSite();
  t.after(() => stopSite(site));
  const dir = tmp("tg-preview-out-");
  const preview = new WebPreview({ dir });
  t.after(() => preview.close());
  preview.configure({ url: site.url, waitMs: 0 });

  const { chromium } = require("playwright-core");
  const realLaunch = chromium.launch;
  let launches = 0;
  chromium.launch = function (...a) {
    launches++;
    return realLaunch.apply(this, a);
  };
  t.after(() => (chromium.launch = realLaunch));

  const a = preview.capture("a");
  const b = preview.capture("b");
  const c = preview.capture("c");
  const [sa, sb, sc] = await Promise.all([a, b, c]);
  assert.equal(launches, 1);
  assert.equal(sa.version, 1);
  assert.equal(sb.version, 2, "a call during a capture gets a capture started after it");
  assert.deepEqual(sc, sb, "callers in the same window share that follow-up");

  for (let i = 0; i < 5; i++) await preview.capture("more");
  assert.equal(preview.state().version, 7);
  assert.equal(launches, 1);
  const pngs = fs.readdirSync(dir).filter((n) => n.endsWith(".png"));
  assert.equal(pngs.length, 5);
  assert.equal(preview.filePath(2), null);
  assert.ok(preview.filePath(3));
});

test("relaunches when the browser has died", async (t) => {
  if (browserProblem) return t.skip(browserProblem);
  const site = await startSite();
  t.after(() => stopSite(site));
  const preview = new WebPreview({ dir: tmp("tg-preview-out-") });
  t.after(() => preview.close());
  preview.configure({ url: site.url, waitMs: 0 });
  assert.equal((await preview.capture("x")).status, "ok");
  await preview._browser.close(); // as if the browser process went away
  const s = await preview.capture("y");
  assert.equal(s.status, "ok", s.error);
  assert.equal(s.version, 2);
});
