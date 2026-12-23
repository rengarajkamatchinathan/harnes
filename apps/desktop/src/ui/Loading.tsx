// The one loading indicator for pages, panes and cards: a spinner with "Loading…", announced
// politely to screen readers. Replaces bare "Loading…" text, which read as stuck.
import { Spinner } from "@genie/ui";
import { t } from "../i18n";

export function Loading({ label, className }: { label?: string; className?: string }) {
  const text = label ?? t("common.loading");
  return (
    <div className={`loading-row ${className ?? ""}`} role="status" aria-live="polite">
      <Spinner label={text} />
      <span>{text}</span>
    </div>
  );
}
