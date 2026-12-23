// Loading and autosaving one editable artifact (document, slides, sheet).
//
// Edits are sent with `artifact.save` after a short pause, against the version they started
// from (`base_n`); the engine merges successive saves into the user's own newest version. A
// newer version from Genie reloads the editor; a save that lost a race (conflict) reloads too.
// Typing that such a reload replaces is kept (`lost`) so the user can put it back.
//
// Undo/redo: every edit records the content before it; edits in quick succession (typing)
// share one step, and `{ checkpoint: true }` (deleting a slide, clearing cells) always starts a
// new one. Saves are merged into one version by the engine, so this is the user's undo.
import { useCallback, useEffect, useRef, useState } from "react";
import { errorKind } from "../../platform";
import type { App } from "../../state/app";
import type { SessionStore } from "../../state/session";

export const EDITABLE = ["document", "slides", "sheet"] as const;
export const isEditable = (type: string | undefined | null) => !!type && (EDITABLE as readonly string[]).includes(type);

export type SaveState = "saved" | "saving" | "unsaved" | "error";

export interface EditOpts {
  /** Start a new undo step even if the last edit was a moment ago. */
  checkpoint?: boolean;
}

const DEBOUNCE_MS = 700;
/** Edits closer together than this are one undo step. */
const UNDO_GROUP_MS = 800;
const UNDO_LIMIT = 100;

export interface ArtifactDoc {
  loaded: boolean;
  content: string;
  title: string;
  type: string;
  /** Versions on the active path, oldest first. */
  versions: number[];
  /** The version shown: the newest unless an older one was picked. */
  viewN: number | null;
  latestN: number | null;
  setViewN: (n: number | null) => void;
  edit: (content: string, opts?: EditOpts) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** The user's unsent typing that a newer version (Genie, another window) replaced. */
  lost: string | null;
  recoverLost: () => void;
  dismissLost: () => void;
  /** Save an older version's content as the newest. */
  restore: () => void;
  save: SaveState;
  /** Genie is working in this chat, so the editor waits. */
  busy: boolean;
  readOnly: boolean;
  error: string | null;
}

