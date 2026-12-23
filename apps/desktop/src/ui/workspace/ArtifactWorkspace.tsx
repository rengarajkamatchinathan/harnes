// The Docs/Slides/Sheets workspace: the editor that fills the window beside a narrow chat in a
// workspace chat (and, compact, inside the Artifact panel of an ordinary chat). Header: the
// artifact's title, which version, save status, Export, Present (slides) and Fullscreen.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ArtifactSummary } from "@genie/protocol";
import { Banner, Button, EmptyState, Icon, IconButton, Menu, Select, type MenuItem } from "@genie/ui";
import { t } from "../../i18n";
import { useApp, useSession } from "../context";
import { useShell } from "../shell";
import { TitlebarControls } from "../Sidebar";
import { MarkdownText } from "../chat/Markdown";
import { DocEditor } from "./DocEditor";
import { SheetEditor, sheetCsv } from "./sheet/SheetEditor";
import { SlidesEditor } from "./slides/SlidesEditor";
import { SlideView } from "./slides/SlideView";
import { themeOf } from "./slides/themes";
import { parseDeck } from "./formats";
import { isEditable, useArtifactDoc, type ArtifactDoc } from "./useArtifactDoc";
import { typeIcon } from "../ArtifactsPage";
import { Loading } from "../Loading";
import { copyText } from "../copy";
import { modKey } from "../keys";
import type React from "react";

/** Pick the artifact to edit: the one asked for, else the newest editable one, else the newest. */
export function pickArtifact(list: ArtifactSummary[], wanted: string | null): string | null {
  if (wanted && list.some((a) => a.artifact_id === wanted)) return wanted;
  const editable = list.filter((a) => isEditable(a.type));
  return (editable[editable.length - 1] ?? list[list.length - 1])?.artifact_id ?? null;
}

/** The session's artifacts on the active branch, refreshed as versions arrive. */
export function useArtifactList(sessionId: string) {
  const app = useApp();
  const store = useSession(sessionId);
  const [list, setList] = useState<ArtifactSummary[] | null>(null);
  const seen = store?.model.artifacts.length ?? 0;
  const leaf = store?.model.info?.active_leaf_id ?? null;
  // Our own saves are echoed as versions too; any of them may add an artifact or a version.
  const lastN = store?.model.artifacts.map((a) => `${a.artifact_id}:${a.n}`).join(",") ?? "";
  useEffect(() => {
    let live = true;
    app.client.artifact
      .list({ session_id: sessionId, leaf_id: leaf })
      .then((r) => live && setList(r.artifacts))
      .catch(() => live && setList([]));
    return () => {
      live = false;
    };
  }, [app, sessionId, seen, leaf, lastN]);
  return list;
}

export function ArtifactWorkspace({ sessionId }: { sessionId: string }) {
  const app = useApp();
  const shell = useShell();
  const list = useArtifactList(sessionId);
  const [sel, setSel] = useState<string | null>(null);
  const wanted = app.pendingArtifact?.sessionId === sessionId ? app.pendingArtifact.artifactId : null;

  useEffect(() => {
    if (!list) return;
    if (wanted && list.some((a) => a.artifact_id === wanted)) {
      app.pendingArtifact = null;
      setSel(wanted);
    } else if (!sel || !list.some((a) => a.artifact_id === sel)) setSel(pickArtifact(list, null));
  }, [app, list, wanted, sel]);

  const current = list?.find((a) => a.artifact_id === sel) ?? null;
  return (
    <section className="ws" aria-label={t("ws.editor")}>
      {list === null ? (
        <Loading className="ws__loading" />
      ) : !current ? (
        <>
          <header className="ws__head" data-tauri-drag-region>
            {shell.headerControls && <TitlebarControls />}
          </header>
          <EmptyState icon="artifacts" title={t("artifact.noneTitle")} hint={t("ws.noneHint")} />
        </>
      ) : (
        <ArtifactEditor key={current.artifact_id} sessionId={sessionId} artifact={current} list={list} onPick={setSel} />
      )}
    </section>
  );
}

