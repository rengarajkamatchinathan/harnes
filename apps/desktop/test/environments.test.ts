// Code environments: saved SSH/WSL engines get their own relay; sessions, terminals and asks
// are routed to the engine that owns them; each engine's workspace feed only replaces its own
// sessions.
import { describe, expect, it } from "vitest";
import { createMockPlatform } from "../src/platform/mock";
import { createMockEnvironments } from "../src/platform/mock/envs";
import type { Platform } from "../src/platform";
import { App } from "../src/state/app";
import { LOCAL_ENV, connectionOf, parseEnvVars, specOf, sshTarget, wslId, type Environment } from "../src/state/environments";

const until = async (f: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};

function setup(reply = "remote reply") {
  const remotes = new Map<string, ReturnType<typeof createMockPlatform>>();
  const local = createMockPlatform({ tickMs: 0, reply: () => "local reply" });
  const platform: Platform = Object.assign(local, {
    environments: createMockEnvironments({
      engine: (envId) => {
        const p = createMockPlatform({ tickMs: 0, reply: () => reply });
        remotes.set(envId, p);
        return p;
      },
      distros: ["Ubuntu"],
    }),
  });
  return { app: new App(platform), local, remotes };
}

describe("environment helpers", () => {
  it("parses NAME=value lines", () => {
    const r = parseEnvVars('# comment\nNODE_ENV=dev\nexport TOKEN="a b"\n\nURL=postgres://x?y=1\nbad line\n1X=2');
    expect(r.vars).toEqual({ NODE_ENV: "dev", TOKEN: "a b", URL: "postgres://x?y=1" });
    expect(r.errors).toHaveLength(2);
  });

  it("resolves custom environments to their base and builds host specs", () => {
    const ssh: Environment = { id: "ssh:1", kind: "ssh", name: "box", host: "box.example", user: "me", port: 2222 };
    const custom: Environment = { id: "custom:1", kind: "custom", name: "Node", base: "ssh:1", vars: {}, setupScript: "" };
    const all: Environment[] = [{ id: LOCAL_ENV, kind: "local", name: "This computer" }, ssh, custom];
    expect(connectionOf(custom, all)).toBe(ssh);
    expect(specOf(ssh)).toEqual({ kind: "ssh", host: "box.example", user: "me", port: 2222, identity_file: null, genie_path: null });
    expect(specOf({ id: wslId("Ubuntu"), kind: "wsl", name: "Ubuntu", distro: "Ubuntu" })).toEqual({ kind: "wsl", distro: "Ubuntu" });
    expect(sshTarget(ssh as never)).toBe("me@box.example:2222");
  });
});

describe("environments over the mock platform", () => {
  it("lists WSL distros and runs a Code session on the chosen engine", async () => {
    const { app, local, remotes } = setup();
    await app.start();
    await until(() => app.models.length > 0);
    await until(() => app.wslDistros.length > 0);
    expect(app.environments.map((e) => e.id)).toEqual([LOCAL_ENV, "wsl:Ubuntu"]);

    app.saveEnvironment({ id: "ssh:dev", kind: "ssh", name: "devbox", host: "devbox.internal" });
    app.setCodeEnvironment("ssh:dev");
    await until(() => app.envs.isReady("ssh:dev"));
    expect(app.ui.connectedEnvs).toContain("ssh:dev");

    const id = await app.createSession({ kind: "code" });
    expect(remotes.get("ssh:dev")!.sessions.has(id)).toBe(true);
    expect(local.sessions.has(id)).toBe(false);
    expect(app.envOfSession(id)).toBe("ssh:dev");

    // Requests about the session (subscribe, send) go to the remote engine.
    const s = app.session(id);
    await until(() => !s.loading);
    await s.send([{ type: "text", text: "hi" }]);
    await until(() => s.model.messages.some((m) => m.role === "assistant" && m.parts.some((p) => !p.streaming && p.text.includes("remote reply"))));

    // The sidebar lists it only while the picker is on that environment.
    await until(() => !!app.sessions.get(id));
    expect(app.inCodeEnv(app.sessions.get(id)!)).toBe(true);
    app.setCodeEnvironment(LOCAL_ENV);
    expect(app.inCodeEnv(app.sessions.get(id)!)).toBe(false);

    // A local chat leaves the remote session in the merged list.
    const chat = await app.createSession({ kind: "chat" });
    expect(local.sessions.has(chat)).toBe(true);
    await until(() => app.sessions.has(chat));
    expect(app.sessions.has(id)).toBe(true);

    // Opening the remote session switches the picker back to its environment.
    app.selectSession(id);
    expect(app.ui.codeEnvironment).toBe("ssh:dev");
  });

  it("answers a remote permission ask on the remote relay", async () => {
    const { app } = setup("done");
    await app.start();
    await until(() => app.models.length > 0);
    app.saveEnvironment({ id: "ssh:dev", kind: "ssh", name: "devbox", host: "devbox.internal" });
    app.setCodeEnvironment("ssh:dev");
    await until(() => app.envs.isReady("ssh:dev"));
    const id = await app.createSession({ kind: "code" });
    const s = app.session(id);
    await until(() => !s.loading);
    await s.send([{ type: "text", text: "please run ls" }]);
    await until(() => s.model.asks.size > 0);
    const ask = [...s.model.asks.values()][0];
    await app.answerAsk(ask, { decision: "allow_once" } as never);
    await until(() => s.model.asks.size === 0);
    await until(() => s.model.status === "idle");
  });

  it("shows why an environment failed and refuses to start a session there", async () => {
    const { app } = setup();
    await app.start();
    await until(() => app.models.length > 0);
    app.saveEnvironment({ id: "ssh:bad", kind: "ssh", name: "bad", host: "fail.example" });
    app.setCodeEnvironment("ssh:bad");
    await until(() => app.envs.get("ssh:bad")?.status.state === "failed");
    expect(app.envs.get("ssh:bad")?.status.detail).toMatch(/isn't installed/);
    await expect(app.createSession({ kind: "code" })).rejects.toThrow(/isn't installed/);
  });

  it("keeps folders per environment and forgets a deleted one", async () => {
    const { app } = setup();
    await app.start();
    app.saveEnvironment({ id: "ssh:dev", kind: "ssh", name: "devbox", host: "devbox.internal" });
    app.saveEnvironment({ id: "custom:node", kind: "custom", name: "Node", base: "ssh:dev", vars: { A: "1" }, setupScript: "" });
    app.addRecentWorkspace("/home/me/api", "ssh:dev");
    app.addRecentWorkspace("C:\\work\\web", LOCAL_ENV);
    app.setCodeEnvironment("ssh:dev");
    expect(app.codeWorkspaces).toEqual(["/home/me/api"]);
    expect(app.ui.codeWorkspace).toBe("/home/me/api");
    expect(app.connectionId("custom:node")).toBe("ssh:dev");
    app.deleteEnvironment("ssh:dev");
    expect(app.ui.environments).toEqual([]);
    expect(app.ui.codeEnvironment).toBe(LOCAL_ENV);
    expect(app.codeWorkspaces).toContain("C:\\work\\web");
  });
});
