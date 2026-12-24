// In-memory engine behind the Platform adapter, for tests and for running the UI in a
// plain browser (`bun run web` without Tauri). It speaks the same protocol shapes as the
// daemon for the methods the UI uses; anything else fails with `method_not_found`, the
// same way an unserved method fails on the real daemon.
import type {
  ArtifactCard,
  Ask,
  InputPart,
  Message,
  Part,
  SessionEvent,
  SessionEventEnvelope,
  SessionInfo,
  SessionSummary,
  SubagentProgress,
  SubagentSummary,
} from "@genie/protocol";
import type { HostInfo, HostMessage, Platform, WireError } from "../types";
import { azureConfig, azureModelId, azureStream, type AzureConfig, type ChatMessage } from "./azure";
import { testReply } from "./testModel";

export interface MockOptions {
  /** Delay between streamed deltas (ms). 0 in tests. */
  tickMs?: number;
  firstRun?: boolean;
  /** Reply text; default is a Markdown sample. */
  reply?: (prompt: string) => string;
  /** What the native pickers return (default: a folder / a save path). */
  pickFolder?: string | null;
  pickFiles?: string[] | null;
  /** Replay ring size of mock terminals (bytes); default 64 KiB. */
  terminalRing?: number;
  /** Settings keys an admin policy locks (`config.get` → `locked`, `config.set` refuses). In the
   * browser, `?mockLocked=updates.auto,hiddenModels` sets this. */
  lockedKeys?: string[];
  /** Artifacts the engine has (`artifact.recent`, `artifact.list`, `artifact.get`); default none. */
  artifacts?: (ArtifactCard & { content?: string })[];
}

/** A mock terminal: a line-echoing "shell" with a replay ring and absolute offsets. */
interface MockTerm {
  id: string;
  sessionId: string;
  /** Bytes as a binary string; `ring[0]` is at absolute offset `ringStart`. */
  ring: string;
  ringStart: number;
  line: string;
  attached: boolean;
}

const PROMPT = "mock$ ";
const toBin = (text: string) => String.fromCharCode(...new TextEncoder().encode(text));

const SAMPLE = `Here is a quick overview.

## Steps

1. Read the input.
2. Transform it with \`map\`.
3. Write the result.

\`\`\`ts
export function double(xs: number[]): number[] {
  return xs.map((x) => x * 2);
}
\`\`\`

| Step | Cost |
|---|---|
| read | low |
| write | medium |

The area of a circle is $\\pi r^2$.`;

/** "Genie Large": a longer, differently shaped answer, so a model race has something to compare. */
const LARGE = `Let me walk through it in a bit more depth.

### The idea

Doubling every element is a **pure map**: no element depends on another, so the work is
trivially parallel and the input is left untouched.

\`\`\`ts
/** Doubles every number; returns a new array. */
export const double = (xs: readonly number[]): number[] => xs.map((x) => x * 2);
\`\`\`

### Trade-offs

- \`map\` allocates a new array: fine for most inputs, but for very large ones a typed array
  (\`Float64Array\`) is faster and lighter.
- Mutating in place saves memory but surprises callers that still hold the input.

> Rule of thumb: keep it pure until a profiler says otherwise.

Complexity is $O(n)$ time and $O(n)$ extra space.`;

/** Reply text and usage per mock model (Genie Small is the default sample). */
function mockModelReply(model: string): { text: string; usage: { input_tokens: number; output_tokens: number }; usd: number } {
  if (model === "mock/genie-large") return { text: LARGE, usage: { input_tokens: 1400, output_tokens: 620 }, usd: 0.0074 };
  return { text: SAMPLE, usage: { input_tokens: 1200, output_tokens: 300 }, usd: 0.0021 };
}

/** Genie Test has a small window so the context meter / trim banner is easy to demonstrate. */
const mockWindow = (model: string) => (model === "mock/genie-test" ? 32000 : 200000);

/** Context in use: a fixed system prompt plus ≈ chars / 4 of the path since the latest compaction. */
function mockContextTokens(s: MockSession): number {
  const path = pathOf(s, s.leaf);
  let from = 0;
  path.forEach((m, i) => m.parts.some((p) => p.type === "compaction") && (from = i));
  let chars = 0;
  for (const m of path.slice(from))
    for (const p of m.parts) {
      if (p.type === "text") chars += p.text.length;
      else if (p.type === "reasoning") chars += p.text?.length ?? 0;
      else if (p.type === "tool_call") chars += JSON.stringify(p.input ?? "").length;
      else if (p.type === "tool_result") chars += typeof p.content === "string" ? p.content.length : JSON.stringify(p.content ?? "").length;
      else if (p.type === "compaction") chars += p.summary?.length ?? 0;
    }
  return 2500 + Math.ceil(chars / 4);
}

interface MockAgent {
  id: string;
  parent: MockSession;
  agent: string;
  description: string;
  background: boolean;
  callId: string | null;
  stopped: boolean;
  /** How it ended; null while it runs. Ended agents stay listed (the agent map). */
  ended: "completed" | "cancelled" | null;
  progress: SubagentProgress | null;
  /** The `<subagent>` envelope, or null when stopped. */
  report: Promise<string | null>;
}

interface MockSession {
  info: SessionInfo;
  events: SessionEventEnvelope[];
  /** Every message of the tree; the conversation is the path from the root to `leaf`. */
  messages: Message[];
  /** Active leaf (D24): new prompts append under it; regenerate / branch switch move it. */
  leaf?: string | null;
  subscribed: boolean;
  running?: { cancel: () => void };
}

/** Root → `leaf` (the whole list for a session that never set a leaf). */
function pathOf(s: MockSession, leaf: string | null | undefined): Message[] {
  if (leaf === undefined) return s.messages;
  const byId = new Map(s.messages.map((m) => [m.id, m]));
  const out: Message[] = [];
  for (let m = leaf ? byId.get(leaf) : undefined; m && out.length < 10_000; m = m.parent_id ? byId.get(m.parent_id) : undefined) out.unshift(m);
  return out;
}

/** For each message on the path with siblings: the sibling ids, in creation order. */
function siblingsOf(s: MockSession, path: Message[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const m of path) {
    const ids = s.messages.filter((x) => x.role === m.role && (x.parent_id ?? null) === (m.parent_id ?? null)).map((x) => x.id);
    if (ids.length > 1) out[m.id] = ids;
  }
  return out;
}

// `fs.list` over a small fixed tree (folders end in "/"): enough to drive the remote
// folder picker without a disk.
const MOCK_HOME = "/home/dev";
const MOCK_TREE: Record<string, string[]> = {
  "/": ["home/", "tmp/", "etc/"],
  "/home": ["dev/"],
  "/home/dev": ["projects/", ".config/", "notes.txt", ".bashrc"],
  "/home/dev/projects": ["api/", "web/", "README.md"],
  "/home/dev/projects/api": ["src/", "Cargo.toml"],
  "/home/dev/projects/web": ["src/", "package.json"],
  "/tmp": [],
  "/etc": ["hosts"],
};