export function useArtifactDoc(app: App, store: SessionStore | null, artifactId: string | null, versions: number[]): ArtifactDoc {
  const [content, setContent] = useState("");
  const [meta, setMeta] = useState({ title: "", type: "" });
  const [loaded, setLoaded] = useState(false);
  const [latestN, setLatestN] = useState<number | null>(null);
  const [viewN, setViewN] = useState<number | null>(null);
  const [save, setSave] = useState<SaveState>("saved");
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
  const inflight = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const base = useRef<number | null>(null);
  const idRef = useRef(artifactId);
  idRef.current = artifactId;
  const contentRef = useRef(content);
  contentRef.current = content;
  const past = useRef<string[]>([]);
  const future = useRef<string[]>([]);
  const lastEditAt = useRef(0);
  const [, setHistoryRev] = useState(0);
  const [lost, setLost] = useState<string | null>(null);
  const resetHistory = () => {
    past.current = [];
    future.current = [];
    lastEditAt.current = 0;
    setHistoryRev((n) => n + 1);
  };

  const status = store?.model.status ?? "idle";
  const busy = status === "running" || status === "compacting" || status === "interrupting";
  const newest = versions.length ? versions[versions.length - 1] : null;

  const load = useCallback(
    async (id: string, n: number) => {
      try {
        const r = await app.client.artifact.get({ artifact_id: id, n });
        if (idRef.current !== id) return;
        // Content from elsewhere (Genie, an older version): undo must not step back over it.
        if ((r.content ?? "") !== contentRef.current) resetHistory();
        setContent(r.content ?? "");
        setMeta({ title: r.title, type: r.type });
        setError(null);
        setLoaded(true);
      } catch (e) {
        if (idRef.current === id) setError(app.describeError(e));
      }
    },
    [app],
  );

  // A different artifact: start over.
  useEffect(() => {
    setLoaded(false);
    setViewN(null);
    setLatestN(null);
    base.current = null;
    pending.current = null;
    setSave("saved");
    setLost(null);
    resetHistory();
  }, [artifactId]);

  // The newest version moved (Genie wrote, or a save of ours came back): follow it.
  useEffect(() => {
    if (!artifactId || newest == null) return;
    if (base.current === newest && loaded) return;
    // Our own save's echo: just track it.
    if ((inflight.current || pending.current !== null) && base.current !== null && newest <= base.current) return;
    // A newer version from elsewhere wins over typing not yet sent, which would otherwise be
    // saved on top of it and silently undo it.
    if (pending.current !== null && !inflight.current && base.current !== null && newest > base.current) {
      setLost(pending.current);
      pending.current = null;
      if (timer.current) clearTimeout(timer.current);
      setSave("saved");
    }
    base.current = newest;
    setLatestN(newest);
    if (viewN === null && !inflight.current && pending.current === null) void load(artifactId, newest);
  }, [artifactId, newest, loaded, viewN, load]);

  // Showing an older version (read-only).
  useEffect(() => {
    if (artifactId && viewN !== null) void load(artifactId, viewN);
    else if (artifactId && viewN === null && base.current !== null && loaded) void load(artifactId, base.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifactId, viewN]);

  const flush = useCallback(async () => {
    const id = idRef.current;
    if (!id || pending.current === null || inflight.current || base.current === null) return;
    const text = pending.current;
    pending.current = null;
    inflight.current = true;
    setSave("saving");
    try {
      const r = await app.client.artifact.save({ artifact_id: id, base_n: base.current, content: text });
      base.current = r.n;
      setLatestN(r.n);
      setError(null);
      setSave(pending.current === null ? "saved" : "unsaved");
    } catch (e) {
      if (errorKind(e) === "conflict") {
        // Someone (Genie, another window) wrote first: take theirs, and keep ours to restore.
        setLost(pending.current ?? text);
        pending.current = null;
        setSave("saved");
        app.toast({ title: app.describeError(e), tone: "info" });
        base.current = null;
        const list = await app.client.artifact.list({ session_id: store?.id ?? "", leaf_id: store?.model.info?.active_leaf_id ?? null }).catch(() => null);
        const vs = list?.artifacts.find((a) => a.artifact_id === id)?.versions ?? [];
        const n = vs[vs.length - 1];
        if (n != null) {
          base.current = n;
          setLatestN(n);
          await load(id, n);
        }
      } else {
        // Keep the text and try again on the next edit.
        pending.current ??= text;
        setSave("error");
        setError(app.describeError(e));
      }
    } finally {
      inflight.current = false;
      if (pending.current !== null && idRef.current === id) timer.current = setTimeout(() => void flush(), DEBOUNCE_MS);
    }
  }, [app, store, load]);

  const write = useCallback(
    (next: string) => {
      contentRef.current = next;
      setContent(next);
      pending.current = next;
      setSave("unsaved");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), DEBOUNCE_MS);
    },
    [flush],
  );

  const edit = useCallback(
    (next: string, opts?: EditOpts) => {
      const prev = contentRef.current;
      if (next === prev) return;
      const now = Date.now();
      if (opts?.checkpoint || now - lastEditAt.current > UNDO_GROUP_MS || !past.current.length) {
        past.current = [...past.current.slice(-(UNDO_LIMIT - 1)), prev];
      }
      // A checkpoint edit stands alone: the next keystroke starts a new step too.
      lastEditAt.current = opts?.checkpoint ? 0 : now;
      future.current = [];
      setHistoryRev((n) => n + 1);
      write(next);
    },
    [write],
  );

  const locked = busy || viewN !== null || !loaded;
  const undo = useCallback(() => {
    if (locked || !past.current.length) return;
    future.current = [...future.current, contentRef.current];
    const prev = past.current[past.current.length - 1];
    past.current = past.current.slice(0, -1);
    lastEditAt.current = 0;
    setHistoryRev((n) => n + 1);
    write(prev);
  }, [locked, write]);
  const redo = useCallback(() => {
    if (locked || !future.current.length) return;
    past.current = [...past.current, contentRef.current];
    const next = future.current[future.current.length - 1];
    future.current = future.current.slice(0, -1);
    lastEditAt.current = 0;
    setHistoryRev((n) => n + 1);
    write(next);
  }, [locked, write]);
  const recoverLost = useCallback(() => {
    if (lost === null) return;
    edit(lost, { checkpoint: true });
    setLost(null);
  }, [lost, edit]);
  const dismissLost = useCallback(() => setLost(null), []);

  // Save what is left when the editor goes away.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      void flush();
    },
    [flush],
  );

  const restore = useCallback(() => {
    if (viewN === null) return;
    const text = content;
    setViewN(null);
    pending.current = text;
    void flush();
  }, [viewN, content, flush]);

  return {
    loaded,
    content,
    title: meta.title,
    type: meta.type,
    versions,
    viewN,
    latestN,
    setViewN,
    edit,
    undo,
    redo,
    canUndo: !locked && past.current.length > 0,
    canRedo: !locked && future.current.length > 0,
    lost,
    recoverLost,
    dismissLost,
    restore,
    save,
    busy,
    readOnly: locked,
    error,
  };
}
