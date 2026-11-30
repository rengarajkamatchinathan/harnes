// Starting a Code session from the composer with a folder already picked: only the trust
// question is left to ask (first open), never the folder again (05 §3.1, D43).
import { describe, expect, it } from "vitest";
import { createMockPlatform } from "../src/platform/mock";
import { App } from "../src/state/app";
import { trustStep } from "../src/ui/code/NewCodeSession";

describe("trustStep", () => {
  it("asks about trust on first open, then nothing once decided", async () => {
    const app = new App(createMockPlatform({ tickMs: 0, reply: () => "ok" }));
    await app.start();
    const path = "/tmp/new-folder";
    expect((await trustStep(app, path)).step).toBe("trust");
    await app.client.trust.set({ path, decision: "trust" });
    expect((await trustStep(app, path)).step).toBe("none");
  });

  it("does not ask again after the folder was declined", async () => {
    const app = new App(createMockPlatform({ tickMs: 0, reply: () => "ok" }));
    await app.start();
    await app.client.trust.set({ path: "/tmp/declined", decision: "deny" });
    expect((await trustStep(app, "/tmp/declined")).step).not.toBe("trust");
  });
});

describe("workspaceMissing", () => {
  it("flags a folder that is not there, before any trust question", async () => {
    const { workspaceMissing } = await import("../src/ui/code/NewCodeSession");
    const app = new App(createMockPlatform({ tickMs: 0, reply: () => "ok" }));
    await app.start();
    expect(await workspaceMissing(app, "C:\\Users\\me\\Desktop\\missing")).toBe(true);
    expect(await workspaceMissing(app, "/home/me/missing/")).toBe(true);
    expect(await workspaceMissing(app, "/home/me/repo")).toBe(false);
    expect(await workspaceMissing(app, "")).toBe(false);
  });
});

describe("removeWorkspace", () => {
  it("takes a folder off Projects, clears it if selected, and brings it back when opened again", async () => {
    const app = new App(createMockPlatform({ tickMs: 0, reply: () => "ok" }));
    await app.start();
    app.setUi({ recentWorkspaces: ["/w/aio", "/w/other"], codeWorkspace: "/w/aio" });
    expect(app.codeWorkspaces).toContain("/w/aio");
    app.removeWorkspace("/w/aio");
    expect(app.codeWorkspaces).not.toContain("/w/aio");
    expect(app.codeWorkspaces).toContain("/w/other");
    expect(app.ui.codeWorkspace).toBe("");
    // Opening the folder again lists it again.
    app.setUi({ recentWorkspaces: ["/w/aio", ...app.ui.recentWorkspaces] });
    expect(app.codeWorkspaces).toContain("/w/aio");
  });
});
