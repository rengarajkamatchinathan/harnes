// Settings → Developer → Memory: `memory.preview` (the prompt's memory index) and the
// full memory table.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createMockPlatform } from "../src/platform/mock";
import { App } from "../src/state/app";
import { AppContext } from "../src/ui/context";
import { DeveloperSection, GenieSection } from "../src/ui/settings/Sections";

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

  it("pins a memory and edits its title", async () => {
    const app = await started();
    await app.client.memory.set_pinned({ memory_id: "mem_2", pinned: true });
    await app.client.memory.update({ memory_id: "mem_2", text: "Windows first, then macOS.", title: "Windows first" });
    const m = (await app.client.memory.list({})).items.find((x) => x.memory_id === "mem_2")!;
    expect([m.pinned, m.title, m.text]).toEqual([true, "Windows first", "Windows first, then macOS."]);
    await expect(app.client.memory.set_pinned({ memory_id: "mem_nope", pinned: true })).rejects.toMatchObject({ data: { kind: "not_found" } });
    const html = renderToStaticMarkup(
      <AppContext.Provider value={app}>
        <GenieSection />
      </AppContext.Provider>,
    );
    expect(html).toContain("Saved memories");
  });

  it("renders in the Developer section", async () => {
    const app = await started();
    const html = renderToStaticMarkup(
      <AppContext.Provider value={app}>
        <DeveloperSection />
      </AppContext.Provider>,
    );
    expect(html).toContain("Memory index");
    expect(html).toContain("Health checks");
    expect(html).toContain("Stored memories (");
  });
});
