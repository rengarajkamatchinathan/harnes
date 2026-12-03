// What the Code-session mascot should be doing, worked out from the session and the clock.
// Pure (no React, no timers) so the rules are unit-tested; ComposerMascot.tsx turns them into
// poses and motion.
import { isBusy, type SessionModel } from "../../state/sessionModel";
import type { PropId } from "./mascots";

/** A turn running longer than this counts as a long task (juggling). */
export const LONG_TASK_MS = 2 * 60_000;

export type Mood =
  | { kind: "idle" }
  /** An approval or question is waiting on the user. */
  | { kind: "ask" }
  | { kind: "long" }
  | { kind: "think" }
  | { kind: "tool"; prop: PropId }
  | { kind: "write" };

/** The prop the mascot holds while a tool runs, from the tool's name. */
export function toolProp(name: string): PropId {
  const n = name.toLowerCase();
  if (/web|fetch|browser|http|url/.test(n)) return "globe";
  if (/edit|write|patch|replace|create|apply|notebook/.test(n)) return "pencil";
  if (/grep|glob|search|find|read|list|\bls\b|view|open/.test(n)) return "magnifier";
  return "hammer";
}

export function agentMood(m: SessionModel, busySince: number | null, now: number): Mood {
  if (m.asks.size > 0 || m.status === "awaiting_ask") return { kind: "ask" };
  if (!isBusy(m)) return { kind: "idle" };
  if (busySince != null && now - busySince > LONG_TASK_MS) return { kind: "long" };
  // The newest tool call still without an outcome is the one running now.
  let running: string | null = null;
  for (const t of m.tools.values()) running = t.outcome ? null : t.name;
  if (running) return { kind: "tool", prop: toolProp(running) };
  const last = m.messages[m.messages.length - 1];
  const streaming = last?.role === "assistant" ? last.parts.find((p) => p.streaming) : undefined;
  if (streaming?.kind === "reasoning") return { kind: "think" };
  if (streaming) return { kind: "write" };
  return m.activity === "thinking" || !last || last.role === "user" ? { kind: "think" } : { kind: "write" };
}

export interface Ambient {
  hat: "santa" | "party" | "nightcap" | null;
  /** Held when nothing else is (mornings). */
  coffee: boolean;
  /** Late night: eyes half shut. */
  droopy: boolean;
  /** A diya beside the mascot around Diwali. */
  diya: boolean;
}

/** Diwali (Lakshmi Puja) dates; the diya shows for two days either side. */
const DIWALI = ["2025-10-20", "2026-11-08", "2027-10-29", "2028-10-17", "2029-11-05", "2030-10-26", "2031-11-14", "2032-11-02"];
const DAY = 86_400_000;

/** Time-of-day and seasonal extras. `since` is when the mascot first appeared (anniversary). */
export function ambient(now: Date, since: string | null): Ambient {
  const h = now.getHours();
  const night = h >= 23 || h < 5;
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diya = DIWALI.some((d) => {
    const [y, mo, da] = d.split("-").map(Number);
    return Math.abs(new Date(y, mo - 1, da).getTime() - midnight) <= 2 * DAY;
  });
  const s = since ? new Date(since) : null;
  const anniversary = !!s && !Number.isNaN(s.getTime()) && s.getFullYear() < now.getFullYear() && s.getMonth() === now.getMonth() && s.getDate() === now.getDate();
  const newYear = now.getMonth() === 0 && now.getDate() === 1;
  const christmas = now.getMonth() === 11 && now.getDate() >= 20;
  return {
    hat: christmas ? "santa" : newYear || anniversary ? "party" : night ? "nightcap" : null,
    coffee: h >= 6 && h < 10,
    droopy: night,
    diya,
  };
}
