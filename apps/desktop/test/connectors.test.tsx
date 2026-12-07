// The Connectors page: config building for custom connectors and directory entries, name rules,
// matching installed servers to the directory, and the page itself (sidebar view, deep link).
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createMockPlatform } from "../src/platform/mock";
import { App } from "../src/state/app";
import { AppContext } from "../src/ui/context";
import { dockState } from "../src/ui/panel/RightPanel";
import { CATALOG } from "../src/ui/connectors/catalog";
import { ConnectorsPage } from "../src/ui/connectors/ConnectorsPage";
import { ConnectorDetail } from "../src/ui/connectors/ConnectorDetail";
import { ConnectorIcon } from "../src/ui/connectors/ConnectorIcon";
import { BRAND_ICONS } from "../src/ui/connectors/brandIcons";
import { buildConfig, catalogMatch, emptyForm, entryConfig, missingInputs, nameError, splitArgs, uniqueName, validateForm } from "../src/ui/connectors/connectorConfig";

const entry = (id: string) => {
  const e = CATALOG.find((x) => x.id === id);
  if (!e) throw new Error(`no catalog entry ${id}`);
  return e;
};

describe("custom connector config", () => {
  it("builds a remote entry with headers and a pre-registered OAuth client", () => {
    const f = {
      ...emptyForm(),
      name: "acme",
      url: " https://acme.test/mcp ",
      headers: [
        { key: "X-Team", value: "core" },
        { key: " ", value: "dropped" },
      ],
      clientId: "cid",
      clientSecret: "sec",
    };
    expect(buildConfig(f)).toEqual({ type: "http", url: "https://acme.test/mcp", headers: { "X-Team": "core" }, oauth: { clientId: "cid", clientSecret: "sec" } });
    expect(buildConfig({ ...f, headers: [], clientId: "" })).toEqual({ type: "http", url: "https://acme.test/mcp" });
  });

  it("builds a local entry; arguments honour quotes", () => {
    const f = { ...emptyForm(), kind: "stdio" as const, name: "fs", command: "npx", args: '-y @scope/server "C:\\My Files"\n--flag', env: [{ key: "API_KEY", value: "k" }], cwd: "" };
    expect(buildConfig(f)).toEqual({ command: "npx", args: ["-y", "@scope/server", "C:\\My Files", "--flag"], env: { API_KEY: "k" } });
    expect(splitArgs(`a 'b c' "" d`)).toEqual(["a", "b c", "", "d"]);
  });

  it("validates names, URLs and commands", () => {
    expect(nameError("", [])).toBeTruthy();
    expect(nameError("has space", [])).toBeTruthy();
    expect(nameError("a__b", [])).toBeTruthy();
    expect(nameError("Linear", ["linear"])).toBeTruthy();
    expect(nameError("linear-2", ["linear"])).toBeNull();
    expect(validateForm({ ...emptyForm(), name: "x", url: "ftp://x" }, [])).toHaveProperty("url");
    expect(validateForm({ ...emptyForm(), name: "x", url: "https://x/mcp" }, [])).toEqual({});
    expect(validateForm({ ...emptyForm(), name: "x", kind: "stdio" }, [])).toHaveProperty("command");
    expect(uniqueName("linear", ["linear", "Linear-2"])).toBe("linear-3");
  });
});

