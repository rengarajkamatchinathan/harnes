// Left sidebar (05 §2.1, §3.1, D54), laid out like Claude Desktop: title-bar strip (sidebar toggle, back/forward, Chat/Code
// switch), nav rows (New, Search, Projects, Customize), foldable Pinned/Chats sections (Chat) or
// sessions grouped by repo (Code), row actions, ⌘K search palette, profile footer.
import { memo, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type React from "react";
import type { SessionSummary } from "@genie/protocol";
import { Badge, Button, Dialog, Field, Icon, IconButton, Input, Menu, SearchMenu, Switch, Textarea, Tooltip, type MenuItem } from "@genie/ui";
import { t } from "../i18n";
import { sameWorkspace, type App } from "../state/app";
import { useApp } from "./context";
import { environmentActions, environmentItems, envIcon } from "./code/Environments";
import { LOCAL_ENV } from "../state/environments";
import { NewCodeSession, workspaceMissing } from "./code/NewCodeSession";
import { CommandPalette } from "./CommandPalette";
import { inTerminal, isMac, modKey } from "./keys";
import { SIDEBAR_DEFAULT, SIDEBAR_MIN, useShell } from "./shell";
import { ResizeHandle } from "./ResizeHandle";
import { ShareHandoff } from "./Handoff";

export type DateGroup = "pinned" | "today" | "yesterday" | "week" | "older";

/** Recents grouped by date (t31); pinned first. Pure for tests. */
export function groupByDate(items: SessionSummary[], now: Date = new Date()): [DateGroup, SessionSummary[]][] {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86_400_000;
  const groups: Record<DateGroup, SessionSummary[]> = { pinned: [], today: [], yesterday: [], week: [], older: [] };
  const sorted = [...items].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  for (const s of sorted) {
    if (s.pinned) groups.pinned.push(s);
    else {
      const ts = Date.parse(s.updated_at);
      if (ts >= start) groups.today.push(s);
      else if (ts >= start - day) groups.yesterday.push(s);
      else if (ts >= start - 7 * day) groups.week.push(s);
      else groups.older.push(s);
    }
  }
  return (Object.entries(groups) as [DateGroup, SessionSummary[]][]).filter(([, v]) => v.length);
}

/** Compact "last activity" label for a chat row: now, 5m, 3h, 2d, then "Nov 3". Pure for tests. */
export function shortAgo(iso: string, now: number = Date.now()): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  if (now - ts < 60_000) return t("sidebar.justNow");
  // Today: the time ("5:34 pm"); yesterday: "Yesterday"; otherwise the date ("28 Nov", with
  // the year when it isn't this year). Local time, compared by calendar day.
  const d = new Date(ts);
  const today = new Date(now);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const dayDiff = Math.round((startOf(today) - startOf(d)) / 86_400_000);
  if (dayDiff <= 0) return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (dayDiff === 1) return t("sidebar.yesterday");
  const month = d.toLocaleString("en", { month: "short" });
  return d.getFullYear() === today.getFullYear() ? `${d.getDate()} ${month}` : `${d.getDate()} ${month} ${d.getFullYear()}`;
}

// One shared minute tick so every row's relative time stays current without a timer per row.
let minuteNow = Date.now();
const minuteSubs = new Set<() => void>();
let minuteTimer: ReturnType<typeof setInterval> | undefined;
function subscribeMinute(cb: () => void) {
  minuteSubs.add(cb);
  minuteTimer ??= setInterval(() => {
    minuteNow = Date.now();
    minuteSubs.forEach((f) => f());
  }, 60_000);
  return () => {
    minuteSubs.delete(cb);
    if (!minuteSubs.size && minuteTimer) (clearInterval(minuteTimer), (minuteTimer = undefined));
  };
}
const useMinute = () => useSyncExternalStore(subscribeMinute, () => minuteNow);

const STATUS_TONE: Record<string, string> = { running: "dot--running", awaiting_ask: "dot--ask", paused: "dot--ask", interrupted: "dot--interrupted", compacting: "dot--running", interrupting: "dot--running" };

/** Working or waiting on the user: what "Active only" keeps in the chat list. */
const ACTIVE = new Set(["running", "compacting", "interrupting", "awaiting_ask", "paused"]);
/** Statuses where Genie is busy: the row gets a light running round its edge. */
const WORKING = new Set(["running", "compacting", "interrupting"]);

const DATE_LABEL: Record<DateGroup, Parameters<typeof t>[0]> = { pinned: "sidebar.pinned", today: "sidebar.today", yesterday: "sidebar.yesterday", week: "sidebar.week", older: "sidebar.older" };

/** Sidebar toggle, back/forward and the Chat/Code switch, in the window's title-bar strip. */
export function TitlebarControls() {
  const app = useApp();
  const shell = useShell();
  // Inline sidebar: collapse/expand (persisted). Overlay layout: open/close the drawer.
  const toggle = shell.toggleSidebar;
  return (
    <div className="titlebar__controls">
      <IconButton icon="sidebar" size="sm" label={t("sidebar.toggle")} shortcut={isMac() ? "⌘." : "Ctrl+."} onClick={toggle} />
      <IconButton icon="chevronLeft" size="sm" label={t("sidebar.back")} disabled={!app.canGoBack} onClick={() => app.goBack()} />
      <IconButton icon="chevronRight" size="sm" label={t("sidebar.forward")} disabled={!app.canGoForward} onClick={() => app.goForward()} />
      <ModeSwitch />
    </div>
  );
}

