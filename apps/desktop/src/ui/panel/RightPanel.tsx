// Right panel (05 §1, D54): a strip of open tabs (Chat → Artifact · Browser; Code → Changes ·
// Browser · Files · Terminal) with a "+" menu to open more, and a launcher when none is open.
// Resizable and hideable; width, open tabs and the active tab live in state.json.
import { isMac } from "../keys";
import { Fragment, useRef } from "react";
import type React from "react";
import { Button, EmptyState, Icon, IconButton, Menu, Tooltip, type IconName } from "@genie/ui";
import { t } from "../../i18n";
import type { App, PanelTab, UiState } from "../../state/app";
import { useApp } from "../context";
import { ResizeHandle } from "../ResizeHandle";
import { PANEL_DEFAULT, PANEL_MIN, useShell } from "../shell";
import { AgentPanel } from "./AgentPanel";
import { ArtifactPanel } from "./ArtifactPanel";
import { BrowserPanel, STANDALONE_BROWSER } from "./BrowserPanel";
import { ChangesPanel, FilesPanel } from "./CodePanels";
import { TerminalPanel } from "./TerminalPanel";
import { SideChatPanel } from "./SideChatPanel";
import { TasksPanel } from "./TasksPanel";

export const PANEL_ICON: Record<PanelTab, IconName> = { artifact: "artifacts", browser: "globe", changes: "diff", files: "folder", terminal: "terminal", sidechat: "chat", tasks: "layers", agent: "sparkle" };

/** Keyboard shortcut per tab, as shown in the launcher and "+" menu (handled in Root). */
export function panelShortcut(tab: PanelTab): string | undefined {
  const mac = isMac();
  switch (tab) {
    case "changes":
      return mac ? "⇧⌘D" : "Ctrl+Shift+D";
    case "browser":
      return mac ? "⇧⌘B" : "Ctrl+Shift+B";
    case "files":
      return mac ? "⇧⌘F" : "Ctrl+Shift+F";
    case "terminal":
      return mac ? "⌘J" : "Ctrl+J";
    case "sidechat":
      return mac ? "⌘;" : "Ctrl+;";
    default:
      return undefined;
  }
}

export function panelTabs(mode: string): PanelTab[] {
  return mode === "code" ? ["changes", "browser", "files", "terminal", "sidechat", "tasks", "agent"] : ["artifact", "browser"];
}

/** Panes the launcher offers (the Agent pane opens from the agent list, not from here). */
const launchable = (mode: string) => panelTabs(mode).filter((x) => x !== "agent");

/** Show a subagent's live transcript in the Agent pane. */
export function openAgentPane(app: App, childSessionId: string) {
  app.setUi({ panelAgent: childSessionId });
  if (!paneShown(app.ui, "agent")) togglePanelTab(app, "agent");
}

/** What the right dock shows: the tabbed panel and/or the session details column. */
export function dockState(ui: Pick<UiState, "view" | "panelOpen" | "panelMinimized" | "detailsOpen">) {
  const here = ui.view !== "project" && ui.view !== "handoff" && ui.view !== "artifacts" && ui.view !== "connectors";
  return { panelShown: here && ui.panelOpen && !ui.panelMinimized, detailsShown: here && ui.detailsOpen };
}

/** The panes the top bar toggles directly (Claude Desktop: terminal, changes, browser,
 * files); the rest of the mode's panes are under its ⋯. */
export function paneToggles(mode: string): { direct: PanelTab[]; more: PanelTab[] } {
  return mode === "code" ? { direct: ["terminal", "changes", "browser", "files"], more: ["sidechat", "tasks"] } : { direct: ["artifact", "browser"], more: [] };
}

/** Is `tab` showing in the panel? */
export function paneShown(ui: Pick<UiState, "mode" | "panelOpen" | "panelMinimized" | "panelTabsOpen">, tab: PanelTab): boolean {
  return ui.panelOpen && !ui.panelMinimized && openTabs(ui).includes(tab);
}

/**
 * The top bar's toggles (ticket 48, as in Claude Desktop): session details, then one button
 * per pane (pressed while it shows) and ⋯ for the others. They live in whichever column is
 * rightmost of the top bar: the main header, or the details column's head while it is open.
 * With `labels`, each pane button also shows its name (hidden again when the header is narrow).
 */
