// The Code-session mascot's rules (ui/code/mascotBrain.ts) and the penguin's props.
import { describe, expect, it } from "vitest";
import { agentMood, ambient, LONG_TASK_MS, toolProp } from "../src/ui/code/mascotBrain";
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
