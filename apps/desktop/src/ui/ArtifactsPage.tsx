// Artifacts gallery: every artifact across chats, newest first, as live preview cards or a
// list. Clicking one opens its chat with that artifact in the Artifact panel.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ArtifactCard } from "@genie/protocol";
import { Icon, IconButton, useSlider } from "@genie/ui";
import { t, type MsgKey } from "../i18n";
import type { App } from "../state/app";
import { useApp } from "./context";
import { TitlebarControls } from "./Sidebar";
import { useShell } from "./shell";
import { stagger } from "./motion";
import { ago } from "./code/gitLayout";
import { ARTIFACT_KINDS, type ArtifactKind } from "../state/app";
import { DeckThumb } from "./workspace/slides/SlidesEditor";
import { parseWorkbook } from "./workspace/formats";
import { colName, parseRef } from "./workspace/sheet/formula";

const PAGE = 60;

type Tab = "all" | "web" | "docs" | "code";
const TABS: Tab[] = ["all", "web", "docs", "code"];
const TAB_TYPES: Record<Exclude<Tab, "all">, string[]> = { web: ["html", "react", "svg"], docs: ["document", "slides", "sheet", "mermaid"], code: ["code"] };

type IconName = Parameters<typeof Icon>[0]["name"];
const TYPE_ICON: Record<string, IconName> = { html: "globe", react: "globe", svg: "image", document: "document", slides: "slides", sheet: "sheet", mermaid: "layers", code: "code" };
export const typeIcon = (type: string): IconName => TYPE_ICON[type] ?? "artifacts";
export const typeLabel = (type: string) => (type in TYPE_ICON ? t(`artifacts.type.${type}` as MsgKey) : type);
export const inTab = (type: string, tab: Tab) => tab === "all" || TAB_TYPES[tab].includes(type);

