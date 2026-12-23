// The Code-session mascot's rules (ui/code/mascotBrain.ts) and the penguin's props.
import { describe, expect, it } from "vitest";
import { ACTION_MS, agentMood, ambient, BIG_ACTIONS, DOZE_MS, FIDGETS, idleGap, idleStage, LONG_TASK_MS, pickIdleAction, REST_MS, RESTLESS_MS, toolProp, type IdleAction } from "../src/ui/code/mascotBrain";
import { ANCHORS, PALETTE, placeProp, PROPS, type PropId } from "../src/ui/code/mascots";
import { emptyModel, type MessageView, type SessionModel } from "../src/state/sessionModel";

const model = (patch: Partial<SessionModel> = {}): SessionModel => ({ ...emptyModel("s1"), ...patch });
const msg = (role: "user" | "assistant", parts: Partial<MessageView["parts"][number]>[] = []): MessageView => ({
  id: `m${Math.random()}`,
  role,
  parentId: null,
  turnId: null,
  model: null,
  createdAt: "",
  parts: parts.map((p, i) => ({ id: `p${i}`, kind: "text", text: "", json: "", final: null, streaming: false, ...p })),
  rev: 0,
});

describe("toolProp", () => {
  it("maps tool names to props", () => {
    expect(toolProp("web_search")).toBe("globe");
    expect(toolProp("WebFetch")).toBe("globe");
    expect(toolProp("edit_file")).toBe("pencil");
    expect(toolProp("Write")).toBe("pencil");
    expect(toolProp("grep")).toBe("magnifier");
    expect(toolProp("read_file")).toBe("magnifier");
    expect(toolProp("bash")).toBe("hammer");
    expect(toolProp("something_else")).toBe("hammer");
  });
});

describe("agentMood", () => {
  const now = 1_000_000;
  it("is idle when nothing runs", () => {
    expect(agentMood(model(), null, now)).toEqual({ kind: "idle" });
  });
  it("puts a waiting approval first", () => {
    const asks = new Map([["a1", {} as never]]);
    expect(agentMood(model({ status: "running", asks }), now, now)).toEqual({ kind: "ask" });
    expect(agentMood(model({ status: "awaiting_ask" }), null, now)).toEqual({ kind: "ask" });
  });
  it("juggles on long turns", () => {
    expect(agentMood(model({ status: "running" }), now - LONG_TASK_MS - 1, now)).toEqual({ kind: "long" });
  });
  it("holds the running tool's prop", () => {
    const tools = new Map([
      ["c1", { callId: "c1", name: "grep", resource: null, outcome: "ok" as const, error: null, progress: null, resultPartId: null }],
      ["c2", { callId: "c2", name: "bash", resource: null, outcome: null, error: null, progress: null, resultPartId: null }],
    ]);
    expect(agentMood(model({ status: "running", tools }), now, now)).toEqual({ kind: "tool", prop: "hammer" });
  });
  it("thinks while reasoning streams or before any reply, writes while text streams", () => {
    expect(agentMood(model({ status: "running", messages: [msg("user")] }), now, now)).toEqual({ kind: "think" });
    expect(agentMood(model({ status: "running", messages: [msg("assistant", [{ kind: "reasoning", streaming: true }])] }), now, now)).toEqual({ kind: "think" });
    expect(agentMood(model({ status: "running", messages: [msg("assistant", [{ kind: "text", streaming: true }])] }), now, now)).toEqual({ kind: "write" });
  });
});

describe("ambient", () => {
  it("wears a nightcap and droops late at night", () => {
    const a = ambient(new Date(2026, 5, 10, 23, 30), null);
    expect(a.hat).toBe("nightcap");
    expect(a.droopy).toBe(true);
  });
  it("has coffee in the morning", () => {
    const a = ambient(new Date(2026, 5, 10, 8, 0), null);
    expect(a.coffee).toBe(true);
    expect(a.hat).toBeNull();
  });
  it("wears a Santa hat from 20 December", () => {
    expect(ambient(new Date(2026, 11, 19, 12), null).hat).toBeNull();
    expect(ambient(new Date(2026, 11, 24, 12), null).hat).toBe("santa");
  });
  it("lights a diya around Diwali", () => {
    expect(ambient(new Date(2026, 10, 8, 12), null).diya).toBe(true);
    expect(ambient(new Date(2026, 10, 10, 12), null).diya).toBe(true);
    expect(ambient(new Date(2026, 10, 12, 12), null).diya).toBe(false);
  });
  it("wears a party hat on New Year's Day and on its anniversary", () => {
    expect(ambient(new Date(2027, 0, 1, 12), null).hat).toBe("party");
    expect(ambient(new Date(2027, 2, 15, 12), "2026-03-15").hat).toBe("party");
    expect(ambient(new Date(2026, 2, 15, 12), "2026-03-15").hat).toBeNull();
  });
});

