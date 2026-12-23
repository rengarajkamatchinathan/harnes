// Code right-panel tabs (05 §3.3): Changes (git status/diff, commit split button,
// checkpoints), Files (tree with M/A/D markers, read-only preview). Terminal is in
// TerminalPanel.tsx.
import { useMemo, useState } from "react";
import type { CheckpointEntry, CommitThen, FileChange, FileNode } from "@genie/protocol";
import { Badge, Button, EmptyState, Icon, IconButton, Input, Menu, Segmented, Spinner } from "@genie/ui";
import { usePaneState } from "./paneState";
import { t } from "../../i18n";
import { highlight } from "../../markdown/markdown";
import { useApp, useAsync, useSession } from "../context";
import { withTrailer } from "../code/commitLinks";
import { useDiffFocus } from "../code/diffFocus";

const MARK: Record<string, string> = { added: "A", modified: "M", deleted: "D" };

/** Split a unified diff into per-file chunks. */
export function splitDiff(diff: string): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  for (const chunk of diff.split(/^(?=diff --git )/m)) {
    if (!chunk.trim()) continue;
    const m = /^diff --git a\/(\S+) b\/(\S+)/.exec(chunk);
    out.push({ path: m ? m[2] : "(diff)", text: chunk });
  }
  return out;
}

/** Side-by-side rows from a unified diff hunk (split view). */
export function sideBySide(text: string): [string, string][] {
  const rows: [string, string][] = [];
  let dels: string[] = [];
  let adds: string[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) rows.push([dels[i] ?? "", adds[i] ?? ""]);
    dels = [];
    adds = [];
  };
  for (const line of text.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ")) continue;
    if (line.startsWith("-")) dels.push(line.slice(1));
    else if (line.startsWith("+")) adds.push(line.slice(1));
    else {
      flush();
      rows.push([line.slice(1), line.slice(1)]);
    }
  }
  flush();
  return rows;
}