export function DockToggles({ details = true, panel = true, labels = false }: { details?: boolean; panel?: boolean; labels?: boolean }) {
  const app = useApp();
  const { detailsShown } = dockState(app.ui);
  const { direct, more } = paneToggles(app.ui.mode);
  return (
    <div className="header-icons">
      {details && <IconButton icon="list" size="sm" className={detailsShown ? "is-on" : ""} aria-pressed={detailsShown} label={t("details.toggle")} onClick={() => app.setUi({ detailsOpen: !detailsShown })} />}
      {panel &&
        direct.map((x) => {
          const on = paneShown(app.ui, x);
          if (!labels) return <IconButton key={x} icon={PANEL_ICON[x]} size="sm" className={on ? "is-on" : ""} aria-pressed={on} label={tabLabel(x)} shortcut={panelShortcut(x)} onClick={() => togglePanelTab(app, x)} />;
          return (
            <Tooltip key={x} content={tabLabel(x)} shortcut={panelShortcut(x)}>
              <Button variant="ghost" size="sm" className={`header-toggle${on ? " is-on" : ""}`} aria-pressed={on} aria-label={tabLabel(x)} onClick={() => togglePanelTab(app, x)}>
                <Icon name={PANEL_ICON[x]} />
                <span className="header-toggle__label">{tabLabel(x)}</span>
              </Button>
            </Tooltip>
          );
        })}
      {panel && more.length > 0 && (
        <Menu
          label={t("panel.more")}
          align="right"
          items={more.map((x) => ({ id: x, label: tabLabel(x), icon: PANEL_ICON[x], shortcut: panelShortcut(x), checked: paneShown(app.ui, x), onSelect: () => togglePanelTab(app, x) }))}
          trigger={(p) => <IconButton icon="more" size="sm" label={t("panel.more")} {...p} />}
        />
      )}
    </div>
  );
}

/** Open tabs this mode can show, in strip order. */
export function openTabs(ui: Pick<UiState, "mode" | "panelTabsOpen">): PanelTab[] {
  const allowed = panelTabs(ui.mode);
  return ui.panelTabsOpen.filter((tab) => allowed.includes(tab));
}

/** The tab shown: the saved one if it is open in this mode, else the last open one, else none (launcher). */
export function activeTab(ui: Pick<UiState, "mode" | "panelTab" | "panelTabsOpen">): PanelTab | null {
  const open = openTabs(ui);
  return open.includes(ui.panelTab) ? ui.panelTab : (open[open.length - 1] ?? null);
}

/** Minimize the Browser pane to its thumbnail above the composer (the pane closes; the
 * session's tabs stay open). */
export function minimizeBrowser(app: App) {
  closePane(app, "browser");
  app.setUi({ browserMini: true });
}

/** The thumbnail's restore: the Browser pane again, maximized when `max`. */
export function restoreBrowser(app: App, max = false) {
  app.setUi({ browserMini: false });
  if (!paneShown(app.ui, "browser")) togglePanelTab(app, "browser");
  if (max) app.setUi({ panelMaxed: "browser" });
}

/** Show `tab` as a pane in the stack, or close it when it is showing; the panel hides with
 * its last pane (ticket 48: panes stack like Claude Desktop's instead of one tab at a time). */
export function togglePanelTab(app: App, tab: PanelTab) {
  if (paneShown(app.ui, tab)) return closePane(app, tab);
  const ui = app.ui;
  const reopen = !ui.panelOpen || ui.panelMinimized;
  app.setUi({ panelOpen: true, panelMinimized: false, panelTab: tab, panelMaxed: null, ...(reopen && !ui.panelTabsOpen.includes(tab) ? { panelTabsOpen: [...openTabs(ui), tab] } : {}) });
}

