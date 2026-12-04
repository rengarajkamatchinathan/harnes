// Composer attachments as small preview cards (image thumbnail, text snippet or file-type
// tile); a click opens the full preview in a dialog. Local files preview from the File the
// user picked; MCP resources (no File) are read back from their blob.
import { useEffect, useState } from "react";
import { Button, Dialog, Icon, IconButton } from "@genie/ui";
import { t } from "../../i18n";
import { formatBytes, readBlob, type Attachment } from "../../state/attachments";
import { useApp } from "../context";

/** Text previews stop here: enough to read, not enough to stall the dialog. */
const TEXT_MAX = 256 * 1024;
const SNIPPET_MAX = 160;

export type PreviewKind = "image" | "pdf" | "text" | "other";

export function previewKind(mime: string, name: string): PreviewKind {
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/pdf") return "pdf";
  if (mime.startsWith("text/") || /json|xml|yaml|javascript|typescript|toml/.test(mime)) return "text";
  if (/\.(md|txt|log|csv|tsv|json|ya?ml|toml|ini|xml|html?|css|[jt]sx?|rs|py|go|java|kt|c|h|cpp|hpp|cs|rb|php|sh|ps1|sql)$/i.test(name)) return "text";
  return "other";
}

export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1, i + 6).toUpperCase() : "FILE";
}

/** The attachment's bytes as a Blob: the local File when there is one, else the uploaded blob. */
function useSourceBlob(att: Attachment, enabled: boolean, max?: number): Blob | null {
  const app = useApp();
  const [blob, setBlob] = useState<Blob | null>(att.file ?? null);
  useEffect(() => {
    if (att.file) return setBlob(att.file);
    if (!enabled || !att.blobId) return;
    let live = true;
    readBlob(app.client, att.blobId, max)
      .then((bytes) => live && setBlob(new Blob([bytes as BlobPart], { type: att.mime })))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [app, att.file, att.blobId, att.mime, enabled, max]);
  return blob;
}

function useObjectUrl(blob: Blob | null, type: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return setUrl(null);
    // Re-type the blob so a PDF/image picked with an empty File.type still renders.
    const u = URL.createObjectURL(blob.type === type ? blob : new Blob([blob], { type }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob, type]);
  return url;
}

function useText(blob: Blob | null, max: number): string | null {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return;
    let live = true;
    blob
      .slice(0, max)
      .text()
      .then((s) => live && setText(s))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [blob, max]);
  return text;
}

/** One small card in the composer's attachment row. */
/** Build a card's attachment from a sent message's `attachment` part (no local file, size unknown). */
export function sentAttachment(p: { blob_id: string; mime: string; name: string }): Attachment {
  return { key: `sent:${p.blob_id}`, name: p.name, mime: p.mime, size: 0, state: "ready", progress: 1, blobId: p.blob_id };
}

/** One small card: in the composer (removable) or in a sent message (`onRemove` left out). */
export function AttachmentCard({ att, warning, onRemove, size = "sm" }: { att: Attachment; warning?: string; onRemove?: () => void; /** `lg`: the big tiles above a sent message. */ size?: "sm" | "lg" }) {
  const [open, setOpen] = useState(false);
  const kind = previewKind(att.mime, att.name);
  // Thumbnails and snippets only need the bytes for images and text.
  const blob = useSourceBlob(att, kind === "image" || kind === "text", kind === "text" ? SNIPPET_MAX * 4 : undefined);
  const thumb = useObjectUrl(kind === "image" ? blob : null, att.mime);
  const snippet = useText(kind === "text" ? blob : null, SNIPPET_MAX * 4);
  const meta = att.state === "uploading" ? `${Math.round(att.progress * 100)}%` : att.key.startsWith("mcp") ? "MCP" : att.size ? formatBytes(att.size) : "";
  const problem = att.error ?? warning;

  return (
    <>
      <div className={`att-card att-card--${kind} att-card--${size} ${att.state === "error" ? "is-error" : ""}`} title={problem ?? att.name}>
        <button type="button" className="att-card__open" onClick={() => setOpen(true)} aria-label={t("composer.previewAttachment", { name: att.name })}>
          {kind === "image" ? (
            thumb ? <img className="att-card__thumb" src={thumb} alt="" draggable={false} /> : <span className="att-card__thumb att-card__thumb--empty"><Icon name="file" /></span>
          ) : (
            <>
              {kind === "text" && snippet ? (
                <span className="att-card__snippet">{snippet.slice(0, SNIPPET_MAX)}</span>
              ) : (
                <span className="att-card__name">{att.name}</span>
              )}
              <span className="att-card__foot">
                <span className="att-card__ext">{extOf(att.name)}</span>
                <span className="att-card__meta">{kind === "text" && snippet ? att.name : meta}</span>
              </span>
            </>
          )}
          {problem && (
            <span className="att-card__warn" aria-label={problem}>
              <Icon name="warning" />
            </span>
          )}
          {att.state === "uploading" && <span className="att-card__progress" style={{ width: `${Math.round(att.progress * 100)}%` }} />}
        </button>
        {onRemove && <IconButton icon="x" size="sm" variant="ghost" className="att-card__remove" label={t("common.delete")} tooltip={false} onClick={onRemove} />}
      </div>
      {open && <AttachmentDialog att={att} kind={kind} meta={meta} problem={problem} onClose={() => setOpen(false)} />}
    </>
  );
}

function AttachmentDialog({ att, kind, meta, problem, onClose }: { att: Attachment; kind: PreviewKind; meta: string; problem?: string; onClose: () => void }) {
  const blob = useSourceBlob(att, kind !== "other");
  const url = useObjectUrl(kind === "image" || kind === "pdf" ? blob : null, att.mime);
  const text = useText(kind === "text" ? blob : null, TEXT_MAX);
  const truncated = kind === "text" && !!blob && blob.size > TEXT_MAX;
  const loading = kind !== "other" && !blob;

  return (
    <Dialog
      open
      width={kind === "other" ? 420 : 900}
      title={
        <span className="att-dialog__title">
          <span className="att-dialog__name">{att.name}</span>
          <span className="muted att-dialog__meta">{meta ? `${att.mime} · ${meta}` : att.mime}</span>
        </span>
      }
      onClose={onClose}
      footer={<Button onClick={onClose}>{t("common.close")}</Button>}
    >
      {problem && (
        <p className="att-dialog__problem">
          <Icon name="warning" /> {problem}
        </p>
      )}
      <div className={`att-dialog__body att-dialog__body--${kind}`}>
        {loading && <p className="muted">{t("composer.previewLoading")}</p>}
        {kind === "image" && url && <img src={url} alt={att.name} />}
        {kind === "pdf" && url && <iframe src={url} title={att.name} />}
        {kind === "text" && text !== null && (
          <>
            <pre>{text}</pre>
            {truncated && <p className="muted">{t("composer.previewTruncated", { size: formatBytes(TEXT_MAX) })}</p>}
          </>
        )}
        {kind === "other" && (
          <div className="att-dialog__none">
            <span className="att-card__ext att-card__ext--lg">{extOf(att.name)}</span>
            <p className="muted">{t("composer.previewNone")}</p>
          </div>
        )}
      </div>
    </Dialog>
  );
}
