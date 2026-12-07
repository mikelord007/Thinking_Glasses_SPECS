// Web preview: screenshots of the site a coding agent is editing, for the
// Lens's preview board. One headless Edge (or Chrome) is kept open and reused;
// each capture gets a fresh browser context so nothing is cached between them.
//
// Only loopback URLs are ever loaded: this must never become a way to
// screenshot arbitrary sites from the user's machine.
const fs = require("fs");
const path = require("path");

const CONFIG_FILE = ".thinking-glasses.json";
const KEEP_FILES = 5;
const TIMEOUT_MS = 8000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const FILE_RE = /^preview-(\d+)\.png$/;

const clamp = (n, lo, hi, fallback) => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback;
};

/** The loopback http(s) URL as a string, or null. */
function loopbackUrl(raw) {
  if (typeof raw !== "string") return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!LOOPBACK.has(u.hostname.toLowerCase())) return null;
  if (u.username || u.password) return null;
  return u.href;
}

/** Fills defaults and clamps; null when the URL is not an allowed loopback URL. */
function normalizeConfig(raw) {
  if (!raw || typeof raw !== "object") return null;
  const url = loopbackUrl(raw.url);
  if (!url) return null;
  return {
    url,
    width: clamp(raw.width, 320, 1600, 1024),
    height: clamp(raw.height, 240, 1200, 640),
    selector: typeof raw.selector === "string" && raw.selector.trim() ? raw.selector.trim() : "body",
    waitMs: clamp(raw.waitMs, 0, 5000, 400),
  };
}

/** `<repoRoot>/.thinking-glasses.json` -> its "preview" key, or null. */
function readPreviewConfig(repoRoot) {
  if (!repoRoot) return null;
  let json;
  try {
    json = JSON.parse(fs.readFileSync(path.join(repoRoot, CONFIG_FILE), "utf8"));
  } catch {
    return null;
  }
  return normalizeConfig(json && json.preview);
}

/** "rgb(140, 104, 81)" / "rgba(...)" -> "#8c6851"; "" when unparseable or fully transparent. */
function cssColorToHex(css) {
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(String(css || "").trim());
  if (!m) return "";
  if (m[4] !== undefined) {
    const a = m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    if (!(a > 0)) return "";
  }
  return "#" + [m[1], m[2], m[3]].map((c) => clamp(c, 0, 255, 0).toString(16).padStart(2, "0")).join("");
}

/** Short human text for the board, from a Playwright error. */
function describeError(err, url) {
  const msg = String((err && err.message) || err);
  if (/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_ADDRESS_UNREACHABLE|ERR_CONNECTION_CLOSED/.test(msg)) {
    return `Dev server is not answering at ${url}`;
  }
  if (err && (err.name === "TimeoutError" || /Timeout \d+ms exceeded/.test(msg))) {
    return `Dev server took too long to load ${url}`;
  }
  if (err && err.previewMessage) return err.previewMessage;
  const first = msg.split("\n")[0].replace(/^\w+\.\w+:\s*/, "");
  return first.length > 120 ? first.slice(0, 117) + "..." : first;
}

class WebPreview {
  constructor({ log, dir } = {}) {
    if (!dir) throw new Error("WebPreview needs a dir");
    this.log = log || (() => {});
    this.dir = path.resolve(dir);
    fs.mkdirSync(this.dir, { recursive: true });
    // Versions restart at 1 each run, so files from an earlier run would be
    // stale images under reused names.
    for (const name of fs.readdirSync(this.dir)) {
      if (FILE_RE.test(name)) fs.rmSync(path.join(this.dir, name), { force: true });
    }
    this._config = null;
    this._files = new Map(); // version -> absolute path, oldest first
    this._browser = null;
    this._launching = null;
    this._running = null; // the capture in progress
    this._queued = null; // one follow-up capture shared by everyone who asked during it
    this._state = {
      configured: false,
      status: "idle",
      version: 0,
      pageUrl: "",
      width: 1024,
      height: 640,
      capturedAt: 0,
      error: "",
      selector: "body",
      background: "",
    };
  }

  configure(config) {
    this._config = config ? normalizeConfig(config) : null;
    const c = this._config;
    Object.assign(this._state, {
      configured: !!c,
      pageUrl: c ? c.url : "",
      width: c ? c.width : 1024,
      height: c ? c.height : 640,
      selector: c ? c.selector : "body",
    });
    if (!c && this._state.status === "failed") Object.assign(this._state, { status: "idle", error: "" });
  }

  isConfigured() {
    return !!this._config;
  }

  state() {
    return { ...this._state };
  }

  filePath(version) {
    const v = typeof version === "string" && /^\d+$/.test(version) ? Number(version) : version;
    if (!Number.isSafeInteger(v) || v <= 0) return null;
    return this._files.get(v) || null;
  }

