// "2 files changed +42 −38 · Restore" at the end of a Code reply that edited files (above its actions). Each file opens its
// diff in the Changes panel; Restore rewinds those files to before the reply (the engine's
// checkpoint, D49), with an Undo until the next rewind.
import { useState } from "react";
import type { CheckpointPreview } from "@genie/protocol";
import { Button, Dialog, Icon } from "@genie/ui";
import { t } from "../../i18n";
import type { SessionStore } from "../../state/session";
import { useApp } from "../context";
import { focusDiff } from "./diffFocus";
import type { TurnEdits } from "./turnEdits";

/** Restored replies, by user message id: survives the row unmounting (virtual list). */
const restored = new Set<string>();

export function TurnChanges({ store, edits, busy }: { store: SessionStore; edits: TurnEdits; busy: boolean }) {
  const app = useApp();
  const [done, setDone] = useState(() => restored.has(edits.userMessageId));
  const [confirm, setConfirm] = useState<CheckpointPreview | null>(null);
  const [working, setWorking] = useState(false);
  const sid = store.id;
  const n = edits.files.length;

  const openDiff = (path: string) => {
    focusDiff(path);
    app.setUi({ panelOpen: true, panelTab: "changes" });
  };
  const fail = (e: unknown) => app.toast({ title: app.describeError(e), tone: "danger" });

  const askRestore = async () => {
    setWorking(true);
    try {
      setConfirm(await app.client.checkpoint.preview({ session_id: sid, message_id: edits.userMessageId, restore: "files" }));
    } catch (e) {
      fail(e);
    } finally {
      setWorking(false);
    }
  };
  const restore = async () => {
    setWorking(true);
    try {
      await app.client.checkpoint.rewind({ session_id: sid, message_id: edits.userMessageId, restore: "files" });
      restored.add(edits.userMessageId);
      setDone(true);
      setConfirm(null);
      app.toast({ title: t("turnChanges.restored"), tone: "success" });
    } catch (e) {
      fail(e);
    } finally {
      setWorking(false);
    }
  };
  const undo = async () => {
    setWorking(true);
    try {
      await app.client.checkpoint.undo({ session_id: sid });
      restored.delete(edits.userMessageId);
      setDone(false);
    } catch (e) {
      fail(e);
    } finally {
      setWorking(false);
    }
  };

  // Files the restore touches beyond this reply's own (later replies changed them too).
  const extra = confirm ? confirm.files.filter((f) => !edits.files.some((e) => e.path === f.path)) : [];

  return (
    <div className="msg__changes">
    <section className={`turn-changes${done ? " is-restored" : ""}`} aria-label={t("turnChanges.label")}>
      <header className="turn-changes__head">
        <Icon name="edit" />
        <span className="turn-changes__title">{n === 1 ? t("turnChanges.one") : t("turnChanges.many", { n })}</span>
        <Stat added={edits.added} removed={edits.removed} />
        <span className="grow" />
        {done ? (
          <>
            <span className="turn-changes__note">{t("turnChanges.restoredShort")}</span>
            <Button size="sm" variant="ghost" icon="refresh" disabled={working} onClick={() => void undo()}>
              {t("turnChanges.undo")}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" icon="undo" disabled={working || busy} title={busy ? t("turnChanges.busy") : undefined} onClick={() => void askRestore()}>
            {t("turnChanges.restore")}
          </Button>
        )}
      </header>
      <ul className="turn-changes__files">
        {edits.files.map((f) => (
          <li key={f.path}>
            <button type="button" className="turn-changes__file" onClick={() => openDiff(f.path)} title={t("turnChanges.viewDiff")}>
              <span className={`turn-changes__mark is-${f.deleted ? "deleted" : f.created ? "added" : "modified"}`} aria-hidden>
                {f.deleted ? "D" : f.created ? "A" : "M"}
              </span>
              <code className="turn-changes__path">{f.path}</code>
              <Stat added={f.added} removed={f.removed} />
              <Icon name="chevronRight" />
            </button>
          </li>
        ))}
      </ul>
      {confirm && (
        <Dialog
          open
          title={t("turnChanges.confirmTitle")}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
              <Button variant="danger" disabled={working || !confirm.files.length} onClick={() => void restore()}>
                {t("turnChanges.restore")}
              </Button>
            </>
          }
        >
          <p className="muted">{confirm.files.length ? t("turnChanges.confirmBody") : t("turnChanges.nothing")}</p>
          <ul className="turn-changes__files turn-changes__files--plain">
            {confirm.files.map((f) => (
              <li key={f.path} className="turn-changes__file">
                <span className={`turn-changes__mark is-${f.change}`} aria-hidden>
                  {f.change === "added" ? "A" : f.change === "deleted" ? "D" : "M"}
                </span>
                <code className="turn-changes__path">{f.path}</code>
              </li>
            ))}
          </ul>
          {extra.length > 0 && <p className="muted">{t("turnChanges.later", { n: extra.length })}</p>}
          {confirm.external_changes.length > 0 && <p className="error-text">{t("turnChanges.external", { files: confirm.external_changes.join(", ") })}</p>}
        </Dialog>
      )}
    </section>
    </div>
  );
}

function Stat({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="turn-changes__stat">
      {added > 0 && <span className="is-add">+{added}</span>}
      {removed > 0 && <span className="is-del">−{removed}</span>}
    </span>
  );
}
