// Docs, Slides and Sheets: the formula engine, the content formats, the editors' empty states,
// starting a workspace chat, and its side-by-side layout.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createMockPlatform } from "../src/platform/mock";
import { App } from "../src/state/app";
import { AppContext } from "../src/ui/context";
import { CellError, colName, computeAll, display, parse, parseRef, references } from "../src/ui/workspace/sheet/formula";
import { cellFromInput, csvToWorkbook, formatValue, SheetEditor, sheetCsv } from "../src/ui/workspace/sheet/SheetEditor";
import { bulletsToText, newSlide, parseDeck, parseWorkbook, serializeDeck, serializeWorkbook, textToBullets } from "../src/ui/workspace/formats";
import { format } from "../src/ui/workspace/DocEditor";
import { DocEditor } from "../src/ui/workspace/DocEditor";
import { SlidesEditor } from "../src/ui/workspace/slides/SlidesEditor";
import { pickArtifact } from "../src/ui/workspace/ArtifactWorkspace";
import { workspaceLayout, WORKSPACE_MIN } from "../src/ui/shell";
import { ArtifactsPage } from "../src/ui/ArtifactsPage";

const calc = (cells: Record<string, { v?: string | number | boolean; f?: string }>, sheets: Record<string, Record<string, { v?: string | number | boolean; f?: string }>> = {}) => {
  const out = computeAll({ Sheet1: cells, ...sheets });
  return (ref: string) => display(out.get(ref.includes("!") ? ref : `Sheet1!${ref}`) ?? null);
};

describe("formula engine", () => {
  it("reads references", () => {
    expect(parseRef("A1")).toEqual({ row: 1, col: 1 });
    expect(parseRef("$AB$12")).toEqual({ row: 12, col: 28 });
    expect(parseRef("XFE1")).toBeNull();
    expect(colName(1)).toBe("A");
    expect(colName(26)).toBe("Z");
    expect(colName(27)).toBe("AA");
    expect(colName(16384)).toBe("XFD");
    expect([...references(parse("=SUM(A1:B2)+'Q1 Plan'!C3"), "Sheet1")]).toEqual(["Sheet1!A1", "Sheet1!B1", "Sheet1!A2", "Sheet1!B2", "Q1 Plan!C3"]);
  });

  it("does arithmetic with spreadsheet precedence", () => {
    const v = calc({ A1: { f: "=1+2*3" }, A2: { f: "=(1+2)*3" }, A3: { f: "=-2^2" }, A4: { f: "=2^3^2" }, A5: { f: "=50%*10" }, A6: { f: "=0.1+0.2" }, A7: { f: '="a"&1&TRUE' }, A8: { f: "=1/0" }, A9: { f: "=3>2" } });
    expect(v("A1")).toBe("7");
    expect(v("A2")).toBe("9");
    expect(v("A3")).toBe("4"); // unary minus binds tighter than ^ (as in Excel)
    expect(v("A4")).toBe("512");
    expect(v("A5")).toBe("5");
    expect(v("A6")).toBe("0.3");
    expect(v("A7")).toBe("a1TRUE");
    expect(v("A8")).toBe("#DIV/0!");
    expect(v("A9")).toBe("TRUE");
  });

  it("follows references, ranges, other sheets and functions", () => {
    const v = calc(
      {
        A1: { v: "Item" },
        B1: { v: "Cost" },
        A2: { v: "Rent" },
        B2: { v: 1200 },
        A3: { v: "Food" },
        B3: { v: 450.5 },
        A4: { v: "Fun" },
        B4: { v: 120 },
        B5: { f: "=SUM(B2:B4)" },
        B6: { f: "=AVERAGE(B2:B4)" },
        B7: { f: "=ROUND(B6, 1)" },
        B8: { f: '=IF(B5>1500,"over","ok")' },
        B9: { f: '=VLOOKUP("food",A2:B4,2,FALSE)' },
        B10: { f: '=COUNTIF(B2:B4,">200")' },
        B11: { f: '=SUMIF(A2:A4,"<>Rent",B2:B4)' },
        B12: { f: "=Totals!A1*2" },
        B13: { f: '=IFERROR(1/0,"none")' },
        B14: { f: "=MAX(B2:B4)-MIN(B2:B4)" },
        B15: { f: "=COUNTA(A1:A9)" },
        B16: { f: '=CONCAT(A2," & ",A3)' },
        B17: { f: "=NOPE(1)" },
        B18: { f: "=Missing!A1" },
      },
      { Totals: { A1: { v: 21 } } },
    );
    expect(v("B5")).toBe("1770.5");
    expect(v("B6")).toBe("590.166666667");
    expect(v("B7")).toBe("590.2");
    expect(v("B8")).toBe("over");
    expect(v("B9")).toBe("450.5");
    expect(v("B10")).toBe("2");
    expect(v("B11")).toBe("570.5");
    expect(v("B12")).toBe("42");
    expect(v("B13")).toBe("none");
    expect(v("B14")).toBe("1080");
    expect(v("B15")).toBe("4");
    expect(v("B16")).toBe("Rent & Food");
    expect(v("B17")).toBe("#NAME?");
    expect(v("B18")).toBe("#REF!");
  });

  it("marks cycles and bad formulas instead of hanging", () => {
    const v = calc({ A1: { f: "=B1+1" }, B1: { f: "=A1+1" }, C1: { f: "=C1" }, D1: { f: "=SUM(" }, E1: { f: "=A1" } });
    expect(v("A1")).toBe("#CIRC!");
    expect(v("B1")).toBe("#CIRC!");
    expect(v("C1")).toBe("#CIRC!");
    expect(v("D1")).toBe("#ERROR!");
    expect(v("E1")).toBe("#CIRC!");
    expect(new CellError("#N/A").toString()).toBe("#N/A");
  });
});

