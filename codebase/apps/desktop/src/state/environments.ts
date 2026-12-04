// Code environments (Claude Desktop's environment picker): where a Code session's engine runs.
//
// - **local**: this computer's daemon (the app's own connection).
// - **wsl**: a WSL distribution; found by the host, never saved.
// - **ssh**: a saved SSH connection.
// - **custom**: a saved environment ("New environment"): a base (local, a distro or an SSH
//   connection) plus environment variables and a setup script for every new session.
//
// A WSL or SSH environment runs its own `genie daemon` there (`genie daemon bridge` over the
// SSH/WSL process's stdio), so tools, terminals, git, trust and worktrees all run on that
// machine. Saved environments live in `state.json` (desktop UI state), not in engine settings.
import type { EnvSpec, HostInfo, HostMessage, HostStatus, Platform } from "../platform";

export const LOCAL_ENV = "local";

export interface SshConnection {
  id: string;
  kind: "ssh";
  name: string;
  host: string;
  user?: string;
  port?: number;
  identityFile?: string;
  /** `genie` on the remote PATH when unset. */
  geniePath?: string;
}

export interface CustomEnvironment {
  id: string;
  kind: "custom";
  name: string;
  /** Where it runs: `local`, `wsl:<distro>` or an SSH connection's id. */
  base: string;
  /** Applied to the shell tool, terminals, dev servers and hooks of its sessions. */
  vars: Record<string, string>;
  /** Run once in the session's folder before the first turn ("" = none). */
  setupScript: string;
}

export type SavedEnvironment = SshConnection | CustomEnvironment;

export type Environment = { id: typeof LOCAL_ENV; kind: "local"; name: string } | { id: string; kind: "wsl"; name: string; distro: string } | SavedEnvironment;

export const wslId = (distro: string) => `wsl:${distro}`;

export function newEnvId(kind: "ssh" | "custom"): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${kind}:${Date.now().toString(36)}${rand}`;
}

/** The environment whose engine `env` runs on (custom → its base; others → themselves). */
export function connectionOf(env: Environment, all: Environment[]): Environment | null {
  if (env.kind !== "custom") return env;
  const base = all.find((e) => e.id === env.base);
  return base && base.kind !== "custom" ? base : null;
}

/** What the host spawns for an environment's engine; null for this computer. */
export function specOf(env: Environment): EnvSpec | null {
  if (env.kind === "wsl") return { kind: "wsl", distro: env.distro };
  if (env.kind === "ssh") return { kind: "ssh", host: env.host, user: env.user || null, port: env.port ?? null, identity_file: env.identityFile || null, genie_path: env.geniePath || null };
  return null;
}

/** `user@host:port` as typed in a terminal. */
export function sshTarget(c: Pick<SshConnection, "host" | "user" | "port">): string {
  return `${c.user ? `${c.user}@` : ""}${c.host}${c.port && c.port !== 22 ? `:${c.port}` : ""}`;
}

/** `KEY=value` lines → map. Blank lines and `#` comments are skipped; `export ` is allowed. */
export function parseEnvVars(text: string): { vars: Record<string, string>; errors: string[] } {
  const vars: Record<string, string> = {};
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) return;
    const eq = line.indexOf("=");
    const key = eq < 0 ? line : line.slice(0, eq).trim();
    if (eq < 0 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      errors.push(`Line ${i + 1}: expected NAME=value`);
      return;
    }
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) value = value.slice(1, -1);
    vars[key] = value;
  });
  return { vars, errors };
}

export const formatEnvVars = (vars: Record<string, string>) =>
  Object.entries(vars)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

/** A remote environment's live connection, as the UI shows it. */
export interface EnvConnection {
  status: HostStatus;
  info: HostInfo | null;
}

/**
 * The relays to WSL/SSH engines. One per connection environment (custom environments share
 * their base's). Messages are handed to `onMessage` tagged with the environment id.
 */
export class EnvConnections {
  private conns = new Map<string, EnvConnection>();

  constructor(
    private readonly platform: Platform,
    private readonly onMessage: (envId: string, m: HostMessage) => void,
    private readonly onChange: () => void,
  ) {}

  get supported(): boolean {
    return !!this.platform.environments;
  }

  get(envId: string): EnvConnection | undefined {
    return this.conns.get(envId);
  }

  ids(): string[] {
    return [...this.conns.keys()];
  }

  isReady(envId: string): boolean {
    const s = this.conns.get(envId)?.status.state;
    return s === "ready" || s === "degraded";
  }

  /** Connect (once) to the engine of `env`, which must not be `local` or `custom`. */
  async ensure(env: Environment): Promise<void> {
    const host = this.platform.environments;
    const spec = specOf(env);
    if (!host || !spec || this.conns.has(env.id)) return;
    const conn: EnvConnection = { status: { state: "connecting" }, info: null };
    this.conns.set(env.id, conn);
    this.onChange();
    try {
      conn.info = await host.connect(env.id, spec, (m) => {
        if (m.kind === "status") {
          const { kind: _k, ...status } = m;
          conn.status = status;
          this.onChange();
        }
        this.onMessage(env.id, m);
      });
    } catch (e) {
      conn.status = { state: "failed", detail: e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e) };
      this.onChange();
    }
  }

  async disconnect(envId: string): Promise<void> {
    if (!this.conns.delete(envId)) return;
    this.onChange();
    await this.platform.environments?.disconnect(envId).catch(() => {});
  }

  async retry(env: Environment): Promise<void> {
    const c = this.conns.get(env.id);
    if (c && c.status.state === "failed" && !c.info) {
      // connect() itself failed: start over.
      this.conns.delete(env.id);
      return this.ensure(env);
    }
    c && (c.status = { state: "connecting" });
    this.onChange();
    await this.platform.environments?.retry(env.id).catch(() => {});
  }

  request(envId: string, method: string, params: unknown): Promise<unknown> {
    const host = this.platform.environments;
    if (!host || !this.conns.has(envId)) return Promise.reject({ code: -32002, message: "that environment is not connected", data: { kind: "invalid_state" } });
    return host.request(envId, method, params);
  }

  respond(envId: string, reqId: number, result: { ok: unknown } | { error: { code: number; message: string; data?: { kind?: string } | null } }): Promise<void> {
    return this.platform.environments?.respond(envId, reqId, result) ?? Promise.resolve();
  }
}
