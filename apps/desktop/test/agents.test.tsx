import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { SessionEvent, SessionEventEnvelope } from "@genie/protocol";
import { createMockPlatform } from "../src/platform/mock";
import { App } from "../src/state/app";
import { applyEvent, emptyModel, loadSnapshot, setSubagents, type SubagentView } from "../src/state/sessionModel";
import { AppContext } from "../src/ui/context";
import { activeAgents, agentLabel, agentMeta, agentTree, clock, duration, formatTokens, parseSubagentReport } from "../src/ui/chat/agents";
import { AgentMap } from "../src/ui/chat/AgentMap";
import { AgentsChip } from "../src/ui/chat/AgentsChip";

const T0 = Date.parse("2026-01-01T00:00:00Z");
let seq = 0;
const env = (event: SessionEvent, at = 0, durable = true): SessionEventEnvelope => ({ session_id: "p", ts: new Date(T0 + at).toISOString(), turn_id: "t1", event, ...(durable ? { seq: ++seq } : { ref_seq: seq }) });
const progress = (phase: "thinking" | "tool" | "queued" | "waiting", extra: Record<string, unknown> = {}) =>
  ({ type: "subagent.progress", child_session_id: "c1", phase, tool_uses: 0, tokens: 0, cost: { usd: 0 }, elapsed_ms: 0, ...extra }) as SessionEvent;

function model() {
  const m = emptyModel("p");
  loadSnapshot(m, { session: { session_id: "p", kind: "code", mode: "default", model: "m", head_seq: 0, status: "idle", created_at: "", updated_at: "" }, path: [], siblings: {} });
  return m;
}

describe("subagent progress in the session model", () => {
  it("tracks a foreground agent from start through progress to its end", () => {
    const m = model();
    applyEvent(m, env({ type: "subagent.started", child_session_id: "c1", agent: "explore", description: "Audit auth", background: false, call_id: "call_1" }));
    let s = m.subagents.get("c1")!;
    expect(s).toMatchObject({ status: "running", background: false, callId: "call_1", phase: "thinking", startedAt: T0 });

    applyEvent(m, env(progress("tool", { tool: "read", label: "src/auth.ts", tool_uses: 1, tokens: 900, cost: { usd: 0.02 }, elapsed_ms: 4000 }), 4000, false));
    s = m.subagents.get("c1")!;
    expect(s).toMatchObject({ phase: "tool", tool: "read", label: "src/auth.ts", toolUses: 1, tokens: 900, costUsd: 0.02, startedAt: T0 });
    expect(agentLabel(s)).toContain("src/auth.ts");

    // Ctrl+B: progress now says background; the call id is no longer usable.
    applyEvent(m, env(progress("thinking", { tool_uses: 1, background: true, elapsed_ms: 5000 }), 5000, false));
    expect(m.subagents.get("c1")).toMatchObject({ background: true, callId: null, phase: "thinking" });

    applyEvent(m, env({ type: "subagent.ended", child_session_id: "c1", status: "completed", cost: { usd: 0.05 }, tool_uses: 3, duration_ms: 9000 }, 9000));
    s = m.subagents.get("c1")!;
    expect(s).toMatchObject({ status: "completed", toolUses: 3, durationMs: 9000, endedAt: T0 + 9000, costUsd: 0.05 });
    // Progress after the end is ignored.
    expect(applyEvent(m, env(progress("tool", { tool_uses: 9 }), 9500, false))).toBe(false);
  });

  it("keeps a live agent's timer when the agent map merges a lagging snapshot", () => {
    const m = model();
    applyEvent(m, env({ type: "subagent.started", child_session_id: "c1", agent: "explore", description: "Research", background: false, call_id: "call_1" }));
    applyEvent(m, env(progress("thinking", { elapsed_ms: 4000 }), 4000, false));
    // Opened 60s in: the snapshot's elapsed_ms is still the last event's (4s).
    const snap = { child_session_id: "c1", agent: "explore", description: "Research", background: false, call_id: "call_1", progress: { child_session_id: "c1", phase: "thinking" as const, tool_uses: 0, tokens: 0, cost: { usd: 0 }, elapsed_ms: 4000 } };
    const nested = { child_session_id: "c9", parent_session_id: "c1", agent: "explore", description: "Nested", background: true };
    setSubagents(m, [snap, nested], T0 + 60_000, true);
    expect(m.subagents.get("c1")).toMatchObject({ startedAt: T0, status: "running" });
    expect(agentMeta(m.subagents.get("c1")!, T0 + 60_000)).toMatch(/^1m 0s/);
    expect(m.subagents.get("c9")).toMatchObject({ parentSessionId: "c1" });
    // Without merge (a reload) the snapshot wins.
    setSubagents(m, [snap], T0 + 60_000);
    expect(m.subagents.get("c1")!.startedAt).toBe(T0 + 56_000);
  });

  it("rebuilds running agents from the session.get snapshot", () => {
    const m = emptyModel("p");
    loadSnapshot(m, {
      session: { session_id: "p", kind: "code", mode: "default", model: "m", head_seq: 0, status: "idle", created_at: "", updated_at: "" },
      path: [],
      siblings: {},
      subagents: [
        { child_session_id: "c1", agent: "explore", description: "Audit auth", background: true, progress: { child_session_id: "c1", phase: "tool", tool: "grep", label: "token", tool_uses: 2, tokens: 10, cost: { usd: 0 }, elapsed_ms: 3000 } },
        { child_session_id: "c2", agent: "review", description: "Check tests", background: false, call_id: "call_9" },
        { child_session_id: "c3", parent_session_id: "c1", status: "completed", agent: "explore", description: "Nested", background: true, progress: { child_session_id: "c3", phase: "thinking", tool_uses: 4, tokens: 150_800, cost: { usd: 0 }, elapsed_ms: 188_000 } },
      ],
    });
    // Ended agents come back too, with their final numbers (the agent map's history).
    expect(m.subagents.get("c3")).toMatchObject({ status: "completed", parentSessionId: "c1", toolUses: 4, tokens: 150_800, durationMs: 188_000, callId: null });
    expect(m.subagents.get("c1")).toMatchObject({ status: "running", phase: "tool", tool: "grep", toolUses: 2 });
    expect(m.subagents.get("c2")).toMatchObject({ background: false, callId: "call_9", phase: "thinking" });
    expect(activeAgents(m.subagents.values())).toHaveLength(2);
  });
});