describe("connector directory", () => {
  it("has unique ids and only Streamable HTTP endpoints", () => {
    expect(new Set(CATALOG.map((e) => e.id)).size).toBe(CATALOG.length);
    for (const e of CATALOG) {
      if (e.kind === "http") {
        expect(e.url).toMatch(/^https:\/\//);
        expect(e.url).not.toMatch(/\/sse\/?$/);
      } else expect(e.command).toBeTruthy();
    }
  });

  it("gives every entry an icon: a brand mark or a glyph", () => {
    for (const e of CATALOG) expect(!!BRAND_ICONS[e.id] || !!e.glyph, e.id).toBe(true);
    for (const [id, icon] of Object.entries(BRAND_ICONS)) expect(icon.path, id).toMatch(/^[Mm][\d.\s-]/);
    expect(renderToStaticMarkup(<ConnectorIcon entry={entry("linear")} />)).toContain("<path d=\"M");
    expect(renderToStaticMarkup(<ConnectorIcon entry={entry("memory")} />)).toContain("<svg");
    expect(renderToStaticMarkup(<ConnectorIcon />)).toContain("connector-tile--plain");
  });

  it("maps inputs onto headers, args and the OAuth client", () => {
    expect(entryConfig(entry("github"), { token: "ghp_x" })).toEqual({ type: "http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer ghp_x" } });
    expect(entryConfig(entry("filesystem"), { paths: '"C:\\A B" D:\\c' })).toEqual({ command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\A B", "D:\\c"] });
    expect(entryConfig(entry("asana"), { clientId: "id" })).toMatchObject({ oauth: { clientId: "id" } });
    expect(missingInputs(entry("asana"), {}).map((i) => i.key)).toEqual(["clientId"]);
    expect(entryConfig(entry("linear"), {})).toEqual({ type: "http", url: "https://mcp.linear.app/mcp" });
  });

  it("recognises installed directory servers", () => {
    expect(catalogMatch({ name: "x", transport: "http", target: "https://mcp.linear.app/mcp/" }, CATALOG)?.id).toBe("linear");
    expect(catalogMatch({ name: "x", transport: "stdio", target: "npx -y @modelcontextprotocol/server-filesystem C:\\a" }, CATALOG)?.id).toBe("filesystem");
    expect(catalogMatch({ name: "x", transport: "stdio", target: "node my.js" }, CATALOG)).toBeUndefined();
  });
});

describe("connectors page", () => {
  it("is its own view, reachable by deep link, and lists servers and the directory", async () => {
    const app = new App(createMockPlatform({ tickMs: 0 }));
    await app.start();
    expect(app.openDeepLink("genie://connectors")).toBe(true);
    expect(app.ui.view).toBe("connectors");
    app.setUi({ panelOpen: true });
    expect(dockState(app.ui).panelShown).toBe(false);
    const html = renderToStaticMarkup(
      <AppContext.Provider value={app}>
        <ConnectorsPage />
      </AppContext.Provider>,
    );
    expect(html).toContain("Connectors");
    expect(html).toContain("Directory");
    expect(html).toContain("Linear");
    expect(html).toContain('aria-label="Search connectors"');
  });

  it("adds, signs in, signs out and removes through the protocol", async () => {
    const app = new App(createMockPlatform({ tickMs: 0 }));
    await app.start();
    await app.client.mcp.add({ name: "linear", scope: "user", config: entryConfig(entry("linear"), {}) });
    let s = (await app.client.mcp.list({})).servers.find((x) => x.name === "linear");
    expect(s).toMatchObject({ status: "needs_auth", transport: "http", authed: false });
    expect((await app.client.mcp.auth.start({ name: "linear" })).auth_url).toMatch(/^https:/);
    s = (await app.client.mcp.list({})).servers.find((x) => x.name === "linear");
    expect(s).toMatchObject({ status: "connected", authed: true });
    await app.client.mcp.auth.clear({ name: "linear" });
    expect((await app.client.mcp.list({})).servers.find((x) => x.name === "linear")?.authed).toBe(false);
    await app.client.mcp.remove({ name: "linear", scope: "user" });
    expect((await app.client.mcp.list({})).servers.some((x) => x.name === "linear")).toBe(false);
  });

  it("bumps mcpVersion on mcp.status so views reload", async () => {
    const app = new App(createMockPlatform({ tickMs: 0 }));
    await app.start();
    const before = app.mcpVersion;
    await app.client.mcp.set_enabled({ name: "files", enabled: false });
    await new Promise((r) => setTimeout(r, 0));
    expect(app.mcpVersion).toBeGreaterThan(before);
  });

  it("shows a connector's page: header, card with URL and sign-in, facts column", async () => {
    const app = new App(createMockPlatform({ tickMs: 0 }));
    await app.start();
    const noop = () => {};
    const render = (server?: Parameters<typeof ConnectorDetail>[0]["target"]["server"]) =>
      renderToStaticMarkup(
        <AppContext.Provider value={app}>
          <ConnectorDetail target={{ entry: entry("linear"), server }} onBack={noop} onAdd={noop} onRemove={noop} onChanged={noop} />
        </AppContext.Provider>,
      );
    const fresh = render();
    for (const text of [
      "By Linear",
      "Connector URL",
      "https://mcp.linear.app/mcp",
      "Not added",
      "Can send data to mcp.linear.app",
      "Sign-in required",
      "Project management",
      "Developer website",
      ">Add<",
    ])
      expect(fresh).toContain(text);
    const installed = render({ name: "linear", scope: "user", status: "needs_auth", tools: 0, transport: "http", target: "https://mcp.linear.app/mcp", authed: false });
    expect(installed).toContain("Not connected");
    expect(installed).toContain(">Connect<");
    expect(installed).toContain(">Remove<");
  });
});