describe("penguin props", () => {
  it("use only known colours", () => {
    for (const [id, p] of Object.entries(PROPS)) for (const row of p.grid) for (const c of row) expect(c === "." || c in PALETTE, `${id}: ${c}`).toBe(true);
  });
  it("sit hats on the head and keep held and ground props inside the sprite box", () => {
    const hat = placeProp(ANCHORS, "santa");
    expect(hat.y + PROPS.santa.grid.length - 1).toBe(ANCHORS.top);
    for (const id of Object.keys(PROPS) as PropId[]) {
      const at = placeProp(ANCHORS, id);
      const w = Math.max(...PROPS[id].grid.map((r) => r.length));
      if (PROPS[id].slot === "bubble" || PROPS[id].slot === "hat") continue;
      expect(at.x, id).toBeGreaterThanOrEqual(0);
      expect(at.x + w, id).toBeLessThanOrEqual(ANCHORS.size + 2);
      expect(at.y + PROPS[id].grid.length, id).toBeLessThanOrEqual(ANCHORS.size);
    }
  });
});

describe("idle ladder", () => {
  it("rests for the first 30 s after appearing and after any activity", () => {
    expect(idleStage(REST_MS - 1, 10 * 60_000)).toBe("rest");
    expect(idleStage(60_000, REST_MS - 1)).toBe("rest");
    expect(idleStage(REST_MS, REST_MS)).toBe("fidget");
    expect(idleStage(RESTLESS_MS, RESTLESS_MS)).toBe("restless");
    expect(idleStage(DOZE_MS, DOZE_MS)).toBe("doze");
  });
  it("does nothing while resting, dozing or Still", () => {
    expect(pickIdleAction("rest", "lively", null)).toBeNull();
    expect(pickIdleAction("doze", "lively", null)).toBeNull();
    expect(pickIdleAction("restless", "still", null)).toBeNull();
  });
  it("only fidgets early on and in Calm; Lively gets the big actions when restless", () => {
    const fidgets = new Set<IdleAction>(FIDGETS);
    for (let i = 0; i < 200; i++) {
      expect(fidgets.has(pickIdleAction("fidget", "lively", null)!)).toBe(true);
      expect(fidgets.has(pickIdleAction("restless", "calm", null)!)).toBe(true);
    }
    const seen = new Set<IdleAction>();
    for (let i = 0; i < 2000; i++) seen.add(pickIdleAction("restless", "lively", null)!);
    for (const a of BIG_ACTIONS) expect(seen.has(a), a).toBe(true);
  });
  it("skips the headphone and board fidgets when the pet doesn't wear them", () => {
    const seen = new Set<IdleAction>();
    for (let i = 0; i < 500; i++) seen.add(pickIdleAction("fidget", "lively", null, Math.random, { ears: "none", board: "none" })!);
    for (const a of ["headphones", "peer", "polish"] as const) expect(seen.has(a), a).toBe(false);
    const worn = new Set<IdleAction>();
    for (let i = 0; i < 500; i++) worn.add(pickIdleAction("fidget", "lively", null, Math.random, { ears: "headphones", board: "teal" })!);
    for (const a of FIDGETS) expect(worn.has(a), a).toBe(true);
  });
  it("never repeats the last action", () => {
    let last: IdleAction | null = null;
    for (let i = 0; i < 500; i++) {
      const a = pickIdleAction("restless", "lively", last);
      expect(a).not.toBe(last);
      last = a;
    }
  });
  it("waits 20–45 s between actions and keeps fidgets short", () => {
    expect(idleGap(() => 0)).toBe(20_000);
    expect(idleGap(() => 0.999999)).toBeLessThanOrEqual(45_000);
    for (const a of FIDGETS) expect(ACTION_MS[a], a).toBeGreaterThanOrEqual(1500), expect(ACTION_MS[a], a).toBeLessThanOrEqual(3000);
  });
});
