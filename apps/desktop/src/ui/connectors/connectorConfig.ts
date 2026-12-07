// Pure helpers behind the Connectors page: build `mcpServers` entries from the custom-connector
// form or a directory entry, validate names, and match installed servers to directory entries.
import type { McpServerInfo } from "@genie/protocol";
import type { CatalogEntry } from "./catalog";

export interface KeyValue {
  key: string;
  value: string;
}

export interface ConnectorForm {
  name: string;
  kind: "http" | "stdio";
  url: string;
  headers: KeyValue[];
  clientId: string;
  clientSecret: string;
  command: string;
  /** Shell-style: quotes group words with spaces; newlines separate like spaces. */
  args: string;
  env: KeyValue[];
  cwd: string;
}

export const emptyForm = (): ConnectorForm => ({
  name: "",
  kind: "http",
  url: "",
  headers: [],
  clientId: "",
  clientSecret: "",
  command: "",
  args: "",
  env: [],
  cwd: "",
});

/** Split a command line into words, honouring '…' and "…" quotes. */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let has = false;
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
    }
  }
  if (has || cur) out.push(cur);
  return out;
}

const toObject = (kvs: KeyValue[]) => {
  const o: Record<string, string> = {};
  for (const { key, value } of kvs) if (key.trim()) o[key.trim()] = value;
  return o;
};

/** The `mcpServers.<name>` value for the form (what `mcp.add` takes as `config`). */
export function buildConfig(f: ConnectorForm): Record<string, unknown> {
  if (f.kind === "http") {
    const c: Record<string, unknown> = { type: "http", url: f.url.trim() };
    const headers = toObject(f.headers);
    if (Object.keys(headers).length) c.headers = headers;
    if (f.clientId.trim())
      c.oauth = {
        clientId: f.clientId.trim(),
        ...(f.clientSecret ? { clientSecret: f.clientSecret } : {}),
      };
    return c;
  }
  const c: Record<string, unknown> = {
    command: f.command.trim(),
    args: splitArgs(f.args),
  };
  const env = toObject(f.env);
  if (Object.keys(env).length) c.env = env;
  if (f.cwd.trim()) c.cwd = f.cwd.trim();
  return c;
}

/** Problems with the form, by field; empty when it can be saved. */
export function validateForm(f: ConnectorForm, existing: string[]): Partial<Record<"name" | "url" | "command", string>> {
  const e: Partial<Record<"name" | "url" | "command", string>> = {};
  const n = nameError(f.name, existing);
  if (n) e.name = n;
  if (f.kind === "http") {
    if (!f.url.trim()) e.url = "Enter the server URL.";
    else if (!/^https?:\/\/[^\s]+$/i.test(f.url.trim())) e.url = "Use an http:// or https:// URL.";
  } else if (!f.command.trim()) e.command = "Enter the command that starts the server.";
  return e;
}

/** Server names become part of tool names (`mcp__<server>__<tool>`). */
export function nameError(name: string, existing: string[]): string | null {
  const n = name.trim();
  if (!n) return "Enter a name.";
  if (!/^[A-Za-z0-9_-]+$/.test(n)) return "Use letters, digits, - and _ only.";
  if (n.includes("__")) return "Don't use two underscores in a row.";
  if (n.length > 40) return "Use 40 characters or fewer.";
  if (existing.some((x) => x.toLowerCase() === n.toLowerCase())) return "A connector with this name already exists.";
  return null;
}

/** `base`, or `base-2`, `base-3`… if taken. */
export function uniqueName(base: string, existing: string[]): string {
  const taken = new Set(existing.map((x) => x.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`.toLowerCase())) return `${base}-${i}`;
}

/** The `mcpServers` value for a directory entry with the user's input values. */
export function entryConfig(entry: CatalogEntry, values: Record<string, string>): Record<string, unknown> {
  const headers: Record<string, string> = {};
  const env: Record<string, string> = {};
  const extra: string[] = [];
  let clientId = "";
  let clientSecret = "";
  for (const input of entry.inputs ?? []) {
    const v = (values[input.key] ?? "").trim();
    if (!v) continue;
    const t = input.target;
    if (t.kind === "header") headers[t.name] = (t.format ?? "{value}").replace("{value}", v);
    else if (t.kind === "env") env[t.name] = v;
    else if (t.kind === "args") extra.push(...splitArgs(v));
    else if (t.kind === "oauthClientId") clientId = v;
    else clientSecret = v;
  }
  if (entry.kind === "http") {
    const c: Record<string, unknown> = { type: "http", url: entry.url };
    if (Object.keys(headers).length) c.headers = headers;
    if (clientId) c.oauth = { clientId, ...(clientSecret ? { clientSecret } : {}) };
    return c;
  }
  const c: Record<string, unknown> = {
    command: entry.command,
    args: [...(entry.args ?? []), ...extra],
  };
  if (Object.keys(env).length) c.env = env;
  return c;
}

/** Required inputs the user left empty. */
export const missingInputs = (entry: CatalogEntry, values: Record<string, string>) => (entry.inputs ?? []).filter((i) => !i.optional && !(values[i.key] ?? "").trim());

const normUrl = (u: string) => u.trim().replace(/\/+$/, "").toLowerCase();

/** The directory entry an installed server came from, if any. */
export function catalogMatch(s: Pick<McpServerInfo, "transport" | "target" | "name">, catalog: CatalogEntry[]): CatalogEntry | undefined {
  if (s.target) {
    for (const e of catalog) {
      if (e.kind === "http" && s.transport === "http" && e.url && normUrl(e.url) === normUrl(s.target)) return e;
      if (e.kind === "stdio" && s.transport === "stdio" && e.command) {
        const base = [e.command, ...(e.args ?? [])].join(" ");
        if (s.target === base || s.target.startsWith(`${base} `)) return e;
      }
    }
  }
  return undefined;
}
