// Docs, Slides and Sheets content: the JSON shapes the engine validates
// (crates/genie-core/src/runtime/artifact_formats.rs), parsed leniently for display and
// written back for `artifact.save` (the engine re-canonicalizes what it stores).

export type Bullet = string | { text: string; level?: number };
export interface Column {
  heading?: string;
  bullets?: Bullet[];
  text?: string;
}
export const LAYOUTS = ["title", "title-bullets", "two-column", "section", "quote", "image", "table", "blank"] as const;
export type Layout = (typeof LAYOUTS)[number];
export interface Slide {
  id: string;
  layout: Layout;
  title?: string;
  subtitle?: string;
  bullets?: Bullet[];
  left?: Column;
  right?: Column;
  table?: { rows: string[][]; header?: boolean };
  image?: string;
  notes?: string;
}
export interface Deck {
  v: 1;
  theme?: string;
  slides: Slide[];
}

export type Fmt = "text" | "number" | "integer" | "currency" | "percent" | "date";
export type Align = "left" | "center" | "right";
export interface Cell {
  v?: string | number | boolean;
  f?: string;
  fmt?: Fmt;
  bold?: boolean;
  align?: Align;
}
export interface Sheet {
  name: string;
  frozen?: { rows?: number; cols?: number };
  cols?: Record<string, { w?: number }>;
  cells: Record<string, Cell>;
}
export interface Workbook {
  v: 1;
  sheets: Sheet[];
}

export const emptyDeck = (): Deck => ({ v: 1, slides: [] });
export const emptyWorkbook = (): Workbook => ({ v: 1, sheets: [{ name: "Sheet1", cells: {} }] });

/** The deck in `content`, or an error message (shown instead of the editor). */
export function parseDeck(content: string): Deck | string {
  if (!content.trim()) return emptyDeck();
  try {
    const d = JSON.parse(content) as Partial<Deck>;
    if (!d || typeof d !== "object" || !Array.isArray(d.slides)) return "missing \"slides\"";
    const seen = new Set<string>();
    const slides = d.slides.map((s, i) => {
      let id = typeof s.id === "string" && s.id ? s.id : `s${i + 1}`;
      while (seen.has(id)) id = `${id}-${i + 1}`;
      seen.add(id);
      return { ...s, id, layout: LAYOUTS.includes(s.layout as Layout) ? s.layout : "title-bullets" } as Slide;
    });
    return { v: 1, ...(d.theme ? { theme: d.theme } : {}), slides };
  } catch (e) {
    return (e as Error).message;
  }
}

export function parseWorkbook(content: string): Workbook | string {
  if (!content.trim()) return emptyWorkbook();
  try {
    const w = JSON.parse(content) as Partial<Workbook>;
    if (!w || typeof w !== "object" || !Array.isArray(w.sheets) || !w.sheets.length) return "missing \"sheets\"";
    return { v: 1, sheets: w.sheets.map((s, i) => ({ ...s, name: s.name || `Sheet${i + 1}`, cells: s.cells ?? {} })) };
  } catch (e) {
    return (e as Error).message;
  }
}

/** Drop empty optional fields so saves match the engine's canonical form. */
function prune<T extends object>(o: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) continue;
    if (k === "bold" && v === false) continue;
    out[k] = v;
  }
  return out as T;
}

export function serializeDeck(d: Deck): string {
  return JSON.stringify(
    {
      v: 1,
      ...(d.theme ? { theme: d.theme } : {}),
      slides: d.slides.map((s) => prune({ ...s, left: s.left && prune(s.left), right: s.right && prune(s.right) })),
    },
    null,
    2,
  );
}

export function serializeWorkbook(w: Workbook): string {
  return JSON.stringify(
    {
      v: 1,
      sheets: w.sheets.map((s) => {
        const cells: Record<string, Cell> = {};
        for (const [ref, c] of Object.entries(s.cells)) {
          const p = prune(c);
          if (Object.keys(p).length) cells[ref] = p;
        }
        const frozen = s.frozen && (s.frozen.rows || s.frozen.cols) ? prune(s.frozen) : undefined;
        const cols = s.cols && Object.keys(s.cols).length ? s.cols : undefined;
        return { name: s.name, ...(frozen ? { frozen } : {}), ...(cols ? { cols } : {}), cells };
      }),
    },
    null,
    2,
  );
}

export const bulletText = (b: Bullet) => (typeof b === "string" ? b : b.text);
export const bulletLevel = (b: Bullet) => (typeof b === "string" ? 0 : Math.max(0, Math.min(3, b.level ?? 0)));
export const makeBullet = (text: string, level: number): Bullet => (level ? { text, level } : text);

/** Bullets as editable text: one per line, two spaces of indent per level. */
export function bulletsToText(bs: Bullet[] | undefined): string {
  return (bs ?? []).map((b) => "  ".repeat(bulletLevel(b)) + bulletText(b)).join("\n");
}
export function textToBullets(s: string): Bullet[] {
  return s
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      const indent = /^ */.exec(l)![0].length;
      return makeBullet(l.trim(), Math.min(3, Math.floor(indent / 2)));
    });
}

export function newSlide(layout: Layout, taken: Iterable<string>): Slide {
  const ids = new Set(taken);
  let k = ids.size + 1;
  while (ids.has(`s${k}`)) k++;
  const id = `s${k}`;
  switch (layout) {
    case "title":
      return { id, layout, title: "Presentation title", subtitle: "Subtitle" };
    case "section":
      return { id, layout, title: "Section" };
    case "quote":
      return { id, layout, title: "A memorable quote.", subtitle: "Who said it" };
    case "two-column":
      return { id, layout, title: "Comparison", left: { heading: "Left", bullets: ["Point"] }, right: { heading: "Right", bullets: ["Point"] } };
    case "table":
      return { id, layout, title: "Table", table: { rows: [["Column", "Column"], ["Value", "Value"]], header: true } };
    case "image":
      return { id, layout, title: "Image" };
    case "blank":
      return { id, layout };
    default:
      return { id, layout: "title-bullets", title: "Slide title", bullets: ["First point"] };
  }
}
