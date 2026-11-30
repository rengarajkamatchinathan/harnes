// Model logs (Settings → Models → Model logs): turning a recorded call — the exact wire body
// and the raw SSE frames the executor kept — into the sections the detail page shows.
// Pure functions, one small reader per wire protocol; anything unrecognised still shows
// in the Raw tab.
import type { ModelLogSummary } from "@genie/protocol";

/** `genie_providers::traffic::CallRecord` as stored (`model_logs.get`). */
export interface CallRecord {
  id: string;
  started_ms: number;
  tag?: { session_id?: string; turn_id?: string; step?: number; purpose: string; sections?: { key: string; text: string }[] } | null;
  provider: string;
  protocol: string;
  model: string;
  url: string;
  request_headers: [string, string][];
  request_body: string;
  attempts: { at_ms: number; ms: number; status?: number; error?: string; error_body?: string }[];
  response_status?: number;
  response_headers: [string, string][];
  frames: { t_ms: number; event?: string; data: string }[];
  frames_truncated?: boolean;
  usage?: { input_total: number; non_cached_input: number; cache_read: number; cache_write_5m: number; cache_write_1h: number; output_total: number; reasoning?: number | null } | null;
  finish?: string | null;
  error?: string | null;
  cancelled?: boolean;
  ttft_ms?: number | null;
  total_ms: number;
}

export interface Block {
  /** `system`, `memory:global`, `env`, `file:GENIE.md`, … or a role for messages. */
  key: string;
  text: string;
}
export interface ToolEntry {
  name: string;
  description: string;
  chars: number;
}
export interface MessageEntry {
  role: string;
  /** `text`, `tool_use · shell`, `tool_result`, `image`, … joined. */
  kinds: string;
  text: string;
  chars: number;
}
export interface ParsedRequest {
  /** System prompt pieces: from the engine's tag when present, else from the body. */
  system: Block[];
  tools: ToolEntry[];
  messages: MessageEntry[];
  params: [string, string][];
}

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? (v as J) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));

/** Rough token count shown next to sections (≈ 4 chars per token). */
export const approxTokens = (chars: number) => Math.ceil(chars / 4);

function partText(p: unknown): { kind: string; text: string } {
  if (typeof p === "string") return { kind: "text", text: p };
  const o = obj(p);
  const type = str(o.type);
  // Anthropic / OpenAI chat parts
  if (type === "text" || type === "input_text" || type === "output_text") return { kind: "text", text: str(o.text) };
  if (type === "thinking" || type === "redacted_thinking") return { kind: "thinking", text: str(o.thinking ?? "") };
  if (type === "tool_use" || type === "server_tool_use") return { kind: `tool_use · ${str(o.name)}`, text: JSON.stringify(o.input ?? {}) };
  if (type === "tool_result" || type === "web_search_tool_result") {
    const c = o.content;
    return { kind: "tool_result", text: typeof c === "string" ? c : arr(c).map((x) => partText(x).text).join("\n") };
  }
  if (type === "image" || type === "image_url" || type === "input_image") return { kind: "image", text: "[image]" };
  if (type === "document" || type === "input_file") return { kind: "file", text: "[file]" };
  // Gemini parts
  if ("text" in o) return { kind: o.thought ? "thinking" : "text", text: str(o.text) };
  if ("functionCall" in o) {
    const f = obj(o.functionCall);
    return { kind: `tool_use · ${str(f.name)}`, text: JSON.stringify(f.args ?? {}) };
  }
  if ("functionResponse" in o) return { kind: "tool_result", text: JSON.stringify(obj(o.functionResponse).response ?? {}) };
  if ("inlineData" in o || "fileData" in o) return { kind: "image", text: "[media]" };
  return { kind: type || "part", text: JSON.stringify(o) };
}

function message(role: string, content: unknown): MessageEntry {
  const parts = typeof content === "string" ? [{ kind: "text", text: content }] : arr(content).map(partText);
  const kinds = [...new Set(parts.map((p) => p.kind))].join(" + ") || "text";
  const text = parts.map((p) => p.text).join("\n");
  return { role, kinds, text, chars: text.length };
}

function tool(t: unknown): ToolEntry {
  const o = obj(t);
  const f = Object.keys(obj(o.function)).length ? obj(o.function) : o;
  const name = str(f.name ?? o.type);
  return { name, description: str(f.description), chars: JSON.stringify(t).length };
}

const PARAM_SKIP = new Set(["messages", "system", "tools", "input", "instructions", "contents", "systemInstruction", "system_instruction", "model"]);

function params(body: J): [string, string][] {
  return Object.entries(body)
    .filter(([k]) => !PARAM_SKIP.has(k))
    .map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)] as [string, string]);
}

