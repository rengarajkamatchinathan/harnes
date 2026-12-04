// Settings → Developer → Memory: `memory.preview` (the prompt's memory index) and the
// full memory table.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createMockPlatform } from "../src/platform/mock";
import { App } from "../src/state/app";
import { AppContext } from "../src/ui/context";
import { DeveloperSection } from "../src/ui/settings/Sections";

async function started() {
  const app = new App(createMockPlatform({ tickMs: 0, reply: () => "hello" }));
  await app.start();
  return app;
}

describe("developer memory inspector", () => {
  it("previews global memory, and project memory when a project is picked", async () => {
    const app = await started();
    const global = await app.client.memory.preview({});
    expect(global.scopes.map((s) => s.label)).toEqual(["global"]);
    expect(global.scopes[0].text).toBe('<memory scope="global">\n- Prefers TypeScript examples. (id: mem_1)\n</memory>');
    expect(global.scopes[0].included).toEqual(["mem_1"]);

    const withProject = await app.client.memory.preview({ project_id: "prj_demo" });
    expect(withProject.scopes.map((s) => [s.label, s.total])).toEqual([
      ["global", 1],
      ["project", 1],
    ]);
    expect(withProject.cap_bytes).toBe(8192);
  });

  it("lists every memory with its detail fields", async () => {
    const app = await started();
    const { items } = await app.client.memory.list({});
    expect(items.map((m) => m.scope)).toEqual(["global", "prj_demo"]);
    expect(items[0].created_at).toBeTruthy();
  });

  it("renders in the Developer section", async () => {
    const app = await started();
    const html = renderToStaticMarkup(
      <AppContext.Provider value={app}>
        <DeveloperSection />
      </AppContext.Provider>,
    );
    expect(html).toContain("Memory index (what the prompt carries)");
    expect(html).toContain("All memories in the database");
  });
});