/** One artifact's editor with its header (also used inside the Artifact panel, `compact`). */
export function ArtifactEditor({ sessionId, artifact, list, onPick, compact, extra }: { sessionId: string; artifact: ArtifactSummary; list: ArtifactSummary[]; onPick: (id: string) => void; compact?: boolean; extra?: ReactNode }) {
  const app = useApp();
  const store = useSession(sessionId);
  const doc = useArtifactDoc(app, store, artifact.artifact_id, artifact.versions);
  const [presenting, setPresenting] = useState(false);
  const [full, setFull] = useState(false);
  const [printing, setPrinting] = useState(false);
  const activeSheet = useRef(0);
  const type = doc.type || artifact.type;
  const title = doc.title || artifact.title;

  const onActiveSheet = useCallback((i: number) => void (activeSheet.current = i), []);
  const download = async (ext: string, text: string) => {
    try {
      const path = await app.platform.saveFile(`${title || "artifact"}.${ext}`, { text });
      app.toast({ title: t("row.exported", { path }), tone: "success" });
    } catch (e) {
      app.toast({ title: app.describeError(e), tone: "danger" });
    }
  };
  const exports: MenuItem[] =
    type === "document"
      ? [
          { id: "md", label: t("ws.export.md"), icon: "download", onSelect: () => void download("md", doc.content) },
          { id: "pdf", label: t("ws.export.pdf"), icon: "file", onSelect: () => setPrinting(true) },
        ]
      : type === "sheet"
        ? [
            { id: "csv", label: t("ws.export.csv"), icon: "download", onSelect: () => void download("csv", sheetCsv(doc.content, activeSheet.current)) },
            { id: "json", label: t("ws.export.json"), icon: "code", onSelect: () => void download("sheet.json", doc.content) },
          ]
        : [
            { id: "pdf", label: t("ws.export.pdf"), icon: "file", onSelect: () => setPrinting(true) },
            { id: "json", label: t("ws.export.json"), icon: "code", onSelect: () => void download("slides.json", doc.content) },
          ];
  const versions = doc.versions;
  const vIdx = doc.viewN === null ? versions.length - 1 : versions.indexOf(doc.viewN);
  // Esc leaves full screen.
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      setFull(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full]);
  // Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z (or Ctrl+Y) redoes, across the whole editor. A text
  // field inside it (a cell being edited, a slide's text) keeps its own native undo; the Docs
  // source handles the keys itself and marks them handled.
  const onEditorKey = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    const isUndo = k === "z" && !e.shiftKey;
    const isRedo = (k === "z" && e.shiftKey) || (k === "y" && !e.shiftKey);
    if (!isUndo && !isRedo) return;
    const el = e.target as HTMLElement;
    if (el.closest("input, textarea, [contenteditable='true']")) return;
    e.preventDefault();
    if (isUndo) doc.undo();
    else doc.redo();
  };

  return (
    <div className={`ws__editor ${compact ? "ws__editor--compact" : ""} ${full ? "ws__editor--full" : ""}`}>
      <WorkspaceHead compact={compact}>
        <span className="ws__icon" aria-hidden>
          <Icon name={typeIcon(type)} size={15} />
        </span>
        {list.length > 1 ? (
          <Select aria-label={t("ws.artifact")} value={artifact.artifact_id} onChange={onPick} options={list.map((a) => ({ value: a.artifact_id, label: a.title || t("artifacts.untitled") }))} style={{ width: "auto", maxWidth: 240 }} />
        ) : (
          <strong className="ws__title" title={title}>
            {title || t("artifacts.untitled")}
          </strong>
        )}
        {versions.length > 1 && (
          <Menu
            label={t("ws.versions")}
            items={[...versions].reverse().map((n, i) => ({
              id: String(n),
              label: t("artifact.version", { n: versions.length - i, total: versions.length }),
              checked: (doc.viewN ?? versions[versions.length - 1]) === n,
              onSelect: () => doc.setViewN(n === versions[versions.length - 1] ? null : n),
            }))}
            trigger={(p) => (
              <button className="textbtn ws__ver" {...p}>
                v{vIdx + 1}
                <Icon name="chevronDown" size={12} />
              </button>
            )}
          />
        )}
        <SaveStatus doc={doc} />
        {!compact && (
          <>
            <IconButton icon="undo" size="sm" label={t("ws.undo")} shortcut={`${modKey()}Z`} disabled={!doc.canUndo} onClick={doc.undo} />
            <IconButton icon="redo" size="sm" label={t("ws.redo")} shortcut={`${modKey()}⇧Z`} disabled={!doc.canRedo} onClick={doc.redo} />
          </>
        )}
        <span className="grow" data-tauri-drag-region />
        {extra}
        {type === "slides" && !compact && (
          <Button size="sm" icon="play" disabled={!doc.loaded || parseDeckCount(doc.content) === 0} onClick={() => setPresenting(true)}>
            {t("ws.present")}
          </Button>
        )}
        <Menu
          label={t("ws.export")}
          align="right"
          items={exports}
          trigger={(p) => (
            <button className="textbtn" disabled={!doc.loaded} {...p}>
              <Icon name="download" size={14} /> {compact ? null : t("ws.export")}
              <Icon name="chevronDown" size={12} />
            </button>
          )}
        />
        <IconButton icon={full ? "minimize" : "maximize"} size="sm" label={full ? t("artifact.exitFullscreen") : t("artifact.fullscreen")} shortcut={full ? "Esc" : undefined} aria-pressed={full} onClick={() => setFull((f) => !f)} />
      </WorkspaceHead>
      {doc.viewN !== null && (
        <Banner
          tone="neutral"
          icon="clock"
          actions={
            <>
              <Button size="sm" onClick={doc.restore}>
                {t("ws.restore")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => doc.setViewN(null)}>
                {t("ws.backToLatest")}
              </Button>
            </>
          }
        >
          {t("ws.oldVersion", { n: vIdx + 1 })}
        </Banner>
      )}
      {doc.lost !== null && (
        <Banner
          tone="warning"
          icon="warning"
          actions={
            <>
              <Button size="sm" disabled={doc.readOnly} onClick={doc.recoverLost}>
                {t("ws.lostRestore")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void copyText(app, doc.lost ?? "")}>
                {t("chat.copy")}
              </Button>
              <IconButton icon="x" size="sm" label={t("common.close")} onClick={doc.dismissLost} />
            </>
          }
        >
          {t("ws.lostEdits")}
        </Banner>
      )}
      {doc.error && doc.save === "error" && (
        <Banner tone="danger" icon="warning">
          {t("ws.saveFailed", { error: doc.error })}
        </Banner>
      )}
      <div className={`ws__body ${doc.busy ? "is-busy" : ""}`} onKeyDown={onEditorKey}>
        {!doc.loaded ? (
          doc.error ? <div className="ws__loading muted">{doc.error}</div> : <Loading className="ws__loading" />
        ) : type === "document" ? (
          <DocEditor content={doc.content} onChange={doc.edit} readOnly={doc.readOnly} busy={doc.busy} onUndo={doc.undo} onRedo={doc.redo} compact={compact} />
        ) : type === "sheet" ? (
          <SheetEditor content={doc.content} onChange={doc.edit} readOnly={doc.readOnly} busy={doc.busy} onUndo={doc.undo} compact={compact} onActiveSheet={onActiveSheet} />
        ) : type === "slides" ? (
          <SlidesEditor content={doc.content} onChange={doc.edit} readOnly={doc.readOnly} busy={doc.busy} onUndo={doc.undo} compact={compact} presenting={presenting} onPresentEnd={() => setPresenting(false)} />
        ) : (
          <pre className="code">{doc.content}</pre>
        )}
      </div>
      {printing && <PrintView type={type} title={title} content={doc.content} onDone={() => setPrinting(false)} />}
    </div>
  );
}