  /**
   * Never throws. A call made while a capture runs waits for it and then gets
   * a capture started after it (the running one may predate the edit that
   * prompted this call); every caller in that window shares that one follow-up.
   */
  capture(reason) {
    if (!this._running) return this._start(reason);
    if (!this._queued) {
      this._queued = this._running.then(() => {
        this._queued = null;
        return this._start(reason);
      });
    }
    return this._queued;
  }

  async close() {
    const pending = this._queued || this._running;
    if (pending) await pending.catch(() => {});
    const launching = this._launching;
    if (launching) await launching.catch(() => {});
    const browser = this._browser;
    this._browser = null;
    if (browser) await browser.close().catch(() => {});
  }

  _start(reason) {
    this._running = this._captureOnce(reason).finally(() => {
      this._running = null;
    });
    return this._running;
  }

  async _captureOnce(reason) {
    const config = this._config;
    if (!config) return this.state();
    this._state.status = "capturing";
    const started = Date.now();
    let context = null;
    try {
      const browser = await this._ensureBrowser();
      context = await browser.newContext({
        viewport: { width: config.width, height: config.height },
        deviceScaleFactor: 1,
        serviceWorkers: "block", // a dev server's service worker could serve stale assets
      });
      const page = await context.newPage();
      page.setDefaultTimeout(TIMEOUT_MS);
      try {
        const cdp = await context.newCDPSession(page);
        await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      } catch {
        // A fresh context already starts with an empty cache.
      }
      const response = await page.goto(config.url, { waitUntil: "load", timeout: TIMEOUT_MS });
      if (response && response.status() >= 400) {
        const e = new Error(`HTTP ${response.status()}`);
        e.previewMessage = `Dev server answered ${response.status()} at ${config.url}`;
        throw e;
      }
      if (config.waitMs > 0) await page.waitForTimeout(config.waitMs);
      const raw = await page.evaluate(backgroundOf, config.selector).catch(() => null);
      const png = await page.screenshot({ type: "png", fullPage: false, timeout: TIMEOUT_MS });

      const version = this._state.version + 1;
      const file = path.join(this.dir, `preview-${version}.png`);
      fs.writeFileSync(file, png);
      this._files.set(version, file);
      this._prune();
      Object.assign(this._state, {
        status: "ok",
        version,
        capturedAt: Date.now(),
        error: "",
        background: raw === null ? "" : raw === "" ? "#ffffff" : cssColorToHex(raw),
      });
      this.log("preview", `v${version}`, reason || "", `${Date.now() - started}ms`);
    } catch (err) {
      Object.assign(this._state, { status: "failed", error: describeError(err, config.url) });
      this.log("preview failed", reason || "", this._state.error);
    } finally {
      if (context) await context.close().catch(() => {});
    }
    return this.state();
  }

  _prune() {
    while (this._files.size > KEEP_FILES) {
      const [oldest, file] = this._files.entries().next().value;
      this._files.delete(oldest);
      fs.rm(file, { force: true }, () => {});
    }
  }

  async _ensureBrowser() {
    if (this._browser && this._browser.isConnected()) return this._browser;
    this._browser = null;
    if (!this._launching) {
      this._launching = launchBrowser(this.log).finally(() => {
        this._launching = null;
      });
    }
    const browser = await this._launching;
    browser.on("disconnected", () => {
      if (this._browser === browser) this._browser = null;
    });
    this._browser = browser;
    return browser;
  }
}

/**
 * Runs in the page. The computed background-color of the selector's element,
 * or of the nearest ancestor (then <html>) that is not transparent. "" when
 * all are transparent (the page shows white); null when nothing matches.
 */
function backgroundOf(selector) {
  const el = document.querySelector(selector);
  if (!el) return null;
  const transparent = (c) => !c || c === "transparent" || /^rgba\(.*,\s*0(\.0+)?\s*\)$/.test(c) || /\/\s*0(\.0+)?\s*\)$/.test(c);
  for (let n = el; n; n = n.parentElement) {
    const c = getComputedStyle(n).backgroundColor;
    if (!transparent(c)) return c;
  }
  const root = getComputedStyle(document.documentElement).backgroundColor;
  return transparent(root) ? "" : root;
}

/** Installed Edge first, then Chrome; never downloads a browser. */
async function launchBrowser(log) {
  const { chromium } = require("playwright-core");
  const errors = [];
  for (const channel of ["msedge", "chrome"]) {
    try {
      const browser = await chromium.launch({ channel, headless: true, timeout: 20000 });
      log("preview browser", channel, browser.version());
      return browser;
    } catch (err) {
      errors.push(`${channel}: ${String(err.message).split("\n")[0]}`);
    }
  }
  const e = new Error(`No browser: ${errors.join("; ")}`);
  e.previewMessage = "Could not start Edge or Chrome for the preview";
  throw e;
}

module.exports = { WebPreview, readPreviewConfig, normalizeConfig, cssColorToHex, launchBrowser };
