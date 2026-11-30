// Settings → Models → Model logs: reading recorded wire bodies and streams per protocol,
// grouping calls by chat and turn, and the `model_logs.*` round trip on the mock engine.
import { describe, expect, it } from "vitest";
import type { ModelLogSummary } from "@genie/protocol";
import { createMockPlatform } from "../src/platform/mock";
import { App } from "../src/state/app";
import { assembleResponse, groupBySession, isIssue, parseRequest, sectionKind, type CallRecord } from "../src/state/modelLogs";

describe("parseRequest", () => {
  it("prefers the engine's prompt sections and splits an Anthropic body", () => {
    const r = parseRequest({
      protocol: "anthropic_messages",
      tag: { purpose: "turn", sections: [{ key: "system", text: "base" }, { key: "memory:global", text: "<memory/>" }, { key: "env", text: "<env/>" }] },
      request_body: JSON.stringify({
        model: "m",
        max_tokens: 100,
        system: [{ type: "text", text: "base" }],
        tools: [{ name: "shell", description: "Run", input_schema: {} }],
        messages: [
          { role: "user", content: "hi" },
          { role: "assistant", content: [{ type: "text", text: "ok" }, { type: "tool_use", name: "shell", input: { command: "ls" } }] },
          { role: "user", content: [{ type: "tool_result", content: "a.txt" }] },
        ],
      }),
    });
    expect(r.system.map((s) => sectionKind(s.key))).toEqual(["system", "memory", "context"]);
    expect(r.tools.map((t) => t.name)).toEqual(["shell"]);
    expect(r.messages.map((m) => m.kinds)).toEqual(["text", "text + tool_use · shell", "tool_result"]);
    expect(r.params).toContainEqual(["max_tokens", "100"]);
    expect(r.params.some(([k]) => k === "messages" || k === "model")).toBe(false);
  });

  it("reads OpenAI chat and Gemini bodies", () => {
    const chat = parseRequest({
      protocol: "openai_chat",
      request_body: JSON.stringify({
        messages: [
          { role: "system", content: "sys" },
          { role: "assistant", content: null, tool_calls: [{ function: { name: "read", arguments: "{}" } }] },
          { role: "tool", content: "done" },
        ],
        tools: [{ type: "function", function: { name: "read", description: "Read a file" } }],
      }),
    });
    expect(chat.system).toEqual([{ key: "system", text: "sys" }]);
    expect(chat.messages.map((m) => m.kinds)).toEqual(["tool_use · read", "tool_result"]);
    expect(chat.tools[0]).toMatchObject({ name: "read", description: "Read a file" });

    const gem = parseRequest({
      protocol: "gemini",
      request_body: JSON.stringify({ systemInstruction: { parts: [{ text: "be brief" }] }, contents: [{ role: "user", parts: [{ text: "hi" }] }], tools: [{ functionDeclarations: [{ name: "f" }] }] }),
    });
    expect(gem.system[0].text).toBe("be brief");
    expect(gem.messages[0]).toMatchObject({ role: "user", text: "hi" });
    expect(gem.tools.map((t) => t.name)).toEqual(["f"]);
  });

  it("survives a body that is not JSON", () => {
    expect(parseRequest({ protocol: "anthropic_messages", request_body: "<html>" }).messages).toEqual([]);
  });
});

describe("assembleResponse", () => {
  const f = (data: object) => ({ t_ms: 0, data: JSON.stringify(data) });
  it("rebuilds text, thinking and tool calls from an Anthropic stream", () => {
    const out = assembleResponse({
      protocol: "anthropic_messages",
      frames: [
        f({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hmm" } }),
        f({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hel" } }),
        f({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "lo" } }),
        f({ type: "content_block_start", index: 2, content_block: { type: "tool_use", name: "shell" } }),
        f({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"a":' } }),
        f({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "1}" } }),
      ],
    });
    expect(out).toEqual({ thinking: "hmm", text: "Hello", toolCalls: [{ name: "shell", input: '{"a":1}' }] });
  });

  it("rebuilds OpenAI chat deltas and ignores [DONE]", () => {
    const out = assembleResponse({
      protocol: "openai_chat",
      frames: [f({ choices: [{ delta: { content: "a" } }] }), f({ choices: [{ delta: { content: "b", tool_calls: [{ index: 0, function: { name: "x", arguments: "{}" } }] } }] }), { t_ms: 1, data: "[DONE]" }],
    });
    expect(out.text).toBe("ab");
    expect(out.toolCalls).toEqual([{ name: "x", input: "{}" }]);
  });
});

describe("groupBySession", () => {
  const s = (id: string, session: string | null, turn: string, step: number, started: number): ModelLogSummary => ({
    id,
    started_ms: started,
    session_id: session,
    turn_id: turn,
    step,
    purpose: "turn",
    provider: "p",
    protocol: "anthropic_messages",
    model: "m",
    total_ms: 1,
    bytes: 1,
  });
  it("numbers turns oldest-first within each chat and counts calls per turn", () => {
    // newest first, as the daemon returns them
    const g = groupBySession([s("c4", "A", "t2", 1, 40), s("c3", "B", "u1", 1, 30), s("c2", "A", "t1", 2, 20), s("c1", "A", "t1", 1, 10)]);
    expect(g.map((x) => x.sessionId)).toEqual(["A", "B"]);
    expect(g[0].calls.map((c) => [c.id, c.turnNo, c.callsInTurn])).toEqual([
      ["c4", 2, 1],
      ["c2", 1, 2],
      ["c1", 1, 2],
    ]);
  });

  it("flags retried, failed and cancelled calls as issues", () => {
    expect(isIssue({ retries: 1 })).toBe(true);
    expect(isIssue({ error: "x" })).toBe(true);
    expect(isIssue({ cancelled: true })).toBe(true);
    expect(isIssue({ retries: 0 })).toBe(false);
  });
});

describe("model_logs.* on the mock engine", () => {
  it("lists, opens and clears recorded calls; recording follows modelLogs.enabled", async () => {
    const app = new App(createMockPlatform({ tickMs: 0, reply: () => "hello" }));
    await app.start();
    let list = await app.client.model_logs.list({});
    expect(list.recording).toBe(false);
    await app.client.config.set({ key: "modelLogs.enabled", value: true, scope: "user", cwd: null });
    list = await app.client.model_logs.list({});
    expect(list.recording).toBe(true);
    expect(list.items.length).toBeGreaterThan(0);
    const issues = await app.client.model_logs.list({ issues_only: true });
    expect(issues.items.every((i) => (i.retries ?? 0) > 0 || i.error)).toBe(true);

    const rec = (await app.client.model_logs.get({ id: list.items[0].id })).record as CallRecord;
    const parsed = parseRequest(rec);
    expect(parsed.system.some((x) => sectionKind(x.key) === "memory")).toBe(true);
    expect(rec.request_headers.find(([k]) => k === "x-api-key")?.[1]).toBe("[REDACTED]");

    await app.client.model_logs.clear({});
    expect((await app.client.model_logs.list({})).total_count).toBe(0);
  });
});
