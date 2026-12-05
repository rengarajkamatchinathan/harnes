// One slide drawn on a fixed 1280×720 stage and scaled to fit, the same in the editor,
// the thumbnails, the gallery and Present mode. Text is plain text (never HTML).
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { bulletLevel, bulletText, bulletsToText, textToBullets, type Bullet, type Column, type Slide } from "../formats";
import type { Theme } from "./themes";

export const STAGE_W = 1280;
export const STAGE_H = 720;

export type SlidePatch = Partial<Omit<Slide, "id">>;

/** The stage scaled to the width of its box. */
export function useStageScale<T extends HTMLElement>(fit: "width" | "contain" = "width"): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [scale, setScale] = useState(0.2);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setScale(fit === "width" ? el.clientWidth / STAGE_W : Math.min(el.clientWidth / STAGE_W, el.clientHeight / STAGE_H));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);
  return [ref, scale];
}

export function SlideView({ slide, theme, scale, onEdit, placeholder = true }: { slide: Slide; theme: Theme; scale: number; onEdit?: (patch: SlidePatch) => void; placeholder?: boolean }) {
  const hero = slide.layout === "title" || slide.layout === "section";
  const style: CSSProperties = {
    width: STAGE_W,
    height: STAGE_H,
    transform: `scale(${scale})`,
    background: hero ? theme.heroBg : theme.bg,
    color: hero ? theme.heroFg : theme.fg,
    fontFamily: theme.font,
    ["--accent" as string]: theme.accent,
    ["--muted" as string]: theme.muted,
    ["--head-font" as string]: theme.headFont,
  };
  const ed = !!onEdit;
  const field = (key: "title" | "subtitle", cls: string, hint: string) => <Text value={slide[key] ?? ""} cls={cls} hint={placeholder ? hint : ""} onCommit={ed ? (v) => onEdit!({ [key]: v || undefined }) : undefined} />;
  let body: ReactNode = null;
  switch (slide.layout) {
    case "title":
      body = (
        <div className="slide__center">
          {field("title", "slide__h0", "Presentation title")}
          {field("subtitle", "slide__sub", "Subtitle")}
        </div>
      );
      break;
    case "section":
      body = (
        <div className="slide__section">
          <span className="slide__rule" />
          {field("title", "slide__h0", "Section title")}
          {field("subtitle", "slide__sub", "")}
        </div>
      );
      break;
    case "quote":
      body = (
        <div className="slide__quote">
          <span className="slide__mark" aria-hidden>
            “
          </span>
          {field("title", "slide__q", "A memorable quote")}
          {field("subtitle", "slide__who", "Who said it")}
        </div>
      );
      break;
    case "two-column":
      body = (
        <>
          {field("title", "slide__h1", "Title")}
          <div className="slide__cols">
            {(["left", "right"] as const).map((side) => (
              <ColumnView key={side} col={slide[side] ?? {}} onCommit={ed ? (c) => onEdit!({ [side]: c }) : undefined} placeholder={placeholder} />
            ))}
          </div>
        </>
      );
      break;
    case "table": {
      const rows = slide.table?.rows ?? [];
      const header = slide.table?.header ?? true;
      body = (
        <>
          {field("title", "slide__h1", "Title")}
          <TableView rows={rows} header={header} onCommit={ed ? (r) => onEdit!({ table: { rows: r, header } }) : undefined} />
        </>
      );
      break;
    }
    case "image":
      body = (
        <>
          {field("title", "slide__h1", "Title")}
          <div className="slide__image">{slide.image ? <img src={slide.image} alt="" draggable={false} /> : <span className="slide__noimg">{placeholder ? "No image" : ""}</span>}</div>
        </>
      );
      break;
    case "blank":
      body = slide.title || ed ? field("title", "slide__h1", "") : null;
      break;
    default:
      body = (
        <>
          {field("title", "slide__h1", "Title")}
          <Bullets items={slide.bullets ?? []} cls="slide__bullets" onCommit={ed ? (b) => onEdit!({ bullets: b }) : undefined} hint={placeholder ? "Add a point" : ""} />
        </>
      );
  }
  return (
    <div className={`slide slide--${slide.layout} ${ed ? "slide--edit" : ""}`} style={style}>
      {body}
    </div>
  );
}

/** A text field: plain text when shown, an auto-sized textarea when editable. */
function Text({ value, cls, hint, onCommit }: { value: string; cls: string; hint: string; onCommit?: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setDraft(value), [value]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);
  if (!onCommit) return value || hint ? <div className={`${cls} ${value ? "" : "is-hint"}`}>{value || hint}</div> : null;
  return (
    <textarea
      ref={ref}
      rows={1}
      className={`slide__field ${cls}`}
      value={draft}
      placeholder={hint}
      spellCheck
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft.trim())}
      onKeyDown={(e) => {
        if (e.key === "Escape") (setDraft(value), e.currentTarget.blur());
        if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), e.currentTarget.blur());
      }}
    />
  );
}

