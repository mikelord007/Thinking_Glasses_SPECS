/**
 * ThinkingGlassesInstructionStatus - what became of an instruction the Lens sent, in words for a
 * card. Shared by "Show the agent" (words + picture, to the parent) and "Talk to an agent" (words,
 * to any agent).
 *
 * Owns: nothing. Pure helpers over a small record the owner keeps per instruction.
 *
 * Expects: the owner matches instruction_status events to its records with applyStatus().
 *
 * Must not: touch the scene, send anything, or turn a state it does not know into a failure
 * (a newer bridge's state is shown neutrally with its detail).
 */

import { InfoRow } from "./ThinkingGlassesInfoCard";
import { InstructionStatusEvent } from "./ThinkingGlassesProtocol";

/** One instruction the Lens built, and the latest the bridge said about it. */
export interface InstructionRecord {
  id: string;
  text: string;
  /** sending | sent | queued | waiting | handoff | failed | not_sent (Lens-side: Replay), or a newer bridge's own state. */
  state: string;
  /** The bridge's sentence for the wearer (or the Lens's own when nothing was handed over). */
  detail: string;
}

let idSeq = 0;

/** A fresh instruction id ("lens-<ms>-<n>"), unique within this Lens run. */
export function newInstructionId(): string {
  return "lens-" + Date.now() + "-" + ++idSeq;
}

/**
 * Apply a status event to whichever of `records` it names (first match wins).
 * Returns the record it changed, or null when it names none of them.
 */
export function applyStatus(records: (InstructionRecord | null)[], e: InstructionStatusEvent): InstructionRecord | null {
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (!r || r.id !== e.id) continue;
    r.state = e.state;
    r.detail = e.detail || "";
    if (e.text) r.text = e.text;
    return r;
  }
  return null;
}

/**
 * The headline for a state. `sentTo` names the recipient of a "sent" ("the parent agent"); ""
 * says only "Sent" (the detail then says where it went). "" for a state this Lens does not know.
 */
export function instructionHeadline(state: string, sentTo: string): string {
  if (state === "sending") return "Sending…";
  if (state === "sent") return sentTo ? "Sent to " + sentTo : "Sent";
  if (state === "queued") return "Queued: the agent gets it after its current turn";
  if (state === "waiting") return "Saved: the agent gets it at the next opportunity";
  if (state === "handoff") return "Not sent. Type this in the agent's terminal:";
  if (state === "failed") return "The agent did not take it";
  if (state === "not_sent") return "Not sent";
  return "";
}

export interface StatusRowOptions {
  /** See instructionHeadline. */
  sentTo: string;
  /** Show the detail in the secondary colour under a headline (Show agent); false keeps it primary. */
  detailDim: boolean;
}

/**
 * Rows for a card's status step: headline (amber), the words in quotes, the bridge's detail
 * (always, wrapped at the card's row size), and for a handoff that nothing left the glasses.
 */
export function instructionStatusRows(r: InstructionRecord, opts: StatusRowOptions): InfoRow[] {
  const rows: InfoRow[] = [];
  const headline = instructionHeadline(r.state, opts.sentTo);
  // A state this Lens does not know is not a failure: say what the bridge said, plainly.
  if (headline) rows.push({ text: headline, accent: true });
  rows.push({ text: "“" + r.text + "”" });
  if (r.detail) rows.push({ text: r.detail, dim: opts.detailDim && !!headline });
  else if (!headline) rows.push({ text: "Bridge status: " + r.state });
  if (r.state === "handoff") rows.push({ text: "Nothing left the glasses", dim: true });
  return rows;
}