export function ArtifactsPage() {
  const shell = useShell();
  const app = useApp();
  const layout = app.ui.artifactsLayout;
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<Tab>("all");
  const tabsRef = useSlider<HTMLDivElement>();
  const [cards, setCards] = useState<ArtifactCard[] | null>(null);
  const [more, setMore] = useState(false);
  const loading = useRef(false);

  // Debounce typing into the query sent to the daemon.
  useEffect(() => {
    const id = setTimeout(() => setQuery(q.trim()), 200);
    return () => clearTimeout(id);
  }, [q]);

  const load = useCallback(
    async (offset: number) => {
      if (loading.current && offset > 0) return;
      loading.current = true;
      try {
        const r = await app.client.artifact.recent({ ...(query ? { query } : {}), limit: PAGE, offset });
        setCards((prev) => (offset === 0 ? r.artifacts : [...(prev ?? []), ...r.artifacts]));
        setMore(r.artifacts.length === PAGE);
      } catch (e) {
        if (offset === 0) setCards([]);
        app.toast({ title: app.describeError(e), tone: "danger" });
      } finally {
        loading.current = false;
      }
    },
    [app, query],
  );
  useEffect(() => {
    void load(0);
  }, [load]);

  // Infinite scroll: load the next page when the sentinel comes near.
  const sentinel = useRef<HTMLDivElement>(null);
  const count = cards?.length ?? 0;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !more || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && void load(count), { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, [more, count, load]);

  const shown = (cards ?? []).filter((c) => inTab(c.type, tab));
  const open = (c: ArtifactCard) => app.openArtifact(c.session_id, c.artifact_id);

  return (
    <div className="chat">
      <header className={`chat__header ${shell.headerControls ? "chat__header--collapsed" : ""}`} data-tauri-drag-region>
        {shell.headerControls && <TitlebarControls />}
      </header>
      <div className="page">
        <div className="page__inner artifacts m-view--fade">
          <h1 className="projects__title">{t("sidebar.artifacts")}</h1>

          <MakeNew app={app} />

          <div className="artifacts__bar">
            <div ref={tabsRef} className="artifacts__tabs g-slider" role="tablist" aria-label={t("artifacts.tabs")}>
              {TABS.map((k) => (
                <button key={k} role="tab" aria-selected={tab === k} className="artifacts__tab" onClick={() => setTab(k)}>
                  {t(`artifacts.tab.${k}`)}
                </button>
              ))}
            </div>
            <label className="artifacts__search">
              <Icon name="search" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("artifacts.search")} aria-label={t("artifacts.search")} />
              {q && <IconButton icon="x" size="sm" label={t("artifacts.clearSearch")} onClick={() => setQ("")} />}
            </label>
            <div className="artifacts__layout" role="group" aria-label={t("artifacts.layout")}>
              <IconButton icon="grid" label={t("artifacts.grid")} aria-pressed={layout === "grid"} onClick={() => app.setUi({ artifactsLayout: "grid" })} />
              <IconButton icon="list" label={t("artifacts.list")} aria-pressed={layout === "list"} onClick={() => app.setUi({ artifactsLayout: "list" })} />
            </div>
          </div>

          <div key={`${tab}:${layout}`} className="m-tabview">
          {cards === null ? (
            <div className={`artifacts__${layout}`} aria-busy>
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className={`artifacts__${layout === "grid" ? "card" : "row"} is-skeleton`} style={stagger(i)} />
              ))}
            </div>
          ) : cards.length === 0 && !query ? (
            <div className="projects__empty">
              <span className="project__icon" aria-hidden>
                <Icon name="artifacts" size={18} />
              </span>
              <strong>{t("artifacts.empty")}</strong>
              <p className="muted">{t("artifacts.emptyHint")}</p>
            </div>
          ) : shown.length === 0 ? (
            <p className="muted projects__none">{t("artifacts.noMatch")}</p>
          ) : layout === "grid" ? (
            <div className="artifacts__grid">
              {shown.map((c, i) => (
                <button key={c.artifact_id} className="artifacts__card" style={stagger(i % PAGE)} onClick={() => open(c)} title={c.title || t("artifacts.untitled")}>
                  <ArtifactThumb app={app} card={c} />
                  <span className="artifacts__card-foot">
                    <span className="artifacts__name">{c.title || t("artifacts.untitled")}</span>
                    <span className="artifacts__meta muted">
                      {typeLabel(c.type)} · {ago(new Date(c.updated).toISOString())}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="artifacts__list">
              {shown.map((c, i) => (
                <button key={c.artifact_id} className="artifacts__row" style={stagger(i % PAGE)} onClick={() => open(c)}>
                  <span className="artifacts__row-icon" aria-hidden>
                    <Icon name={typeIcon(c.type)} />
                  </span>
                  <span className="artifacts__name">{c.title || t("artifacts.untitled")}</span>
                  <span className="artifacts__row-chat muted">{c.session_title || t("artifacts.untitledChat")}</span>
                  <span className="artifacts__meta muted">{typeLabel(c.type)}</span>
                  <span className="artifacts__meta muted">{ago(new Date(c.updated).toISOString())}</span>
                </button>
              ))}
            </div>
          )}
          </div>
          {more && <div ref={sentinel} className="artifacts__sentinel" aria-hidden />}
        </div>
      </div>
    </div>
  );
}

/** True while `ref` is on screen (plus a margin); flips back when it scrolls far away, so
 * offscreen previews let go of their frames. */
function useNearScreen<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver((es) => setNear(es.some((e) => e.isIntersecting)), { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, near];
}

/** The page a live preview lays out at before it is scaled down to the card. */
const FRAME_W = 1280;
const FRAME_H = 800;

