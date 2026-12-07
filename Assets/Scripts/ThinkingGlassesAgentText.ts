/**
 * ThinkingGlassesAgentText - the words shown about an agent: the short line in its
 * activity chip and the lines of its card. Built locally from observed events
 * (action, file, command); it never shows an agent's private reasoning.
 *
 * Expects: nothing (pure functions over AgentState).
 * Must not: touch the scene or hold state.
 */

import { AgentState } from "./ThinkingGlassesCityState";
import { basename } from "./ThinkingGlassesProtocol";

const CHIP_MAX_CHARS = 26;
const TITLE_MAX_CHARS = 60;

function clip(s: string, max: number): string {
  return s.length > max ? s.substring(0, max - 1) + "…" : s;
}

/** Keeps the end of a path (the file name matters more than the folders). */
function clipLeft(s: string, max: number): string {
  return s.length > max ? "…" + s.substring(s.length - max + 1) : s;
}

function runKind(detail: string): string {
  const d = (detail || "").toLowerCase();
  if (d.indexOf("failed:") === 0) return "A command failed";
  if (/\b(test|jest|vitest|pytest|mocha|playwright)\b/.test(d)) return "Running tests";
  if (/\b(build|tsc|compile|webpack|vite build)\b/.test(d)) return "Building";
  if (/\bgit\s+(push)\b/.test(d)) return "Pushing";
  if (/\bgit\s+(pull|fetch)\b/.test(d)) return "Pulling";
  if (/\bgit\s+commit\b/.test(d)) return "Committing";
  if (/\bgit\b/.test(d)) return "Using git";
  if (/\b(npm|pnpm|yarn|pip)\s+(i|install|add)\b/.test(d)) return "Installing";
  return "Running a command";
}

/** The chip above a figure: a few words, "" when there is nothing to say. */
export function activityPhrase(a: AgentState): string {
  if (a.handRaised) return "";
  if (a.done) return "";
  const file = a.file || basename(a.path);
  switch (a.action) {
    case "edit":
      return clip(file ? "Editing " + file : "Editing", CHIP_MAX_CHARS);
    case "read":
      return clip(file ? "Reading " + file : "Reading", CHIP_MAX_CHARS);
    case "run":
      return runKind(a.detail);
    case "think":
      return a.detail.indexOf("delegating") === 0 ? "Delegating" : "Working…";
    default:
      return a.role === "parent" ? "" : "Idle";
  }
}

function verb(action: string, past: boolean): string {
  if (action === "edit") return past ? "edited" : "Editing";
  if (action === "read") return past ? "read" : "Reading";
  if (action === "run") return past ? "ran" : "Running";
  return past ? "was working" : "Working";
}

/** One plain sentence about what the agent is doing now ("Editing web/src/Form.tsx"). */
export function agentSummary(a: AgentState): string {
  if (a.handRaised) return "Waiting for your answer";
  if (a.done) return a.outcome === "failed" ? "Stopped: failed" : a.outcome === "cancelled" ? "Stopped: cancelled" : "Finished";
  if (a.action === "idle") return "Idle";
  if (a.action === "run") return a.detail ? clip("Running: " + a.detail, 70) : "Running a command";
  if (a.action === "think") return a.detail ? clip(a.detail.charAt(0).toUpperCase() + a.detail.substring(1), 70) : "Working";
  const where = a.path || a.file;
  return where ? verb(a.action, false) + " " + clipLeft(where, 56) : verb(a.action, false);
}

/** What it was last seen doing, for an agent that is idle now; "" when nothing was observed. */
export function agentPastSummary(a: AgentState): string {
  if (a.action !== "idle" && !a.done) return "";
  if (a.lastAction === "idle") return "";
  if (a.lastAction === "run") return a.lastDetail ? clip("Last: ran " + a.lastDetail, 70) : "Last: ran a command";
  if (a.lastAction === "think") return "";
  return a.lastPath ? "Last: " + verb(a.lastAction, true) + " " + clipLeft(a.lastPath, 50) : "";
}

export function agentModelLine(a: AgentState): string {
  if (!a.model) return "Model unavailable";
  return a.modelScope === "session" ? a.model + " (session default)" : a.model;
}

export function agentTitle(a: AgentState): string {
  const name = a.task || a.label || (a.role === "parent" ? "Parent agent" : "Worker");
  return clip(name, TITLE_MAX_CHARS);
}

export function agentRoleLine(a: AgentState): string {
  return a.role === "parent" ? "Parent agent" : "Worker";
}

/** Title and rows of an agent's card. */
export function agentCardContent(a: AgentState): { title: string; rows: { text: string; accent?: boolean; dim?: boolean }[] } {
  const rows: { text: string; accent?: boolean; dim?: boolean }[] = [];
  rows.push({ text: agentRoleLine(a) + "  ·  " + agentModelLine(a), dim: true });
  rows.push({ text: agentSummary(a), accent: true });
  const past = agentPastSummary(a);
  if (past) rows.push({ text: past });
  if (a.task && a.label && a.task !== a.label) rows.push({ text: clip(a.label, 70), dim: true });
  return { title: agentTitle(a), rows: rows };
}