/** Close one pane; the panel hides when none is left. */
export function closePane(app: App, tab: PanelTab) {
  const rest = app.ui.panelTabsOpen.filter((x) => x !== tab);
  const left = openTabs({ mode: app.ui.mode, panelTabsOpen: rest });
  app.setUi({ ...(tab === "browser" ? { browserMini: false } : {}), panelTabsOpen: rest, panelMaxed: app.ui.panelMaxed === tab ? null : app.ui.panelMaxed, ...(left.length ? { panelTab: left[left.length - 1] } : { panelOpen: false }) });
}

const tabLabel = (tab: PanelTab) => t(`panel.${tab}` as Parameters<typeof t>[0]);

export function RightPanel() {
  const app = useApp();
  const { ui } = app;
  const tabs = openTabs(ui);
  const sid = ui.activeSession;
  const shell = useShell();
  const stack = useRef<HTMLDivElement>(null);
  const maxed = ui.panelMaxed && tabs.includes(ui.panelMaxed) ? ui.panelMaxed : null;
  const weight = (x: PanelTab) => ui.panelWeights[x] ?? 1;

  const body = (x: PanelTab) =>
    x === "browser" ? (
      // With no session open the pane still browses, on its own (`STANDALONE_BROWSER`).
      <BrowserPanel key={sid ?? STANDALONE_BROWSER} sessionId={sid ?? STANDALONE_BROWSER} pane={{ maximized: maxed === "browser", onMinimize: () => minimizeBrowser(app), onMaximize: () => app.setUi({ panelMaxed: maxed === "browser" ? null : "browser" }), onClose: () => closePane(app, "browser") }} />
    ) : !sid ? (
      <EmptyState icon={PANEL_ICON[x]} title={t("panel.noSessionTitle")} hint={t("panel.noSession")} />
    ) : x === "artifact" ? (
      <ArtifactPanel sessionId={sid} />
    ) : x === "changes" ? (
      <ChangesPanel sessionId={sid} />
    ) : x === "files" ? (
      <FilesPanel sessionId={sid} />
    ) : x === "sidechat" ? (
      <SideChatPanel key={sid} sessionId={sid} />
    ) : x === "tasks" ? (
      <TasksPanel sessionId={sid} />
    ) : x === "agent" ? (
      <AgentPanel key={ui.panelAgent ?? "none"} parentId={sid} childId={ui.panelAgent} />
    ) : (
      <TerminalPanel sessionId={sid} />
    );

  const setWeights = (a: PanelTab, b: PanelTab, wa: number, wb: number) => app.setUi({ panelWeights: { ...app.ui.panelWeights, [a]: wa, [b]: wb } });

  return (
    <aside className="panel" aria-label="Panel">
      <ResizeHandle
        edge="left"
        className="panel__resize"
        cssVar="--panel-w"
        label={t("panel.resize")}
        value={shell.panelWidth}
        min={PANEL_MIN}
        max={shell.panelMax}
        defaultValue={PANEL_DEFAULT}
        onCommit={(w) => app.setUi({ panelWidth: w })}
      />
      {!tabs.length ? (
        <>
          <div className="panel__head" data-tauri-drag-region />
          <div className="panel__body">
            <div className="panel-launcher">
              <div className="panel-launcher__list">
                {launchable(ui.mode).map((x) => (
                  <button key={x} className="panel-launcher__row" onClick={() => togglePanelTab(app, x)}>
                    <Icon name={PANEL_ICON[x]} />
                    <span className="panel-launcher__label">{tabLabel(x)}</span>
                    {panelShortcut(x) && <kbd className="panel-launcher__kbd">{panelShortcut(x)}</kbd>}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="panel__stack" ref={stack}>
          {tabs.map((x, i) => (
            <Fragment key={x}>
              {i > 0 && !maxed && <PaneDivider stack={stack} index={i} a={tabs[i - 1]} b={tabs[i]} wa={weight(tabs[i - 1])} wb={weight(tabs[i])} onCommit={setWeights} />}
              <section className={`pane ${maxed && maxed !== x ? "is-hidden" : ""} ${i === 0 || maxed === x ? "is-first" : ""}`} style={{ flex: `${maxed ? 1 : weight(x)} 1 0` }} aria-label={tabLabel(x)}>
                {/* The browser draws its own head (tabs, ⋯, address bar, expand, close). */}
                {x !== "browser" && (
                  <div className="pane__head" data-tauri-drag-region={i === 0 || undefined}>
                    <span className="pane__title">{tabLabel(x)}</span>
                    <span className="grow" data-tauri-drag-region={i === 0 || undefined} />
                    <IconButton icon={maxed === x ? "minimize" : "expand"} size="sm" label={maxed === x ? t("panel.restore") : t("panel.expand")} onClick={() => app.setUi({ panelMaxed: maxed === x ? null : x })} />
                    <IconButton icon="x" size="sm" label={t("panel.closeTab", { name: tabLabel(x) })} onClick={() => closePane(app, x)} />
                  </div>
                )}
                <div className="pane__body">{body(x)}</div>
              </section>
            </Fragment>
          ))}
        </div>
      )}
    </aside>
  );
}

const MIN_PANE = 90;

/**
 * The divider between two stacked panes: drag moves height between the pane above and the one
 * below. Like the column splitters it captures the pointer and marks the shell as resizing (so
 * an artifact iframe or the terminal can't swallow the drag), Escape cancels, double-click
 * splits evenly, and ↑/↓ step by 32 px when focused.
 */
function PaneDivider({ stack, index, a, b, wa, wb, onCommit }: { stack: React.RefObject<HTMLDivElement | null>; index: number; a: PanelTab; b: PanelTab; wa: number; wb: number; onCommit: (a: PanelTab, b: PanelTab, wa: number, wb: number) => void }) {
  const drag = useRef<{ y: number; ha: number; h: number; w: number; na: number; nb: number; above: HTMLElement; below: HTMLElement } | null>(null);
  const panes = () => {
    const list = stack.current?.querySelectorAll<HTMLElement>(":scope > .pane");
    return { above: list?.[index - 1], below: list?.[index] };
  };
  const weightsFor = (h: number, w: number, next: number) => [(w * next) / h, (w * (h - next)) / h] as const;
  const finish = (el: HTMLElement, commit: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    el.removeAttribute("data-dragging");
    document.querySelector(".shell")?.classList.remove("shell--resizing", "shell--resizing-y");
    if (commit && (d.na !== wa || d.nb !== wb)) onCommit(a, b, d.na, d.nb);
    else {
      d.above.style.flexGrow = String(wa);
      d.below.style.flexGrow = String(wb);
    }
  };
  const step = (by: number) => {
    const { above, below } = panes();
    if (!above || !below) return;
    const h = above.offsetHeight + below.offsetHeight;
    const next = Math.min(h - MIN_PANE, Math.max(MIN_PANE, above.offsetHeight + by));
    const [na, nb] = weightsFor(h, wa + wb, next);
    onCommit(a, b, na, nb);
  };
  return (
    <div
      className="pane-divider"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t("panel.resizePanes")}
      tabIndex={0}
      onPointerDown={(e) => {
        const { above, below } = panes();
        if (e.button !== 0 || !above || !below) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.setAttribute("data-dragging", "");
        document.querySelector(".shell")?.classList.add("shell--resizing", "shell--resizing-y");
        drag.current = { y: e.clientY, ha: above.offsetHeight, h: above.offsetHeight + below.offsetHeight, w: wa + wb, na: wa, nb: wb, above, below };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const next = Math.min(d.h - MIN_PANE, Math.max(MIN_PANE, d.ha + e.clientY - d.y));
        [d.na, d.nb] = weightsFor(d.h, d.w, next);
        d.above.style.flexGrow = String(d.na);
        d.below.style.flexGrow = String(d.nb);
      }}
      onPointerUp={(e) => finish(e.currentTarget, true)}
      onPointerCancel={(e) => finish(e.currentTarget, false)}
      onLostPointerCapture={(e) => finish(e.currentTarget, true)}
      onDoubleClick={() => onCommit(a, b, 1, 1)}
      onKeyDown={(e) => {
        if (drag.current) {
          if (e.key === "Escape") finish(e.currentTarget, false);
          return;
        }
        const by = e.shiftKey ? 96 : 32;
        if (e.key === "ArrowUp") step(-by);
        else if (e.key === "ArrowDown") step(by);
        else return;
        e.preventDefault();
      }}
    />
  );
}