/** A card's preview: a scaled, inert live frame for pages; the opening text for documents and code. */
function ArtifactThumb({ app, card }: { app: App; card: ArtifactCard }) {
  const [ref, near] = useNearScreen<HTMLDivElement>();
  const [scale, setScale] = useState(0.25);
  const [loaded, setLoaded] = useState(false);
  const [text, setText] = useState<string | null>(null);
  // Slides and sheets draw their whole content (the first slide, the top of the grid).
  const [full, setFull] = useState<string | null>(null);
  const live = card.type === "html" || card.type === "react";
  const url = app.platform.artifactUrl(card.artifact_id, card.latest_n);
  // A frame dropped offscreen fades in again when it comes back.
  useEffect(() => {
    if (!near) setLoaded(false);
  }, [near]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !live || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setScale(el.clientWidth / FRAME_W));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, live]);

  useEffect(() => {
    if (!near || live || card.type === "svg" || text !== null) return;
    let on = true;
    app.client.artifact
      .get({ artifact_id: card.artifact_id, n: card.latest_n })
      .then((r) => {
        if (!on) return;
        setFull(r.content ?? "");
        setText((r.content ?? "").split("\n").slice(0, 24).join("\n"));
      })
      .catch(() => on && setText(""));
    return () => {
      on = false;
    };
  }, [app, card, near, live, text]);

  return (
    <span ref={ref} className={`artifacts__thumb artifacts__thumb--${card.type}`} aria-hidden inert>
      {live ? (
        near && (
          <iframe
            className={`artifacts__thumb-frame ${loaded ? "is-loaded" : ""}`}
            src={url}
            title=""
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            loading="lazy"
            tabIndex={-1}
            onLoad={() => setLoaded(true)}
            style={{ width: FRAME_W, height: FRAME_H, transform: `scale(${scale})` }}
          />
        )
      ) : card.type === "svg" ? (
        near && <img className="artifacts__thumb-img" src={url} alt="" />
      ) : card.type === "slides" && full ? (
        <span className="artifacts__thumb-deck">
          <DeckThumb content={full} />
        </span>
      ) : card.type === "sheet" && full ? (
        <SheetThumb content={full} />
      ) : text ? (
        <pre className="artifacts__thumb-text">{text}</pre>
      ) : null}
      {(!live && card.type !== "svg" && !text) || (live && !loaded) ? (
        <span className="artifacts__thumb-icon">
          <Icon name={typeIcon(card.type)} size={22} />
        </span>
      ) : null}
    </span>
  );
}

const KIND_ICON: Record<ArtifactKind, IconName> = { document: "document", slides: "slides", sheet: "sheet" };

/** "Make something new": start a Docs, Slides or Sheets workspace chat. */
function MakeNew({ app }: { app: App }) {
  const [busy, setBusy] = useState<ArtifactKind | null>(null);
  const make = async (k: ArtifactKind) => {
    setBusy(k);
    try {
      await app.createArtifactSession(k);
    } catch (e) {
      app.toast({ title: app.describeError(e), tone: "danger" });
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="makenew" aria-label={t("artifacts.makeNew")}>
      <h2 className="makenew__title">{t("artifacts.makeNew")}</h2>
      <div className="makenew__row">
        {ARTIFACT_KINDS.map((k, i) => (
          <button key={k} className={`makenew__tile makenew__tile--${k} m-lift m-rise`} style={stagger(i)} disabled={busy !== null} onClick={() => void make(k)}>
            <span className="makenew__art" aria-hidden>
              <Icon name={KIND_ICON[k]} size={26} />
            </span>
            <span className="makenew__text">
              <strong>{t(`artifacts.new.${k}` as MsgKey)}</strong>
              <span className="muted">{t(`artifacts.new.${k}Hint` as MsgKey)}</span>
            </span>
            {busy === k && <span className="g-spinner" />}
          </button>
        ))}
      </div>
    </section>
  );
}

/** The top-left of a sheet's grid, for its card. */
function SheetThumb({ content }: { content: string }) {
  // Parsed once per content, not on every render of the gallery.
  const book = useMemo(() => parseWorkbook(content), [content]);
  if (typeof book === "string") return null;
  const cells = book.sheets[0].cells;
  const rows = 8;
  const cols = 5;
  const shown = (r: number, c: number) => {
    const cell = cells[`${colName(c)}${r}`];
    return cell ? (cell.f ? "ƒ" : String(cell.v ?? "")) : "";
  };
  const used = Object.keys(cells).some((k) => {
    const p = parseRef(k);
    return p && p.row <= rows && p.col <= cols;
  });
  return (
    <span className="artifacts__thumb-sheet">
      <table>
        <tbody>
          {Array.from({ length: rows }, (_, r) => (
            <tr key={r}>
              {Array.from({ length: cols }, (_, c) => (
                <td key={c} className={cells[`${colName(c + 1)}${r + 1}`]?.bold ? "is-bold" : ""}>
                  {used ? shown(r + 1, c + 1) : ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </span>
  );
}
