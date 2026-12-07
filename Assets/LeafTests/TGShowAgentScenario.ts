/**
 * Show the agent, with the Preview's simulated room (its camera, depth and world query):
 *  - "Show agent" freezes a camera frame; a box is marked on the ground in front of the viewer;
 *  - the measurements are real for that room: distance from depth, size from depth and the
 *    camera intrinsics, orientation from the world-query normal (the ground: horizontal);
 *  - the wearer's own words, then Review shows words, measurements and what picture goes;
 *  - Send builds one `instruction` with the whole frame and the marked part as JPEG and an
 *    honest context (source "preview", the simulated-room note, only measured fields);
 *  - no companion: an honest handoff; a status from the bridge shows its detail, wrapped at the
 *    size of the other lines (a long one takes several lines, never small print);
 *  - a state this Lens does not know (e.g. "waiting") is shown neutrally with its detail.
 */
import {Scenario} from "Leaf.lspkg/Scenarios/scenario/Scenario"
import {expect} from "Leaf.lspkg/Utils/common/Expect"
import {sleep, waitUntil} from "Leaf.lspkg/Utils/common/Utils"
import {TGInteractor, getMain, waitForMainStarted} from "./ThinkingGlassesLeafHelpers"
import {InstructionAttachment, InstructionMessage} from "../Scripts/ThinkingGlassesProtocol"
import {ThinkingGlassesShowAgent} from "../Scripts/ThinkingGlassesShowAgent"

export const SHOW_WORDS = "What is this surface made of, and is its colour close to our page background?"
const WORDS = SHOW_WORDS
/** What the bridge says when an idle Claude session cannot take an instruction. */
export const IDLE_DETAIL =
  "Claude is idle and cannot be started from here. Type it in the terminal. The pictures and measurements were not passed on."

/** Open the Show-the-agent card (its menu entry's action) and wait for the picture. */
export async function openShowAgent(): Promise<ThinkingGlassesShowAgent> {
  const main = getMain()
  await waitForMainStarted(main)
  const show = main.getViews().getShowAgent()
  if (!show.isOpen()) main.getViews().toggle("show")
  await waitUntil(() => show.isPictureReady(), 5000, () => `no picture (rows: ${show.getRows().join(" | ")})`)
  // Let the depth and world-query sessions the card starts settle, as a person's first look would.
  await sleep(600)
  return show
}

/** Open the card, mark the ground just below the middle, say the words, go to Review. */
export async function toReview(interactor: TGInteractor): Promise<ThinkingGlassesShowAgent> {
  const show = await openShowAgent()
  show.setBoxSize("M")
  show.markAt(0.5, 0.3)
  await waitUntil(() => {
    const m = show.getMeasurement()
    return !!m && m.distanceCm !== undefined && !m.surfacePending
  }, 5000, () => `no depth measurement (rows: ${show.getRows().join(" | ")})`)
  await waitUntil(() => show.getCard().getField() !== null, 3000, () => "field never initialised")
  show.getCard().getField()!.simulateVoiceResult(WORDS, true)
  await sleep(300)
  await interactor.pinch("ShowAgentCardButton0")
  await waitUntil(() => show.isDraftReady(), 5000, () => "picture never prepared")
  return show
}

function checkAttachment(a: InstructionAttachment, kind: string, maxSide: number): void {
  expect(a.kind, "attachment kind").toBe(kind)
  expect(a.mime, kind + " mime").toBe("image/jpeg")
  expect(a.data.indexOf("data:"), kind + " has no data: prefix").toBe(-1)
  const bytes = Base64.decode(a.data) as unknown as Uint8Array
  expect(bytes[0] === 0xff && bytes[1] === 0xd8, `${kind} is a JPEG (starts ${bytes[0]},${bytes[1]})`).toBe(true)
  expect(a.width > 0 && a.height > 0 && Math.max(a.width, a.height) <= maxSide, `${kind} size ${a.width}x${a.height}`).toBe(true)
  expect(bytes.length < 1000000, `${kind} is ${bytes.length} bytes, well under 1 MB`).toBe(true)
}

