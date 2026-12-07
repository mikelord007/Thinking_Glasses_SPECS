const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { execFileSync } = require("child_process");

process.env.TG_CITY_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tg-cache-"));

const { checkCapture, cleanContext, safeId, storeImages, pruneCaptures, describeContext, deliveredWhat, MAX_IMAGE_BYTES } = require("../lib/capture");
const { City } = require("../lib/city");
const { ClaudeAdapter, continueWith } = require("../lib/claude");
const { CodexAdapter, turnInput } = require("../lib/codex");

// Not a decodable picture, but it starts like every JPEG does, which is what the bridge checks.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const att = (kind, extra = {}) => ({ kind, mime: "image/jpeg", data: JPEG.toString("base64"), width: 640, height: 480, ...extra });
const ROOM = { region: { x: 0.25, y: 0.1, w: 0.5, h: 0.3 }, color: "#c86414", distanceCm: 85, widthCm: 12, heightCm: 7.5, surface: "vertical", source: "glasses", notes: ["size estimated from depth"] };
const tmp = (p = "tg-cap-") => fs.mkdtempSync(path.join(os.tmpdir(), p));

// ---- validation -------------------------------------------------------------

test("capture: an instruction with no pictures or measurements carries nothing extra", () => {
  assert.deepEqual(checkCapture({ type: "instruction", id: "1", text: "hi" }), { ok: true, images: [], context: null });
});

test("capture: a frame and a crop decode to JPEG bytes", () => {
  const c = checkCapture({ attachments: [att("frame"), att("crop", { width: 120, height: 90 })], context: ROOM });
  assert.equal(c.ok, true);
  assert.deepEqual(c.images.map((i) => [i.kind, i.width, i.height, i.data.equals(JPEG)]), [["frame", 640, 480, true], ["crop", 120, 90, true]]);
  assert.equal(c.context.color, "#C86414");
});

test("capture: every kind of bad picture fails with a plain reason", () => {
  const cases = [
    [{ attachments: "nope" }, /unreadable/],
    [{ attachments: [att("frame"), att("crop"), att("crop"), att("crop"), att("crop")] }, /Too many pictures/],
    [{ attachments: [att("photo")] }, /neither a camera frame nor a crop/],
    [{ attachments: [att("frame", { mime: "image/png" })] }, /not a JPEG/],
    [{ attachments: [att("frame", { width: 0 })] }, /width and height/],
    [{ attachments: [att("frame", { height: 1.5 })] }, /width and height/],
    [{ attachments: [att("frame", { data: "" })] }, /empty/],
    [{ attachments: [att("frame", { data: "data:image/jpeg;base64," + JPEG.toString("base64") })] }, /not valid base64/],
    [{ attachments: [att("frame", { data: "abc" })] }, /not valid base64/],
    [{ attachments: [att("frame", { data: Buffer.from("\x89PNG\r\n\x1a\n").toString("base64") })] }, /not a JPEG image/],
    [{ attachments: [att("frame", { data: "A".repeat(Math.ceil((MAX_IMAGE_BYTES + 3) / 3) * 4) })] }, /too large/],
  ];
  for (const [msg, reason] of cases) {
    const c = checkCapture(msg);
    assert.equal(c.ok, false, JSON.stringify(msg).slice(0, 80));
    assert.match(c.reason, reason);
  }
});

test("capture: the pictures together are capped", () => {
  const big = Buffer.alloc(3 * 1024 * 1024, 0);
  JPEG.copy(big);
  const a = { kind: "frame", mime: "image/jpeg", data: big.toString("base64"), width: 10, height: 10 };
  const c = checkCapture({ attachments: [a, { ...a, kind: "crop" }, { ...a, kind: "crop" }] });
  assert.equal(c.ok, false);
  assert.match(c.reason, /too large together/);
});

