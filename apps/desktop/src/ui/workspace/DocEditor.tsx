// Docs editor: Markdown source with a formatting toolbar beside a live preview (the same
// renderer as chat). Write, Split or Preview; Ctrl/Cmd+B and +I format the selection.
import { useDeferredValue, useRef, useState, type KeyboardEvent } from "react";
import type { EditOpts } from "./useArtifactDoc";
import { Icon, IconButton, Segmented, type IconName } from "@genie/ui";
import { t } from "../../i18n";
import { MarkdownText } from "../chat/Markdown";

export type DocMode = "write" | "split" | "preview";

/** One formatting action on `text` with the selection [a, b): the new text and selection. */
export function format(kind: FormatKind, text: string, a: number, b: number): { text: string; a: number; b: number } {
  const sel = text.slice(a, b);
  const wrap = (l: string, r = l, placeholder = "text") => {
    const inner = sel || placeholder;
    const out = text.slice(0, a) + l + inner + r + text.slice(b);
    return { text: out, a: a + l.length, b: a + l.length + inner.length };
  };
  // Line actions apply to every line the selection touches.
  const lines = (f: (line: string, i: number) => string) => {
    const start = text.lastIndexOf("\n", a - 1) + 1;
    const endNl = text.indexOf("\n", b);
    const end = endNl === -1 ? text.length : endNl;
    const block = text.slice(start, end).split("\n").map(f).join("\n");
    return { text: text.slice(0, start) + block + text.slice(end), a: start, b: start + block.length };
  };
  const toggle = (prefix: RegExp, add: (i: number) => string) => {
    const start = text.lastIndexOf("\n", a - 1) + 1;
    const first = text.slice(start, text.indexOf("\n", start) === -1 ? undefined : text.indexOf("\n", start));
    const on = prefix.test(first);
    return lines((l, i) => (on ? l.replace(prefix, "") : add(i) + l.replace(/^(#{1,6} |> |- |\d+\. )/, "")));
  };
  switch (kind) {
    case "bold":
      return wrap("**");
    case "italic":
      return wrap("_");
    case "strike":
      return wrap("~~");
    case "code":
      return sel.includes("\n") ? wrap("```\n", "\n```", "code") : wrap("`", "`", "code");
    case "link":
      return wrap("[", "](https://)", "link");
    case "h1":
      return toggle(/^# /, () => "# ");
    case "h2":
      return toggle(/^## /, () => "## ");
    case "h3":
      return toggle(/^### /, () => "### ");
    case "bullets":
      return toggle(/^- /, () => "- ");
    case "numbers":
      return toggle(/^\d+\. /, (i) => `${i + 1}. `);
    case "tasks":
      return toggle(/^- \[[ x]\] /, () => "- [ ] ");
    case "quote":
      return toggle(/^> /, () => "> ");
    case "table": {
      const table = "\n| Column | Column |\n| --- | --- |\n| Value | Value |\n";
      return { text: text.slice(0, b) + table + text.slice(b), a: b + 3, b: b + 9 };
    }
    case "rule":
      return { text: text.slice(0, b) + "\n\n---\n\n" + text.slice(b), a: b + 7, b: b + 7 };
  }
}

export type FormatKind = "bold" | "italic" | "strike" | "code" | "link" | "h1" | "h2" | "h3" | "bullets" | "numbers" | "tasks" | "quote" | "table" | "rule";

const TOOLS: ({ k: FormatKind; icon?: IconName; label: string; text?: string } | null)[] = [
  { k: "h1", label: "Heading 1", text: "H1" },
  { k: "h2", label: "Heading 2", text: "H2" },
  { k: "h3", label: "Heading 3", text: "H3" },
  null,
  { k: "bold", label: "Bold (Ctrl+B)", text: "B" },
  { k: "italic", label: "Italic (Ctrl+I)", text: "I" },
  { k: "strike", label: "Strikethrough", text: "S" },
  { k: "code", icon: "code", label: "Code" },
  { k: "link", icon: "link", label: "Link" },
  null,
  { k: "bullets", icon: "list", label: "Bulleted list" },
  { k: "numbers", label: "Numbered list", text: "1." },
  { k: "tasks", icon: "check", label: "Checklist" },
  { k: "quote", label: "Quote", text: "❝" },
  { k: "table", icon: "grid", label: "Table" },
  { k: "rule", label: "Divider", text: "—" },
];

/**
 * `readOnly` with `busy`: Genie is editing — the layout stays as it is (no jump to preview, the
 * caret and scroll stay put), the source is just not editable until it is done. `readOnly`
 * alone (an older version, still loading) shows the preview.
 */
export function DocEditor({ content, onChange, readOnly, busy, onUndo, onRedo, compact }: { content: string; onChange: (c: string, o?: EditOpts) => void; readOnly: boolean; busy?: boolean; onUndo?: () => void; onRedo?: () => void; compact?: boolean }) {
  const [mode, setMode] = useState<DocMode>(compact ? "preview" : "split");
  const area = useRef<HTMLTextAreaElement>(null);
  // The preview may lag a keystroke behind: typing never waits for Markdown to re-render.
  const preview = useDeferredValue(content);
  // Esc, then Tab: leave the editor (Tab alone indents).
  const tabOut = useRef(false);
  const viewOnly = readOnly && !busy;
  const apply = (k: FormatKind) => {
    const el = area.current;
    if (!el || readOnly) return;
    const r = format(k, content, el.selectionStart, el.selectionEnd);
    onChange(r.text, { checkpoint: true });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(r.a, r.b);
    });
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Undo/redo go through the document's history, so toolbar formatting undoes as well.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key.toLowerCase() === "z" || (e.key.toLowerCase() === "y" && !e.shiftKey))) {
      e.preventDefault();
      if (e.key.toLowerCase() === "z" && !e.shiftKey) onUndo?.();
      else onRedo?.();
      return;
    }
    if (e.key === "Escape") {
      tabOut.current = true;
      return;
    }
    const leaving = tabOut.current;
    tabOut.current = false;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
      const k = e.key.toLowerCase() === "b" ? "bold" : e.key.toLowerCase() === "i" ? "italic" : e.key.toLowerCase() === "k" ? "link" : null;
      if (k) {
        e.preventDefault();
        apply(k);
      }
    }
    // Tab indents list items instead of leaving the editor (Esc first, then Tab, leaves).
    if (e.key === "Tab" && !readOnly && !leaving) {
      e.preventDefault();
      const el = e.currentTarget;
      const { selectionStart: a, selectionEnd: b } = el;
      const start = content.lastIndexOf("\n", a - 1) + 1;
      if (e.shiftKey) {
        const line = content.slice(start);
        const n = line.startsWith("  ") ? 2 : line.startsWith(" ") ? 1 : 0;
        if (!n) return;
        onChange(content.slice(0, start) + content.slice(start + n), { checkpoint: true });
        requestAnimationFrame(() => el.setSelectionRange(Math.max(start, a - n), Math.max(start, b - n)));
      } else {
        onChange(content.slice(0, start) + "  " + content.slice(start), { checkpoint: true });
        requestAnimationFrame(() => el.setSelectionRange(a + 2, b + 2));
      }
    }
  };
  const showSource = mode !== "preview" && !viewOnly;
  const showPreview = mode !== "write" || viewOnly;
  return (
    <div className={`doced doced--${viewOnly ? "preview" : mode} ${busy ? "is-busy" : ""}`}>
      <div className="doced__bar" role="toolbar" aria-label={t("ws.format")}>
        {showSource &&
          TOOLS.map((tool, i) =>
            tool === null ? (
              <span key={i} className="doced__sep" aria-hidden />
            ) : tool.icon ? (
              <IconButton key={tool.k} icon={tool.icon} size="sm" label={tool.label} disabled={readOnly} onClick={() => apply(tool.k)} />
            ) : (
              <button key={tool.k} className={`doced__tool doced__tool--${tool.k}`} title={tool.label} aria-label={tool.label} disabled={readOnly} onClick={() => apply(tool.k)}>
                {tool.text}
              </button>
            ),
          )}
        <span className="grow" />
        {viewOnly ? (
          <span className="muted doced__ro">
            <Icon name="lock" size={12} /> {t("ws.readOnly")}
          </span>
        ) : (
          <Segmented
            label={t("ws.view")}
            value={mode}
            onChange={setMode}
            options={[
              { value: "write", label: t("ws.write") },
              { value: "split", label: t("ws.split") },
              { value: "preview", label: t("artifact.preview") },
            ]}
          />
        )}
      </div>
      <div className="doced__panes">
        {showSource && (
          <textarea
            ref={area}
            className="doced__source"
            value={content}
            spellCheck
            placeholder={t("ws.docPlaceholder")}
            aria-label={t("ws.docSource")}
            readOnly={readOnly}
            title={busy ? t("ws.genieEditingOverlay") : undefined}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKey}
          />
        )}
        {showPreview && (
          <div className="doced__preview">
            <article className="doced__page">{preview.trim() ? <MarkdownText text={preview} /> : <p className="muted">{t("ws.docEmpty")}</p>}</article>
          </div>
        )}
      </div>
    </div>
  );
}