/**
 * Segmented Chat/Code switch; the thumb slides between the two. Icon-only in page headers;
 * `labeled` is the full-width version under the sidebar's title bar.
 */
export function ModeSwitch({ labeled = false }: { labeled?: boolean }) {
  const app = useApp();
  const { ui } = app;
  return (
    <div className={`modeswitch${labeled ? " modeswitch--labeled" : ""}`} role="group" aria-label="Mode" data-active={ui.mode}>
      <span className="modeswitch__thumb" aria-hidden />
      {(["chat", "code"] as const).map((m) => {
        const btn = (
          <button key={m} className="modeswitch__btn" aria-pressed={ui.mode === m} aria-label={labeled ? undefined : t(`mode.${m}`)} onClick={() => ui.mode !== m && app.setUi({ mode: m, activeSession: null, view: "main", activeProject: null })}>
            <Icon name={m === "chat" ? "modeChat" : "modeCode"} />
            {labeled && <span>{t(`mode.${m}`)}</span>}
          </button>
        );
        return labeled ? (
          btn
        ) : (
          <Tooltip key={m} content={t(`mode.${m}`)}>
            {btn}
          </Tooltip>
        );
      })}
    </div>
  );
}

function NavRow({ icon, label, onClick, active, badge }: { icon: Parameters<typeof Icon>[0]["name"]; label: string; onClick: () => void; active?: boolean; badge?: React.ReactNode }) {
  return (
    <button className={`nav-row ${active ? "is-active" : ""}`} onClick={onClick}>
      <Icon name={icon} />
      <span className="sidebar__title">{label}</span>
      {badge}
    </button>
  );
}

/**
 * Foldable sidebar section. The body stays mounted and animates its height (0fr ↔ 1fr) so
 * folding slides closed rather than snapping. `persistentAction` keeps the heading buttons
 * visible; otherwise they appear on hover.
 */
function Section({ id, title, children, action, persistentAction, className, titleAddon, count }: { id: string; title: string; children: React.ReactNode; action?: React.ReactNode; persistentAction?: boolean; className?: string; /** After the title, inside the fold button (e.g. a warning mark). */ titleAddon?: React.ReactNode; /** Rows in the section, shown at the heading's right edge. */ count?: number }) {
  const app = useApp();
  const bodyId = useId();
  const folded = app.ui.foldedSections.includes(id);
  const toggle = () => app.setUi({ foldedSections: folded ? app.ui.foldedSections.filter((x) => x !== id) : [...app.ui.foldedSections, id] });
  return (
    <section className={`sidebar__section ${folded ? "is-folded" : ""} ${className ?? ""}`}>
      <div className="sidebar__heading">
        <button className="sidebar__fold" aria-expanded={!folded} aria-controls={bodyId} onClick={toggle}>
          <span className="sidebar__heading-text">{title}</span>
          {titleAddon}
          <Icon name="chevronDown" size={12} />
        </button>
        {action && <div className={`sidebar__heading-actions ${persistentAction ? "is-persistent" : ""}`}>{action}</div>}
        {count ? <span className="sidebar__heading-count">{count}</span> : null}
      </div>
      <div className="sidebar__section-body" id={bodyId} inert={folded} aria-hidden={folded || undefined}>
        <div className="sidebar__section-inner">{children}</div>
      </div>
    </section>
  );
}

/**
 * Ids that appeared since the previous render (a new chat, or rows a filter change reveals),
 * so they can ease in. Nothing animates on first mount.
 */
function useFreshIds(ids: string[]): (id: string) => boolean {
  const seen = useRef<Set<string> | null>(null);
  const until = useRef(new Map<string, number>());
  const now = Date.now();
  if (seen.current) for (const id of ids) if (!seen.current.has(id)) until.current.set(id, now + 600);
  seen.current = new Set(ids);
  return (id) => (until.current.get(id) ?? 0) > now;
}

/**
 * Who you are (opens Account & licence) and a gear that opens Settings. The app sidebar and
 * the Settings page both draw this one footer, so it doesn't move when Settings opens.
 */
export function ProfileFooter({ onAccount, onSettings, accountOpen = false }: { onAccount: () => void; onSettings: () => void; accountOpen?: boolean }) {
  const app = useApp();
  const name = app.userName || t("sidebar.you");
  const account = app.info?.user_name?.trim();
  return (
    <div className="sidebar__footer">
      <button type="button" className={`profile${accountOpen ? " is-active" : ""}`} aria-current={accountOpen ? "page" : undefined} onClick={onAccount} title={account ? t("sidebar.signedIn", { name: account }) : t("sidebar.localProfile")}>
        <span className="avatar" aria-hidden>
          {initials(app.userName)}
        </span>
        <span className="profile__name">
          <span className="sidebar__title">{name}</span>
          <span className="profile__sub">{account && account !== name ? account : account ? t("sidebar.signedInShort") : t("sidebar.localProfile")}</span>
        </span>
      </button>
      <IconButton icon="settings" size="sm" label={t("sidebar.settings")} shortcut={isMac() ? "⌘," : "Ctrl+,"} onClick={onSettings} />
    </div>
  );
}

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "G";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** Drag the sidebar's right edge to resize it; double-click resets; arrow keys step by 16 px. */
function SidebarResize() {
  const app = useApp();
  const shell = useShell();
  return (
    <ResizeHandle
      edge="right"
      className="sidebar__resize"
      cssVar="--sidebar-w"
      label={t("sidebar.resize")}
      value={app.ui.sidebarWidth}
      min={SIDEBAR_MIN}
      max={shell.sidebarMax}
      defaultValue={SIDEBAR_DEFAULT}
      onCommit={(w) => app.setUi({ sidebarWidth: w })}
      onCollapse={() => app.setUi({ sidebarCollapsed: true })}
    />
  );
}