test("capture: malformed measurements are dropped, the rest kept; source defaults honestly", () => {
  assert.equal(cleanContext(null), null);
  assert.equal(cleanContext({ source: "glasses" }), null);
  const c = cleanContext({ region: { x: 2, y: 0, w: 1, h: 1 }, color: "red", distanceCm: -4, widthCm: "12", heightCm: 30, surface: "ceiling", notes: ["  a\n b ", 3, ""] });
  assert.deepEqual(c, { heightCm: 30, notes: ["a b"], source: "unknown" });
  assert.deepEqual(cleanContext({ region: { x: 0.8, y: 0.9, w: 0.5, h: 0.5 }, source: "preview" }).region, { x: 0.8, y: 0.9, w: 0.19999999999999996, h: 0.09999999999999998 });
});

// ---- storage ----------------------------------------------------------------

test("capture: ids cannot climb out of the captures folder", () => {
  assert.equal(safeId("../../etc/passwd"), "etc_passwd");
  assert.equal(safeId("..\\..\\x"), "x");
  assert.equal(safeId("i-123_ok"), "i-123_ok");
  assert.match(safeId("../.."), /^i-\d+$/);
  assert.equal(safeId("a".repeat(200)).length, 64);
});

test("capture: pictures are stored in the project and never show in its git status", () => {
  const root = tmp();
  execFileSync("git", ["init", "-q"], { cwd: root });
  const stored = storeImages(root, "../i-7", [{ kind: "frame", data: JPEG, width: 640, height: 480 }, { kind: "crop", data: JPEG, width: 64, height: 48 }]);
  const dir = path.join(root, ".thinking-glasses", "captures");
  assert.deepEqual(stored.map((s) => s.path), [path.join(dir, "i-7-frame.jpg"), path.join(dir, "i-7-crop.jpg")]);
  assert.ok(stored.every((s) => path.isAbsolute(s.path) && fs.readFileSync(s.path).equals(JPEG)));
  assert.match(fs.readFileSync(path.join(root, ".thinking-glasses", ".gitignore"), "utf8"), /^\*$/m);
  assert.equal(execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: root, encoding: "utf8" }), "");
  assert.equal(fs.existsSync(path.join(root, ".gitignore")), false, "the project's own .gitignore is not touched");
});

test("capture: an existing .thinking-glasses/.gitignore is left alone; a second crop gets its own name", () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, ".thinking-glasses"));
  fs.writeFileSync(path.join(root, ".thinking-glasses", ".gitignore"), "captures/\n");
  const stored = storeImages(root, "x", [{ kind: "crop", data: JPEG, width: 1, height: 1 }, { kind: "crop", data: JPEG, width: 1, height: 1 }]);
  assert.deepEqual(stored.map((s) => path.basename(s.path)), ["x-crop.jpg", "x-crop-2.jpg"]);
  assert.equal(fs.readFileSync(path.join(root, ".thinking-glasses", ".gitignore"), "utf8"), "captures/\n");
});

test("capture: only the newest captures are kept, a capture being all pictures of one instruction", () => {
  const root = tmp();
  const dir = path.join(root, ".thinking-glasses", "captures");
  const t0 = Date.now() / 1000 - 1000;
  for (let i = 0; i < 6; i++) {
    for (const s of storeImages(root, `i-${i}`, [{ kind: "frame", data: JPEG, width: 1, height: 1 }, { kind: "crop", data: JPEG, width: 1, height: 1 }], { keep: 100 })) {
      fs.utimesSync(s.path, t0 + i, t0 + i);
    }
  }
  fs.writeFileSync(path.join(dir, "notes.txt"), "not a capture");
  pruneCaptures(dir, 3);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["i-3-crop.jpg", "i-3-frame.jpg", "i-4-crop.jpg", "i-4-frame.jpg", "i-5-crop.jpg", "i-5-frame.jpg", "notes.txt"]);
});

// ---- wording ----------------------------------------------------------------