describe("sheet cells and formats", () => {
  it("reads what the user types", () => {
    expect(cellFromInput("=A1*2")).toEqual({ f: "=A1*2" });
    expect(cellFromInput("1,234.5")).toEqual({ v: 1234.5 });
    expect(cellFromInput("15%")).toEqual({ v: 0.15, fmt: "percent" });
    expect(cellFromInput("true")).toEqual({ v: true });
    expect(cellFromInput("hello")).toEqual({ v: "hello" });
    expect(cellFromInput("", { v: 1 })).toBeNull();
    expect(cellFromInput("", { v: 1, bold: true })).toEqual({ bold: true });
    expect(cellFromInput("7", { v: 1, fmt: "currency" })).toEqual({ v: 7, fmt: "currency" });
  });

  it("formats numbers", () => {
    expect(formatValue(0.256, "percent")).toBe("25.6%");
    expect(formatValue(1234.5, "integer")).toBe((1235).toLocaleString());
    expect(formatValue(45000, "date")).toBe("2023-03-15");
    expect(formatValue("x", "currency")).toBe("x");
  });

  it("round-trips workbooks and CSV", () => {
    const wb = parseWorkbook('{"v":1,"sheets":[{"name":"S","cells":{"A1":{"v":"a,b"},"B1":{"f":"=1+1","bold":false},"A2":{}}}]}');
    if (typeof wb === "string") throw new Error(wb);
    const text = serializeWorkbook(wb);
    expect(JSON.parse(text)).toEqual({ v: 1, sheets: [{ name: "S", cells: { A1: { v: "a,b" }, B1: { f: "=1+1" } } }] });
    expect(sheetCsv(text, 0)).toBe('"a,b",2');
    const back = JSON.parse(csvToWorkbook('Name,Score\r\n"Lee, A",9\r\nKim,7\r\n'));
    expect(back.sheets[0].cells).toEqual({ A1: { v: "Name" }, B1: { v: "Score" }, A2: { v: "Lee, A" }, B2: { v: 9 }, A3: { v: "Kim" }, B3: { v: 7 } });
    expect(back.sheets[0].frozen).toEqual({ rows: 1 });
    expect(typeof parseWorkbook("{oops")).toBe("string");
  });
});

describe("decks", () => {
  it("parses leniently and serializes compactly", () => {
    const d = parseDeck('{"v":1,"theme":"ocean","slides":[{"layout":"title","title":"Hi"},{"id":"s1","layout":"weird","bullets":[]}]}');
    if (typeof d === "string") throw new Error(d);
    expect(d.slides.map((s) => [s.id, s.layout])).toEqual([
      ["s1", "title"],
      ["s1-2", "title-bullets"],
    ]);
    expect(JSON.parse(serializeDeck(d)).slides[1]).toEqual({ id: "s1-2", layout: "title-bullets" });
    expect(parseDeck("")).toEqual({ v: 1, slides: [] });
    expect(newSlide("title-bullets", ["s1", "s2"]).id).toBe("s3");
  });

  it("edits bullets as indented lines", () => {
    const bs = textToBullets("One\n  Two\n\n    Three\n");
    expect(bs).toEqual(["One", { text: "Two", level: 1 }, { text: "Three", level: 2 }]);
    expect(bulletsToText(bs)).toBe("One\n  Two\n    Three");
  });
});