export function Sidebar({ hidden = false, rail = false }: { hidden?: boolean; /** Collapsed inline: show the icon strip instead. */ rail?: boolean }) {
  const app = useApp();
  const { ui } = app;
  const shell = useShell();
  const [search, setSearch] = useState(false);
  // `/resume` from a composer (06 §9.1).
  const searchRequest = app.searchRequest;
  useEffect(() => {
    if (searchRequest) setSearch(true);
  }, [searchRequest]);
  const [newCode, setNewCode] = useState<string | null>(null);
  const [newProject, setNewProject] = useState(false);

  // ⌘K / Ctrl+K opens search, ⌘N / Ctrl+N starts a new chat or session, ⌘, opens settings.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      // In the terminal Ctrl+K, Ctrl+N … belong to the shell (readline), not to the app.
      if (!isMac() && inTerminal(e.target)) return;
      if (e.key === "k") {
        e.preventDefault();
        setSearch(true);
      } else if (e.key === ",") {
        e.preventDefault();
        app.setUi({ view: "settings" });
      } else if (e.key === ".") {
        e.preventDefault();
        shell.toggleSidebar();
      } else if (e.key === "n") {
        e.preventDefault();
        app.setUi({ activeSession: null, view: "main", activeProject: null });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [app, shell]);

  // Side chats belong to their Code session's panel, not the chat list.
  const sideChatIds = useMemo(() => new Set(Object.values(ui.sideChats)), [ui.sideChats]);
  // Code lists the sessions of the environment its picker is on.
  const items = useMemo(() => [...app.sessions.values()].filter((s) => s.kind === ui.mode && !s.archived && !sideChatIds.has(s.session_id) && (s.kind !== "code" || app.inCodeEnv(s))), [app, app.sessions, ui.mode, ui.codeEnvironment, sideChatIds]);
  const isNew = ui.view === "main" && !ui.activeSession;
  const startNew = () => app.setUi({ activeSession: null, view: "main", activeProject: null });
  const go = (section: string) => () => app.openDeepLink(`genie://settings/${section}`);

  const newLabel = ui.mode === "code" ? t("sidebar.newSession") : t("sidebar.newChat");
  const newKey = isMac() ? "⌘N" : "Ctrl+N";
  return (
    <>
    {rail && <SidebarRail newLabel={newLabel} newKey={newKey} onNew={startNew} onSearch={() => setSearch(true)} onAccount={go("account")} />}
    <nav className="sidebar" aria-label="Sidebar" inert={hidden} aria-hidden={hidden || undefined}>
      {/* Title bar: sidebar toggle and history on the left, Search and New on the right. */}
      <div className="titlebar" data-tauri-drag-region>
        <div className="titlebar__controls">
          <IconButton icon="sidebar" size="sm" label={t("sidebar.toggle")} shortcut={isMac() ? "⌘." : "Ctrl+."} onClick={shell.toggleSidebar} />
          <IconButton icon="chevronLeft" size="sm" label={t("sidebar.back")} disabled={!app.canGoBack} onClick={() => app.goBack()} />
          <IconButton icon="chevronRight" size="sm" label={t("sidebar.forward")} disabled={!app.canGoForward} onClick={() => app.goForward()} />
          <span className="titlebar__gap" data-tauri-drag-region />
          <IconButton icon="search" size="sm" label={t("sidebar.search")} shortcut={`${modKey()}K`} onClick={() => setSearch(true)} />
          <IconButton icon="plus" size="sm" label={newLabel} shortcut={newKey} className={`sidebar__new${isNew ? " is-active" : ""}`} onClick={startNew} />
        </div>
      </div>
      <div className="sidebar__mode">
        <ModeSwitch labeled />
      </div>

      {/* Like Claude Desktop: the nav rows and the chat list scroll together as one column;
          only the title-bar strip and the profile footer stay put. */}
      <div className="sidebar__scroll">
      <div className="sidebar__nav">
        {ui.mode === "chat" && <NavRow icon="projects" label={t("sidebar.projects")} onClick={() => app.setUi({ view: "project", activeProject: null, activeSession: null })} active={ui.view === "project" && !ui.activeProject} badge={app.projects.length ? <span className="nav-row__count">{app.projects.length}</span> : undefined} />}
        <NavRow icon="artifacts" label={t("sidebar.artifacts")} onClick={() => app.setUi({ view: "artifacts", activeSession: null })} active={ui.view === "artifacts"} />
        <NavRow icon="plug" label={t("sidebar.connectors")} onClick={() => app.setUi({ view: "connectors", activeSession: null })} active={ui.view === "connectors"} />
        <NavRow icon="customize" label={t("sidebar.customize")} onClick={() => app.openDeepLink("genie://settings/genie")} />
        <Menu
          label={t("sidebar.more")}
          className="nav-more__list"
          items={[
            { id: "settings", label: t("sidebar.settings"), icon: "settings", shortcut: isMac() ? "⌘," : "Ctrl+,", onSelect: () => app.setUi({ view: "settings" }) },
            { id: "usage", label: t("settings.section.usage"), icon: "chart", onSelect: go("usage") },
            { id: "handoff", label: t("handoff.open"), icon: "download", separatorBefore: true, onSelect: () => app.pickHandoffFile?.() },
            { id: "developer", label: t("settings.section.developer"), icon: "code", onSelect: go("developer") },
          ]}
          trigger={(p) => (
            <button className="nav-row" {...p}>
              <Icon name="more" />
              <span className="sidebar__title">{t("sidebar.more")}</span>
            </button>
          )}
        />
        {app.pendingAsks > 0 && (
          <div className="sidebar__asks">
            <Badge tone="warning">
              <Icon name="warning" /> {t("sidebar.pendingAsks", { n: app.pendingAsks })}
            </Badge>
          </div>
        )}
      </div>

      <div className="sidebar__list">
        {ui.mode === "chat" ? <ChatList items={items} app={app} onNewProject={() => setNewProject(true)} /> : <CodeList items={items} app={app} />}
      </div>
      </div>

      <ProfileFooter onAccount={go("account")} onSettings={() => app.setUi({ view: "settings" })} />

      {!shell.overlay && <SidebarResize />}
      {search && <CommandPalette onClose={() => setSearch(false)} onNewProject={() => setNewProject(true)} onNewCode={() => setNewCode("")} />}
      {newCode !== null && <NewCodeSession initialPath={newCode || undefined} onClose={() => setNewCode(null)} />}
      {newProject && <NewProject onClose={() => setNewProject(false)} />}
    </nav>
    </>
  );
}

