// Sheets editor: a grid with a formula bar and sheet tabs over the workbook JSON.
//
// Click to select, drag or Shift+arrows for a range, type or Enter/F2 to edit, Delete to clear,
// Ctrl/Cmd+C/V copy and paste as tab-separated text (so it round-trips with Excel and Sheets).
// Formulas recalculate on every change (formula.ts).
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { IconButton, Segmented } from "@genie/ui";
import { t } from "../../../i18n";
import { useAppOptional } from "../../context";
import type { EditOpts } from "../useArtifactDoc";
import { colName, computeAll, display, parseRef, refName, type Value } from "./formula";
import { parseWorkbook, serializeWorkbook, type Align, type Cell, type Fmt, type Sheet, type Workbook } from "../formats";

const ROW_H = 26;
const COL_W = 104;
const HEAD_W = 46;

type Pos = { row: number; col: number };
type Range = { a: Pos; b: Pos };

const norm = (r: Range) => ({ r0: Math.min(r.a.row, r.b.row), r1: Math.max(r.a.row, r.b.row), c0: Math.min(r.a.col, r.b.col), c1: Math.max(r.a.col, r.b.col) });

/** A computed value as the cell shows it, in its number format. */
export function formatValue(v: Value, fmt?: Fmt): string {
  if (typeof v === "number") {
    switch (fmt) {
      case "integer":
        return Math.round(v).toLocaleString();
      case "number":
        return v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      case "currency":
        return v.toLocaleString(undefined, { style: "currency", currency: "USD" });
      case "percent":
        return `${(v * 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
      case "date": {
        // Spreadsheet serial dates (days since 1899-12-30).
        const d = new Date(Date.UTC(1899, 11, 30) + v * 86400000);
        return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : display(v);
      }
    }
  }
  return display(v);
}

/** What the user typed, as a cell: a formula, a number, a boolean, or text. */
export function cellFromInput(input: string, prev?: Cell): Cell | null {
  const keep: Cell = {};
  if (prev?.fmt) keep.fmt = prev.fmt;
  if (prev?.bold) keep.bold = true;
  if (prev?.align) keep.align = prev.align;
  const s = input;
  if (s === "") return Object.keys(keep).length ? keep : null;
  if (s.startsWith("=") && s.length > 1) return { ...keep, f: s };
  const trimmed = s.trim();
  const pct = /^-?[0-9.,]+%$/.test(trimmed);
  const n = Number(trimmed.replace(/,/g, "").replace(/%$/, ""));
  if (trimmed !== "" && Number.isFinite(n) && /^[-+]?[0-9.,]+%?$/.test(trimmed)) return { ...keep, v: pct ? n / 100 : n, ...(pct && !keep.fmt ? { fmt: "percent" as Fmt } : {}) };
  if (/^(true|false)$/i.test(trimmed)) return { ...keep, v: trimmed.toLowerCase() === "true" };
  return { ...keep, v: s };
}

const raw = (c: Cell | undefined) => (c?.f ?? (c?.v === undefined ? "" : String(c.v)));

/** The used size of a sheet, plus room to grow. */
function extent(s: Sheet): { rows: number; cols: number } {
  let rows = 0;
  let cols = 0;
  for (const ref of Object.keys(s.cells)) {
    const p = parseRef(ref);
    if (p) {
      rows = Math.max(rows, p.row);
      cols = Math.max(cols, p.col);
    }
  }
  return { rows: Math.max(rows + 20, 60), cols: Math.max(cols + 4, 16) };
}

export function SheetEditor({ content, onChange, readOnly, busy, onUndo, compact, onActiveSheet }: { content: string; onChange: (c: string, o?: EditOpts) => void; readOnly: boolean; busy?: boolean; onUndo?: () => void; compact?: boolean; onActiveSheet?: (i: number) => void }) {
  const app = useAppOptional();
  const book = useMemo(() => parseWorkbook(content), [content]);
  const [active, setActive] = useState(0);
  const [range, setRange] = useState<Range>({ a: { row: 1, col: 1 }, b: { row: 1, col: 1 } });
  const [editing, setEditing] = useState<{ text: string; from: "cell" | "bar" } | null>(null);
  const [extraRows, setExtraRows] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const values = useMemo(() => (typeof book === "string" ? new Map<string, Value>() : computeAll(Object.fromEntries(book.sheets.map((s) => [s.name, s.cells])))), [book]);

  useEffect(() => onActiveSheet?.(active), [active, onActiveSheet]);
  if (typeof book === "string") return <div className="ws-invalid">{t("ws.invalid", { error: book })}</div>;
  const idx = Math.min(active, book.sheets.length - 1);
  const sheet = book.sheets[idx];
  const size = extent(sheet);
  const rows = size.rows + extraRows;
  const cur = range.a;
  const curRef = refName(cur.row, cur.col);
  const curCell = sheet.cells[curRef];
  const frozenRows = sheet.frozen?.rows ?? 0;
  const colW = (c: number) => sheet.cols?.[colName(c)]?.w ?? COL_W;

  const write = (f: (w: Workbook) => void, opts?: EditOpts) => {
    if (readOnly) return;
    const next: Workbook = structuredClone(book);
    f(next);
    onChange(serializeWorkbook(next), opts);
  };
  const setCells = (changes: [string, Cell | null][], opts?: EditOpts) =>
    write((w) => {
      const cells = w.sheets[idx].cells;
      for (const [ref, c] of changes) {
        if (c) cells[ref] = c;
        else delete cells[ref];
      }
    }, opts);
  /** Clear the selection as one undo step; clearing more than one cell offers Undo right away. */
  const clearSelection = () => {
    const refs = selRefs();
    const filled = refs.filter((r) => sheet.cells[r]).length;
    if (!filled) return;
    setCells(refs.map((r) => [r, null]), { checkpoint: true });
    if (filled > 1 && onUndo) app?.toast({ title: t("ws.cellsCleared", { n: filled }), tone: "info", duration: 6000, action: { label: t("common.undo"), run: onUndo } });
  };

  const commit = (text: string, move: Pos | null) => {
    setEditing(null);
    if (text !== raw(curCell)) setCells([[curRef, cellFromInput(text, curCell)]]);
    if (move) select(move);
    grid.current?.focus();
  };

  const select = (p: Pos, extend = false) => {
    const q = { row: Math.max(1, Math.min(p.row, rows)), col: Math.max(1, Math.min(p.col, size.cols)) };
    setRange((r) => (extend ? { a: r.a, b: q } : { a: q, b: q }));
    // Keep it in view.
    requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>(`[data-ref="${refName(q.row, q.col)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
  };

  const selRefs = () => {
    const { r0, r1, c0, c1 } = norm(range);
    const out: string[] = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push(refName(r, c));
    return out;
  };

  const copy = () => {
    const { r0, r1, c0, c1 } = norm(range);
    const lines: string[] = [];
    for (let r = r0; r <= r1; r++) {
      const cells: string[] = [];
      for (let c = c0; c <= c1; c++) cells.push(formatValue(values.get(`${sheet.name}!${refName(r, c)}`) ?? null, sheet.cells[refName(r, c)]?.fmt));
      lines.push(cells.join("\t"));
    }
    void navigator.clipboard?.writeText(lines.join("\n"));
  };
  const paste = (text: string) => {
    const lines = text.replace(/\r/g, "").replace(/\n$/, "").split("\n");
    const changes: [string, Cell | null][] = [];
    lines.forEach((line, i) =>
      line.split("\t").forEach((v, j) => {
        const ref = refName(cur.row + i, cur.col + j);
        changes.push([ref, cellFromInput(v, sheet.cells[ref])]);
      }),
    );
    setCells(changes);
  };

  const onKey = (e: ReactKeyboardEvent) => {
    if (editing) return;
    const mod = e.metaKey || e.ctrlKey;
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (e.key in moves) {
      e.preventDefault();
      const [dr, dc] = moves[e.key];
      const from = e.shiftKey ? range.b : cur;
      select({ row: from.row + dr, col: from.col + dc }, e.shiftKey);
    } else if (e.key === "Tab") {
      e.preventDefault();
      select({ row: cur.row, col: cur.col + (e.shiftKey ? -1 : 1) });
    } else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      if (!readOnly) setEditing({ text: raw(curCell), from: "cell" });
    } else if ((e.key === "Delete" || e.key === "Backspace") && !readOnly) {
      e.preventDefault();
      clearSelection();
    } else if (mod && e.key.toLowerCase() === "c") {
      e.preventDefault();
      copy();
    } else if (mod && e.key.toLowerCase() === "x" && !readOnly) {
      e.preventDefault();
      copy();
      clearSelection();
    } else if (mod && e.key.toLowerCase() === "b" && !readOnly) {
      e.preventDefault();
      style({ bold: !curCell?.bold });
    } else if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setRange({ a: { row: 1, col: 1 }, b: { row: rows, col: size.cols } });
    } else if (!mod && !e.altKey && e.key.length === 1 && !readOnly) {
      e.preventDefault();
      setEditing({ text: e.key, from: "cell" });
    }
  };

  const style = (patch: Partial<Cell>) =>
    setCells(
      selRefs().map((r) => {
        const c = { ...(sheet.cells[r] ?? {}), ...patch };
        for (const k of Object.keys(patch) as (keyof Cell)[]) if (patch[k] === undefined || patch[k] === false) delete c[k];
        return [r, Object.keys(c).length ? c : null];
      }),
    );

  const addSheet = () =>
    write((w) => {
      let k = w.sheets.length + 1;
      while (w.sheets.some((s) => s.name === `Sheet${k}`)) k++;
      w.sheets.push({ name: `Sheet${k}`, cells: {} });
      setActive(w.sheets.length - 1);
    });
  const renameSheet = (i: number) => {
    const name = window.prompt(t("ws.renameSheet"), book.sheets[i].name)?.trim();
    if (!name || book.sheets.some((s, j) => j !== i && s.name === name)) return;
    write((w) => {
      w.sheets[i].name = name;
    });
  };
  const deleteSheet = (i: number) => {
    if (book.sheets.length < 2) return;
    write((w) => {
      w.sheets.splice(i, 1);
    }, { checkpoint: true });
    setActive(Math.max(0, i - 1));
  };

  const resizeCol = (c: number, startX: number) => {
    const start = colW(c);
    let w = start;
    const move = (e: PointerEvent) => {
      w = Math.max(40, Math.min(600, start + e.clientX - startX));
      const el = grid.current?.querySelector<HTMLElement>(`[data-colhead="${c}"]`);
      if (el) el.style.width = `${w}px`;
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (w !== start)
        write((wb) => {
          const s = wb.sheets[idx];
          s.cols = { ...(s.cols ?? {}), [colName(c)]: { w: Math.round(w) } };
        });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const sel = norm(range);
  const inSel = (r: number, c: number) => r >= sel.r0 && r <= sel.r1 && c >= sel.c0 && c <= sel.c1;
  const totalW = HEAD_W + Array.from({ length: size.cols }, (_, i) => colW(i + 1)).reduce((a, b) => a + b, 0);
  const selLabel = sel.r0 === sel.r1 && sel.c0 === sel.c1 ? curRef : `${refName(sel.r0, sel.c0)}:${refName(sel.r1, sel.c1)}`;
  // Quick stats for a numeric range, like the status bar in spreadsheet apps.
  const nums = sel.r0 === sel.r1 && sel.c0 === sel.c1 ? [] : selRefs().map((r) => values.get(`${sheet.name}!${r}`)).filter((v): v is number => typeof v === "number");
  const sum = nums.reduce((a, b) => a + b, 0);

  return (
    <div className={`sheeted ${compact ? "sheeted--compact" : ""}`}>
      {/* While Genie edits, the toolbar stays (disabled) so the grid doesn't jump. */}
      {!compact && (!readOnly || busy) && (
        <div className={`sheeted__bar ${readOnly ? "is-disabled" : ""}`} role="toolbar" aria-label={t("ws.format")} aria-disabled={readOnly || undefined}>
          <button className={`doced__tool doced__tool--bold ${curCell?.bold ? "is-on" : ""}`} title="Bold (Ctrl+B)" aria-pressed={!!curCell?.bold} onClick={() => style({ bold: !curCell?.bold })}>
            B
          </button>
          <Segmented<Align | "auto">
            label={t("ws.align")}
            value={curCell?.align ?? "auto"}
            onChange={(v) => style({ align: v === "auto" ? undefined : v })}
            options={[
              { value: "auto", label: t("ws.alignAuto") },
              { value: "left", label: "⯇" },
              { value: "center", label: "≡" },
              { value: "right", label: "⯈" },
            ]}
          />
          <select className="sheeted__fmt" aria-label={t("ws.numberFormat")} value={curCell?.fmt ?? ""} onChange={(e) => style({ fmt: (e.target.value || undefined) as Fmt | undefined })}>
            <option value="">{t("ws.fmt.auto")}</option>
            {(["number", "integer", "currency", "percent", "date", "text"] as Fmt[]).map((f) => (
              <option key={f} value={f}>
                {t(`ws.fmt.${f}`)}
              </option>
            ))}
          </select>
          <label className="sheeted__freeze">
            <input type="checkbox" checked={frozenRows > 0} onChange={(e) => write((w) => void (w.sheets[idx].frozen = e.target.checked ? { rows: 1 } : undefined))} />
            {t("ws.freezeHeader")}
          </label>
        </div>
      )}
      <div className="sheeted__formula">
        <span className="sheeted__ref">{selLabel}</span>
        <span className="sheeted__fx" aria-hidden>
          fx
        </span>
        <input
          className="sheeted__input"
          aria-label={t("ws.formulaBar")}
          readOnly={readOnly}
          value={editing ? editing.text : raw(curCell)}
          onFocus={() => !readOnly && !editing && setEditing({ text: raw(curCell), from: "bar" })}
          onChange={(e) => setEditing({ text: e.target.value, from: "bar" })}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit(editing?.text ?? raw(curCell), { row: cur.row + 1, col: cur.col });
            else if (e.key === "Escape") (setEditing(null), grid.current?.focus());
          }}
          onBlur={() => editing?.from === "bar" && commit(editing.text, null)}
        />
      </div>
      <div
        ref={grid}
        className="sheeted__grid"
        tabIndex={0}
        role="grid"
        aria-label={sheet.name}
        aria-readonly={readOnly}
        onKeyDown={onKey}
        onCopy={(e) => (e.preventDefault(), copy())}
        onPaste={(e) => {
          if (readOnly || editing) return;
          e.preventDefault();
          paste(e.clipboardData.getData("text/plain"));
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollTop + el.clientHeight > el.scrollHeight - ROW_H * 4) setExtraRows((n) => n + 40);
        }}
      >
        <table className="sheeted__table" style={{ width: totalW }}>
          <colgroup>
            <col style={{ width: HEAD_W }} />
            {Array.from({ length: size.cols }, (_, i) => (
              <col key={i} data-colhead={i + 1} style={{ width: colW(i + 1) }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="sheeted__corner" onClick={() => setRange({ a: { row: 1, col: 1 }, b: { row: rows, col: size.cols } })} />
              {Array.from({ length: size.cols }, (_, i) => (
                <th key={i} className={`sheeted__colhead ${i + 1 >= sel.c0 && i + 1 <= sel.c1 ? "is-sel" : ""}`} onClick={(e) => setRange(e.shiftKey ? { a: range.a, b: { row: rows, col: i + 1 } } : { a: { row: 1, col: i + 1 }, b: { row: rows, col: i + 1 } })}>
                  {colName(i + 1)}
                  {!readOnly && <span className="sheeted__resize" onPointerDown={(e) => (e.stopPropagation(), e.preventDefault(), resizeCol(i + 1, e.clientX))} />}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, ri) => {
              const r = ri + 1;
              const frozen = r <= frozenRows;
              return (
                <tr key={r} className={frozen ? "is-frozen" : ""} style={frozen ? { ["--top" as string]: `${ROW_H * r}px` } : undefined}>
                  <th className={`sheeted__rowhead ${r >= sel.r0 && r <= sel.r1 ? "is-sel" : ""}`} onClick={(e) => setRange(e.shiftKey ? { a: range.a, b: { row: r, col: size.cols } } : { a: { row: r, col: 1 }, b: { row: r, col: size.cols } })}>
                    {r}
                  </th>
                  {Array.from({ length: size.cols }, (_, ci) => {
                    const c = ci + 1;
                    const ref = refName(r, c);
                    const cell = sheet.cells[ref];
                    const isCur = cur.row === r && cur.col === c;
                    if (isCur && editing?.from === "cell")
                      return (
                        <td key={c} className="sheeted__cell is-cur is-editing" data-ref={ref}>
                          <input
                            className="sheeted__edit"
                            autoFocus
                            value={editing.text}
                            onChange={(e) => setEditing({ text: e.target.value, from: "cell" })}
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === "Enter") (e.preventDefault(), commit(editing.text, { row: r + (e.shiftKey ? -1 : 1), col: c }));
                              else if (e.key === "Tab") (e.preventDefault(), commit(editing.text, { row: r, col: c + (e.shiftKey ? -1 : 1) }));
                              else if (e.key === "Escape") (setEditing(null), grid.current?.focus());
                            }}
                            onBlur={() => commit(editing.text, null)}
                          />
                        </td>
                      );
                    const v = cell ? (values.get(`${sheet.name}!${ref}`) ?? null) : null;
                    const shown = cell ? formatValue(v, cell.fmt) : "";
                    const align = cell?.align ?? (typeof v === "number" ? "right" : typeof v === "boolean" ? "center" : undefined);
                    const err = typeof shown === "string" && shown.startsWith("#") && v !== null && typeof v === "object";
                    return (
                      <td
                        key={c}
                        data-ref={ref}
                        className={`sheeted__cell ${inSel(r, c) ? "is-sel" : ""} ${isCur ? "is-cur" : ""} ${cell?.bold ? "is-bold" : ""} ${err ? "is-err" : ""}`}
                        style={align ? { textAlign: align } : undefined}
                        title={cell?.f}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          dragging.current = true;
                          select({ row: r, col: c }, e.shiftKey);
                          grid.current?.focus();
                          const up = () => ((dragging.current = false), window.removeEventListener("pointerup", up));
                          window.addEventListener("pointerup", up);
                        }}
                        onPointerEnter={() => dragging.current && setRange((x) => ({ a: x.a, b: { row: r, col: c } }))}
                        onDoubleClick={() => !readOnly && setEditing({ text: raw(cell), from: "cell" })}
                      >
                        {shown}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="sheeted__tabs">
        {book.sheets.map((s, i) => (
          <button key={s.name + i} className={`sheeted__tab ${i === idx ? "is-on" : ""}`} onClick={() => setActive(i)} onDoubleClick={() => !readOnly && renameSheet(i)} title={readOnly ? s.name : t("ws.sheetTabHint")}>
            {s.name}
            {i === idx && !readOnly && book.sheets.length > 1 && (
              <span
                className="sheeted__tab-x"
                role="button"
                aria-label={t("ws.deleteSheet")}
                onClick={(e) => {
                  e.stopPropagation();
                  // Undoable, so no blocking confirm: say what happened and offer Undo.
                  deleteSheet(i);
                  if (onUndo) app?.toast({ title: t("ws.sheetDeleted", { name: s.name }), tone: "info", duration: 6000, action: { label: t("common.undo"), run: onUndo } });
                }}
              >
                ×
              </span>
            )}
          </button>
        ))}
        {!readOnly && <IconButton icon="plus" size="sm" label={t("ws.addSheet")} onClick={addSheet} />}
        <span className="grow" />
        {nums.length > 0 && (
          <span className="muted sheeted__stats">
            {t("ws.stats", { sum: formatValue(sum), avg: formatValue(sum / nums.length), count: nums.length })}
          </span>
        )}
      </div>
    </div>
  );
}

/** The active sheet as CSV (computed values, RFC 4180 quoting). */
export function sheetCsv(content: string, index: number): string {
  const book = parseWorkbook(content);
  if (typeof book === "string") return "";
  const sheet = book.sheets[Math.min(index, book.sheets.length - 1)];
  const values = computeAll(Object.fromEntries(book.sheets.map((s) => [s.name, s.cells])));
  let rows = 0;
  let cols = 0;
  for (const ref of Object.keys(sheet.cells)) {
    const p = parseRef(ref);
    if (p) (rows = Math.max(rows, p.row)), (cols = Math.max(cols, p.col));
  }
  const q = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const out: string[] = [];
  for (let r = 1; r <= rows; r++) {
    const line: string[] = [];
    for (let c = 1; c <= cols; c++) {
      const ref = refName(r, c);
      line.push(sheet.cells[ref] ? q(display(values.get(`${sheet.name}!${ref}`) ?? null)) : "");
    }
    out.push(line.join(","));
  }
  return out.join("\r\n");
}

/** A workbook from CSV text (first sheet), for importing. */
export function csvToWorkbook(csv: string, name = "Sheet1"): string {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (quoted) {
      if (ch === '"' && csv[i + 1] === '"') (field += '"'), i++;
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") row.push(field), (field = "");
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && csv[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field || row.length) row.push(field), rows.push(row);
  const cells: Record<string, Cell> = {};
  rows.forEach((r, i) =>
    r.forEach((v, j) => {
      const c = cellFromInput(v);
      if (c) cells[refName(i + 1, j + 1)] = c;
    }),
  );
  return serializeWorkbook({ v: 1, sheets: [{ name, cells, frozen: rows.length > 1 ? { rows: 1 } : undefined }] });
}
