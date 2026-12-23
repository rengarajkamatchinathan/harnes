import { describe, expect, it } from "vitest";
import { editsByTurn, editsOf, mergeEdits } from "../src/ui/code/turnEdits";
import type { MessageView, SessionModel } from "../src/state/sessionModel";

describe("edits from tool results", () => {
  it("reads the engine's counts", () => {
    expect(editsOf("edit", { path: "a.ts" }, "Edited a.ts (+3 −1).\n--- a/a.ts")).toEqual([{ path: "a.ts", added: 3, removed: 1, created: false, deleted: false }]);
    expect(editsOf("write", { path: "b.md" }, "Created b.md (12 lines).")).toEqual([{ path: "b.md", added: 12, removed: 0, created: true, deleted: false }]);
    expect(editsOf("write", {}, "Overwrote README.md (40 lines, +40 −38).")[0]).toMatchObject({ path: "README.md", added: 40, removed: 38 });
  });
  it("lists every file of a patch", () => {
    const r = "Applied the patch:\n  M src/x.ts (+2 −1)\n  A src/new.ts\n  D old.ts";
    expect(editsOf("apply_patch", {}, r).map((f) => [f.path, f.added, f.removed, f.created, f.deleted])).toEqual([
      ["src/x.ts", 2, 1, false, false],
      ["src/new.ts", 0, 0, true, false],
      ["old.ts", 0, 0, false, true],
    ]);
  });
  it("falls back to the input", () => {
    expect(editsOf("edit", { path: "c.ts", old_string: "a\nb", new_string: "a\nb\nc" }, "Edited c.ts")[0]).toMatchObject({ path: "c.ts", added: 3, removed: 2 });
    expect(editsOf("read", { path: "c.ts" }, "…")).toEqual([]);
  });
  it("adds up edits of the same file", () => {
    const m = mergeEdits([
      { path: "a", added: 2, removed: 1, created: true, deleted: false },
      { path: "a", added: 1, removed: 0, created: false, deleted: false },
    ]);
    expect(m).toEqual([{ path: "a", added: 3, removed: 1, created: true, deleted: false }]);
  });
});

describe("edits by turn", () => {
  const user = (id: string): MessageView => ({ id, role: "user", parentId: null, turnId: null, model: null, createdAt: "", parts: [], rev: 0 });
  const call = (id: string, name: string, input: unknown): MessageView => ({
    id,
    role: "assistant",
    parentId: null,
    turnId: null,
    model: null,
    createdAt: "",
    rev: 0,
    parts: [{ id: `${id}:p`, kind: "tool_call", text: "", json: "", streaming: false, final: { type: "tool_call", id: `${id}:p`, call_id: `c-${id}`, name, input } } as never],
  });
  const result = (id: string, callId: string, text: string): MessageView => ({
    id,
    role: "tool" as never,
    parentId: null,
    turnId: null,
    model: null,
    createdAt: "",
    rev: 0,
    parts: [{ id: `r-${callId}`, kind: "tool_result", text: "", json: "", streaming: false, final: { type: "tool_result", id: `r-${callId}`, call_id: callId, content: text } } as never],
  });
  const reply = (id: string): MessageView => ({ id, role: "assistant", parentId: null, turnId: null, model: null, createdAt: "", rev: 0, parts: [] });

  it("keys each editing turn by its last reply, with the user message to restore to", () => {
    const messages = [user("u1"), reply("a0"), user("u2"), call("a1", "edit", { path: "README.md" }), result("t1", "c-a1", "Edited README.md (+40 −38)."), reply("a2"), user("u3"), call("a3", "edit", { path: "x" }), result("t3", "c-a3", "Edited x (+1 −1).")];
    const tools = new Map([
      ["c-a1", { outcome: "ok", resultPartId: "r-c-a1" }],
      ["c-a3", { outcome: "error", resultPartId: "r-c-a3" }],
    ]) as unknown as SessionModel["tools"];
    const by = editsByTurn({ messages, tools });
    expect([...by.keys()]).toEqual(["a2"]);
    expect(by.get("a2")).toMatchObject({ userMessageId: "u2", added: 40, removed: 38, files: [{ path: "README.md" }] });
  });
});