/**
 * The collapsed sidebar: a narrow strip of icon buttons (New, Search, the nav pages, Settings).
 * The page header keeps the toggle and history buttons; the strip's top is window drag space.
 */
function SidebarRail({ newLabel, newKey, onNew, onSearch, onAccount }: { newLabel: string; newKey: string; onNew: () => void; onSearch: () => void; onAccount: () => void }) {
  const app = useApp();
  const { ui } = app;
  const page = (view: "project" | "artifacts" | "connectors") => () => app.setUi(view === "project" ? { view, activeProject: null, activeSession: null } : { view, activeSession: null });
  return (
    <nav className="sidebar-rail" aria-label="Sidebar">
      <div className="sidebar-rail__drag" data-tauri-drag-region />
      <IconButton icon="plus" size="sm" label={newLabel} shortcut={newKey} className="sidebar__new" onClick={onNew} />
      <IconButton icon="search" size="sm" label={t("sidebar.search")} shortcut={`${modKey()}K`} onClick={onSearch} />
      <span className="sidebar-rail__rule" aria-hidden />
      {ui.mode === "chat" && <IconButton icon="projects" size="sm" label={t("sidebar.projects")} className={ui.view === "project" && !ui.activeProject ? "is-active" : undefined} onClick={page("project")} />}
      <IconButton icon="artifacts" size="sm" label={t("sidebar.artifacts")} className={ui.view === "artifacts" ? "is-active" : undefined} onClick={page("artifacts")} />
      <IconButton icon="plug" size="sm" label={t("sidebar.connectors")} className={ui.view === "connectors" ? "is-active" : undefined} onClick={page("connectors")} />
      <IconButton icon="customize" size="sm" label={t("sidebar.customize")} onClick={() => app.openDeepLink("genie://settings/genie")} />
      <span className="sidebar-rail__gap" />
      <IconButton icon="settings" size="sm" label={t("sidebar.settings")} shortcut={isMac() ? "⌘," : "Ctrl+,"} onClick={() => app.setUi({ view: "settings" })} />
      <button type="button" className="sidebar-rail__avatar" aria-label={t("sidebar.account")} onClick={onAccount}>
        <span className="avatar" aria-hidden>
          {initials(app.userName)}
        </span>
      </button>
    </nav>
  );
}