/** Bullets: a list when shown; while editing, one bullet per line, Tab/Shift+Tab to indent. */
function Bullets({ items, cls, hint, onCommit }: { items: Bullet[]; cls: string; hint: string; onCommit?: (b: Bullet[]) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [editing]);
  if (onCommit && editing !== null)
    return (
      <textarea
        ref={ref}
        autoFocus
        className={`slide__field slide__field--bullets ${cls}`}
        value={editing}
        onChange={(e) => setEditing(e.target.value)}
        onBlur={() => {
          onCommit(textToBullets(editing));
          setEditing(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setEditing(null);
          if (e.key !== "Tab") return;
          e.preventDefault();
          const el = e.currentTarget;
          const { selectionStart: a, selectionEnd: b } = el;
          const start = editing.lastIndexOf("\n", a - 1) + 1;
          if (e.shiftKey) {
            if (!editing.startsWith("  ", start)) return;
            const next = editing.slice(0, start) + editing.slice(start + 2);
            setEditing(next);
            requestAnimationFrame(() => el.setSelectionRange(Math.max(start, a - 2), Math.max(start, b - 2)));
          } else if (/^ */.exec(editing.slice(start))![0].length < 6) {
            setEditing(editing.slice(0, start) + "  " + editing.slice(start));
            requestAnimationFrame(() => el.setSelectionRange(a + 2, b + 2));
          }
        }}
      />
    );
  if (!items.length) return onCommit || hint ? <div className={`${cls} is-hint ${onCommit ? "is-editable" : ""}`} onClick={() => onCommit && setEditing("")}>{hint && `• ${hint}`}</div> : null;
  return (
    <ul className={`${cls} ${onCommit ? "is-editable" : ""}`} onClick={() => onCommit && setEditing(bulletsToText(items))}>
      {items.map((b, i) => (
        <li key={i} style={{ marginLeft: bulletLevel(b) * 44 }} className={`lvl-${bulletLevel(b)}`}>
          {bulletText(b)}
        </li>
      ))}
    </ul>
  );
}

function ColumnView({ col, onCommit, placeholder }: { col: Column; onCommit?: (c: Column) => void; placeholder: boolean }) {
  const set = (patch: Partial<Column>) => onCommit?.({ ...col, ...patch });
  return (
    <div className="slide__col">
      <Text value={col.heading ?? ""} cls="slide__h2" hint={placeholder ? "Heading" : ""} onCommit={onCommit ? (v) => set({ heading: v || undefined }) : undefined} />
      {col.text && !col.bullets?.length ? (
        <Text value={col.text} cls="slide__p" hint="" onCommit={onCommit ? (v) => set({ text: v || undefined }) : undefined} />
      ) : (
        <Bullets items={col.bullets ?? []} cls="slide__bullets slide__bullets--sm" hint={placeholder ? "Add a point" : ""} onCommit={onCommit ? (b) => set({ bullets: b }) : undefined} />
      )}
    </div>
  );
}

function TableView({ rows, header, onCommit }: { rows: string[][]; header: boolean; onCommit?: (rows: string[][]) => void }) {
  const set = (r: number, c: number, v: string) => onCommit?.(rows.map((row, i) => (i === r ? row.map((x, j) => (j === c ? v : x)) : row)));
  const cols = Math.max(1, ...rows.map((r) => r.length));
  return (
    <div className="slide__tablewrap">
      <table className="slide__table">
        <tbody>
          {rows.map((row, r) => (
            <tr key={r} className={header && r === 0 ? "is-head" : ""}>
              {Array.from({ length: cols }, (_, c) => (
                <td key={c}>{onCommit ? <input className="slide__cellinput" value={row[c] ?? ""} onChange={(e) => set(r, c, e.target.value)} /> : row[c]}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {onCommit && (
        <div className="slide__tabletools">
          <button onClick={() => onCommit([...rows, Array.from({ length: cols }, () => "")])}>+ Row</button>
          <button onClick={() => onCommit(rows.map((r) => [...r, ""]))}>+ Column</button>
          {rows.length > 1 && <button onClick={() => onCommit(rows.slice(0, -1))}>− Row</button>}
          {cols > 1 && <button onClick={() => onCommit(rows.map((r) => r.slice(0, cols - 1)))}>− Column</button>}
        </div>
      )}
    </div>
  );
}
