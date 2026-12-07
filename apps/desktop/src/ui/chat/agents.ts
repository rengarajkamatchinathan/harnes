// Pure helpers for the live agent panel (`● N agents`) and subagent report cards.
import type { SubagentView } from "../../state/sessionModel";
import { toolActivity } from "./toolInfo";

/** What the agent is doing now, as one short line ("Reading src/lib.rs"). */
export function agentLabel(s: SubagentView): string {
  if (s.status === "cancelled") return "Stopped";
  if (s.status === "failed" || s.status === "unknown") return s.summary ? `Failed: ${firstLine(s.summary)}` : "Failed";
  if (s.status === "completed") return "Finished";
  switch (s.phase) {
    case "queued":
      return "Queued · waiting for a free slot";
    case "waiting":
      return "Waiting for its own subagents";
    case "tool": {
      const what = s.tool ? toolActivity(s.tool) : "Working";
      return s.label ? `${what} · ${s.label}` : what;
    }
    default:
      return "Thinking";
  }
}

/** Agents still working (the chip's count). */
export function activeAgents(all: Iterable<SubagentView>): SubagentView[] {
  return [...all].filter((s) => s.status === "running");
}

/** "1:05" from milliseconds. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "3m 8s" (Claude's agent map), "42s" under a minute. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** "150.8k" / "1.2M" / "940". */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.max(0, Math.round(n)));
}

/** How long it has run (or ran), at `now`. */
export function agentElapsed(s: SubagentView, now: number): number {
  return s.durationMs ?? (s.phase === "queued" ? 0 : (s.endedAt ?? now) - s.startedAt);
}

/** "3m 8s · 150.8k tokens" (tool count until token usage is known). */
export function agentMeta(s: SubagentView, now = Date.now()): string {
  const work = s.tokens > 0 ? `${formatTokens(s.tokens)} tokens` : `${s.toolUses} ${s.toolUses === 1 ? "tool" : "tools"}`;
  return `${duration(agentElapsed(s, now))} · ${work}`;
}

export interface AgentNode {
  agent: SubagentView;
  children: AgentNode[];
}

/** Agents as a tree under the session `rootId` (nested agents under the agent that
 * started them), in start order. An agent whose parent isn't listed hangs at the top. */
export function agentTree(all: Iterable<SubagentView>, rootId: string): AgentNode[] {
  const list = [...all];
  const nodes = new Map(list.map((s) => [s.childSessionId, { agent: s, children: [] as AgentNode[] }]));
  const top: AgentNode[] = [];
  for (const s of list) {
    const node = nodes.get(s.childSessionId)!;
    const parent = s.parentSessionId && s.parentSessionId !== rootId ? nodes.get(s.parentSessionId) : undefined;
    (parent ? parent.children : top).push(node);
  }
  return top;
}

const firstLine = (t: string) => {
  const l = t.trim().split("\n")[0] ?? "";
  return l.length > 80 ? `${l.slice(0, 79)}…` : l;
};

export interface SubagentReport {
  agent: string;
  description: string;
  sessionId: string;
  /** `done` | `failed` | `cancelled`. */
  status: string;
  text: string;
}

/** The `<subagent …>…</subagent>` report the daemon steers into the parent (a synthetic
 * message), or null for any other notice. */
export function parseSubagentReport(text: string): SubagentReport | null {
  const m = /^\s*<subagent\s+([^>]*)>([\s\S]*?)<\/subagent>/.exec(text);
  if (!m) return null;
  const attrs: Record<string, string> = {};
  for (const a of m[1].matchAll(/([a-z_]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
  if (!attrs.name) return null;
  return { agent: attrs.name, description: attrs.description ?? "", sessionId: attrs.session ?? "", status: attrs.status ?? "done", text: m[2].trim() };
}