describe("agent list helpers", () => {
  const base: SubagentView = { childSessionId: "c", parentSessionId: "p", agent: "explore", description: "d", status: "running", costUsd: 0, summary: null, background: true, callId: null, phase: "thinking", tool: null, label: null, toolUses: 0, tokens: 0, startedAt: 0, endedAt: null, durationMs: null };

  it("labels what an agent is doing", () => {
    expect(agentLabel(base)).toBe("Thinking");
    expect(agentLabel({ ...base, phase: "queued" })).toMatch(/Queued/);
    expect(agentLabel({ ...base, phase: "waiting" })).toMatch(/its own subagents/);
    expect(agentLabel({ ...base, status: "cancelled" })).toBe("Stopped");
    expect(agentLabel({ ...base, status: "failed", summary: "boom\nmore" })).toBe("Failed: boom");
  });

  it("formats time, tokens and meta like Claude's agent map", () => {
    expect(clock(65_000)).toBe("1:05");
    expect(duration(42_000)).toBe("42s");
    expect(duration(188_000)).toBe("3m 8s");
    expect(formatTokens(150_800)).toBe("150.8k");
    expect(formatTokens(1_250_000)).toBe("1.3M");
    expect(formatTokens(940)).toBe("940");
    expect(agentMeta({ ...base, status: "completed", durationMs: 188_000, tokens: 150_800 })).toBe("3m 8s · 150.8k tokens");
    expect(agentMeta({ ...base, toolUses: 1, startedAt: 0 }, 5_000)).toBe("5s · 1 tool");
  });

  it("builds the tree: nested agents under the agent that started them", () => {
    const a = { ...base, childSessionId: "a" };
    const b = { ...base, childSessionId: "b" };
    const a1 = { ...base, childSessionId: "a1", parentSessionId: "a" };
    const orphan = { ...base, childSessionId: "o", parentSessionId: "gone" };
    const tree = agentTree([a, a1, b, orphan], "p");
    expect(tree.map((n) => n.agent.childSessionId)).toEqual(["a", "b", "o"]);
    expect(tree[0].children.map((n) => n.agent.childSessionId)).toEqual(["a1"]);
  });

  it("parses the steered report envelope", () => {
    const r = parseSubagentReport('<subagent name="explore" description="Audit auth" session="ses_1" status="done">All good.\n- one thing</subagent>\nSent automatically because the subagent finished; it is not a new message from the user.');
    expect(r).toEqual({ agent: "explore", description: "Audit auth", sessionId: "ses_1", status: "done", text: "All good.\n- one thing" });
    expect(parseSubagentReport("<system-update>other notice</system-update>")).toBeNull();
  });

  it("renders the chip and the agent map", async () => {
    const app = new App(createMockPlatform({ tickMs: 0 }));
    await app.start();
    // A store with no session behind it: the map renders from its model alone.
    const id = "ses_map";
    const store = app.session(id);
    const done = { ...base, childSessionId: "a", parentSessionId: id, description: "Research flows", status: "completed" as const, durationMs: 188_000, tokens: 150_800 };
    const live = { ...base, childSessionId: "b", parentSessionId: id, description: "Explore harness", background: false, callId: "call_1", phase: "tool" as const, tool: "read", label: "src/a.ts", startedAt: Date.now() };
    const nested = { ...base, childSessionId: "b1", parentSessionId: "b", description: "Nested look", status: "completed" as const, durationMs: 4_000 };
    store.model.subagents = new Map([done, live, nested].map((s) => [s.childSessionId, s]));
    const html = renderToStaticMarkup(
      <AppContext.Provider value={app}>
        <AgentsChip store={store} />
        <AgentMap store={store} onClose={() => {}} />
      </AppContext.Provider>,
    );
    expect(html).toContain("1 agent<"); // one running
    expect(html).toContain("Agent map");
    expect(html).toContain("3 agents · click an agent for details");
    expect(html).toContain("Research flows");
    expect(html).toContain("3m 8s · 150.8k tokens");
    expect(html).toContain("src/a.ts");
    expect(html).toContain("Run in background");
    expect(html).toContain("Nested look");
    expect(html.match(/agent-map__branch/g)).toHaveLength(2); // the session's, and b's

    // All ended: the chip stays, grey, "0 agents".
    store.model.subagents = new Map([done].map((s) => [s.childSessionId, s]));
    const chip = renderToStaticMarkup(
      <AppContext.Provider value={app}>
        <AgentsChip store={store} />
      </AppContext.Provider>,
    );
    expect(chip).toContain("0 agents");
    expect(chip).not.toContain("is-live");
  });
});