export function ChangesPanel({ sessionId }: { sessionId: string }) {
  const app = useApp();
  const store = useSession(sessionId);
  const rev = store?.model.status === "idle" ? store.model.rev : -1; // refresh when turns settle
  const status = useAsync(() => app.client.git.status({ session_id: sessionId }), [sessionId, rev === -1 ? 0 : rev]);
  const diff = useAsync(() => app.client.git.diff({ session_id: sessionId }), [sessionId, rev === -1 ? 0 : rev]);
  const cps = useAsync(() => app.client.checkpoint.list({ session_id: sessionId }), [sessionId, rev === -1 ? 0 : rev]);
  const [mode, setMode] = useState<"unified" | "split">("unified");
  // The commit message survives closing the pane or switching chats.
  const [message, setMessage] = usePaneState(`${sessionId}:commitMessage`, "");
  const [busy, setBusy] = useState(false);
  /** Files whose diff shows at full height (the others scroll inside a short box). */
  const [tall, setTall] = useState<Set<string>>(() => new Set());
  const toggleTall = (path: string) =>
    setTall((s) => {
      const next = new Set(s);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const files = useMemo(() => splitDiff(diff.data?.text ?? ""), [diff.data]);
  const focus = useDiffFocus(); // a file picked in the "Ready to commit" checklist

  const commit = async (then: CommitThen | null) => {
    setBusy(true);
    try {
      // The trailer links the commit back to this session on the project's git graph.
      const r = await app.client.git.commit({ session_id: sessionId, message: withTrailer(message, sessionId), then });
      app.toast({ title: `Committed ${r.commit.slice(0, 8)}`, body: r.note ?? r.pr_url ?? undefined, tone: "success", link: null });
      setMessage("");
      status.reload();
      diff.reload();
    } catch (e) {
      app.toast({ title: app.describeError(e), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  if (status.error) return <EmptyState icon="branch" title={t("changes.unavailable")} hint={app.describeError(status.error)} />;
  const changed: FileChange[] = status.data?.files ?? [];
  return (
    <div className="stack panel-pad changes-panel">
      <div className="row">
        <Icon name="branch" /> <strong>{status.data?.branch ?? "—"}</strong>
        <span className="grow" />
        <Segmented label="Diff view" value={mode} onChange={setMode} options={[{ value: "unified", label: t("code.unified") }, { value: "split", label: t("code.split") }]} />
      </div>
      <div className="row">
        <Input value={message} onChange={(e) => setMessage(e.target.value)} placeholder={t("code.commitMessage")} aria-label={t("code.commitMessage")} />
        <div className="g-btn-group">
          <Button variant="primary" disabled={busy || !message.trim() || !changed.length} onClick={() => void commit(null)}>
            {t("code.commit")}
          </Button>
          <Menu
            label={t("code.commit")}
            align="right"
            trigger={(p) => <Button variant="primary" icon="chevronDown" aria-label="More commit options" disabled={busy || !message.trim() || !changed.length} {...p} />}
            items={[
              { id: "push", label: t("code.commitPush"), onSelect: () => void commit("push") },
              { id: "pr", label: t("code.createPr"), onSelect: () => void commit("pr") },
            ]}
          />
        </div>
      </div>
      {!changed.length && (status.loading && !status.data ? <Spinner label={t("common.loading")} /> : <div className="muted">{t("code.noChanges")}</div>)}
      {changed.map((f) => {
        const d = files.find((x) => x.path === f.path);
        return (
          <details
            key={focus?.path === f.path ? `${f.path}:${focus.n}` : f.path}
            className={`file-diff${tall.has(f.path) ? " is-tall" : ""}`}
            open={focus?.path === f.path ? true : undefined}
            ref={focus?.path === f.path ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
          >
            <summary>
              <Badge tone={f.change === "added" ? "success" : f.change === "deleted" ? "danger" : "warning"}>{MARK[f.change] ?? "?"}</Badge> <code className="grow">{f.path}</code>
              {d && (
                <IconButton
                  icon={tall.has(f.path) ? "minimize" : "expand"}
                  size="sm"
                  label={tall.has(f.path) ? t("changes.collapse") : t("changes.expand")}
                  onClick={(e) => {
                    e.preventDefault(); // a click in the summary would also toggle the details
                    const el = e.currentTarget.closest("details");
                    if (el && !el.open) el.open = true;
                    toggleTall(f.path);
                  }}
                />
              )}
            </summary>
            {d &&
              (mode === "unified" ? (
                <pre className="code diff" dangerouslySetInnerHTML={{ __html: highlight(d.text, "diff") }} />
              ) : (
                <table className="split-diff">
                  <tbody>
                    {sideBySide(d.text).map(([a, b], i) => (
                      <tr key={i}>
                        <td className={a !== b ? "del" : ""}>{a}</td>
                        <td className={a !== b ? "add" : ""}>{b}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}
          </details>
        );
      })}
      <h3 className="section-title">{t("code.checkpoints")}</h3>
      {(cps.data?.checkpoints ?? []).map((c: CheckpointEntry) => (
        <div key={c.message_id} className="row">
          <code className="grow">{c.message_id.slice(0, 12)}</code>
          <span className="muted">{c.files_changed} files</span>
        </div>
      ))}
      {cps.error ? <div className="muted">{app.describeError(cps.error)}</div> : null}
    </div>
  );
}

type Change = FileChange["change"];
type TreeEntry = { node: FileNode; depth: number; change?: Change };

/** Folders first, then files, each alphabetical (case-insensitive), as in an editor's tree. */
function sortTree(nodes: FileNode[]): Map<string, FileNode[]> {
  const kids = new Map<string, FileNode[]>();
  for (const n of nodes) {
    const i = n.path.lastIndexOf("/");
    const parent = i < 0 ? "" : n.path.slice(0, i);
    (kids.get(parent) ?? kids.set(parent, []).get(parent)!).push(n);
  }
  for (const list of kids.values()) list.sort((a, b) => Number(b.dir) - Number(a.dir) || a.path.localeCompare(b.path, undefined, { sensitivity: "base" }));
  return kids;
}

/** Visible rows: children of expanded folders; while filtering, every match plus its ancestors. */
function visibleRows(kids: Map<string, FileNode[]>, expanded: Set<string>, filter: string, changes: Map<string, Change>): TreeEntry[] {
  const q = filter.trim().toLowerCase();
  const keep = new Set<string>();
  if (q)
    for (const list of kids.values())
      for (const n of list)
        if (n.path.toLowerCase().includes(q)) {
          const parts = n.path.split("/");
          for (let i = 1; i <= parts.length; i++) keep.add(parts.slice(0, i).join("/"));
        }
  const out: TreeEntry[] = [];
  const walk = (parent: string, depth: number) => {
    for (const n of kids.get(parent) ?? []) {
      if (q && !keep.has(n.path)) continue;
      out.push({ node: n, depth, change: changes.get(n.path) });
      if (n.dir && (q || expanded.has(n.path))) walk(n.path, depth + 1);
      if (out.length >= 3000) return;
    }
  };
  walk("", 0);
  return out;
}

export function FilesPanel({ sessionId }: { sessionId: string }) {
  const app = useApp();
  const store = useSession(sessionId);
  // Re-read the tree, the git marks and the open file whenever a turn settles (the agent may have
  // changed files), and on demand with the refresh button.
  const settled = store?.model.status === "idle" ? store.model.rev : -1;
  const [manual, setManual] = useState(0);
  const rev = `${settled === -1 ? 0 : settled}:${manual}`;
  const tree = useAsync(() => app.client.files.tree({ session_id: sessionId }), [sessionId, rev]);
  const status = useAsync(() => app.client.git.status({ session_id: sessionId }), [sessionId, rev]);
  // What the user had open survives closing the pane or switching chats.
  const [open, setOpen] = usePaneState<string | null>(`${sessionId}:filesOpen`, null);
  const [filter, setFilter] = usePaneState(`${sessionId}:filesFilter`, "");
  const [expanded, setExpanded] = usePaneState<Set<string>>(`${sessionId}:filesExpanded`, () => new Set());
  const [treeShown, setTreeShown] = usePaneState(`${sessionId}:filesTree`, true);
  const file = useAsync(() => (open ? app.client.files.read({ session_id: sessionId, path: open }) : Promise.resolve(null)), [sessionId, open, rev]);

  const kids = useMemo(() => sortTree(tree.data?.nodes ?? []), [tree.data]);
  // A changed file marks itself and every folder above it (the dot in the tree).
  const changes = useMemo(() => {
    const m = new Map<string, Change>();
    for (const f of status.data?.files ?? []) {
      m.set(f.path, f.change);
      const parts = f.path.split("/");
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join("/");
        if (!m.has(dir)) m.set(dir, "modified");
      }
    }
    return m;
  }, [status.data]);
  const rows = useMemo(() => visibleRows(kids, expanded, filter, changes), [kids, expanded, filter, changes]);

  if (tree.error) return <EmptyState icon="folder" title={t("files.unavailable")} hint={app.describeError(tree.error)} />;

  const toggle = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const name = (p: string) => p.split("/").pop() ?? p;

  return (
    <div className={`files-pane ${open ? "has-open" : ""} ${treeShown ? "" : "tree-hidden"}`}>
      <div className="files-pane__preview">
        {open ? (
          <>
            <div className="files-pane__filebar">
              <Icon name="file" size={14} />
              <span className="files-pane__filename" title={open}>
                {name(open)}
              </span>
              <span className="files-pane__filepath">{open.includes("/") ? open.slice(0, open.lastIndexOf("/")) : ""}</span>
              <span className="grow" />
              <IconButton icon="x" size="sm" label={t("files.closeFile")} onClick={() => setOpen(null)} />
            </div>
            <div className="files-pane__content">
              {file.data?.text != null ? (
                <pre className="files-pane__code" dangerouslySetInnerHTML={{ __html: highlight(file.data.text, open.split(".").pop()) }} />
              ) : (
                <div className="muted panel-pad">{file.loading ? <Spinner label={t("common.loading")} /> : `${file.data?.size ?? 0} bytes (binary)`}</div>
              )}
            </div>
          </>
        ) : (
          <EmptyState icon="folder" title={t("files.openTitle")} hint={t("files.openHint")} />
        )}
      </div>
      <div className="files-pane__toolbar">
        <span className="grow" />
        <IconButton icon="refresh" size="sm" label={t("files.refresh")} className={tree.loading ? "is-spinning" : ""} onClick={() => setManual((n) => n + 1)} />
        <IconButton icon="minimize" size="sm" label={t("files.collapseAll")} disabled={!expanded.size} onClick={() => setExpanded(new Set())} />
        <IconButton icon="list" size="sm" className={treeShown ? "is-on" : ""} aria-pressed={treeShown} label={t("files.toggleTree")} onClick={() => setTreeShown((v) => !v)} />
      </div>
      {treeShown && (
        <div className="files-pane__side">
            <label className="files-pane__filter">
              <Icon name="search" size={14} />
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("files.filter")} aria-label={t("files.filter")} spellCheck={false} />
            </label>
            <div className="files-pane__tree" role="tree" aria-label={t("files.title")}>
              {!rows.length && (tree.loading ? <div className="panel-pad"><Spinner label={t("common.loading")} /></div> : <div className="muted panel-pad">{filter ? t("sidebar.noResults") : t("files.empty")}</div>)}
              {rows.map(({ node: n, depth, change }) => {
                const isOpen = n.dir && (!!filter.trim() || expanded.has(n.path));
                return (
                  <button
                    key={n.path}
                    role="treeitem"
                    aria-expanded={n.dir ? isOpen : undefined}
                    aria-selected={open === n.path}
                    className={`files-row ${open === n.path ? "is-active" : ""} ${change ? `is-${change}` : ""} ${name(n.path).startsWith(".") ? "is-dot" : ""}`}
                    style={{ paddingLeft: 8 + depth * 14 }}
                    onClick={() => (n.dir ? toggle(n.path) : setOpen(n.path))}
                    title={n.path}
                  >
                    <span className="files-row__chev">{n.dir && <Icon name={isOpen ? "chevronDown" : "chevronRight"} size={12} />}</span>
                    {!n.dir && <Icon name="file" size={14} />}
                    <span className="files-row__name">{name(n.path)}</span>
                    {change && (n.dir ? <span className="files-row__dot" aria-label={change} /> : <span className="files-row__mark">{MARK[change] ?? ""}</span>)}
                  </button>
                );
              })}
            </div>
        </div>
      )}
    </div>
  );
}