const parseDeckCount = (content: string) => {
  const d = parseDeck(content);
  return typeof d === "string" ? 0 : d.slides.length;
};

function WorkspaceHead({ children, compact }: { children: ReactNode; compact?: boolean }) {
  const shell = useShell();
  return (
    <header className="ws__head" data-tauri-drag-region={compact ? undefined : true}>
      {!compact && shell.headerControls && shell.narrow && <TitlebarControls />}
      {children}
    </header>
  );
}

function SaveStatus({ doc }: { doc: ArtifactDoc }) {
  if (!doc.loaded) return null;
  const [cls, text] = doc.busy
    ? ["is-busy", t("ws.genieEditing")]
    : doc.viewN !== null
      ? ["", t("ws.readOnly")]
      : doc.save === "saving" || doc.save === "unsaved"
        ? ["is-saving", t("ws.saving")]
        : doc.save === "error"
          ? ["is-error", t("ws.notSaved")]
          : ["is-saved", t("ws.saved")];
  return (
    <span className={`ws__status ${cls}`} role="status" aria-live="polite">
      {doc.busy ? <span className="g-spinner" /> : doc.save === "saved" && doc.viewN === null ? <Icon name="check" size={12} /> : null}
      {text}
    </span>
  );
}

/** A print-only copy of the document or deck, printed through the system dialog (PDF). */
function PrintView({ type, title, content, onDone }: { type: string; title: string; content: string; onDone: () => void }) {
  useEffect(() => {
    const prev = document.title;
    document.title = title || prev;
    const done = () => onDone();
    window.addEventListener("afterprint", done);
    // Let images and fonts lay out first.
    const id = setTimeout(() => {
      document.documentElement.classList.add("is-printing");
      window.print();
      // Some webviews print synchronously and never fire afterprint.
      setTimeout(done, 500);
    }, 150);
    return () => {
      clearTimeout(id);
      document.documentElement.classList.remove("is-printing");
      window.removeEventListener("afterprint", done);
      document.title = prev;
    };
  }, [title, onDone]);
  let body: ReactNode;
  if (type === "slides") {
    const deck = parseDeck(content);
    const theme = typeof deck === "string" ? themeOf(undefined) : themeOf(deck.theme);
    body =
      typeof deck === "string"
        ? null
        : deck.slides.map((s) => (
            <div key={s.id} className="print__slide">
              <SlideView slide={s} theme={theme} scale={1} placeholder={false} />
            </div>
          ));
  } else
    body = (
      <article className="print__doc">
        <MarkdownText text={content} />
      </article>
    );
  return createPortal(<div className={`print-root print-root--${type}`}>{body}</div>, document.body);
}