test("capture: measurements are worded with where they came from", () => {
  const glasses = describeContext(cleanContext(ROOM)).join(" ");
  assert.match(glasses, /from 25% to 75% across and 10% to 40% down the camera frame/);
  assert.match(glasses, /Measured on the glasses in the user's real room: its average colour is #C86414; it is about 85 cm from the glasses; it is about 12 cm wide and 7\.5 cm high; it is on a vertical surface\./);
  assert.match(glasses, /Caveats from the Lens: size estimated from depth\./);
  const preview = describeContext(cleanContext({ ...ROOM, source: "preview", distanceCm: 250 })).join(" ");
  assert.match(preview, /From the Lens Studio simulator, not the user's real room/);
  assert.match(preview, /about 2\.5 m from the glasses/);
  assert.doesNotMatch(preview, /Measured on the glasses/);
  assert.match(describeContext(cleanContext({ color: "#000000" })).join(" "), /did not say whether from the glasses or the simulator/);
  assert.equal(deliveredWhat([{}, {}], cleanContext(ROOM)), "with 2 pictures and the measurements");
  assert.equal(deliveredWhat([{}], null), "with 1 picture");
  assert.equal(deliveredWhat([], { source: "glasses", notes: ["x"] }), "");
});

test("claude: the plain continue reason is exactly as before", () => {
  assert.deepEqual(continueWith("Make it blue"), {
    decision: "block",
    reason: 'The user has just confirmed a new instruction for you in Thinking Glasses, the companion app this session reports to through its hooks. Their instruction: "Make it blue" Please carry it out now as their next request.',
  });
});

test("claude: a capture's reason names the pictures, asks for the Read tool, and labels the measurements", () => {
  const room = { images: [{ kind: "frame", path: "C:\\p\\.thinking-glasses\\captures\\i-1-frame.jpg", width: 640, height: 480 }, { kind: "crop", path: "C:\\p\\.thinking-glasses\\captures\\i-1-crop.jpg", width: 64, height: 48 }], context: cleanContext(ROOM) };
  const { reason } = continueWith("Is the button colour like this?", room);
  assert.ok(reason.startsWith('The user has just confirmed a new instruction for you in Thinking Glasses, the companion app this session reports to through its hooks. Their instruction: "Is the button colour like this?"'));
  assert.ok(reason.endsWith("Please carry it out now as their next request."));
  assert.match(reason, /open each of these images with the Read tool/);
  assert.ok(reason.includes("C:\\p\\.thinking-glasses\\captures\\i-1-frame.jpg (the whole camera frame, 640x480)"));
  assert.ok(reason.includes("i-1-crop.jpg (a close-up crop of the part they marked, 64x48)"));
  assert.match(reason, /the camera of their glasses/);
  assert.match(reason, /Measured on the glasses/);
  const preview = continueWith("Same?", { images: room.images.slice(0, 1), context: cleanContext({ ...ROOM, source: "preview" }) }).reason;
  assert.match(preview, /open this image with the Read tool/);
  assert.match(preview, /simulator's camera \(a simulated room\)/);
  const noPicture = continueWith("How big?", { images: [], context: cleanContext(ROOM) }).reason;
  assert.match(noPicture, /no picture came with it/);
  assert.doesNotMatch(noPicture, /Read tool/);
});

// ---- delivery through the adapters -----------------------------------------------

function claudeSession(root) {
  const statuses = [];
  const city = new City(() => {}, () => {});
  const adapter = new ClaudeAdapter(city, () => {}, { lensConnected: () => true, holdStopMs: 60000, onInstruction: (...a) => statuses.push(a) });
  return { adapter, statuses, hook: (p) => adapter.handleHook({ session_id: "s1", cwd: root, ...p }) };
}

test("claude: a held turn is released with the pictures stored in the session's project", async () => {
  const root = tmp();
  const { adapter, statuses, hook } = claudeSession(root);
  await hook({ hook_event_name: "UserPromptSubmit", prompt: "first task" });
  const held = hook({ hook_event_name: "Stop" });
  await new Promise((r) => setImmediate(r));
  const c = checkCapture({ attachments: [att("frame"), att("crop")], context: ROOM });
  assert.equal(adapter.instruct("i/../9", "Is the button colour like this?", c), "sent");
  const out = await held;
  assert.equal(out.decision, "block");
  const frame = path.join(root, ".thinking-glasses", "captures", "i_9-frame.jpg");
  assert.ok(fs.existsSync(frame));
  assert.ok(out.reason.includes(frame));
  assert.deepEqual(statuses.at(-1), ["i/../9", "sent", "Is the button colour like this?", "Claude is starting on it, with 2 pictures and the measurements."]);
});

test("claude: a capture sent mid-turn is queued and delivered at the Stop", async () => {
  const root = tmp();
  const { adapter, statuses, hook } = claudeSession(root);
  await hook({ hook_event_name: "UserPromptSubmit", prompt: "first task" });
  adapter.instruct("q1", "Like this?", checkCapture({ attachments: [att("crop")] }));
  assert.deepEqual(statuses.at(-1), ["q1", "queued", "Like this?", "Claude gets it, with 1 picture, when its current turn ends."]);
  const out = await hook({ hook_event_name: "Stop" });
  assert.ok(out.reason.includes(path.join(root, ".thinking-glasses", "captures", "q1-crop.jpg")));
  assert.deepEqual(statuses.at(-1), ["q1", "sent", "Like this?", "Claude is starting on it, with 1 picture."]);
});

test("claude: without a capture everything behaves as before", async () => {
  const root = tmp();
  const { adapter, statuses, hook } = claudeSession(root);
  await hook({ hook_event_name: "UserPromptSubmit", prompt: "first task" });
  const held = hook({ hook_event_name: "Stop" });
  await new Promise((r) => setImmediate(r));
  adapter.instruct("p1", "Make it blue", null);
  assert.deepEqual(await held, continueWith("Make it blue"));
  assert.deepEqual(statuses.at(-1), ["p1", "sent", "Make it blue", "Claude is starting on it."]);
  assert.equal(fs.existsSync(path.join(root, ".thinking-glasses")), false);
});

test("claude: an idle session keeps the pictures and names them with the next prompt", async () => {
  const root = tmp();
  const { adapter, statuses, hook } = claudeSession(root);
  await hook({ hook_event_name: "SessionStart" });
  adapter.instruct("h1", "Like this?", checkCapture({ attachments: [att("crop")] }));
  assert.equal(statuses.at(-1)[1], "waiting");
  assert.match(statuses.at(-1)[3], /with 1 picture. The pictures are saved in the project, and the agent can also fetch them with get_room_context./);
  const crop = path.join(root, ".thinking-glasses", "captures", "h1-crop.jpg");
  assert.ok(fs.existsSync(crop));
  const out = await hook({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
  assert.ok(out.hookSpecificOutput.additionalContext.includes(crop));
  assert.match(out.hookSpecificOutput.additionalContext, /open this image with the Read tool/);
  assert.deepEqual(statuses.at(-1), ["h1", "sent", "Like this?", "Claude got it with the prompt you typed in its terminal, with 1 picture."]);
});

test("codex: pictures go to turn/start as localImage inputs next to the text", async () => {
  const root = tmp();
  const statuses = [];
  const city = new City(() => {}, () => {});
  const adapter = new CodexAdapter(city, () => {}, { lensConnected: () => true, onInstruction: (...a) => statuses.push(a) });
  const calls = [];
  adapter.rpc = async (method, params) => (calls.push({ method, params }), {});
  adapter._bindRoot({ id: "root", cwd: root });
  adapter.instruct("c1", "Make the card look like this", checkCapture({ attachments: [att("frame"), att("crop")], context: { ...ROOM, source: "preview" } }));
  await new Promise((r) => setImmediate(r));
  const input = calls[0].params.input;
  assert.equal(calls[0].method, "turn/start");
  assert.deepEqual(input.slice(1), [
    { type: "localImage", path: path.join(root, ".thinking-glasses", "captures", "c1-frame.jpg") },
    { type: "localImage", path: path.join(root, ".thinking-glasses", "captures", "c1-crop.jpg") },
  ]);
  assert.equal(input[0].type, "text");
  assert.match(input[0].text, /"Make the card look like this"/);
  assert.match(input[0].text, /From the Lens Studio simulator, not the user's real room/);
  assert.deepEqual(statuses.at(-1), ["c1", "sent", "Make the card look like this", "Codex is starting on it, with 2 pictures and the measurements."]);
});

test("codex: without a capture the turn input is the plain text, as before", () => {
  assert.deepEqual(turnInput("Make it blue"), [{ type: "text", text: "Make it blue", text_elements: [] }]);
});
