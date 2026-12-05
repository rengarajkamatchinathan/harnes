// The Artifacts gallery: cross-session listing, type tabs, opening an artifact in its chat.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createMockPlatform } from "../src/platform/mock";
import { App } from "../src/state/app";
import { AppContext } from "../src/ui/context";
import { ArtifactsPage, inTab, typeIcon, typeLabel } from "../src/ui/ArtifactsPage";
import { dockState } from "../src/ui/panel/RightPanel";

const card = (id: string, session: string, type: string, title: string, updated: number) => ({ artifact_id: id, session_id: session, session_title: "Chat", type, title, latest_n: 2, created: 1, updated, content: `# ${title}` });

describe("artifacts gallery", () => {
  it("lists artifacts across chats newest first, with search and paging", async () => {
    const platform = createMockPlatform({ tickMs: 0, artifacts: [card("a1", "s1", "html", "Payment POC", 10), card("a2", "s2", "document", "Trip plan", 30), card("a3", "s1", "code", "Parser", 20)] });
    const app = new App(platform);
    await app.start();
    const all = (await app.client.artifact.recent({})).artifacts;
    expect(all.map((a) => a.artifact_id)).toEqual(["a2", "a3", "a1"]);
    expect((all[0] as { content?: string }).content).toBeUndefined();
    expect((await app.client.artifact.recent({ query: "pay" })).artifacts.map((a) => a.artifact_id)).toEqual(["a1"]);
    expect((await app.client.artifact.recent({ limit: 1, offset: 1 })).artifacts.map((a) => a.artifact_id)).toEqual(["a3"]);
  });

  it("filters by tab and names types", () => {
    expect(inTab("html", "web") && inTab("svg", "web") && inTab("react", "web")).toBe(true);
    expect(inTab("document", "web")).toBe(false);
    expect(inTab("mermaid", "docs") && inTab("code", "code") && inTab("anything", "all")).toBe(true);
    expect(typeLabel("html")).toBe("Web page");
    expect(typeLabel("weird")).toBe("weird");
    expect(typeIcon("document")).toBe("document");
    expect(typeIcon("weird")).toBe("artifacts");
  });

  it("is a page of its own and opens an artifact in its chat's panel", async () => {
    const platform = createMockPlatform({ tickMs: 0, artifacts: [card("a1", "s1", "html", "Payment POC", 10)] });
    const app = new App(platform);
    await app.start();
    app.setUi({ view: "artifacts", activeSession: null, panelOpen: true });
    expect(dockState(app.ui).panelShown).toBe(false);
    const html = renderToStaticMarkup(
      <AppContext.Provider value={app}>
        <ArtifactsPage />
      </AppContext.Provider>,
    );
    expect(html).toContain("Artifacts");
    expect(html).toContain("Documents");
    expect(html).toContain('aria-label="Search artifacts"');

    app.openArtifact("s1", "a1");
    expect(app.ui).toMatchObject({ view: "main", activeSession: "s1", panelOpen: true, panelTab: "artifact" });
    expect(app.pendingArtifact).toEqual({ sessionId: "s1", artifactId: "a1" });
    // Back returns to the gallery.
    app.goBack();
    expect(app.ui.view).toBe("artifacts");
  });
});