/** Split the request body into system / tools / messages / params for the protocol. */
export function parseRequest(rec: Pick<CallRecord, "protocol" | "request_body" | "tag">): ParsedRequest {
  let body: J = {};
  try {
    body = obj(JSON.parse(rec.request_body));
  } catch {
    /* Raw tab only */
  }
  let system: Block[] = [];
  let tools: ToolEntry[] = [];
  let messages: MessageEntry[] = [];
  switch (rec.protocol) {
    case "anthropic_messages":
      system = typeof body.system === "string" ? [{ key: "system", text: body.system }] : arr(body.system).map((b, i) => ({ key: `system[${i}]`, text: str(obj(b).text) }));
      tools = arr(body.tools).map(tool);
      messages = arr(body.messages).map((m) => message(str(obj(m).role), obj(m).content));
      break;
    case "openai_chat":
      for (const m of arr(body.messages)) {
        const o = obj(m);
        const role = str(o.role);
        if (role === "system" || role === "developer") system.push({ key: role, text: message(role, o.content).text });
        else {
          const e = message(role, o.content);
          const calls = arr(o.tool_calls).map((c) => obj(obj(c).function));
          if (calls.length) {
            e.kinds = [e.text ? "text" : "", ...calls.map((c) => `tool_use · ${str(c.name)}`)].filter(Boolean).join(" + ");
            e.text = [e.text, ...calls.map((c) => str(c.arguments))].filter(Boolean).join("\n");
            e.chars = e.text.length;
          }
          if (role === "tool") e.kinds = "tool_result";
          messages.push(e);
        }
      }
      tools = arr(body.tools).map(tool);
      break;
    case "openai_responses":
      if (body.instructions) system = [{ key: "instructions", text: str(body.instructions) }];
      tools = arr(body.tools).map(tool);
      for (const it of typeof body.input === "string" ? [{ role: "user", content: body.input }] : arr(body.input)) {
        const o = obj(it);
        const type = str(o.type);
        if (type === "function_call") messages.push({ role: "assistant", kinds: `tool_use · ${str(o.name)}`, text: str(o.arguments), chars: str(o.arguments).length });
        else if (type === "function_call_output") messages.push({ role: "tool", kinds: "tool_result", text: str(o.output), chars: str(o.output).length });
        else if (type === "reasoning") messages.push({ role: "assistant", kinds: "thinking", text: arr(o.summary).map((s) => str(obj(s).text)).join("\n"), chars: 0 });
        else if (str(o.role) === "system" || str(o.role) === "developer") system.push({ key: str(o.role), text: message("", o.content).text });
        else messages.push(message(str(o.role) || type, o.content));
      }
      break;
    case "gemini": {
      const si = obj(body.systemInstruction ?? body.system_instruction);
      const sys = arr(si.parts).map((p) => partText(p).text).join("\n");
      if (sys) system = [{ key: "systemInstruction", text: sys }];
      tools = arr(body.tools).flatMap((t) => {
        const decls = arr(obj(t).functionDeclarations ?? obj(t).function_declarations);
        return decls.length ? decls.map(tool) : [tool({ name: Object.keys(obj(t))[0] ?? "tool", ...obj(t) })];
      });
      messages = arr(body.contents).map((c) => message(str(obj(c).role), obj(c).parts));
      break;
    }
    default:
      messages = arr(body.messages).map((m) => message(str(obj(m).role), obj(m).content));
  }
  // The engine's own breakdown (base prompt, memory, env, instruction files…) is clearer
  // than the wire's one or two system blocks.
  const sections = rec.tag?.sections ?? [];
  if (sections.length) system = sections.map((s) => ({ key: s.key, text: s.text }));
  return { system, tools, messages, params: params(body) };
}

/** Group a system section key for display: `memory:global` → memory. */
export function sectionKind(key: string): "system" | "memory" | "context" {
  if (key === "system" || key.startsWith("system[") || key === "instructions" || key === "developer" || key === "systemInstruction") return "system";
  if (key.startsWith("memory:")) return "memory";
  return "context";
}

export interface AssembledResponse {
  thinking: string;
  text: string;
  toolCalls: { name: string; input: string }[];
}