@component
export class TGShowAgentScenario extends Scenario {
  async run(): Promise<void> {
    await sleep(1500)
    const interactor = new TGInteractor()
    const show = await toReview(interactor)
    const m = show.getMeasurement()!
    print(`[TG-LEAF] c14 measured ${m.hex}, ${m.distanceCm} cm, ${m.widthCm} x ${m.heightCm} cm, ${m.surface}, notes: ${m.notes.join("; ")}`)

    // --- Measurements: real for the simulated room ------------------------------------------
    expect(show.isPictureFromCamera(), "the Preview's camera gave the picture").toBe(true)
    expect(m.distanceCm! > 30 && m.distanceCm! < 3000, `distance ${m.distanceCm} cm`).toBe(true)
    expect(m.widthCm! > 0 && m.heightCm! > 0, `size ${m.widthCm} x ${m.heightCm} cm`).toBe(true)
    // The box is 14% of the picture's shorter side; at that distance its width follows from the intrinsics.
    const cam = global.deviceInfoSystem.getTrackingCameraForId(CameraModule.CameraId.Default_Color)
    const side = 0.14 * Math.min(cam.resolution.x, cam.resolution.y)
    const nearWidth = (side / cam.focalLength.x) * m.distanceCm!
    expect(Math.abs(m.widthCm! - nearWidth) < 0.15 * nearWidth, `width ${m.widthCm} cm agrees with ${nearWidth.toFixed(1)} cm from the intrinsics`).toBe(true)
    expect(m.surface, "the ground is horizontal (world-query normal)").toBe("horizontal")

    // --- Review shows words, measurements and what goes with them -------------------------------
    expect(show.getStep(), "review").toBe("review")
    let rows = show.getRows().join(" | ")
    expect(rows.indexOf(WORDS) >= 0, `review shows the words (${rows})`).toBe(true)
    expect(rows.indexOf(m.hex) >= 0 && rows.indexOf("away") >= 0 && rows.indexOf("horizontal") >= 0, `review shows the measurements (${rows})`).toBe(true)
    expect(rows.indexOf("Preview's simulated room") >= 0, `review says where the picture comes from (${rows})`).toBe(true)
    expect(show.getInstructionText(), "nothing sent before Send").toBe("")

    // --- Send: the outgoing instruction ------------------------------------------------------------
    await interactor.pinch("ShowAgentCardButton0")
    await sleep(300)
    const msg = show.getLastMessage() as InstructionMessage
    expect(!!msg, "an instruction was built").toBe(true)
    expect(msg.type, "type").toBe("instruction")
    expect(msg.agentId, "to the parent").toBe("parent")
    expect(msg.text, "the wearer's words").toBe(WORDS)
    expect((msg.id || "").length > 0, "has an id").toBe(true)
    const atts = msg.attachments || []
    expect(atts.length, "two pictures").toBe(2)
    checkAttachment(atts[0], "frame", 1024)
    checkAttachment(atts[1], "crop", 512)
    const c = msg.context!
    expect(c.source, "honest source").toBe("preview")
    expect((c.notes || []).join(" ").indexOf("simulated room") >= 0, `notes say simulated room (${(c.notes || []).join("; ")})`).toBe(true)
    expect(/^#[0-9A-F]{6}$/.test(c.color || ""), `colour ${c.color}`).toBe(true)
    const r = c.region!
    expect(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1.0001 && r.y + r.h <= 1.0001 && r.w > 0 && r.h > 0, `region ${JSON.stringify(r)}`).toBe(true)
    expect(Math.abs(r.y + r.h / 2 - 0.7) < 0.01, `region centre is 0.7 from the top (${JSON.stringify(r)})`).toBe(true)
    expect(c.distanceCm, "context distance = measured").toBe(m.distanceCm)
    expect(c.widthCm, "context width = measured").toBe(m.widthCm)
    expect(c.heightCm, "context height = measured").toBe(m.heightCm)
    expect(c.surface, "context surface = measured").toBe("horizontal")
    const keys = Object.keys(c).sort().join(",")
    print(`[TG-LEAF] c14 context ${JSON.stringify(c)} | frame ${atts[0].width}x${atts[0].height} ${atts[0].data.length} b64, crop ${atts[1].width}x${atts[1].height} ${atts[1].data.length} b64`)
    expect(keys.split(",").every((k) => ["region", "color", "distanceCm", "widthCm", "heightCm", "surface", "source", "notes"].indexOf(k) >= 0), `only contract fields (${keys})`).toBe(true)

    // --- No companion: honest handoff; the bridge's detail is shown when it reports ---------------
    expect(show.getInstructionState(), "handoff without a companion").toBe("handoff")
    rows = show.getRows().join(" | ")
    expect(rows.indexOf("Not sent") >= 0, `card says not sent (${rows})`).toBe(true)
    getMain().injectEvent(JSON.stringify({type: "instruction_status", id: msg.id, state: "sent", text: WORDS, detail: "Delivered to Claude with 2 pictures and the measurements.", seq: 0}))
    await sleep(200)
    rows = show.getRows().join(" | ")
    expect(rows.indexOf("Sent to the parent agent") >= 0 && rows.indexOf("Delivered to Claude with 2 pictures") >= 0, `status and detail shown (${rows})`).toBe(true)
    await sleep(3200)
    expect(show.isOpen(), "a question keeps its card open so the detail stays readable").toBe(true)

    // --- A long detail wraps onto lines at the same size; the card grows to hold it -------------------
    const card = show.getCard()
    const heightBefore = card.getRowLineCounts().reduce((a, b) => a + b, 0)
    getMain().injectEvent(JSON.stringify({type: "instruction_status", id: msg.id, state: "handoff", text: WORDS, detail: IDLE_DETAIL, seq: 0}))
    await sleep(200)
    rows = show.getRows().join(" | ")
    const detailRow = show.getRows().indexOf(IDLE_DETAIL)
    expect(detailRow >= 0, `the whole detail is on the card (${rows})`).toBe(true)
    const lines = card.getRowLineCounts()
    expect(lines[detailRow] >= 2, `the long detail wraps onto lines (${lines.join(",")})`).toBe(true)
    expect(lines.reduce((a, b) => a + b, 0) > heightBefore, "the card grew for it").toBe(true)

    // --- A state this Lens does not know is not a failure ------------------------------------------------
    getMain().injectEvent(JSON.stringify({type: "instruction_status", id: msg.id, state: "waiting", text: WORDS, detail: "Saved. Claude gets it when its next turn starts.", seq: 0}))
    await sleep(200)
    rows = show.getRows().join(" | ")
    expect(show.getInstructionState(), "the bridge's state is kept").toBe("waiting")
    expect(rows.indexOf("Saved. Claude gets it") >= 0 && rows.indexOf("did not take it") < 0, `waiting shows its detail, not a failure (${rows})`).toBe(true)
    getMain().injectEvent(JSON.stringify({type: "instruction_status", id: msg.id, state: "parked", text: WORDS, detail: "Parked until the session is back.", seq: 0}))
    await sleep(200)
    rows = show.getRows().join(" | ")
    expect(show.getInstructionState(), "an unknown state is kept").toBe("parked")
    expect(rows.indexOf("Parked until the session is back.") >= 0 && rows.indexOf("did not take it") < 0, `an unknown state shows its detail neutrally (${rows})`).toBe(true)
    print("[TG-LEAF] c14 done")
  }
}