function ChatList({ items, app, onNewProject }: { items: SessionSummary[]; app: App; onNewProject: () => void }) {
  const { ui } = app;
  const sorted = useMemo(() => [...items].sort((a, b) => b.updated_at.localeCompare(a.updated_at)), [items]);
  const pinned = sorted.filter((s) => s.pinned);
  const unpinned = sorted.filter((s) => !s.pinned);
  const rest = ui.sidebarShow === "active" ? unpinned.filter((s) => ACTIVE.has(s.status)) : unpinned;
  const fresh = useFreshIds(sorted.map((s) => s.session_id));
  const filtered = ui.sidebarShow !== "all" || ui.sidebarDateGroups;
  const row = (s: SessionSummary) => <SessionRow key={s.session_id} s={s} app={app} active={isActiveRow(app, s)} wsKind={app.workspaceKind(s.session_id)} fresh={fresh(s.session_id)} />;
  const filter = (
    <Menu
      label={t("sidebar.filter")}
      align="right"
      items={[
        { id: "flat", group: t("sidebar.view"), label: t("sidebar.listFlat"), checked: !ui.sidebarDateGroups, onSelect: () => app.setUi({ sidebarDateGroups: false }) },
        { id: "date", group: t("sidebar.view"), label: t("sidebar.listByDate"), checked: ui.sidebarDateGroups, onSelect: () => app.setUi({ sidebarDateGroups: true }) },
        { id: "all", group: t("sidebar.show"), label: t("sidebar.showAll"), checked: ui.sidebarShow === "all", onSelect: () => app.setUi({ sidebarShow: "all" }) },
        { id: "active", group: t("sidebar.show"), label: t("sidebar.showActive"), checked: ui.sidebarShow === "active", onSelect: () => app.setUi({ sidebarShow: "active" }) },
      ]}
      trigger={(p) => <IconButton icon="filter" size="sm" label={t("sidebar.filter")} className={filtered ? "is-on" : undefined} {...p} />}
    />
  );
  return (
    <>
      {app.projects.length > 0 && (
        <Section id="projects" title={t("sidebar.projects")} count={app.projects.length} action={<IconButton icon="plus" size="sm" label={t("sidebar.newProject")} onClick={onNewProject} />}>
          {[...app.projects]
            .sort((a, b) => Number(!!b.starred) - Number(!!a.starred))
            .map((p) => (
              <div key={p.project_id} className={`sidebar__row ${ui.view === "project" && ui.activeProject === p.project_id ? "is-active" : ""}`}>
                <button className="sidebar__link" onClick={() => app.setUi({ view: "project", activeProject: p.project_id })}>
                  <span className="sidebar__projicon" aria-hidden>
                    <Icon name="folder" size={15} />
                  </span>
                  <span className="sidebar__title">{p.name}</span>
                  {p.starred && (
                    <span className="sidebar__star" title={t("project.starred")} aria-label={t("project.starred")}>
                      ★
                    </span>
                  )}
                </button>
              </div>
            ))}
        </Section>
      )}
      {pinned.length > 0 && (
        <Section id="pinned" title={t("sidebar.pinned")} count={pinned.length}>
          {pinned.map(row)}
        </Section>
      )}
      {unpinned.length > 0 && (
        <Section id="recents" title={t("sidebar.chatsAndTasks")} count={rest.length} action={filter}>
          {rest.length === 0 && <div className="sidebar__empty muted">{t("sidebar.noActive")}</div>}
          {ui.sidebarDateGroups
            ? groupByDate(rest).map(([g, list]) => (
                <div key={g} className="sidebar__dategroup">
                  <div className="sidebar__group">
                    <span>{t(DATE_LABEL[g])}</span>
                    <span className="sidebar__group-count">{list.length}</span>
                  </div>
                  {list.map(row)}
                </div>
              ))
            : rest.map(row)}
        </Section>
      )}
    </>
  );
}

export const folderName = (p: string) => p.replace(/^\\\\\?\\/, "").split(/[\\/]/).filter(Boolean).pop() ?? p;

/**
 * Code mode's project switcher (D54): pick a project folder, or "No project". The sidebar then
 * lists only that project's sessions, and New starts sessions in it.
 */
export function CodeProjectPicker({ app, variant = "sidebar" }: { app: App; variant?: "sidebar" | "inline" | "card" }) {
  const current = app.ui.codeWorkspace;
  const known = app.codeWorkspaces;
  const choose = (w: string) => app.setUi({ codeWorkspace: w, activeSession: null, view: "main" });
  const open = () =>
    void app.pickFolderIn(app.ui.codeEnvironment, t("code.folder")).then(
      (p) => {
        if (!p) return;
        app.addRecentWorkspace(p);
        choose(p);
      },
      () => {},
    );
  const [sort, setSort] = useState<"recent" | "name">("recent");
  const sorted = sort === "name" ? [...known].sort((a, b) => folderName(a).localeCompare(folderName(b))) : known;
  const items: MenuItem[] = sorted.map((w) => ({ id: `ws:${w}`, label: folderName(w), title: w, icon: "folder" as const, checked: !!current && sameWorkspace(current, w), onSelect: () => choose(w) }));
  return (
    <SearchMenu
      label={t("code.project")}
      className="codeproj__list"
      placeholder={t("picker.searchProjects")}
      items={items}
      recent={items.slice(0, 6)}
      empty={t("picker.noRecent")}
      noMatch={t("picker.noMatch")}
      filterLabel={t("picker.sort")}
      filter={[
        { id: "recent", label: t("picker.sortRecent"), checked: sort === "recent", onSelect: () => setSort("recent") },
        { id: "name", label: t("picker.sortName"), checked: sort === "name", onSelect: () => setSort("name") },
      ]}
      actions={[
        ...(current ? [{ id: "none", label: t("code.noProject"), icon: "x" as const, onSelect: () => choose("") }] : []),
        { id: "open", label: t("picker.addFolder"), icon: "folderPlus", onSelect: open },
        // As in Claude Desktop's folder card: switch environment without leaving the picker.
        ...(variant === "card" ? [{ id: "env", label: t("env.choose"), icon: envIcon(app.codeEnv), value: app.codeEnv.name, separatorBefore: true, submenu: [...environmentItems(app), ...environmentActions(app).map((a, i) => ({ ...a, separatorBefore: i === 0 }))] }] : []),
      ]}
      trigger={(p) => (
        <button className={`codeproj codeproj--${variant}`} title={current || t("code.noProject")} {...p}>
          {variant === "sidebar" && <Icon name={current ? "repo" : "chat"} size={16} />}
          {variant === "inline" && <Icon name="folder" size={14} />}
          <span className="codeproj__name">{current ? folderName(current) : variant === "card" ? t("code.chooseProject") : t("code.noProject")}</span>
          <Icon name="chevronDown" size={12} />
        </button>
      )}
    />
  );
}