/** Rebuild the final message from the raw stream (best effort per protocol). */
export function assembleResponse(rec: Pick<CallRecord, "protocol" | "frames">): AssembledResponse {
  const out: AssembledResponse = { thinking: "", text: "", toolCalls: [] };
  const calls = new Map<string, { name: string; input: string }>();
  const call = (k: string, name?: string) => {
    let c = calls.get(k);
    if (!c) calls.set(k, (c = { name: name ?? "", input: "" }));
    if (name) c.name = name;
    return c;
  };
  for (const f of rec.frames) {
    if (!f.data || f.data === "[DONE]") continue;
    let d: J;
    try {
      d = obj(JSON.parse(f.data));
    } catch {
      continue;
    }
    const type = str(d.type);
    if (rec.protocol === "anthropic_messages") {
      if (type === "content_block_start") {
        const b = obj(d.content_block);
        if (b.type === "tool_use" || b.type === "server_tool_use") call(String(d.index), str(b.name));
      } else if (type === "content_block_delta") {
        const delta = obj(d.delta);
        if (delta.type === "text_delta") out.text += str(delta.text);
        else if (delta.type === "thinking_delta") out.thinking += str(delta.thinking);
        else if (delta.type === "input_json_delta") call(String(d.index)).input += str(delta.partial_json);
      }
    } else if (rec.protocol === "openai_responses") {
      if (type === "response.output_text.delta") out.text += str(d.delta);
      else if (type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") out.thinking += str(d.delta);
      else if (type === "response.output_item.added" && obj(d.item).type === "function_call") call(str(obj(d.item).id), str(obj(d.item).name));
      else if (type === "response.function_call_arguments.delta") call(str(d.item_id)).input += str(d.delta);
    } else if (rec.protocol === "gemini") {
      for (const c of arr(d.candidates))
        for (const p of arr(obj(obj(c).content).parts)) {
          const o = obj(p);
          if ("text" in o) {
            if (o.thought) out.thinking += str(o.text);
            else out.text += str(o.text);
          } else if ("functionCall" in o) {
            const fc = obj(o.functionCall);
            out.toolCalls.push({ name: str(fc.name), input: JSON.stringify(fc.args ?? {}) });
          }
        }
    } else {
      // OpenAI chat completions and compatible servers.
      for (const c of arr(d.choices)) {
        const delta = obj(obj(c).delta);
        out.text += str(delta.content ?? "");
        out.thinking += str(delta.reasoning_content ?? delta.reasoning ?? "");
        for (const tc of arr(delta.tool_calls)) {
          const o = obj(tc);
          const fn = obj(o.function);
          const k = String(o.index ?? o.id);
          const e = call(k, fn.name ? str(fn.name) : undefined);
          e.input += str(fn.arguments ?? "");
        }
      }
    }
  }
  out.toolCalls.push(...calls.values());
  return out;
}

/** The frame's kind for the Stream list: SSE `event:` or the JSON `type`. */
export function frameKind(f: { event?: string; data: string }): string {
  if (f.event) return f.event;
  const m = /"type"\s*:\s*"([^"]+)"/.exec(f.data.slice(0, 200));
  return m ? m[1] : "data";
}

/** The raw request as text: request line, redacted headers, pretty body. */
export function rawRequest(rec: CallRecord): string {
  let body = rec.request_body;
  try {
    body = JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    /* as sent */
  }
  return [`POST ${rec.url}`, ...rec.request_headers.map(([k, v]) => `${k}: ${v}`), "", body].join("\n");
}

export function rawResponse(rec: CallRecord): string {
  const head = rec.response_status != null ? [`HTTP ${rec.response_status}`, ...rec.response_headers.map(([k, v]) => `${k}: ${v}`), ""] : [];
  const last = rec.attempts[rec.attempts.length - 1];
  if (last?.error_body) return [...head, last.error_body].join("\n");
  const frames = rec.frames.map((f) => (f.event ? `event: ${f.event}\n` : "") + `data: ${f.data}\n`);
  return [...head, ...frames, rec.frames_truncated ? "… (stream truncated)" : ""].join("\n").trimEnd();
}

/** A copy-pasteable curl for the request (key left as a placeholder). */
export function curl(rec: CallRecord): string {
  const h = rec.request_headers.map(([k, v]) => `  -H '${k}: ${v === "[REDACTED]" ? "$API_KEY" : v.replace(/'/g, "'\\''")}'`);
  return [`curl '${rec.url}'`, ...h, `  --data-binary @- <<'JSON'`].join(" \\\n") + `\n${rec.request_body}\nJSON`;
}

export interface SessionGroup {
  sessionId: string | null;
  calls: (ModelLogSummary & { turnNo: number | null; callsInTurn: number })[];
}

/** Newest-first summaries → groups per session (newest session first), with turn numbers
 * counted from the oldest loaded call of each session. */
export function groupBySession(items: ModelLogSummary[]): SessionGroup[] {
  const groups = new Map<string, ModelLogSummary[]>();
  for (const it of items) {
    const k = it.session_id ?? "";
    const g = groups.get(k);
    if (g) g.push(it);
    else groups.set(k, [it]);
  }
  return [...groups.entries()].map(([k, calls]) => {
    const turns: string[] = [];
    for (const c of [...calls].reverse()) if (c.turn_id && !turns.includes(c.turn_id)) turns.push(c.turn_id);
    const perTurn = new Map<string, number>();
    for (const c of calls) if (c.turn_id && c.purpose === "turn") perTurn.set(c.turn_id, Math.max(perTurn.get(c.turn_id) ?? 0, c.step ?? 1));
    return {
      sessionId: k || null,
      calls: calls.map((c) => ({ ...c, turnNo: c.turn_id ? turns.indexOf(c.turn_id) + 1 : null, callsInTurn: (c.turn_id && perTurn.get(c.turn_id)) || 1 })),
    };
  });
}

export const isIssue = (s: Pick<ModelLogSummary, "error" | "cancelled" | "retries">) => !!s.error || !!s.cancelled || (s.retries ?? 0) > 0;
