import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import type { Citation } from "@genie/protocol";
import { t } from "../../i18n";

/** Where a citation opens: its web page, or the chat it came from (`chat_search`). */
export function citationHref(c: Citation): string | undefined {
  if (c.url && /^https?:\/\//i.test(c.url)) return c.url;
  if (c.session_id) return `genie://session/${c.session_id}`;
  return undefined;
}

export function citationDomain(c: Citation): string {
  if (!c.url) return c.session_id ? t("chat.cite.fromChat") : "";
  try {
    return new URL(c.url).hostname.replace(/^www\./, "");
  } catch {
    return c.url;
  }
}

/** The stretch of the reply a citation backs up, trimmed to whole words, for the card. */
function citedText(text: string, c: Citation): string {
  const s = Math.max(0, Math.min(text.length, c.start));
  const e = Math.max(s, Math.min(text.length, c.end));
  const raw = text.slice(s, e).replace(/[*_`#>[\]]/g, "").replace(/\s+/g, " ").trim();
  return raw.length > 220 ? `${raw.slice(0, 220).replace(/\s+\S*$/, "")}…` : raw;
}

type Open = { n: number; anchor: HTMLElement };

const HIDE_MS = 140;

/**
 * Hover cards for a reply's `[n]` citation markers. Spread `handlers` on the element that holds
 * the rendered Markdown and render `card` next to it. The card sits in a portal so the chat's
 * scroller and stacking never clip it; clicks still reach Root's `data-href` handler.
 */
export function useCitationCard(text: string, citations: Citation[] | undefined) {
  const [open, setOpen] = useState<Open | null>(null);
  const hideTimer = useRef<number>(0);
  const cites = citations ?? [];

  const cancelHide = useCallback(() => window.clearTimeout(hideTimer.current), []);
  const hideSoon = useCallback(() => {
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setOpen(null), HIDE_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(hideTimer.current), []);

  const show = (el: HTMLElement) => {
    const n = Number(el.dataset.cite);
    const c = cites[n - 1];
    if (!c) return;
    // The marker itself opens the source too: Root opens anything with `data-href`.
    const href = citationHref(c);
    if (href) el.dataset.href = href;
    cancelHide();
    setOpen((o) => (o?.anchor === el ? o : { n, anchor: el }));
  };
  const marker = (e: { target: EventTarget }) => (e.target as HTMLElement).closest<HTMLElement>(".cite[data-cite]");

  const handlers = cites.length
    ? {
        onPointerOver: (e: PointerEvent) => {
          const el = marker(e);
          if (el) show(el);
        },
        onPointerOut: (e: PointerEvent) => {
          if (marker(e)) hideSoon();
        },
        onFocus: (e: FocusEvent) => {
          const el = marker(e);
          if (el) show(el);
        },
        onBlur: (e: FocusEvent) => {
          if (marker(e)) hideSoon();
        },
        onKeyDown: (e: KeyboardEvent) => {
          const el = marker(e);
          if (!el) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            show(el);
            el.click();
          } else if (e.key === "Escape") setOpen(null);
        },
      }
    : {};

  const c = open ? cites[open.n - 1] : undefined;
  const card = open && c ? <Card n={open.n} total={cites.length} cite={c} quote={citedText(text, c)} anchor={open.anchor} onEnter={cancelHide} onLeave={hideSoon} /> : null;
  return { handlers, card };
}

function Card({ n, total, cite, quote, anchor, onEnter, onLeave }: { n: number; total: number; cite: Citation; quote: string; anchor: HTMLElement; onEnter: () => void; onLeave: () => void }) {
  const ref = useRef<HTMLAnchorElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; below: boolean } | null>(null);

  // Above the marker when there's room, else below; kept inside the window.
  useLayoutEffect(() => {
    const place = () => {
      const card = ref.current;
      if (!card || !anchor.isConnected) return;
      const a = anchor.getBoundingClientRect();
      const w = card.offsetWidth;
      const h = card.offsetHeight;
      const gap = 8;
      const below = a.top - h - gap < 8;
      const top = below ? a.bottom + gap : a.top - h - gap;
      const left = Math.max(8, Math.min(window.innerWidth - w - 8, a.left + a.width / 2 - w / 2));
      setPos({ top, left, below });
    };
    place();
    // The chat scrolls under a fixed card: follow the marker rather than float off it.
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [anchor, n]);

  const href = citationHref(cite);
  const domain = citationDomain(cite);
  const title = cite.title?.trim() || domain || t("chat.cite.source", { n });
  const initial = (domain || title).replace(/[^\p{L}\p{N}]/gu, "").charAt(0).toUpperCase() || "#";

  return createPortal(
    <a
      ref={ref}
      href="#"
      data-href={href}
      className={`cite-card${pos ? " is-in" : ""}${pos?.below ? " is-below" : ""}`}
      style={pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999 }}
      role="tooltip"
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      onClick={(e) => !href && e.preventDefault()}
    >
      <span className="cite-card__head">
        <span className="cite-card__tile" aria-hidden="true">{initial}</span>
        <span className="cite-card__domain">{domain}</span>
        <span className="cite-card__n">{t("chat.cite.count", { n, total })}</span>
      </span>
      <span className="cite-card__title">{title}</span>
      {quote && <span className="cite-card__quote">{quote}</span>}
      {href && <span className="cite-card__open">{cite.url ? t("chat.cite.open") : t("chat.cite.openChat")} ↗</span>}
    </a>,
    document.body,
  );
}
