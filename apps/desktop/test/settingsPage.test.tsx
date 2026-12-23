// Settings layout: nav groups, the developer switch, and where schema keys land.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createMockPlatform } from "../src/platform/mock";
import { App } from "../src/state/app";
import { AppContext } from "../src/ui/context";
import { SettingsPage } from "../src/ui/settings/SettingsPage";
import { navGroups, NAV_SECTIONS, sectionOf, SECTIONS } from "../src/ui/settings/schema";

async function started() {
  const app = new App(createMockPlatform({ tickMs: 0, reply: () => "hello" }));
  await app.start();
  return app;
}

const render = (app: App) =>
  renderToStaticMarkup(
    <AppContext.Provider value={app}>
      <SettingsPage />
    </AppContext.Provider>,
  );

describe("settings layout", () => {
  it("groups every nav section exactly once, Account outside the nav", () => {
    const listed = navGroups(true).flatMap((g) => g.sections);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed).toEqual(NAV_SECTIONS);
    expect(SECTIONS).toContain("account");
    expect(listed).not.toContain("account");
  });

  it("hides Developer unless the switch is on", () => {
    expect(navGroups(false).flatMap((g) => g.sections)).not.toContain("developer");
    expect(navGroups(true).flatMap((g) => g.sections)).toContain("developer");
  });

  it("puts code-session keys in Code instead of Developer", () => {
    for (const k of ["shell", "formatter", "hooks", "subagents.maxDepth"]) expect(sectionOf(k)).toBe("code");
    expect(sectionOf("somethingNew")).toBe("developer");
  });

  it("renders the nav without Developer by default and falls back from a hidden section", async () => {
    const app = await started();
    app.setUi({ view: "settings", settingsSection: "developer" });
    const html = render(app);
    expect(html).toContain("Assistant");
    expect(html).not.toContain(">Developer</button>");
    // Fell back to General: its developer switch is there.
    expect(html).toContain("Show developer settings");

    app.setUi({ showDeveloper: true });
    const dev = render(app);
    expect(dev).toContain("Health checks");
  });

  it("Code has the pet; General has no pet and no separate Account card", async () => {
    const app = await started();
    app.setUi({ view: "settings", settingsSection: "general" });
    const general = render(app);
    expect(general).not.toContain("studio");
    expect(general).not.toContain("Your name, license and app version");
    app.setUi({ view: "settings", settingsSection: "code" });
    expect(render(app)).toContain("studio");
  });
});
