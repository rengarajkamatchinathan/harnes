// Loading and autosaving one editable artifact (document, slides, sheet).
//
// Edits are sent with `artifact.save` after a short pause, against the version they started
// from (`base_n`); the engine merges successive saves into the user's own newest version. A
// newer version from Genie reloads the editor; a save that lost a race (conflict) reloads too.
import { useCallback, useEffect, useRef, useState } from "react";
import { errorKind } from "../../platform";
import type { App } from "../../state/app";
import type { SessionStore } from "../../state/session";

export const EDITABLE = ["document", "slides", "sheet"] as const;
export const isEditable = (type: string | undefined | null) => !!type && (EDITABLE as readonly string[]).includes(type);

export type SaveState = "saved" | "saving" | "unsaved" | "error";

const DEBOUNCE_MS = 700;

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
  edit: (content: string) => void;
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

  const status = store?.model.status ?? "idle";
  const busy = status === "running" || status === "compacting" || status === "interrupting";
  const newest = versions.length ? versions[versions.length - 1] : null;

  const load = useCallback(
    async (id: string, n: number) => {
      try {
        const r = await app.client.artifact.get({ artifact_id: id, n });
        if (idRef.current !== id) return;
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
        // Someone (Genie, another window) wrote first: take theirs.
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

  const edit = useCallback(
    (next: string) => {
      setContent(next);
      pending.current = next;
      setSave("unsaved");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), DEBOUNCE_MS);
    },
    [flush],
  );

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
    restore,
    save,
    busy,
    readOnly: busy || viewN !== null || !loaded,
    error,
  };
}
