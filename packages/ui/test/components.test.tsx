import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Banner, Button, Dialog, Field, ICON_NAMES, Icon, IconButton, PageHeader, Ring, SearchField, Select, Switch, Tabs, searchMenuRows } from "../src";

describe("searchMenuRows", () => {
  const items = [
    { id: "a", label: "Genie app" },
    { id: "b", label: "Website", title: "C:/work/site" },
    { id: "c", label: "Notes" },
  ];
  it("shows the recent rows until something is typed", () => {
    expect(searchMenuRows(items, [items[2]], "  ").map((r) => r.id)).toEqual(["c"]);
    expect(searchMenuRows(items, [], "").map((r) => r.id)).toEqual([]);
  });
  it("searches every item by label and title, ignoring case", () => {
    expect(searchMenuRows(items, [], "GEN").map((r) => r.id)).toEqual(["a"]);
    expect(searchMenuRows(items, [], "work").map((r) => r.id)).toEqual(["b"]);
    expect(searchMenuRows(items, [], "zzz")).toEqual([]);
  });
});

describe("components", () => {
  it("renders one search field style, labelled, with a clear button only while there is text", () => {
    const empty = renderToStaticMarkup(<SearchField value="" onChange={() => {}} placeholder="Search projects" onClear={() => {}} />);
    expect(empty).toContain('class="g-search"');
    expect(empty).toContain('aria-label="Search projects"');
    expect(empty).not.toContain('aria-label="Clear search"');
    const typed = renderToStaticMarkup(<SearchField value="gen" onChange={() => {}} placeholder="Search" label="Search chats" onClear={() => {}} className="x" />);
    expect(typed).toContain('class="g-search x"');
    expect(typed).toContain('aria-label="Search chats"');
    expect(typed).toContain('aria-label="Clear search"');
  });

  it("renders a page header with title, description and actions", () => {
    const html = renderToStaticMarkup(<PageHeader title="Projects" description="Group chats" actions={<Button>New</Button>} />);
    expect(html).toContain('<h1 class="g-pagehead__title">Projects</h1>');
    expect(html).toContain('<p class="g-pagehead__desc">Group chats</p>');
    expect(html).toContain('class="g-pagehead__actions"');
    expect(renderToStaticMarkup(<PageHeader title="Artifacts" />)).not.toContain("g-pagehead__desc");
  });

  it("renders accessible controls", () => {
    expect(renderToStaticMarkup(<Button variant="primary">Send</Button>)).toContain('class="g-btn g-btn--primary"');
    expect(renderToStaticMarkup(<IconButton icon="copy" label="Copy" />)).toContain('aria-label="Copy"');
    const sw = renderToStaticMarkup(<Switch checked onChange={() => {}} label="On" />);
    expect(sw).toContain('role="switch"');
    expect(sw).toContain('aria-checked="true"');
    const tabs = renderToStaticMarkup(<Tabs label="Panel" value="b" onChange={() => {}} tabs={[{ id: "a", label: "A" }, { id: "b", label: "B" }]} />);
    expect(tabs).toContain('role="tablist"');
    expect(tabs).toMatch(/aria-selected="true"[^>]*data-tab="b"|data-tab="b"[^>]*aria-selected="true"/);
    expect(renderToStaticMarkup(<Banner tone="danger">x</Banner>)).toContain('role="alert"');
    expect(renderToStaticMarkup(<Ring value={0.5} label="Context 50%" />)).toContain('aria-label="Context 50%"');
  });

  it("renders the select trigger with the current label, and shows locks", () => {
    const html = renderToStaticMarkup(
      <Select value="b" aria-label="Pick" options={[{ value: "a", label: "A", group: "P1" }, { value: "b", label: "Bee", group: "P2" }]} />,
    );
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-label="Pick"');
    expect(html).toContain(">Bee<");
    // "" is a valid option value (Radix reserves it, so it is mapped internally).
    expect(renderToStaticMarkup(<Select value="" options={[{ value: "", label: "None" }]} />)).toContain(">None<");
    const f = renderToStaticMarkup(
      <Field label="Theme" locked="Managed by Acme" error="bad">
        <input />
      </Field>,
    );
    expect(f).toContain("Managed by Acme");
    expect(f).toContain('role="alert"');
  });

  it("renders a closed dialog as nothing and every icon", () => {
    expect(renderToStaticMarkup(<Dialog open={false} title="t" onClose={() => {}}>x</Dialog>)).toBe("");
    for (const n of ICON_NAMES) expect(renderToStaticMarkup(<Icon name={n} />)).toMatch(/^<svg[^>]*class="[^"]*g-icon/);
  });
});