describe("docs formatting", () => {
  it("wraps the selection and toggles line prefixes", () => {
    expect(format("bold", "make this bold", 5, 9)).toEqual({ text: "make **this** bold", a: 7, b: 11 });
    expect(format("italic", "", 0, 0)).toEqual({ text: "_text_", a: 1, b: 5 });
    expect(format("h2", "Title\nbody", 2, 2).text).toBe("## Title\nbody");
    expect(format("h2", "## Title\nbody", 4, 4).text).toBe("Title\nbody");
    expect(format("h1", "## Title", 0, 0).text).toBe("# Title");
    expect(format("bullets", "a\nb", 0, 3).text).toBe("- a\n- b");
    expect(format("numbers", "a\nb", 0, 3).text).toBe("1. a\n2. b");
    expect(format("link", "see docs", 4, 8).text).toBe("see [docs](https://)");
  });
});

describe("editors", () => {
  it("render their empty states", () => {
    const noop = () => {};
    const slides = renderToStaticMarkup(<SlidesEditor content={serializeDeck({ v: 1, slides: [] })} onChange={noop} readOnly={false} />);
    expect(slides).toContain("This presentation has no slides yet");
    expect(slides).toContain("Add slide");
    expect(slides).toContain("Midnight");
    const sheet = renderToStaticMarkup(<SheetEditor content={'{"v":1,"sheets":[{"name":"Budget","cells":{"A1":{"v":"Rent"},"B1":{"v":1200},"B2":{"f":"=B1*2"}}}]}'} onChange={noop} readOnly={false} />);
    expect(sheet).toContain("Budget");
    expect(sheet).toContain(">2400<");
    expect(sheet).toContain('aria-label="Cell contents"');
    const doc = renderToStaticMarkup(<DocEditor content="" onChange={noop} readOnly={false} />);
    expect(doc).toContain("Start writing");
    const bad = renderToStaticMarkup(<SheetEditor content="{oops" onChange={noop} readOnly />);
    expect(bad).toContain("can&#x27;t be shown");
  });

  it("picks the artifact a workspace edits", () => {
    const a = (id: string, type: string) => ({ artifact_id: id, title: id, type, versions: [1] });
    expect(pickArtifact([a("x", "sheet"), a("y", "html")], null)).toBe("x");
    expect(pickArtifact([a("x", "sheet"), a("y", "html")], "y")).toBe("y");
    expect(pickArtifact([a("y", "html")], "gone")).toBe("y");
    expect(pickArtifact([], null)).toBeNull();
  });
});

describe("workspace chats", () => {
  it("lays out side by side only on wide windows", () => {
    expect(workspaceLayout(WORKSPACE_MIN, "slides")).toBe(true);
    expect(workspaceLayout(WORKSPACE_MIN - 1, "slides")).toBe(false);
    expect(workspaceLayout(1600, null)).toBe(false);
  });

  it("starts from a gallery tile with an empty artifact, then saves and merges edits", async () => {
    const platform = createMockPlatform({ tickMs: 0 });
    const app = new App(platform);
    await app.start();
    for (let i = 0; i < 100 && !app.models.length; i++) await new Promise((r) => setTimeout(r, 5));
    const html = renderToStaticMarkup(
      <AppContext.Provider value={app}>
        <ArtifactsPage />
      </AppContext.Provider>,
    );
    expect(html).toContain("Make something new");
    expect(html).toContain("Slides");

    const sid = await app.createArtifactSession("sheet");
    expect(app.ui.activeSession).toBe(sid);
    expect(app.workspaceKind(sid)).toBe("sheet");
    const id = app.pendingArtifact!.artifactId;
    const list = await app.client.artifact.list({ session_id: sid, leaf_id: null });
    expect(list.artifacts).toMatchObject([{ artifact_id: id, type: "sheet", title: "Untitled spreadsheet", versions: [1] }]);

    const body = serializeWorkbook({ v: 1, sheets: [{ name: "Sheet1", cells: { A1: { v: 1 } } }] });
    // The empty artifact is the user's own version 1, so edits merge into it.
    const first = await app.client.artifact.save({ artifact_id: id, base_n: 1, content: body });
    expect(first.n).toBe(1);
    const again = await app.client.artifact.save({ artifact_id: id, base_n: 1, content: body });
    expect(again.n).toBe(1);
    await expect(app.client.artifact.save({ artifact_id: id, base_n: 0, content: body })).rejects.toMatchObject({ data: { kind: "conflict" } });
    expect((await app.client.artifact.get({ artifact_id: id, n: 1 })).content).toBe(body);
  });
});