/** Which of `paths` the engine says are gone (moved, deleted); re-checked on window focus. */
function useMissingFolders(app: App, paths: string[]): (w: string) => boolean {
  const [missing, setMissing] = useState<string[]>([]);
  const key = paths.join("\n");
  useEffect(() => {
    let live = true;
    const check = () =>
      void Promise.all(paths.map(async (w) => ((await workspaceMissing(app, w)) ? w : null))).then((r) => live && setMissing(r.filter((w): w is string => !!w)));
    check();
    window.addEventListener("focus", check);
    return () => {
      live = false;
      window.removeEventListener("focus", check);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app, key]);
  return (w) => missing.some((m) => sameWorkspace(m, w));
}

function CodeList({ items, app }: { items: SessionSummary[]; app: App }) {
  // Projects: one row per project folder, opening its page (its sessions + git graph).
  // Sessions: every session, newest first, whatever project it is in.
  const sorted = [...items].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const projects = app.codeWorkspaces;
  const fresh = useFreshIds(sorted.map((s) => s.session_id));
  const missing = useMissingFolders(app, projects);
  const sessionRow = (s: SessionSummary) => {
    const w = s.workspace_id && projects.find((p) => sameWorkspace(s.workspace_id, p));
    return <SessionRow key={s.session_id} s={s} app={app} active={isActiveRow(app, s)} wsKind={app.workspaceKind(s.session_id)} code fresh={fresh(s.session_id)} tip={w ? folderName(w) : t("code.noProject")} />;
  };
  const addFolder = () =>
    void app.pickFolderIn(app.ui.codeEnvironment, t("code.folder")).then(
      (p) => {
        if (!p) return;
        app.addRecentWorkspace(p);
        app.setUi({ view: "folder", codeWorkspace: p, activeSession: null, activeProject: null });
      },
      () => {},
    );
  if (!projects.length && !sorted.length)
    return (
      <div className="sidebar__blank">
        <span className="g-empty__icon" aria-hidden>
          <Icon name="terminal" size={20} />
        </span>
        <span className="muted">{t("code.sessionsEmpty")}</span>
        <Button size="sm" onClick={addFolder}>
          <Icon name="plus" size={14} />
          {t("code.noProjectsYet")}
        </Button>
      </div>
    );
  return (
    <>
      <Section id="code:projects" title={t("sidebar.projects")} count={projects.length} action={<IconButton icon="plus" size="sm" label={t("picker.addFolder")} onClick={addFolder} />}>
        {projects.length ? (
          projects.map((w) => <ProjectRow key={w} w={w} app={app} missing={missing(w)} count={sorted.filter((s) => sameWorkspace(s.workspace_id, w)).length} />)
        ) : (
          <button type="button" className="sidebar__empty sidebar__empty--action" onClick={addFolder}>
            <Icon name="plus" size={14} />
            {t("code.noProjectsYet")}
          </button>
        )}
      </Section>
      <Section id="code:sessions" title={t("code.sessions")} count={sorted.length}>
        {app.ui.sidebarDateGroups
          ? groupByDate(sorted).map(([g, list]) => (
              <div key={g} className="sidebar__dategroup">
                <div className="sidebar__group">
                  <span>{t(DATE_LABEL[g])}</span>
                  <span className="sidebar__group-count">{list.length}</span>
                </div>
                {list.map(sessionRow)}
              </div>
            ))
          : sorted.map(sessionRow)}
        {!sorted.length && <div className="sidebar__empty">{t("code.sessionsEmpty")}</div>}
      </Section>
    </>
  );
}

/** A project folder in the sidebar: opens its page; ⋯ shows it in Explorer or removes it. */
function ProjectRow({ w, app, missing, count }: { w: string; app: App; missing: boolean; count: number }) {
  const name = folderName(w);
  const active = app.ui.view === "folder" && sameWorkspace(app.ui.codeWorkspace, w);
  const fail = (e: unknown) => app.toast({ title: app.describeError(e), tone: "danger" });
  const local = app.connectionId(app.ui.codeEnvironment) === LOCAL_ENV;
  return (
    <div className={`sidebar__row sidebar__row--project ${active ? "is-active" : ""} ${missing ? "is-missing" : ""}`}>
      <button
        className="sidebar__link"
        title={missing ? t("code.folderMissingTip", { path: w }) : w}
        aria-description={missing ? t("code.folderMissingShort") : undefined}
        aria-current={active ? "page" : undefined}
        onClick={() => app.setUi({ view: "folder", codeWorkspace: w, activeSession: null, activeProject: null })}
      >
        {/* A missing folder swaps its icon for ⚠ (the right edge belongs to the count and ⋯, which hide each other on hover). */}
        <span className="sidebar__projicon" aria-hidden>
          <Icon name={missing ? "warning" : "repo"} size={15} />
        </span>
        <span className="sidebar__title">{name}</span>
        {!missing && count > 0 && <span className="sidebar__count">{count}</span>}
      </button>
      <Menu
        label={t("row.actions")}
        align="right"
        className="row-menu"
        items={[
          ...(!missing ? [{ id: "new", label: t("sidebar.newInFolder", { folder: name }), icon: "plus" as const, onSelect: () => app.setUi({ codeWorkspace: w, activeSession: null, view: "main", activeProject: null }) }] : []),
          ...(local ? [{ id: "reveal", label: t("code.showInFolder"), icon: "folder" as const, disabled: missing, onSelect: () => void app.platform.openPath(w).catch(fail) }] : []),
          { id: "remove", label: t("code.removeNamed", { name }), icon: "x" as const, separatorBefore: true, onSelect: () => app.removeWorkspace(w) },
        ]}
        trigger={(p) => <IconButton icon="more" size="sm" label={t("row.actions")} className="sidebar__more" {...p} />}
      />
    </div>
  );
}

const isActiveRow = (app: App, s: SessionSummary) => app.ui.view === "main" && app.ui.activeSession === s.session_id;

/**
 * One chat/session row. Memoized: everything it shows comes in as props (`app` is the stable
 * controller), so a status change on one chat re-renders that row, not the whole list.
 */
const SessionRow = memo(function SessionRow({ s, app, active, wsKind, code, fresh, hint, tip }: { s: SessionSummary; app: App; active: boolean; wsKind: ReturnType<App["workspaceKind"]>; code?: boolean; fresh?: boolean; hint?: string; tip?: string }) {
  const [renaming, setRenaming] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [moving, setMoving] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [title, setTitle] = useState(s.title ?? "");
  // Enter commits and unmounts the input, which then blurs: commit only once.
  const renameDone = useRef(false);
  const untitled = code ? t("sidebar.untitledSession") : t("sidebar.untitled");
  // Docs/Slides/Sheets chats show what they make (`wsKind`).
  const ago = shortAgo(s.updated_at, useMinute());

  const startRename = () => {
    setTitle(s.title ?? "");
    renameDone.current = false;
    setRenaming(true);
  };
  const finishRename = (save: boolean) => {
    if (renameDone.current) return;
    renameDone.current = true;
    setRenaming(false);
    const next = title.trim();
    if (save && next && next !== (s.title ?? "")) void app.client.session.update({ session_id: s.session_id, title: next }).catch((e) => app.toast({ title: app.describeError(e), tone: "danger" }));
  };

  const exportAs = async (format: "markdown" | "json") => {
    try {
      const r = await app.client.session.export({ session_id: s.session_id, format });
      const name = `${(s.title ?? "chat").slice(0, 60)}.${format === "markdown" ? "md" : "json"}`;
      const path = await app.platform.saveFile(name, { text: r.text ?? "" });
      app.toast({ title: t("row.exported", { path }), tone: "success" });
    } catch (e) {
      app.toast({ title: app.describeError(e), tone: "danger" });
    }
  };
  const fail = (e: unknown) => app.toast({ title: app.describeError(e), tone: "danger" });
  // Claude Desktop's row menu: plain labels with single-key shortcuts (press P, R, A or D while
  // it is open), nested choices behind a chevron, and the destructive pair at the bottom.
  const items: MenuItem[] = [
    { id: "pin", label: s.pinned ? t("row.unpin") : t("row.pin"), shortcut: "P", onSelect: () => void app.client.session.update({ session_id: s.session_id, pinned: !s.pinned }).catch(fail) },
    { id: "rename", label: t("row.rename"), shortcut: "R", keepFocus: true, onSelect: startRename },
    ...(!code ? [{ id: "move", label: t("row.moveToProject"), shortcut: "M", keepFocus: true, onSelect: () => setMoving(true) }] : []),
    {
      id: "export",
      label: t("row.export"),
      separatorBefore: true,
      submenu: [
        { id: "md", label: t("row.exportMd"), onSelect: () => void exportAs("markdown") },
        { id: "json", label: t("row.exportJson"), onSelect: () => void exportAs("json") },
      ],
    },
    { id: "handoff", label: t("handoff.share"), keepFocus: true, onSelect: () => setSharing(true) },
    ...(code ? [{ id: "archive", label: t("row.archive"), shortcut: "A", separatorBefore: true, onSelect: () => void app.client.session.update({ session_id: s.session_id, archived: true }).catch(fail) }] : []),
    { id: "delete", label: t("row.delete"), shortcut: "D", danger: true, separatorBefore: !code, keepFocus: true, onSelect: () => setConfirm(true) },
  ];

  return (
    <div
      className={`sidebar__row ${code ? "sidebar__row--code" : ""} ${active ? "is-active" : ""} ${fresh ? "is-new" : ""} ${renaming ? "is-renaming" : ""} ${hint ? "" : "has-time"} ${WORKING.has(s.status) ? "is-working" : ""}`}
      onContextMenu={(e) => {
        // Right-click opens the same actions menu as the ··· button.
        if (renaming) return;
        e.preventDefault();
        setMenuOpen(true);
      }}
    >
      {renaming ? (
        <input
          className="sidebar__rename"
          autoFocus
          value={title}
          aria-label={t("row.rename")}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => finishRename(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              finishRename(true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              finishRename(false);
            }
          }}
        />
      ) : (
        <button
          className="sidebar__link"
          title={tip ? `${s.title || untitled} · ${tip}` : undefined}
          onClick={() => app.selectSession(s.session_id)}
          onKeyDown={(e) => e.key === "F2" && (e.preventDefault(), startRename())}
          aria-current={active ? "page" : undefined}
        >
          {/* One 15 px slot before every title, so titles line up: the status dot while Genie
              works or waits; otherwise what a Docs/Slides/Sheets chat makes, or a grey dot. */}
          {wsKind && !STATUS_TONE[s.status] ? (
            <span className="sidebar__mark sidebar__kind" aria-label={t(`artifacts.type.${wsKind}`)}>
              <Icon name={wsKind} size={13} />
            </span>
          ) : (
            <span className="sidebar__mark">
              <span className={`dot ${STATUS_TONE[s.status] ?? "dot--idle"}`} aria-label={STATUS_TONE[s.status] ? s.status : undefined} />
            </span>
          )}
          <span className="sidebar__title">{s.title || untitled}</span>
          {hint ? (
            <span className="sidebar__hint muted">{hint}</span>
          ) : (
            <time className="sidebar__time" dateTime={s.updated_at} title={new Date(s.updated_at).toLocaleString()}>
              {ago}
            </time>
          )}
        </button>
      )}
      <Menu label={t("row.actions")} align="right" className="row-menu" items={items} open={menuOpen} onOpenChange={setMenuOpen} trigger={(p) => <IconButton icon="more" size="sm" label={t("row.actions")} className="sidebar__more" {...p} />} />
      <Dialog
        open={confirm}
        title={t("row.delete")}
        onClose={() => setConfirm(false)}
        footer={
          <>
            <Button onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
            <Button variant="danger" onClick={() => (setConfirm(false), void app.deleteSession(s.session_id).catch((e) => app.toast({ title: app.describeError(e), tone: "danger" })))}>
              {t("common.delete")}
            </Button>
          </>
        }
      >
        {t("row.deleteConfirm", { title: s.title || untitled })}
      </Dialog>
      {moving && <MoveToProject s={s} onClose={() => setMoving(false)} />}
      {sharing && <ShareHandoff s={s} onClose={() => setSharing(false)} />}
    </div>
  );
});