function mockFsList(path: string | null) {
  let p = !path || path === "~" ? MOCK_HOME : path.startsWith("~/") ? `${MOCK_HOME}/${path.slice(2)}` : path;
  p = p === "/" ? "/" : p.replace(/\/+$/, "");
  const names = MOCK_TREE[p];
  if (!names) throw err("invalid_params", `The folder ${p} doesn't exist.`, -32602);
  const entries = names
    .map((n) => ({ name: n.replace(/\/$/, ""), dir: n.endsWith("/") }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  const parent = p === "/" ? null : p.slice(0, p.lastIndexOf("/")) || "/";
  return { path: p, parent, home: MOCK_HOME, entries };
}

function err(kind: string, message: string, code = -32000): WireError {
  return { code, message, data: { kind } };
}

let counter = 0;
const uid = (p: string) => `${p}_${Date.now().toString(36)}${(++counter).toString(36)}`;
const now = () => new Date().toISOString();

export function createMockPlatform(opts: MockOptions = {}): Platform & { sessions: Map<string, MockSession>; emit: (m: HostMessage) => void; notifications: { title: string; body?: string }[] } {
  const notifications: { title: string; body?: string }[] = [];
  /** Artifacts by id: the card and every version (seeded ones repeat their content). */
  const arts = new Map<string, { card: ArtifactCard; versions: { content: string; user: boolean }[] }>(
    (opts.artifacts ?? []).map(({ content, ...card }) => [card.artifact_id, { card, versions: Array.from({ length: card.latest_n }, () => ({ content: content ?? "", user: false })) }]),
  );
  const tick = opts.tickMs ?? 18;
  const sessions = new Map<string, MockSession>();
  /** Running mock subagents by child session id (the "● N agents" scenario). */
  const mockAgents = new Map<string, MockAgent>();
  /** Foreground `task` calls waiting for their agent: call id → move it to the background. */
  const mockDetach = new Map<string, () => void>();
  let listener: ((m: HostMessage) => void) | null = null;
  let workspaceOn = false;
  let nextReq = 1;
  const pendingAsks = new Map<number, (answer: unknown) => void>();
  let state: Record<string, unknown> = opts.firstRun ? {} : { firstRunDone: true };
  const lockedKeys =
    opts.lockedKeys ??
    (typeof location !== "undefined"
      ? (new URLSearchParams(location.search).get("mockLocked") ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : []);
  const config: Record<string, unknown> = { model: azureConfig ? azureModelId(azureConfig) : "mock/genie-small", theme: "system", "memory.enabled": true };
  let logsCleared = false;
  /** Sample Model logs: one two-call turn (tool loop) and a retried call, Anthropic-shaped. */
  const mockLogs = () => {
    if (logsCleared) return [];
    const sid = [...sessions.keys()][0] ?? "ses_mock";
    const now = Date.now();
    const system = "You are Genie, a desktop assistant that helps the user get work done.";
    const memory = ['<memory scope="global">', "- Prefers concise answers", "- Works on the Genie desktop app", "</memory>"].join("\n");
    const env = ["<env>", "os: windows", "shell: pwsh", "</env>"].join("\n");
    const body = (extra: object[]) =>
      JSON.stringify({
        model: "claude-sonnet-5-5",
        max_tokens: 16000,
        stream: true,
        system: [
          { type: "text", text: system },
          { type: "text", text: `${memory}\n\n${env}`, cache_control: { type: "ephemeral" } },
        ],
        tools: [{ name: "shell", description: "Run a command in the user's shell", input_schema: { type: "object", properties: { command: { type: "string" } } } }],
        messages: [{ role: "user", content: "Why does the login page return 500?" }, ...extra],
      });
    const frames = (text: string, tool?: string) => [
      { t_ms: 410, event: "message_start", data: '{"type":"message_start","message":{"usage":{"input_tokens":120,"cache_read_input_tokens":2400}}}' },
      { t_ms: 412, event: "content_block_start", data: '{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}' },
      { t_ms: 413, event: "content_block_delta", data: JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }) },
      ...(tool
        ? [
            { t_ms: 600, event: "content_block_start", data: JSON.stringify({ type: "content_block_start", index: 1, content_block: { type: "tool_use", name: tool } }) },
            { t_ms: 601, event: "content_block_delta", data: '{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"command\\":\\"Get-Content api.log -Tail 50\\"}"}}' },          ]
        : []),
      { t_ms: 900, event: "message_stop", data: '{"type":"message_stop"}' },
    ];
    const base = {
      provider: "anthropic",
      protocol: "anthropic_messages",
      model: "claude-sonnet-5-5",
      url: "https://api.anthropic.com/v1/messages",
      request_headers: [
        ["content-type", "application/json"],
        ["anthropic-version", "2023-06-01"],
        ["x-api-key", "[REDACTED]"],
      ] as [string, string][],
      response_headers: [["content-type", "text/event-stream"]] as [string, string][],
      response_status: 200,
      usage: { input_total: 2520, non_cached_input: 120, cache_read: 2400, cache_write_5m: 0, cache_write_1h: 0, output_total: 86 },
      ttft_ms: 412,
      total_ms: 910,
      error: null as string | null,
    };
    const sections = [
      { key: "system", text: system },
      { key: "memory:global", text: memory },
      { key: "env", text: env },
    ];
    return [
      {
        ...base,
        id: "call_mock3",
        started_ms: now - 20_000,
        tag: { session_id: sid, turn_id: "turn_mock2", step: 1, purpose: "turn", sections },
        request_body: body([]),
        attempts: [
          { at_ms: 0, ms: 300, status: 529, error: "overloaded: Overloaded", error_body: '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}' },
          { at_ms: 1300, ms: 900, status: 200 },
        ],
        frames: frames("Let me check the server log."),
        finish: "stop",
      },
      {
        ...base,
        id: "call_mock2",
        started_ms: now - 60_000,
        tag: { session_id: sid, turn_id: "turn_mock1", step: 2, purpose: "turn", sections },
        request_body: body([
          { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "shell", input: { command: "Get-Content api.log -Tail 50" } }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "thread 'main' panicked at src/auth.rs:88" }] },
        ]),
        attempts: [{ at_ms: 0, ms: 910, status: 200 }],
        frames: frames("The panic is in auth.rs: an empty cookie is unwrapped."),
        finish: "stop",
      },
      {
        ...base,
        id: "call_mock1",
        started_ms: now - 64_000,
        tag: { session_id: sid, turn_id: "turn_mock1", step: 1, purpose: "turn", sections },
        request_body: body([]),
        attempts: [{ at_ms: 0, ms: 910, status: 200 }],
        frames: frames("Let me look at the server logs.", "shell"),
        finish: "tool_calls",
      },
    ];
  };
  const projects = [{ project_id: "prj_demo", name: "Demo project", instructions: "", starred: true }];
  const memory: { memory_id: string; scope: string; title: string; text: string; updated_at: string; created_at?: string; last_used_at?: string; source_session?: string; uses: number; pinned: boolean; stale?: boolean }[] = [
    { memory_id: "mem_1", scope: "global", title: "Prefers TypeScript examples.", text: "Prefers TypeScript examples.", updated_at: now(), created_at: now(), uses: 0, pinned: false },
    { memory_id: "mem_2", scope: "prj_demo", title: "Targets Windows first", text: "The demo project targets Windows first; macOS follows in the next release.", updated_at: now(), created_at: now(), uses: 2, pinned: false },
  ];
  const providers: { id: string; kind: string; status: string; credentials: { credential_id: string; kind: string; label: string; active: boolean; hint: string }[]; endpoint?: string }[] = [
    { id: "mock", kind: "openai_chat", status: "ready", credentials: [{ credential_id: "cred_1", kind: "key", label: "Mock key", active: true, hint: "abcd" }] },
    { id: "anthropic", kind: "anthropic", status: "needs_auth", credentials: [] },
    { id: "openai", kind: "openai", status: "needs_auth", credentials: [] },
    { id: "google", kind: "google", status: "needs_auth", credentials: [] },
    azureConfig
      ? { id: "azure-foundry", kind: "azure-foundry", status: "ready", credentials: [{ credential_id: "cred_azure", kind: "key", label: "Azure key (.env.local)", active: true, hint: "env" }], endpoint: "(set in .env.local)" }
      : { id: "azure-foundry", kind: "azure-foundry", status: "needs_auth", credentials: [] },
    { id: "openrouter", kind: "openrouter", status: "needs_auth", credentials: [] },
    { id: "ollama", kind: "ollama", status: "ready", credentials: [], endpoint: "http://localhost:11434" },
  ];
  const blobs = new Map<string, string>();
  const terms = new Map<string, MockTerm>();
  const trusted = new Map<string, { path: string; decision: "trust" | "deny"; decided_at: string; approvals: number }>([["/tmp/mock-repo", { path: "/tmp/mock-repo", decision: "trust", decided_at: now(), approvals: 1 }]]);
  const rules: { rule: string; class: "allow" | "ask" | "deny"; scope: "user" | "managed"; source: string; locked: boolean }[] = [
    { rule: "Bash(ls:*)", class: "allow", scope: "user", source: "settings.json", locked: false },
    { rule: "WebFetch(domain:evil.example)", class: "deny", scope: "managed", source: "policy", locked: true },
  ];
  let deleteToken: string | null = null;
  const projectFiles: { project_id: string; file_id: string; name: string; blob_id: string; size: number; tokens: number; added_at: string }[] = [];
  const ringCap = opts.terminalRing ?? 64 * 1024;
  const uploads = new Map<string, string[]>();
  /** Fake uncommitted changes per Code session (path → unified diff), for git.status / git.diff. */
  const dirty = new Map<string, Map<string, { change: "added" | "modified"; diff: string }>>();
  const dirtyOf = (id: string) => dirty.get(id) ?? dirty.set(id, new Map()).get(id)!;
  const restoredMock = new Map<string, Map<string, { change: "added" | "modified"; diff: string }>>();

  const emit = (m: HostMessage) => listener?.(m);
  const notify = (method: string, params: unknown) => emit({ kind: "batch", messages: [{ method, params }] });
  const devServers = new Map<string, { name: string; state: string; url: string; port: number; command: string; pid: number }[]>();
  const noVerify = new Set<string>();
  const devList = (sid: unknown) => (devServers.get(String(sid)) ?? []).map((x) => ({ ...x }));
  const startDev = async (sid: string, name: string) => {
    const list = devList(sid).filter((x) => x.name !== name);
    const srv = { name, state: "starting", url: "http://localhost:5173", port: 5173, command: "npm run dev", pid: 4242 };
    devServers.set(sid, [...list, srv]);
    notify("preview.changed", { session_id: sid, servers: devList(sid) });
    await new Promise((r) => setTimeout(r, 600));
    srv.state = "running";
    notify("preview.changed", { session_id: sid, servers: devList(sid) });
    return { ...srv };
  };

  function summary(s: MockSession): SessionSummary {
    const { session_id, kind, title, status, updated_at, pinned, archived, project_id, workspace_id, artifact_kind } = s.info;
    return { session_id, kind, title, status, updated_at, pinned, archived, project_id, workspace_id, ...(artifact_kind ? { artifact_kind } : {}) };
  }

  function publish(s: MockSession, event: SessionEvent, durable = true, turn_id?: string) {
    const env: SessionEventEnvelope = {
      session_id: s.info.session_id,
      ts: now(),
      event,
      turn_id: turn_id ?? null,
      ...(durable ? { seq: ++s.info.head_seq } : { ref_seq: s.info.head_seq }),
    };
    if (durable) s.events.push(env);
    if (s.subscribed) notify("event", env);
  }

  function setStatus(s: MockSession, state: SessionInfo["status"]) {
    s.info.status = state;
    s.info.updated_at = now();
    publish(s, { type: "status", state }, false);
    if (workspaceOn) notify("session.listed", { change: "updated", session: summary(s) });
  }

  function askUser(ask: Ask): Promise<{ decision: string }> {
    const req_id = nextReq++;
    return new Promise((resolve) => {
      pendingAsks.set(req_id, (a) => resolve(a as { decision: string }));
      emit({ kind: "server_request", req_id, method: "permission.ask", params: { ask } });
    });
  }

  /** A turn answered by the real Azure OpenAI deployment (dev preview with `.env.local`). */
  function runAzureTurn(s: MockSession, cfg: AzureConfig, userMsgId: string) {
    const turn_id = uid("trn");
    const ctrl = new AbortController();
    s.running = { cancel: () => ctrl.abort() };
    publish(s, { type: "turn.started", turn_id, message_id: userMsgId }, true, turn_id);
    setStatus(s, "running");

    // Conversation so far, up to and including the prompting user message.
    const history: ChatMessage[] = pathOf(s, userMsgId)
      .map((m) => ({ role: m.role === "assistant" ? ("assistant" as const) : ("user" as const), content: m.parts.map((p) => (p.type === "text" ? p.text : "")).join("") }))
      .filter((m) => m.content.trim());

    const msgId = uid("msg");
    const assistant: Message = { id: msgId, role: "assistant", parts: [], created_at: now(), parent_id: userMsgId, turn_id, model: s.info.model };
    s.messages.push(assistant);
    s.leaf = msgId;
    const partId = uid("prt");
    publish(s, { type: "part.started", kind: "text", message_id: msgId, part_id: partId }, true, turn_id);

    let text = "";
    void (async () => {
      let status: "completed" | "cancelled" | "failed" = "completed";
      let error: { code: string; message: string } | undefined;
      let usage = { input_tokens: 0, output_tokens: 0 };
      try {
        const u = await azureStream(cfg, history, (d) => {
          text += d;
          publish(s, { type: "part.delta", part_id: partId, text: d }, false, turn_id);
        }, ctrl.signal);
        // Rough estimate when the API version doesn't report usage while streaming.
        usage = u ?? { input_tokens: Math.ceil(history.reduce((n, m) => n + m.content.length, 0) / 4), output_tokens: Math.ceil(text.length / 4) };
      } catch (e) {
        if (ctrl.signal.aborted) status = "cancelled";
        else {
          status = "failed";
          error = { code: "provider_error", message: e instanceof Error ? e.message : String(e) };
        }
      }
      const part: Part = { type: "text", id: partId, text };
      assistant.parts.push(part);
      assistant.usage = usage;
      publish(s, { type: "part.ended", part_id: partId, part }, true, turn_id);
      if (!s.info.title) {
        const first = history.find((m) => m.role === "user")?.content ?? "";
        s.info.title = mockTitle(first);
        publish(s, { type: "session.updated", title: s.info.title }, true);
      }
      s.running = undefined;
      publish(s, { type: "step.ended", finish: status === "completed" ? "stop" : status === "failed" ? "error" : "cancelled", usage, cost: { usd: 0 } }, true, turn_id);
      publish(s, { type: "usage.updated", context_tokens: usage.input_tokens + usage.output_tokens, context_window: 400000, cost: { usd: 0 }, session: usage }, false, turn_id);
      publish(s, { type: "turn.settled", turn_id, status, ...(error ? { error } : {}) }, true, turn_id);
      setStatus(s, "idle");
    })();
  }

  /**
   * A mock subagent: its own session whose transcript fills in live, `subagent.progress` on
   * the parent while it works, then `subagent.ended`. A foreground agent's report goes back
   * to the waiting call (`report`); a background one's is steered into the parent as a
   * synthetic message that wakes it, like the daemon.
   */
  function spawnMockAgent(parent: MockSession, agent: string, description: string, steps: [tool: string, label: string][], background: boolean, callId: string | null): MockAgent {
    const id = uid("ses");
    const child: MockSession = { info: { ...parent.info, session_id: id, head_seq: 0, status: "running", created_at: now(), updated_at: now(), title: `${agent}: ${description}` }, events: [], messages: [], subscribed: false };
    sessions.set(id, child);
    const started = Date.now();
    const a: MockAgent = { id, parent, agent, description, background, callId, stopped: false, ended: null, progress: null, report: null as unknown as Promise<string | null> };
    mockAgents.set(id, a);
    publish(parent, { type: "subagent.started", child_session_id: id, agent, description, background, ...(callId && !background ? { call_id: callId } : {}) });
    const turn_id = uid("trn");
    const userId = uid("msg");
    child.messages.push({ id: userId, role: "user", parts: [{ type: "text", id: uid("prt"), text: description }], created_at: now(), parent_id: null });
    publish(child, { type: "message.admitted", message_id: userId, delivery: "steer", parts: [{ type: "text", text: description }], role: "user", source: "user", parent_id: null });
    publish(child, { type: "turn.started", turn_id, message_id: userId }, true, turn_id);
    const msgId = uid("msg");
    const assistant: Message = { id: msgId, role: "assistant", parts: [], created_at: now(), parent_id: userId, turn_id, model: child.info.model };
    child.messages.push(assistant);
    const progress = (p: Omit<SubagentProgress, "child_session_id" | "elapsed_ms" | "background" | "cost" | "tokens">) => {
      const n = p.tool_uses;
      a.progress = { child_session_id: id, elapsed_ms: Date.now() - started, background: a.background, cost: { usd: 0.012 * n }, tokens: 1800 * (n + 1), ...p };
      publish(parent, { type: "subagent.progress", ...a.progress }, false);
    };
    const wait = (n: number) => new Promise((r) => setTimeout(r, tick * n));
    a.report = (async () => {
      progress({ phase: "thinking", tool_uses: 0 });
      let uses = 0;
      for (const [tool, label] of steps) {
        await wait(40);
        if (a.stopped) break;
        const call_id = uid("call");
        const callPart: Part = { type: "tool_call", id: uid("prt"), call_id, name: tool, input: { path: label } };
        assistant.parts.push(callPart);
        publish(child, { type: "part.started", kind: "tool_call", message_id: msgId, part_id: callPart.id }, true, turn_id);
        publish(child, { type: "part.ended", part_id: callPart.id, part: callPart }, true, turn_id);
        publish(child, { type: "tool.started", call_id, name: tool, resource: label }, true, turn_id);
        uses++;
        progress({ phase: "tool", tool, label, tool_uses: uses });
        await wait(40);
        const result: Part = { type: "tool_result", id: uid("prt"), call_id, content: `(${tool} ${label})`, is_error: false };
        assistant.parts.push(result);
        publish(child, { type: "tool.ended", call_id, outcome: "ok", result_part_id: result.id }, true, turn_id);
        publish(child, { type: "part.ended", part_id: result.id, part: result }, true, turn_id);
        progress({ phase: "thinking", tool_uses: uses });
      }
      const report = a.stopped ? "" : `Looked at ${steps.map(([, l]) => `\`${l}\``).join(", ")}.\n\n- ${description}: nothing blocking found.\n- One follow-up worth doing: add a test around the edge case in \`${steps[0]?.[1] ?? "src"}\`.`;
      if (report) {
        const text: Part = { type: "text", id: uid("prt"), text: report };
        assistant.parts.push(text);
        publish(child, { type: "part.started", kind: "text", message_id: msgId, part_id: text.id }, true, turn_id);
        publish(child, { type: "part.ended", part_id: text.id, part: text }, true, turn_id);
      }
      const status = a.stopped ? "cancelled" : "completed";
      publish(child, { type: "turn.settled", turn_id, status }, true, turn_id);
      setStatus(child, "idle");
      a.ended = status;
      publish(parent, { type: "subagent.ended", child_session_id: id, status, cost: { usd: 0.012 * uses }, tool_uses: uses, duration_ms: Date.now() - started, ...(report ? { summary: report.split("\n")[0] } : {}) });
      if (a.stopped) return null;
      const envelope = `<subagent name="${agent}" description="${description}" session="${id}" status="done">${report}</subagent>\nSent automatically because the subagent finished; it is not a new message from the user.`;
      if (a.background) steerMock(parent, envelope);
      return envelope;
    })();
    return a;
  }

  /** A synthetic message into `s` (a subagent's report): starts a turn when it is idle. */
  function steerMock(s: MockSession, text: string) {
    const id = uid("msg");
    s.messages.push({ id, role: "user", parts: [{ type: "text", id: uid("prt"), text }], created_at: now(), parent_id: s.leaf ?? null, source: "synthetic" } as Message);
    s.leaf = id;
    publish(s, { type: "message.admitted", message_id: id, delivery: "steer", parts: [{ type: "text", text }], role: "user", source: "synthetic", parent_id: null });
    if (!s.running) runTurn(s, "", id);
  }

  function runTurn(s: MockSession, prompt: string, userMsgId: string) {
    if (!opts.reply && azureConfig && s.info.model === azureModelId(azureConfig)) return runAzureTurn(s, azureConfig, userMsgId);
    const turn_id = uid("trn");
    const scripted = !opts.reply && s.info.model === "mock/genie-test" ? testReply(prompt) : null;
    const byModel = mockModelReply(s.info.model);
    const { usage, usd } = byModel;
    const text = opts.reply ? opts.reply(prompt) : (scripted?.text ?? byModel.text);
    let cancelled = false;
    s.running = { cancel: () => (cancelled = true) };
    publish(s, { type: "turn.started", turn_id, message_id: userMsgId }, true, turn_id);
    setStatus(s, "running");
    if (scripted?.reject) {
      // Like a provider rejecting the request outright: the turn fails before any reply exists.
      setTimeout(() => {
        s.running = undefined;
        publish(s, { type: "turn.settled", turn_id, status: "failed", error: { code: "provider_error", message: scripted.error ?? "rejected" } }, true, turn_id);
        setStatus(s, "idle");
      }, tick);
      return;
    }
    const msgId = uid("msg");
    const assistant: Message = { id: msgId, role: "assistant", parts: [], created_at: now(), parent_id: userMsgId, turn_id, model: s.info.model, usage, cost: { usd } };
    s.messages.push(assistant);
    s.leaf = msgId;
    const finish = (status: "completed" | "cancelled" | "failed") => {
      s.running = undefined;
      publish(s, { type: "step.ended", finish: status === "completed" ? "stop" : status === "failed" ? "error" : "cancelled", usage, cost: { usd } }, true, turn_id);
      publish(s, { type: "usage.updated", context_tokens: mockContextTokens(s), context_window: mockWindow(s.info.model), cost: { usd }, session: usage }, false, turn_id);
      const error = status === "failed" && scripted?.error ? { code: "provider_error", message: scripted.error } : undefined;
      publish(s, { type: "turn.settled", turn_id, status, ...(error ? { error } : {}) }, true, turn_id);
      setStatus(s, "idle");
    };
    // Code sessions: "edit … (and run tests / lint)" edits files and runs the checks, no asks.
    const editFlow = s.info.kind === "code" && /\b(edit|change|fix|implement|refactor)\b/i.test(prompt);
    const toolCall = async (name: string, input: Record<string, unknown>, content: string, ok = true) => {
      const callPart = uid("prt");
      const call_id = uid("call");
      publish(s, { type: "part.started", kind: "tool_call", message_id: msgId, part_id: callPart }, true, turn_id);
      const part: Part = { type: "tool_call", id: callPart, call_id, name, input };
      assistant.parts.push(part);
      publish(s, { type: "part.ended", part_id: callPart, part }, true, turn_id);
      publish(s, { type: "tool.started", call_id, name, resource: name === "shell" ? `Bash(${String(input.command)})` : String(input.path ?? "") }, true, turn_id);
      await new Promise((r) => setTimeout(r, tick * 4));
      const resPart = uid("prt");
      const result: Part = { type: "tool_result", id: resPart, call_id, content, is_error: !ok };
      assistant.parts.push(result);
      publish(s, { type: "tool.ended", call_id, outcome: ok ? "ok" : "error", result_part_id: resPart }, true, turn_id);
      publish(s, { type: "part.ended", part_id: resPart, part: result }, true, turn_id);
    };
    // "… agents …" / "in parallel": two background agents (the turn ends, their reports wake
    // the chat); "… foreground agent …": one the turn waits for (Ctrl+B releases it).
    const agentFlow = /\bagents?\b|in parallel/i.test(prompt);
    const runAgentFlow = async () => {
      const fg = /foreground|wait for/i.test(prompt);
      const specs: [string, string, [string, string][]][] = fg
        ? [["explore", "Map the auth flow", [["read", "src/auth/session.ts"], ["grep", "refreshToken"], ["read", "src/auth/oauth.ts"], ["read", "src/api/client.ts"]]]]
        : [
            ["explore", "Audit auth", [["read", "src/auth/session.ts"], ["grep", "refreshToken"], ["read", "src/auth/oauth.ts"]]],
            ["explore", "Audit billing", [["glob", "src/billing/**/*.ts"], ["read", "src/billing/invoice.ts"], ["read", "src/billing/stripe.ts"], ["grep", "currency"]]],
          ];
      for (const [agent, description, steps] of specs) {
        const callPart = uid("prt");
        const call_id = uid("call");
        const input = { agent, description, prompt: description, ...(fg ? { background: false } : {}) };
        const part: Part = { type: "tool_call", id: callPart, call_id, name: "task", input };
        publish(s, { type: "part.started", kind: "tool_call", message_id: msgId, part_id: callPart }, true, turn_id);
        assistant.parts.push(part);
        publish(s, { type: "part.ended", part_id: callPart, part }, true, turn_id);
        publish(s, { type: "tool.started", call_id, name: "task", resource: `${agent}: ${description}` }, true, turn_id);
        const a = spawnMockAgent(s, agent, description, steps, !fg, call_id);
        let content = JSON.stringify({ status: "running", background: true, session_id: a.id, agent, queued: false, note: "Its report will arrive as a <subagent> message in a later turn." });
        if (fg) {
          const detached = new Promise<null>((r) =>
            mockDetach.set(call_id, () => {
              a.background = true;
              r(null);
            }),
          );
          const report = await Promise.race([a.report, detached]);
          mockDetach.delete(call_id);
          content = report ?? JSON.stringify({ status: "backgrounded", background: true, session_id: a.id, agent, note: "Its report will arrive as a <subagent> message in a later turn." });
        }
        const resPart = uid("prt");
        const result: Part = { type: "tool_result", id: resPart, call_id, content, is_error: false };
        assistant.parts.push(result);
        publish(s, { type: "tool.ended", call_id, outcome: "ok", result_part_id: resPart }, true, turn_id);
        publish(s, { type: "part.ended", part_id: resPart, part: result }, true, turn_id);
      }
    };
    const runEditFlow = async () => {
      const files = dirtyOf(s.info.session_id);
      const n = files.size;
      const path = n ? `src/feature${n}.ts` : "src/App.tsx";
      const old_string = 'const title = "Hello";';
      const new_string = 'const title = "Hello, Genie";\nconst subtitle = "Ready to commit";';
      await toolCall("edit", { path, old_string, new_string }, `Edited ${path}`);
      files.set(path, {
        change: n ? "added" : "modified",
        diff: n
          ? `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,2 @@\n+${new_string.split("\n").join("\n+")}\n`
          : `diff --git a/${path} b/${path}\nindex 1a2b3c4..5d6e7f8 100644\n--- a/${path}\n+++ b/${path}\n@@ -1,3 +1,4 @@\n import React from "react";\n-${old_string}\n+${new_string.split("\n").join("\n+")}\n export default title;\n`,
      });
      if (!files.has("src/App.test.tsx") && /\btests?\b/i.test(prompt)) {
        const test = "src/App.test.tsx";
        files.set(test, { change: "added", diff: `diff --git a/${test} b/${test}\nnew file mode 100644\n--- /dev/null\n+++ b/${test}\n@@ -0,0 +1,3 @@\n+import { expect, it } from "vitest";\n+import title from "./App";\n+it("greets", () => expect(title).toContain("Genie"));\n` });
        await toolCall("write", { path: test, content: "…" }, `Wrote ${test}`);
      }
      if (/\btests?\b/i.test(prompt)) {
        const fail = /\bfail/i.test(prompt);
        await toolCall("shell", { command: "bun run test" }, fail ? " FAIL  src/App.test.tsx > greets\n Test Files  1 failed (1)\n      Tests  1 failed | 11 passed (12)" : " ✓ src/App.test.tsx (1 test)\n Test Files  3 passed (3)\n      Tests  12 passed (12)", true);
      }
      if (/\b(lint|typecheck|tsc)\b/i.test(prompt)) await toolCall("shell", { command: "bun run typecheck" }, "$ tsc --noEmit -p .", true);
    };
    const stream = async () => {
      if (scripted?.log) await toolCall("shell", { command: scripted.log.command }, scripted.log.output);
      if (agentFlow) await runAgentFlow();
      else if (editFlow) await runEditFlow();
      else if (/dev server|preview/i.test(prompt) && s.info.kind === "code") {
        const callPart = uid("prt");
        const call_id = uid("call");
        const input = { name: "web", runtimeExecutable: "npm", runtimeArgs: ["run", "dev"], port: 5173 };
        const part: Part = { type: "tool_call", id: callPart, call_id, name: "preview_start", input };
        publish(s, { type: "part.started", kind: "tool_call", message_id: msgId, part_id: callPart }, true, turn_id);
        assistant.parts.push(part);
        publish(s, { type: "part.ended", part_id: callPart, part }, true, turn_id);
        publish(s, { type: "tool.started", call_id, name: "preview_start", resource: "Bash(npm run dev)" }, true, turn_id);
        const srv = await startDev(s.info.session_id, "web");
        const resPart = uid("prt");
        const result: Part = { type: "tool_result", id: resPart, call_id, content: `\`web\`: running at ${srv.url} (npm run dev), pid 4242. Saved to .genie/launch.json.`, is_error: false };
        assistant.parts.push(result);
        publish(s, { type: "tool.ended", call_id, outcome: "ok", result_part_id: resPart }, true, turn_id);
        publish(s, { type: "part.ended", part_id: resPart, part: result }, true, turn_id);
      } else if (/permission|run|shell/i.test(prompt)) {

        const callPart = uid("prt");
        const call_id = uid("call");
        publish(s, { type: "part.started", kind: "tool_call", message_id: msgId, part_id: callPart }, true, turn_id);
        const command = 'ps aux | egrep -i "vite|tauri" | head -20';
        const cwd = s.info.workspace_id || "/Users/me/projects/app";
        const part: Part = { type: "tool_call", id: callPart, call_id, name: "shell", input: { command } };
        assistant.parts.push(part);
        publish(s, { type: "part.ended", part_id: callPart, part }, true, turn_id);
        publish(s, { type: "tool.started", call_id, name: "shell", resource: `Bash(${command})` }, true, turn_id);
        const scope = s.info.kind === "code" ? "local" : "user";
        const ask: Ask = { id: uid("ask"), kind: "permission", session_id: s.info.session_id, created_at: now(), tool: "shell", resource: `Bash(${command})`, preview: { type: "command", command, cwd }, save_suggestions: [{ rule: "Bash(ps:*)", scope }, { rule: "Bash(egrep:*)", scope }], turn_id };
        publish(s, { type: "permission.asked", ask }, true, turn_id);
        setStatus(s, "awaiting_ask");
        const answer = await askUser(ask);
        publish(s, { type: "permission.resolved", ask_id: ask.id, by: { client_instance_id: "mock", client_kind: "desktop" }, decision: (answer.decision as "once") ?? "reject" }, true, turn_id);
        setStatus(s, "running");
        const resPart = uid("prt");
        const ok = answer.decision === "once" || answer.decision === "always";
        const result: Part = { type: "tool_result", id: resPart, call_id, content: ok ? "total 0\ndrwxr-xr-x  2 me  staff  64 .\n" : "declined", is_error: !ok };
        assistant.parts.push(result);
        publish(s, { type: "tool.ended", call_id, outcome: ok ? "ok" : "declined", result_part_id: resPart }, true, turn_id);
        publish(s, { type: "part.ended", part_id: resPart, part: result }, true, turn_id);
      }
      if (scripted?.thinking && !cancelled) {
        const rId = uid("prt");
        publish(s, { type: "part.started", kind: "reasoning", message_id: msgId, part_id: rId }, true, turn_id);
        for (const chunk of scripted.thinking.match(/\S+\s*/g) ?? []) {
          if (cancelled) break;
          await new Promise((r) => setTimeout(r, tick * 2));
          publish(s, { type: "part.delta", part_id: rId, text: chunk }, false, turn_id);
        }
        const rPart: Part = { type: "reasoning", id: rId, text: scripted.thinking };
        assistant.parts.push(rPart);
        publish(s, { type: "part.ended", part_id: rId, part: rPart }, true, turn_id);
      }
      const partId = uid("prt");
      publish(s, { type: "part.started", kind: "text", message_id: msgId, part_id: partId }, true, turn_id);
      const tokens = text.match(/\S+\s*|\s+/g) ?? [];
      for (let i = 0; i < tokens.length; i += 2) {
        if (cancelled) break;
        await new Promise((r) => setTimeout(r, tick));
        publish(s, { type: "part.delta", part_id: partId, text: tokens.slice(i, i + 2).join("") }, false, turn_id);
      }
      const full = cancelled ? text.slice(0, 40) : text;
      const part: Part = { type: "text", id: partId, text: full, ...(!cancelled && scripted?.citations ? { citations: scripted.citations } : {}) };
      assistant.parts.push(part);
      publish(s, { type: "part.ended", part_id: partId, part }, true, turn_id);
      if (!s.info.title) {
        s.info.title = mockTitle(prompt);
        publish(s, { type: "session.updated", title: s.info.title }, true);
      }
      finish(cancelled ? "cancelled" : scripted?.error ? "failed" : "completed");
    };
    void stream();
  }

  function termWrite(t: MockTerm, text: string) {
    const bin = toBin(text);
    const start = t.ringStart + t.ring.length;
    t.ring += bin;
    if (t.ring.length > ringCap) {
      const drop = t.ring.length - ringCap;
      t.ring = t.ring.slice(drop);
      t.ringStart += drop;
    }
    if (t.attached) {
      notify("event", { session_id: t.sessionId, ts: now(), event: { type: "terminal.output", terminal_id: t.id, start, end: start + bin.length, data_b64: btoa(bin) } });
    }
  }

  function termExit(t: MockTerm, code: number | null) {
    terms.delete(t.id);
    notify("terminal.exited", { terminal_id: t.id, code });
  }

  function termInput(t: MockTerm, bin: string) {
    const text = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    for (const ch of text) {
      if (ch === "\r") {
        const line = t.line.trim();
        t.line = "";
        if (line === "exit" || line.startsWith("exit ")) {
          termWrite(t, "\r\nexit\r\n");
          termExit(t, Number(line.slice(5)) || 0);
          return;
        }
        const out = !line ? "" : line.startsWith("echo ") ? `${line.slice(5)}\r\n` : `mock: command not found: ${line.split(" ")[0]}\r\n`;
        termWrite(t, `\r\n${out}${PROMPT}`);
      } else if (ch === "\x7f") {
        if (t.line) {
          t.line = t.line.slice(0, -1);
          termWrite(t, "\b \b");
        }
      } else {
        t.line += ch;
        termWrite(t, ch);
      }
    }
  }

  function term(id: unknown): MockTerm {
    const t = terms.get(String(id));
    if (!t) throw err("not_found", "terminal not found", -32004);
    return t;
  }

  function session(id: unknown): MockSession {
    const s = sessions.get(String(id));
    if (!s) throw err("not_found", `no session ${String(id)}`, -32004);
    return s;
  }

  const mcpServers: { name: string; scope: string; status: string; tools: number; transport: string; target: string; authed: boolean }[] = [
    { name: "files", scope: "user", status: "connected", tools: 4, transport: "stdio", target: "npx -y @modelcontextprotocol/server-filesystem ~/notes", authed: false },
  ];
  const mcpChanged = (name: string) => {
    const x = mcpServers.find((m) => m.name === name);
    if (workspaceOn) notify("mcp.status", { name, status: x?.status ?? "disabled" });
  };
  const handlers: Record<string, (p: Record<string, any>) => unknown> = {
    "workspace.subscribe": () => {
      workspaceOn = true;
      setTimeout(() => notify("workspace.snapshot", { sessions: [...sessions.values()].map(summary), pending_asks: pendingAsks.size, clients: [] }), 0);
      return {};
    },
    "session.list": () => ({ items: [...sessions.values()].map(summary) }),
    "session.create": (p) => {
      // Same checks as the engine: valid variable names; a setup script needs a folder.
      // A script containing "exit 1" stands for one that fails.
      for (const name of Object.keys(p.env ?? {})) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw err("invalid_params", `"${name}" is not a valid environment variable name`, -32602);
      if (typeof p.setup_script === "string" && p.setup_script.trim()) {
        if (!p.workspace_path) throw err("invalid_params", "a setup script needs a workspace_path to run in", -32602);
        if (/\bexit\s+[1-9]/.test(p.setup_script)) throw err("invalid_state", "The setup script failed (exit code 1):\nmock setup failure", -32000);
      }
      const id = uid("ses");
      const s: MockSession = {
        info: { session_id: id, kind: p.kind ?? "chat", model: p.model, effort: p.effort ?? null, mode: p.mode ?? "default", head_seq: 0, status: "idle", created_at: now(), updated_at: now(), incognito: !!p.incognito, project_id: p.project_id ?? null, workspace_id: p.workspace_path ?? null, title: null, web_search: p.web_search ?? true, code_execution: p.code_execution ?? false, ...(p.kind !== "code" && ["document", "slides", "sheet"].includes(p.artifact_kind) ? { artifact_kind: p.artifact_kind } : {}) },
        events: [],
        messages: [],
        subscribed: false,
      };
      sessions.set(id, s);
      publish(s, { type: "session.created", kind: s.info.kind, mode: s.info.mode, model: s.info.model });
      if (workspaceOn) notify("session.listed", { change: "created", session: summary(s) });
      return { session_id: id };
    },
    "session.get": (p) => {
      const s = session(p.session_id);
      const path = pathOf(s, p.leaf_id ?? s.leaf);
      const subagents: SubagentSummary[] = [...mockAgents.values()]
        .filter((a) => a.parent === s)
        .map((a) => ({ child_session_id: a.id, parent_session_id: s.info.session_id, ...(a.ended ? { status: a.ended } : {}), agent: a.agent, description: a.description, background: a.background, ...(a.background || a.ended ? {} : { call_id: a.callId }), ...(a.progress ? { progress: { ...a.progress, background: a.background } } : {}) }));
      return { session: { ...s.info, active_leaf_id: s.leaf ?? null }, path, siblings: siblingsOf(s, path), subagents };
    },
    "session.subscribe": (p) => {
      const s = session(p.session_id);
      s.subscribed = true;
      const after = p.after_seq ?? 0;
      setTimeout(() => {
        for (const e of s.events) if ((e.seq ?? 0) > after) notify("event", e);
        notify("session.synced", { session_id: s.info.session_id, seq: s.info.head_seq });
      }, 0);
      return { head_seq: s.info.head_seq, status: s.info.status, driver: null };
    },
    "session.unsubscribe": (p) => {
      session(p.session_id).subscribed = false;
      return {};
    },
    "session.prompt": (p) => {
      const s = session(p.session_id);
      const id = uid("msg");
      const parts = p.parts as InputPart[];
      // `client` built-ins never reach the model (06 §9.1, SA-48).
      const first = parts[0];
      const typed = first?.type === "command" ? first.name : first?.type === "text" ? /^\/(\S+)/.exec(first.text.trimStart())?.[1] : undefined;
      const builtin = typed ? MOCK_BUILTINS.find((b) => b.name === typed || b.aliases?.includes(typed)) : undefined;
      if (builtin && builtin.route === "client") throw err("command_not_prompt", `/${builtin.name} is a client command; run it in the client`, -32014);
      const text = parts.map((x) => (x.type === "text" ? x.text : x.type === "command" ? `/${x.name} ${x.args}`.trim() : "")).join("");
      // Edit (D24): branch from the edited message's parent, like the engine.
      const edited = p.edit_of ? s.messages.find((m) => m.id === p.edit_of) : undefined;
      const parent = edited ? (edited.parent_id ?? null) : (p.parent_id ?? s.leaf ?? null);
      s.messages.push({ id, role: "user", parts: [{ type: "text", id: uid("prt"), text }], created_at: now(), parent_id: parent });
      s.leaf = id;
      publish(s, { type: "message.admitted", message_id: id, delivery: p.delivery, parts, role: "user", source: "user", parent_id: p.parent_id ?? null });
      if (!s.running) runTurn(s, text, id);
      return { message_id: id, inbox_id: uid("inb") };
    },
    "session.interrupt": (p) => {
      // A subagent's id stops just that agent (no report).
      const agent = mockAgents.get(p.session_id as string);
      if (agent && !agent.ended) {
        agent.stopped = true;
        return { interrupted: true };
      }
      const s = session(p.session_id);
      if (p.stop_subagents) for (const a of mockAgents.values()) if (a.parent === s && !a.ended) a.stopped = true;
      const was = !!s.running;
      s.running?.cancel();
      return { interrupted: was };
    },
    "session.background_tool": (p) => {
      const detach = mockDetach.get(p.call_id as string);
      detach?.();
      return { backgrounded: !!detach };
    },
    "session.update": (p) => {
      const s = session(p.session_id);
      const { session_id: _ignored, ...changes } = p;
      if ("project_id" in changes) {
        if (s.info.kind !== "chat") throw err("invalid_params", "only Chat sessions belong to projects", -32602);
        if (changes.project_id && !projects.some((x) => x.project_id === changes.project_id)) throw err("not_found", "no such project", -32004);
        changes.project_id = changes.project_id || null;
      }
      if (changes.active_leaf_id) {
        if (!s.messages.some((m) => m.id === changes.active_leaf_id)) throw err("not_found", "no such message", -32004);
        s.leaf = changes.active_leaf_id;
      }
      Object.assign(s.info, changes);
      publish(s, { type: "session.updated", ...changes });
      if (workspaceOn) notify("session.listed", { change: "updated", session: summary(s) });
      return {};
    },
    "session.delete": (p) => {
      const s = session(p.session_id);
      sessions.delete(s.info.session_id);
      for (const t of [...terms.values()]) if (t.sessionId === s.info.session_id) termExit(t, null);
      if (workspaceOn) notify("session.listed", { change: "deleted", session: summary(s) });
      return {};
    },
    "session.take_over": () => ({}),
    "session.resume": () => ({}),
    "session.regenerate": (p) => {
      // Like the engine: a sibling reply under the user message above `message_id` (D24).
      const s = session(p.session_id);
      const byId = new Map(s.messages.map((m) => [m.id, m]));
      let user = byId.get(p.message_id);
      if (!user || user.role !== "assistant") throw err("invalid_params", "message_id must be an assistant message", -32602);
      while (user && user.role !== "user") user = user.parent_id ? byId.get(user.parent_id) : undefined;
      if (!user) throw err("invalid_params", "regenerate: no user message above", -32602);
      if (s.running) throw err("busy", "a turn is running", -32000);
      s.leaf = user.id;
      runTurn(s, user.parts.map((x) => (x.type === "text" ? x.text : "")).join(""), user.id);
      return {};
    },
    "session.search": (p) => ({
      hits: [...sessions.values()]
        .filter((s) => (s.info.title ?? "").toLowerCase().includes(String(p.query).toLowerCase()))
        .map((s) => ({ session_id: s.info.session_id, message_id: "", snippet: s.info.title ?? "" })),
    }),
    "session.export": (p) => ({ text: `# ${session(p.session_id).info.title ?? "Chat"}\n` }),
    "git.status": (p) => {
      if (session(p.session_id).info.kind !== "code") throw err("not_a_repo", "not a git repository");
      return { branch: "main", files: [...dirtyOf(p.session_id).entries()].map(([path, f]) => ({ path, change: f.change })) };
    },
    "git.diff": (p) => ({ text: [...dirtyOf(p.session_id).entries()].filter(([path]) => !p.path || path === p.path).map(([, f]) => f.diff).join("") }),
    // Checkpoints (D49), simplified: a file restore puts back the session's uncommitted
    // changes; undo brings them back.
    "checkpoint.list": (p) => ({ checkpoints: dirtyOf(p.session_id).size ? [{ message_id: "msg_mock", files_changed: dirtyOf(p.session_id).size }] : [] }),
    "checkpoint.preview": (p) => ({ files: [...dirtyOf(p.session_id).entries()].map(([path, f]) => ({ path, change: f.change })), external_changes: [], skipped: [] }),
    "checkpoint.rewind": (p) => {
      const files = dirtyOf(p.session_id);
      restoredMock.set(String(p.session_id), new Map(files));
      files.clear();
      return {};
    },
    "checkpoint.undo": (p) => {
      const kept = restoredMock.get(String(p.session_id));
      if (!kept) throw err("not_found", "nothing to undo");
      for (const [k, v] of kept) dirtyOf(p.session_id).set(k, v);
      restoredMock.delete(String(p.session_id));
      return {};
    },
    "git.commit": (p) => {
      const files = dirtyOf(p.session_id);
      if (!files.size) throw err("nothing_to_commit", "nothing to commit");
      files.clear();
      return { commit: Array.from({ length: 40 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join(""), note: null, pr_url: null };
    },
    "permission.respond": () => ({}),
    "permission.pending": () => ({ asks: [] }),
    "project.list": () => ({ projects }),
    "project.create": (p) => {
      const project_id = uid("prj");
      projects.push({ project_id, name: p.name, instructions: p.instructions ?? "", starred: false });
      return { project_id };
    },
    "model.list": (p) => ({
      // Like the daemon: the catalog lists every provider's models, connected or not, minus
      // the ones turned off in Settings → Models unless `include_hidden`.
      models: [
        { id: "anthropic/claude-sonnet-4-5", name: "Claude Sonnet 4.5", provider: "anthropic", context_window: 200000, effort_levels: ["low", "medium", "high"] },
        { id: "openai/gpt-5.2", name: "GPT-5.2", provider: "openai", context_window: 400000, effort_levels: ["low", "medium", "high"] },
        { id: "mock/genie-small", name: "Genie Small", provider: "mock", context_window: 128000, effort_levels: [] },
        { id: "mock/genie-large", name: "Genie Large", provider: "mock", context_window: 200000, effort_levels: ["low", "medium", "high"] },
        { id: "mock/genie-test", name: "Genie Test", provider: "mock", context_window: mockWindow("mock/genie-test"), effort_levels: [] },
        ...(azureConfig ? [{ id: azureModelId(azureConfig), name: "GPT-5.2 (Azure)", provider: "azure-foundry", context_window: 400000, effort_levels: [] }] : []),
      ].filter((m) => p.include_hidden || !((config.hiddenModels as string[] | undefined) ?? []).includes(m.id)),
    }),
    "provider.list": () => ({ providers }),
    "provider.test": () => ({ ok: true, latency_ms: 120 }),
    "provider.credential.add": (p) => {
      const pr = providers.find((x) => x.id === p.provider);
      const credential_id = uid("cred");
      pr?.credentials.push({ credential_id, kind: p.kind, label: p.label, active: true, hint: String(p.secret ?? "").slice(-4) });
      if (pr) pr.status = "ready";
      return { credential_id };
    },
    "provider.credential.remove": () => ({}),
    "provider.credential.activate": () => ({}),
    "provider.login.start": () => ({ login_id: uid("login"), user_code: "ABCD-EFGH", verification_uri: "https://microsoft.com/devicelogin" }),
    "provider.login.status": () => ({ state: "pending" }),
    "catalog.status": () => ({ source: "bundled", fetched_at: now() }),
    "config.schema": () => ({
      schema: {
        type: "object",
        properties: {
          model: { type: "string", description: "Default model id for new sessions." },
          smallModel: { type: ["string", "null"], description: "Model used for titles and compaction." },
          effort: { type: ["string", "null"], enum: ["low", "medium", "high", null], description: "Default reasoning effort." },
          hiddenModels: { type: ["array", "null"], items: { type: "string" }, description: "Model ids left out of the model pickers." },
          updates: { type: "object", properties: { auto: { type: "boolean", description: "Download and install updates automatically." }, channel: { type: "string", description: "stable or beta." } } },
          theme: { $ref: "#/$defs/Theme" },
          memory: { $ref: "#/$defs/Toggle" },
          telemetry: { type: "object", properties: { crashReports: { type: "boolean" }, usage: { type: "boolean" } } },
          providers: { type: "object", additionalProperties: true },
        },
        $defs: { Theme: { type: "string", enum: ["system", "light", "dark"] }, Toggle: { type: "object", properties: { enabled: { type: "boolean" } } } },
      },
      ui: {
        keys: {
          model: { title: "Default model", scopes_allowed: ["user", "project", "local"], restart_required: false, advanced: false },
          smallModel: { title: "Small model", scopes_allowed: ["user", "project", "local"], restart_required: false, advanced: true },
          effort: { title: "Reasoning effort", scopes_allowed: ["user", "project", "local"], restart_required: false, advanced: false },
          hiddenModels: { title: "Hidden models", scopes_allowed: ["user"], restart_required: false, advanced: false },
          "updates.auto": { title: "Automatic updates", scopes_allowed: ["user"], restart_required: false, advanced: false },
          "updates.channel": { title: "Update channel", scopes_allowed: ["user"], restart_required: true, advanced: true },
          theme: { title: "Theme", scopes_allowed: ["user"], restart_required: false, advanced: false },
          "memory.enabled": { title: "Memory", scopes_allowed: ["user"], restart_required: false, advanced: false },
          "telemetry.crashReports": { title: "Crash reports", scopes_allowed: ["user"], restart_required: false, advanced: false },
          "telemetry.usage": { title: "Usage analytics", scopes_allowed: ["user"], restart_required: false, advanced: false },
          providers: { title: "Providers", scopes_allowed: ["user"], restart_required: false, advanced: false },
        },
      },
    }),
    "config.get": (p) => {
      const keys: string[] = p.keys ?? Object.keys(config);
      const values: Record<string, unknown> = {};
      const sources: Record<string, string> = {};
      for (const k of keys)
        if (k in config) {
          values[k] = config[k];
          sources[k] = "user";
        }
      return { values, sources, locked: keys.filter((k) => lockedKeys.includes(k)) };
    },
    "config.set": (p) => {
      if (lockedKeys.includes(String(p.key))) throw err("locked", "managed by policy", -32011);
      if (p.key === "model" && typeof p.value !== "string") throw err("invalid_params", "model must be a string", -32602);
      // `providers.<id>` writes land inside the `providers` object, as in the daemon.
      const [top, ...rest] = String(p.key).split(".");
      if (top === "providers" && rest.length) config.providers = { ...((config.providers as Record<string, unknown>) ?? {}), [rest.join(".")]: p.value };
      else config[p.key] = p.value;
      return {};
    },
    "config.diagnostics": () => ({ problems: [] }),
    "policy.effective": () => ({ values: {}, source_per_key: {} }),
    "memory.list": () => ({ items: memory }),
    "memory.delete": (p) => {
      const i = memory.findIndex((m) => m.memory_id === p.memory_id);
      if (i >= 0) memory.splice(i, 1);
      return {};
    },
    "memory.update": (p) => {
      const m = memory.find((x) => x.memory_id === p.memory_id);
      if (m) Object.assign(m, { text: p.text, title: p.title ?? m.title, updated_at: now() });
      return {};
    },
    "memory.set_pinned": (p) => {
      const m = memory.find((x) => x.memory_id === p.memory_id);
      if (!m) throw err("not_found", "memory not found", -32004);
      m.pinned = p.pinned;
      return {};
    },
    "memory.set_state": () => ({}),
    // Mirrors MemoryControl::index: per scope, entries newest first, capped at 8 KiB.
    "memory.preview": (p) => {
      const cap = 8 * 1024;
      const scopes: [string, string][] = [["global", "global"]];
      if (p.project_id) scopes.push([p.project_id, "project"]);
      return {
        state: "on",
        allowed: true,
        cap_bytes: cap,
        scopes: scopes.map(([scope, label]) => {
          const all = memory.filter((m) => m.scope === scope);
          const lines: string[] = [];
          const included: string[] = [];
          let bytes = 0;
          for (const m of all) {
            const more = m.text.trim() !== m.title.trim();
            const line = `${m.title.trim()} (id: ${m.memory_id}${more ? ", more" : ""})`;
            if (bytes + line.length > cap) break;
            bytes += line.length;
            lines.push(line);
            included.push(m.memory_id);
          }
          if (all.some((m) => included.includes(m.memory_id) && m.text.trim() !== m.title.trim())) lines.push("(`more`: read the full entry with `memory_get`)");
          if (included.length < all.length && !lines.some((l) => l.startsWith("(more memories"))) lines.push("(more memories are stored; use `memory_search` to find them)");
          const text = lines.length ? [`<memory scope="${label}">`, ...lines.map((l) => `- ${l}`), "</memory>"].join("\n") : "";
          return { scope, label, text, included, total: all.length, stale: 0, bytes };
        }),
      };
    },
    "mcp.list": () => ({ servers: mcpServers.map((x) => ({ ...x })) }),
    "mcp.add": (p) => {
      const c = p.config as { type?: string; url?: string; command?: string; args?: string[] };
      const http = c.type === "http";
      const target = http ? (c.url ?? "") : [c.command ?? "", ...(c.args ?? [])].join(" ");
      const row = { name: p.name as string, scope: (p.scope as string) ?? "user", status: http ? "needs_auth" : "connected", tools: http ? 0 : 3, transport: http ? "http" : "stdio", target, authed: false };
      const i = mcpServers.findIndex((x) => x.name === p.name);
      if (i >= 0) mcpServers[i] = row;
      else mcpServers.push(row);
      mcpChanged(p.name as string);
      return {};
    },
    "mcp.remove": (p) => {
      const i = mcpServers.findIndex((x) => x.name === p.name);
      if (i < 0) throw new Error(`no MCP server \`${p.name}\` in that scope`);
      mcpServers.splice(i, 1);
      mcpChanged(p.name as string);
      return {};
    },
    "mcp.set_enabled": (p) => {
      const x = mcpServers.find((s) => s.name === p.name);
      if (x && !p.session_id) x.status = p.enabled ? (x.transport === "http" && !x.authed ? "needs_auth" : "connected") : "disabled";
      mcpChanged(p.name as string);
      return {};
    },
    "mcp.auth.start": (p) => {
      const x = mcpServers.find((s) => s.name === p.name);
      if (x) Object.assign(x, { status: "connected", authed: true, tools: 6 });
      mcpChanged(p.name as string);
      return { auth_url: `https://auth.example.test/authorize?server=${encodeURIComponent(p.name)}` };
    },
    "mcp.auth.clear": (p) => {
      const x = mcpServers.find((s) => s.name === p.name);
      if (x) Object.assign(x, { status: "needs_auth", authed: false, tools: 0 });
      mcpChanged(p.name as string);
      return {};
    },
    "mcp.logs": (p) => ({ lines: [`[${p.name}] started`, `[${p.name}] initialize ok`] }),
    "mcp.tools": (p) => ({ items: p.name === "files" ? ["read_file", "write_file", "list_dir", "search"].map((n) => ({ name: n, model_name: `mcp__files__${n}`, description: `${n.replace("_", " ")}` })) : [] }),
    "mcp.resources": (p) => ({ items: p.name === "files" ? [{ uri: "file:///notes/todo.md", name: "todo.md", mimeType: "text/markdown" }, { uriTemplate: "file:///{path}", name: "any file" }] : [] }),
    "mcp.prompts": (p) => ({ items: p.name === "files" ? [{ name: "summarize", description: "Summarize a file", arguments: [{ name: "path", required: true }, { name: "style" }] }] : [] }),
    "mcp.resource.read": (p) => {
      const blob_id = uid("blob");
      blobs.set(blob_id, btoa(`resource ${p.uri}`));
      return { blob_id, mime: "text/markdown" };
    },
    "command.list": (p) => {
      const kind = p.session_id ? session(p.session_id).info.kind : (p.kind ?? "chat");
      return {
        commands: [
          ...MOCK_BUILTINS.filter((b) => kind === "code" || !b.codeOnly).map(({ codeOnly: _c, ...b }) => b),
          { name: "review", description: "Review the current changes", args_hint: "[focus]", source: "user", route: "prompt", immediate: false },
          { name: "pdf", description: "Read and fill PDFs", source: "skill", route: "prompt", immediate: false },
          { name: "files:summarize", description: "Summarize a file", args_hint: "<path> [style]", source: "mcp_prompt", route: "prompt", immediate: false, server: "files" },
        ],
        diagnostics: [],
      };
    },
    "session.compact": (p) => {
      // Like the engine: summarise the path so far into a compaction message; later context counts from it.
      const s = session(p.session_id);
      if (s.running) throw err("invalid_state", "a turn is running", -32010);
      const before = mockContextTokens(s);
      setStatus(s, "compacting");
      setTimeout(() => {
        const asked = pathOf(s, s.leaf)
          .filter((m) => m.role === "user")
          .map((m) => m.parts.map((x) => (x.type === "text" ? x.text : "")).join(" ").trim().slice(0, 80))
          .filter(Boolean);
        const focus = typeof p.focus === "string" && p.focus.trim() ? `\n\nKept in detail: ${p.focus.trim()}.` : "";
        const summary = `Summary of the conversation so far. The user asked about: ${asked.map((a) => `“${a}”`).join(", ") || "nothing yet"}. Large tool output was condensed to its result.${focus}`;
        const id = uid("msg");
        const partId = uid("prt");
        const part: Part = { type: "compaction", id: partId, summary, native: false };
        s.messages.push({ id, role: "assistant", parts: [part], created_at: now(), parent_id: s.leaf ?? pathOf(s, s.leaf).at(-1)?.id ?? null, turn_id: null, model: s.info.model });
        s.leaf = id;
        publish(s, { type: "part.started", kind: "compaction", message_id: id, part_id: partId }, true);
        publish(s, { type: "part.ended", part_id: partId, part }, true);
        const after = mockContextTokens(s);
        publish(s, { type: "session.compacted", compaction_message_id: id, native: false, tokens_before: before, tokens_after: after, trigger: "manual" }, true);
        publish(s, { type: "usage.updated", context_tokens: after, context_window: mockWindow(s.info.model), cost: { usd: 0 }, session: { input_tokens: 0, output_tokens: 0 } }, false);
        setStatus(s, "idle");
      }, tick * 10 + 300);
      return {};
    },
    // Settings → Models → Model logs: a few recorded calls (built on demand so they point
    // at this preview's sessions), cleared by `model_logs.clear`.
    "model_logs.list": (p) => {
      const all = mockLogs();
      const q = String(p.query ?? "").toLowerCase();
      const items = all
        .filter((r) => !p.issues_only || r.error || r.attempts.length > 1)
        .filter((r) => !q || JSON.stringify(r).toLowerCase().includes(q))
        .slice(0, p.limit ?? 100)
        .map((r) => ({
          id: r.id,
          started_ms: r.started_ms,
          session_id: r.tag.session_id,
          turn_id: r.tag.turn_id,
          step: r.tag.step,
          purpose: r.tag.purpose,
          provider: r.provider,
          protocol: r.protocol,
          model: r.model,
          status: r.response_status,
          finish: r.finish,
          error: r.error,
          cancelled: false,
          retries: r.attempts.length - 1,
          input_tokens: r.usage?.input_total ?? 0,
          cache_read_tokens: r.usage?.cache_read ?? 0,
          output_tokens: r.usage?.output_total ?? 0,
          ttft_ms: r.ttft_ms,
          total_ms: r.total_ms,
          bytes: JSON.stringify(r).length,
        }));
      return {
        items,
        total_count: all.length,
        total_bytes: all.reduce((a, r) => a + JSON.stringify(r).length, 0),
        recording: config["modelLogs.enabled"] === true && !lockedKeys.includes("modelLogs.enabled"),
        locked: lockedKeys.includes("modelLogs.enabled"),
        retention_days: Number(config["modelLogs.retentionDays"] ?? 7),
        dir: "C:/Users/you/AppData/Roaming/Genie/logs/model",
      };
    },
    "model_logs.get": (p) => {
      const r = mockLogs().find((x) => x.id === p.id);
      if (!r) throw err("not_found", `no model log \`${p.id}\``, -32004);
      return { record: r };
    },
    "model_logs.clear": () => {
      logsCleared = true;
      return {};
    },
    "skill.list": () => ({ skills: [{ id: "pdf", name: "PDF", description: "Read and fill PDFs", enabled: true, source: "builtin" }] }),
    "usage.query": (p) => {
      // A fixed month-to-date baseline per project (Demo project near its sample budget) plus
      // every reply sent in this preview, so budget warnings can be demonstrated.
      const acc = new Map<string, { input_tokens: number; output_tokens: number; usd: number }>([
        ["prj_demo", { input_tokens: 610_000, output_tokens: 205_000, usd: 1.64 }],
        ["", { input_tokens: 96_000, output_tokens: 24_000, usd: 0.4 }],
      ]);
      for (const s of sessions.values())
        for (const m of s.messages) {
          if (m.role !== "assistant" || !m.usage) continue;
          const k = s.info.project_id ?? "";
          const a = acc.get(k) ?? { input_tokens: 0, output_tokens: 0, usd: 0 };
          a.input_tokens += m.usage.input_tokens ?? 0;
          a.output_tokens += m.usage.output_tokens ?? 0;
          a.usd += m.cost?.usd ?? 0;
          acc.set(k, a);
        }
      const byProject = (p.group_by ?? []).includes("project");
      const rows = [...acc].map(([k, a]) => ({ keys: [k], usage: { input_tokens: a.input_tokens, output_tokens: a.output_tokens }, cost: { usd: a.usd } }));
      if (byProject && p.group_by.length === 1) return { rows };
      if (!p.group_by?.length) return { rows: [{ keys: [], usage: { input_tokens: rows.reduce((n, r) => n + r.usage.input_tokens, 0), output_tokens: rows.reduce((n, r) => n + r.usage.output_tokens, 0) }, cost: { usd: rows.reduce((n, r) => n + r.cost.usd, 0) } }] };
      return { rows: [{ keys: ["mock"], usage: { input_tokens: 12000, output_tokens: 3400 }, cost: { usd: 0.12 } }] };
    },
    "daemon.status": () => ({ version: "0.1.0-mock", pid: 1, uptime_s: 42, socket: "mock", channel: "dev", clients: [], sessions_running: 0 }),
    "doctor.run": () => ({ checks: [{ id: "daemon", status: "ok", detail: "mock engine" }] }),
    "diagnostics.collect": () => ({ text: "mock diagnostics" }),
    "artifact.list": (p) => ({
      artifacts: [...arts.values()]
        .filter((a) => a.card.session_id === p.session_id)
        .map((a) => ({ artifact_id: a.card.artifact_id, title: a.card.title, type: a.card.type, versions: a.versions.map((_, i) => i + 1) })),
    }),
    "artifact.get": (p) => {
      const a = arts.get(p.artifact_id);
      const v = a?.versions[p.n - 1];
      if (!a || !v) throw err("not_found", "artifact version not found");
      return { title: a.card.title, type: a.card.type, content: v.content };
    },
    "artifact.recent": (p) => {
      const q = String(p.query ?? "").toLowerCase();
      const offset = Number(p.offset ?? 0);
      const all = [...arts.values()].map((a) => a.card).filter((a) => !q || a.title.toLowerCase().includes(q)).sort((a, b) => b.updated - a.updated);
      return { artifacts: all.slice(offset, offset + Number(p.limit ?? 60)) };
    },
    "artifact.create": (p) => {
      if (!["document", "slides", "sheet"].includes(p.type)) throw err("invalid_params", `the app creates document, slides, sheet artifacts, not \`${p.type}\``, -32602);
      if (!sessions.has(p.session_id)) throw err("not_found", "session not found", -32004);
      const id = uid("art");
      const t = Date.now();
      const empty = p.type === "slides" ? '{\n  "v": 1,\n  "slides": []\n}' : p.type === "sheet" ? '{\n  "v": 1,\n  "sheets": [\n    {\n      "name": "Sheet1",\n      "cells": {}\n    }\n  ]\n}\n' : "";
      arts.set(id, { card: { artifact_id: id, session_id: p.session_id, session_title: null, type: p.type, title: String(p.title || "Untitled").trim(), latest_n: 1, created: t, updated: t }, versions: [{ content: p.content ?? empty, user: true }] });
      return { artifact_id: id, n: 1 };
    },
    "artifact.save": (p) => {
      const a = arts.get(p.artifact_id);
      if (!a) throw err("not_found", "artifact not found", -32004);
      if (p.base_n !== a.versions.length) throw err("conflict", `artifact changed: version ${a.versions.length} is newer than ${p.base_n}`, -32005);
      if (a.card.type !== "document") {
        try {
          JSON.parse(p.content);
        } catch (e) {
          throw err("invalid_params", `the ${a.card.type} JSON is not valid: ${(e as Error).message}`, -32602);
        }
      }
      const last = a.versions[a.versions.length - 1];
      if (last?.user) last.content = p.content;
      else a.versions.push({ content: p.content, user: true });
      a.card = { ...a.card, latest_n: a.versions.length, updated: Date.now() };
      return { artifact_id: a.card.artifact_id, n: a.versions.length };
    },
    // `?mockBrowser` in the browser preview pretends Chrome is installed (pane screenshots).
    "browser.status": () => ({
      installed: typeof location !== "undefined" && /[?&]mockBrowser\b/.test(location.search) ? [{ kind: "chrome", path: "chrome", version: "130" }] : [],
      running: false,
      profile_path: "",
    }),
    "import.scan": () => ({ report: { items: [] } }),
    // No real disk here: paths with a "missing" segment stand for a moved or deleted folder.
    "workspace.check": (p) => ({ path: p.path, exists: !/[\\/]missing([\\/]|$)/.test(p.path) }),
    "fs.list": (p) => mockFsList(p.path ?? null),
    "trust.get": (p) => ({ path: p.path, state: trusted.has(p.path) ? "trusted" : "unknown" }),
    "trust.set": (p) => {
      if (p.decision === "revoke") trusted.delete(p.path);
      else trusted.set(p.path, { path: p.path, decision: p.decision === "deny" ? "deny" : "trust", decided_at: now(), approvals: 0 });
      return {};
    },
    "trust.list": () => ({ items: [...trusted.values()] }),
    "permissions.rules.list": () => ({ rules }),
    "permissions.rules.remove": (p) => {
      const i = rules.findIndex((r) => r.rule === p.rule && r.class === p.class && r.scope === p.scope);
      if (i < 0) throw err("not_found", "no such rule", -32004);
      if (rules[i].locked) throw err("locked", "managed by policy", -32011);
      rules.splice(i, 1);
      return {};
    },
    "data.delete_all.begin": () => {
      deleteToken = uid("tok");
      return { token: deleteToken, expires_in_s: 120, sessions: sessions.size, projects: projects.length, memories: memory.length, artifacts: 0, blob_bytes: 2048, clears_audit: true };
    },
    "data.delete_all.confirm": (p) => {
      if (!deleteToken || p.token !== deleteToken) throw err("invalid_params", "token expired", -32602);
      deleteToken = null;
      const n = sessions.size;
      for (const s of [...sessions.values()]) {
        sessions.delete(s.info.session_id);
        for (const t of [...terms.values()]) if (t.sessionId === s.info.session_id) termExit(t, null);
      }
      projects.splice(0);
      memory.splice(0);
      return { sessions_deleted: n, audit_cleared: true };
    },
    "project.file.list": (p) => ({ files: projectFiles.filter((f) => f.project_id === p.project_id).map(({ project_id: _p, ...f }) => f) }),
    "project.file.add": (p) => {
      const file_id = uid("pf");
      projectFiles.push({ project_id: p.project_id, file_id, name: p.name, blob_id: p.blob_id, size: 100, tokens: 25, added_at: now() });
      return { file_id };
    },
    "project.file.remove": (p) => {
      const i = projectFiles.findIndex((f) => f.file_id === p.file_id);
      if (i >= 0) projectFiles.splice(i, 1);
      return {};
    },
    // Dev servers (ticket 47): one `web` entry per Code session; starting takes ~0.6 s.
    "preview.list": (p) => ({
      servers: devList(p.session_id),
      configs: ["web"],
      entries: [{ name: "web", command: "npm run dev", port: 5173, framework: "Vite" }],
      suggestions: [],
      launch_file: ".genie/launch.json",
      auto_verify: !noVerify.has(String(p.session_id)),
    }),
    "preview.auto_verify": (p) => {
      if (p.enabled) noVerify.delete(String(p.session_id));
      else noVerify.add(String(p.session_id));
      return {};
    },
    "preview.start": (p) => startDev(String(p.session_id), String(p.name)),
    "preview.stop": (p) => {
      const sid = String(p.session_id);
      devServers.set(sid, p.name ? devList(sid).filter((x) => x.name !== p.name) : []);
      notify("preview.changed", { session_id: sid, servers: devList(sid) });
      return {};
    },
    "preview.logs": (p) => ({ text: devList(p.session_id).some((x) => x.name === p.name) ? "  VITE v5.4.0  ready in 312 ms\n\n  ➜  Local:   http://localhost:5173/" : "" }),
    "terminal.open": (p) => {
      const s = session(p.session_id);
      if (s.info.kind !== "code") throw err("invalid_state", "terminals belong to Code sessions", -32010);
      const t: MockTerm = { id: uid("term"), sessionId: s.info.session_id, ring: "", ringStart: 0, line: "", attached: false };
      terms.set(t.id, t);
      termWrite(t, PROMPT);
      return { terminal_id: t.id };
    },
    "terminal.attach": (p) => {
      const t = term(p.terminal_id);
      t.attached = true;
      const offset = Number(p.offset ?? 0);
      const end = t.ringStart + t.ring.length;
      if (offset < t.ringStart) {
        const lastLine = t.ring.slice(t.ring.lastIndexOf("\n") + 1);
        return { truncated: true, checkpoint_b64: btoa(lastLine), replay_b64: "", end_offset: end };
      }
      return { truncated: false, checkpoint_b64: null, replay_b64: btoa(t.ring.slice(Math.min(offset, end) - t.ringStart)), end_offset: end };
    },
    "terminal.input": (p) => {
      termInput(term(p.terminal_id), atob(String(p.data_b64 ?? "")));
      return {};
    },
    "terminal.resize": (p) => {
      term(p.terminal_id);
      return {};
    },
    "terminal.close": (p) => {
      termExit(term(p.terminal_id), null);
      return {};
    },
    "blob.put.begin": () => {
      const id = uid("up");
      uploads.set(id, []);
      return { upload_id: id };
    },
    "blob.put.chunk": (p) => {
      uploads.get(p.upload_id)?.push(p.data_b64);
      return {};
    },
    "blob.put.end": (p) => {
      const blob_id = uid("blob");
      blobs.set(blob_id, (uploads.get(p.upload_id) ?? []).join(""));
      uploads.delete(p.upload_id);
      return { blob_id, sha256: "0".repeat(64) };
    },
  };

  return {
    kind: "mock",
    sessions,
    emit,
    notifications,
    async connect(onMessage) {
      listener = onMessage;
      onMessage({ kind: "status", state: "ready", engine_version: "0.1.0-mock" });
      const info: HostInfo = { client_instance_id: "desktop_mock", os: "mock", app_version: "0.1.0", batch_ms: 8, user_name: "Genie" };
      return info;
    },
    async request(method, params) {
      const h = handlers[method];
      if (!h) throw err("method_not_found", `method not found: ${method}`, -32601);
      return h((params ?? {}) as Record<string, any>);
    },
    async respond(reqId, result) {
      const f = pendingAsks.get(reqId);
      pendingAsks.delete(reqId);
      f?.("ok" in result ? result.ok : { decision: "cancel" });
    },
    async retry() {},
    async openExternal(url) {
      globalThis.open?.(url, "_blank", "noopener");
    },
    async openPath() {},
    async loadState() {
      return state;
    },
    async saveState(s) {
      state = s;
    },
    async saveFile(name) {
      return `~/Downloads/${name}`;
    },
    async gitGraph(_path, _limit, branch) {
      // A small history with a feature branch merged back, for the browser preview.
      const h = (n: number) => n.toString(16).padStart(40, "a");
      const at = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();
      const c = (n: number, parents: number[], who: string, days: number, refs: string, subject: string, body = "") => [h(n), parents.map(h).join(" "), who, at(days), refs, subject, body].join("\x1f") + "\x1e";
      // Genie's commits carry a `Genie-Session` trailer; these point at sessions the mock doesn't
      // have, so the preview shows the "deleted session" label (plus time-window links for new sessions).
      return {
        log: [
          c(9, [8, 7], "Sam Rivera", 0.02, "HEAD -> main, origin/main", "Merge branch 'feature/login'"),
          c(8, [6], "Sam Rivera", 0.3, "", "Fix header spacing on mobile", "Genie-Session: ses_mock_header\n"),
          c(7, [5], "Alex Kim", 0.5, "feature/login", "Add login form validation", "Checks email and password before submit.\n\nGenie-Session: ses_mock_login\n"),
          c(6, [4], "Sam Rivera", 1, "tag: v1.1", "Release 1.1"),
          c(5, [4], "Alex Kim", 1.5, "", "Start login page"),
          c(4, [3], "Sam Rivera", 3, "", "Update dependencies"),
          c(3, [2], "Sam Rivera", 6, "tag: v1.0", "First release"),
          c(2, [1], "Alex Kim", 9, "", "Add README"),
          c(1, [], "Sam Rivera", 12, "", "Initial commit"),
        ]
          // One branch: only commits reachable from its tip (feature/login stops before main's).
          .filter((_, i, all) => branch !== "feature/login" || !all[i].includes("Merge branch") && !all[i].includes("Fix header") && !all[i].includes("Release 1.1"))
          .join(""),
        status: " M src/App.tsx\n?? src/new.ts\n",
        branch: "main",
        branches: ["main", "feature/login"],
        remotes: ["origin/main"],
      };
    },
    async pickFolder() {
      return opts.pickFolder === undefined ? "/tmp/mock-repo" : opts.pickFolder;
    },
    async pickSavePath(name) {
      return `/tmp/${name}`;
    },
    async pickFiles() {
      return opts.pickFiles === undefined ? ["/tmp/mock-file.txt"] : opts.pickFiles;
    },
    async notify(title, body) {
      notifications.push({ title, body });
    },
    async setWindowTheme() {},
    async setZoom(scale) {
      // No native webview here (browser build, tests): CSS zoom is the closest match.
      if (typeof document !== "undefined") document.documentElement.style.setProperty("zoom", scale === 1 ? "" : String(scale));
    },
    async installCli() {
      return { path: "~/.local/bin/genie", target: "/Applications/Genie.app/Contents/MacOS/genie", dir: "~/.local/bin", on_path: false };
    },
    async notices() {
      return "# Third-party notices\n\n- **OpenCode** (MIT)\n";
    },
    artifactUrl: () => "about:blank",
    log() {},
  };
}

/** The engine's built-ins (06 §9.1; `genie-skills` `BUILTINS`), for the mock `command.list`. */
const MOCK_BUILTINS: { name: string; aliases?: string[]; description: string; args_hint?: string; source: "builtin"; route: "client" | "prompt"; immediate: boolean; codeOnly?: boolean }[] = [
  { name: "help", description: "Show commands and keyboard shortcuts", source: "builtin", route: "client", immediate: false },
  { name: "model", description: "Switch the model", args_hint: "[model]", source: "builtin", route: "client", immediate: false },
  { name: "effort", description: "Change reasoning effort", args_hint: "[level]", source: "builtin", route: "client", immediate: false },
  { name: "mcp", aliases: ["connectors"], description: "Manage connectors (MCP servers)", args_hint: "[enable|disable <server>]", source: "builtin", route: "client", immediate: true },
  { name: "skills", description: "Browse and manage skills", source: "builtin", route: "client", immediate: true },
  { name: "memory", description: "View and edit memory", source: "builtin", route: "client", immediate: true },
  { name: "permissions", description: "Capabilities and permission rules", source: "builtin", route: "client", immediate: true },
  { name: "cost", aliases: ["usage"], description: "Show usage and cost for this session", source: "builtin", route: "client", immediate: false },
  { name: "context", description: "Show context window usage", source: "builtin", route: "client", immediate: false },
  { name: "resume", description: "Open another chat or session", source: "builtin", route: "client", immediate: false },
  { name: "export", description: "Export this conversation", args_hint: "[markdown|json]", source: "builtin", route: "client", immediate: false },
  { name: "clear", description: "Start a new chat or session", source: "builtin", route: "client", immediate: false },
  { name: "mode", description: "Change the permission mode", args_hint: "[default|accept-edits|plan|bypass]", source: "builtin", route: "client", immediate: false, codeOnly: true },
  { name: "plan", description: "Switch to plan mode", args_hint: "[<description>]", source: "builtin", route: "client", immediate: false, codeOnly: true },
  { name: "compact", description: "Summarise the conversation to free context", args_hint: "[focus]", source: "builtin", route: "client", immediate: false, codeOnly: true },
  { name: "rewind", description: "Rewind files or conversation to a checkpoint", source: "builtin", route: "client", immediate: false, codeOnly: true },
  { name: "worktree", description: "Start a new session in a worktree", source: "builtin", route: "client", immediate: false, codeOnly: true },
  { name: "agents", description: "Pick an agent", source: "builtin", route: "client", immediate: false, codeOnly: true },
  { name: "init", description: "Create GENIE.md for this project", source: "builtin", route: "prompt", immediate: false, codeOnly: true },
];

/** Like the daemon's `title_from`: the prompt shortened to 60 characters, with an ellipsis when cut. */
function mockTitle(text: string): string {
  const line = text.trim();
  if (!line) return "New chat";
  return line.length > 60 ? `${line.slice(0, 60)}…` : line;
}
