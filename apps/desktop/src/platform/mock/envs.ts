// Code environments for the in-memory engine: each WSL distro or SSH host gets its own mock
// engine, so the picker, routing and per-environment session lists run in a plain browser
// and in tests. Hosts named `fail…` (or a distro `Broken`) refuse to connect, to show the
// error card.
import type { EnvironmentHost, EnvSpec, HostMessage, Platform, SshConfigHost } from "../types";

type Engine = Pick<Platform, "connect" | "request" | "respond" | "retry">;

export interface MockEnvOptions {
  /** A fresh engine per environment (default: none; connect fails). */
  engine?: (envId: string, spec: EnvSpec) => Engine;
  distros?: string[];
  sshHosts?: SshConfigHost[];
}

export function createMockEnvironments(opts: MockEnvOptions = {}): EnvironmentHost {
  const engines = new Map<string, Engine>();
  const get = (envId: string) => {
    const e = engines.get(envId);
    if (!e) throw { code: -32002, message: "that environment is not connected", data: { kind: "invalid_state" } };
    return e;
  };
  return {
    async connect(envId, spec, onMessage) {
      engines.delete(envId);
      const target = spec.kind === "wsl" ? spec.distro : spec.host;
      if (!opts.engine || /^fail/i.test(target) || target === "Broken") {
        const fail: HostMessage = { kind: "status", state: "failed", detail: `Genie isn't installed on ${target}. Install the genie CLI there and make sure it is on PATH.` };
        queueMicrotask(() => onMessage(fail));
        return { client_instance_id: `mock-${envId}`, os: "linux", app_version: "0.0.0-mock", batch_ms: 0 };
      }
      const e = opts.engine(envId, spec);
      engines.set(envId, e);
      return e.connect(onMessage);
    },
    async disconnect(envId) {
      engines.delete(envId);
    },
    request: async (envId, method, params) => get(envId).request(method, params),
    respond: async (envId, reqId, result) => get(envId).respond(reqId, result),
    retry: async (envId) => {
      await engines.get(envId)?.retry();
    },
    wslDistros: async () => opts.distros ?? [],
    sshHosts: async () => opts.sshHosts ?? [],
  };
}