/** "Move to project": one click on a project moves the chat; or create a project and move into it. */
export function MoveToProject({ s, onClose }: { s: SessionSummary; onClose: () => void }) {
  const app = useApp();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const current = s.project_id ?? null;
  const move = async (projectId: string | null, label?: string) => {
    if (busy || projectId === current) return onClose();
    setBusy(true);
    try {
      await app.moveToProject(s.session_id, projectId);
      app.toast({ title: projectId ? t("row.moved", { project: label ?? app.projects.find((p) => p.project_id === projectId)?.name ?? projectId }) : t("row.movedOut"), tone: "success" });
      onClose();
    } catch (e) {
      app.toast({ title: app.describeError(e), tone: "danger" });
      setBusy(false);
    }
  };
  const createAndMove = async () => {
    const n = name.trim();
    if (!n || busy) return;
    setBusy(true);
    try {
      const r = await app.client.project.create({ name: n, instructions: "" });
      await app.refreshLists();
      setBusy(false);
      await move(r.project_id, n);
    } catch (e) {
      app.toast({ title: app.describeError(e), tone: "danger" });
      setBusy(false);
    }
  };
  const projects = [...app.projects].sort((a, b) => Number(!!b.starred) - Number(!!a.starred) || a.name.localeCompare(b.name));
  return (
    <Dialog open title={t("row.moveToProject")} onClose={onClose} footer={<Button onClick={onClose}>{t("common.cancel")}</Button>}>
      <div className="moveto">
        <p className="muted moveto__sub">{t("row.moveHint", { title: s.title || t("sidebar.untitled") })}</p>
        <div className="moveto__list" role="listbox" aria-label={t("row.moveToProject")}>
          {projects.length === 0 && <p className="muted moveto__empty">{t("row.noProjectsYet")}</p>}
          {projects.map((p) => (
            <button key={p.project_id} role="option" aria-selected={p.project_id === current} className={`moveto__item ${p.project_id === current ? "is-current" : ""}`} disabled={busy} onClick={() => void move(p.project_id, p.name)}>
              <Icon name="folder" />
              <span className="moveto__name">{p.name}</span>
              {p.starred && <span className="muted" aria-hidden>★</span>}
              {p.project_id === current && <Icon name="check" />}
            </button>
          ))}
          {current && (
            <button className="moveto__item moveto__item--out" disabled={busy} onClick={() => void move(null)}>
              <Icon name="x" />
              <span className="moveto__name">{t("project.moveOut")}</span>
            </button>
          )}
        </div>
        <form
          className="moveto__new"
          onSubmit={(e) => {
            e.preventDefault();
            void createAndMove();
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("row.newProjectName")} aria-label={t("row.newProjectName")} disabled={busy} />
          <Button type="submit" variant="primary" disabled={!name.trim() || busy}>
            {t("row.createAndMove")}
          </Button>
        </form>
      </div>
    </Dialog>
  );
}

/** `stay`: select the new project for the chat being started instead of opening its page. */
export function NewProject({ onClose, stay }: { onClose: () => void; stay?: boolean }) {
  const app = useApp();
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [starred, setStarred] = useState(false);
  const create = async () => {
    try {
      const r = await app.client.project.create({ name, instructions });
      if (starred) await app.client.project.update({ project_id: r.project_id, starred: true });
      await app.refreshLists();
      app.setUi(stay ? { activeProject: r.project_id } : { view: "project", activeProject: r.project_id });
      onClose();
    } catch (e) {
      app.toast({ title: app.describeError(e), tone: "danger" });
    }
  };
  return (
    <Dialog
      open
      title={t("sidebar.newProject")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="primary" disabled={!name.trim()} onClick={() => void create()}>
            {t("project.create")}
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label={t("project.name")} htmlFor="new-project-name">
          <Input id="new-project-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Field label={t("project.instructions")} description={t("project.instructionsHint")} htmlFor="new-project-instructions">
          <Textarea id="new-project-instructions" value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        </Field>
        <Switch checked={starred} onChange={setStarred} label={t("project.starred")} />
      </div>
    </Dialog>
  );
}
