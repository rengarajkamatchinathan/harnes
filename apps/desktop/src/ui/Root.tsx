import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { layoutFor, RAIL_W, ShellContext, useWindowWidth, workspaceLayout, type ShellState } from "./shell";
import { applyAppearance, Banner, Button, Card, Dialog, Icon, Input } from "@genie/ui";
import { GenieMark } from "./GenieMark";
import { t } from "../i18n";
import { preloadOnIdle } from "../markdown/markdown";
import { useApp } from "./context";
import { Sidebar } from "./Sidebar";
import { ChatView } from "./chat/ChatView";
import { PANEL_ICON, RightPanel, activeTab, dockState, openTabs, togglePanelTab } from "./panel/RightPanel";
import { DetailsPane } from "./panel/DetailsPane";
import { WindowControls } from "./WindowControls";
import { SettingsPage } from "./settings/SettingsPage";
import { stepZoom } from "./settings/schema";
import { FirstRun } from "./FirstRun";
import { ProjectsView } from "./ProjectPage";
import { ArtifactsPage } from "./ArtifactsPage";
import { ArtifactWorkspace } from "./workspace/ArtifactWorkspace";
import { ConnectorsPage } from "./connectors/ConnectorsPage";
import { CodeProjectPage } from "./code/CodeProjectPage";
import { EnvironmentDialogs } from "./code/Environments";
import { MASCOT_KEY, toggledMascot } from "./code/mascots";
import { HandoffView, useHandoffImport } from "./Handoff";
import { isTypingTarget, prefersReducedMotion } from "./keys";
import { ConfirmHost } from "./confirm";

/** Sidebar slide; app.css uses the same duration and curve for the sidebar itself. */
const SIDEBAR_MS = 200;
const SIDEBAR_EASE = "cubic-bezier(0.2, 0, 0, 1)";

export function Root() {
  const app = useApp();
  const { appearance } = app.ui;

  useEffect(() => applyAppearance(appearance), [appearance]);
  // Settings → Appearance: whole-window zoom (native webview zoom) and code block wrapping.
  const { zoom, codeWrap } = app.ui;
  useEffect(() => {
    void app.platform.setZoom(zoom).catch(() => {});
  }, [app.platform, zoom]);
  useEffect(() => {
    document.documentElement.toggleAttribute("data-code-wrap", codeWrap);
  }, [codeWrap]);
  // ⌘= / ⌘- / ⌘0 (Ctrl elsewhere) zoom the window, the same setting as Appearance → Zoom.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The Browser tab zooms its page with the same keys and marks the event handled.
      if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey) return;
      const step = e.key === "=" || e.key === "+" ? 1 : e.key === "-" ? -1 : e.key === "0" ? 0 : null;
      if (step === null) return;
      e.preventDefault();
      app.setUi({ zoom: step === 0 ? 1 : stepZoom(app.ui.zoom, step) });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [app]);
  // The native title bar follows the OS theme unless told otherwise; match the app's choice
  // ("system" hands it back to the OS, which is also what the page follows then).
  useEffect(() => {
    void app.platform.setWindowTheme(appearance.theme === "system" ? null : appearance.theme).catch(() => {});
  }, [app.platform, appearance.theme]);
  // macOS draws its window buttons over our title-bar strip (Overlay title bar), so CSS
  // leaves room for them there only.
  useEffect(() => {
    if (app.info?.os && app.info.os !== "mock") document.documentElement.dataset.os = app.info.os;
  }, [app.info?.os]);
  useEffect(() => preloadOnIdle(document.documentElement.dataset.theme === "dark"), []);
  // The page frame must never scroll: WebKit scrolls overflow:hidden ancestors to reveal a
  // focused or growing element, which slid the whole UI under the title bar while streaming.
  useEffect(() => {
    const frame = (el: EventTarget | null) => el === document || (el instanceof HTMLElement && el.matches("html, body, #root, .shell, .main, .sidebar, .chat, .panel"));
    const onScroll = (e: Event) => {
      if (!frame(e.target)) return;
      const el = e.target === document ? document.scrollingElement : (e.target as HTMLElement);
      if (el && (el.scrollTop || el.scrollLeft)) el.scrollTop = el.scrollLeft = 0;
    };
    document.addEventListener("scroll", onScroll, true);
    return () => document.removeEventListener("scroll", onScroll, true);
  }, []);

  // Links in rendered Markdown open in the Browser tab when "Open links in built-in browser"
  // is on and a session is open (t47), else in the system browser (always with Cmd/Ctrl);
  // code blocks copy (05 §2.2).
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      const preview = el.closest<HTMLElement>("[data-preview]");
      if (preview && app.ui.activeSession) {
        e.preventDefault();
        app.openFile(app.ui.activeSession, preview.dataset.preview!);
        return;
      }
      const link = el.closest<HTMLElement>("[data-href]");
      if (link) {
        e.preventDefault();
        const href = link.dataset.href!;
        const external = () => void app.platform.openExternal(href).catch(() => {});
        const sid = app.ui.activeSession;
        if (href.startsWith("genie://")) app.openDeepLink(href);
        else if (sid && !app.ui.browserLinkAsked && /^https?:\/\//i.test(href) && !(e.metaKey || e.ctrlKey)) {
          // The first outside link asks where links should open (t47).
          app.askLinks(sid, href);
        } else if (sid && app.ui.browserOpenLinks && /^https?:\/\//i.test(href) && !(e.metaKey || e.ctrlKey)) {
          app.setUi({ panelOpen: true, panelTab: "browser" });
          // No browser installed, or the daemon refused: fall back to the system browser.
          void app.client.browser.tab.new({ session_id: sid, url: href }).catch(external);
        } else external();
        return;
      }
      const run = el.closest<HTMLElement>(".code-run");
      if (run) {
        const sid = app.ui.activeSession;
        if (sid) void app.runInTerminal(sid, decodeURIComponent(run.dataset.run ?? "")).catch((err: unknown) => app.toast({ title: app.describeError(err), tone: "danger" }));
        return;
      }
      const copy = el.closest<HTMLElement>(".code-copy");
      if (copy) {
        void navigator.clipboard?.writeText(decodeURIComponent(copy.dataset.copy ?? "")).then(() => {
          // Icon buttons flash a check; text buttons say "Copied".
          if (copy.classList.contains("code-copy--icon")) {
            copy.classList.add("is-copied");
            setTimeout(() => copy.classList.remove("is-copied"), 1200);
            return;
          }
          // Only the label changes, so a button with an icon keeps it.
          const label = copy.querySelector("span") ?? copy;
          label.textContent = t("chat.copied");
          setTimeout(() => (label.textContent = t("chat.copy")), 1200);
        });
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [app]);

  if (!app.stateLoaded) return <Splash text={t("conn.connecting")} />;
  const st = app.status;
  if (st.state === "failed")
    return (
      <Center>
        <Card>
          <h2 style={{ marginTop: 0 }}>{t("conn.failed")}</h2>
          <p className="muted">{st.detail}</p>
          <div className="row">
            <Button variant="primary" icon="refresh" onClick={() => void app.platform.retry()}>
              {t("conn.retry")}
            </Button>
            <Button onClick={() => app.openDeepLink("genie://settings/developer")}>{t("conn.openLogs")}</Button>
          </div>
        </Card>
      </Center>
    );
  if (st.state === "busy_updating") return <Splash text={t("conn.busy", { n: st.running ?? 0 })} />;
  if (st.locked) return <Unlock />;
  if (st.storage && !app.storageDismissed) return <StorageProblemScreen />;
  const ready = st.state === "ready" || st.state === "degraded";
  if (!ready && !app.models.length && !app.sessions.size) return <Splash text={st.state === "starting" ? t("conn.starting") : st.state === "restarting" ? t("conn.restarting") : t("conn.connecting")} />;
  if (!app.ui.firstRunDone) return <FirstRun />;
  return <Shell />;
}

function Shell() {
  const app = useApp();
  const { ui, status } = app;
  const width = useWindowWidth();
  const handoffImport = useHandoffImport(app);
  useEffect(() => {
    app.pickHandoffFile = handoffImport.open;
    return () => {
      app.pickHandoffFile = null;
    };
  }, [app, handoffImport.open]);
  // A Docs/Slides/Sheets chat on a wide window: chat on the left, the editor filling the rest.
  const workspace = ui.view === "main" && workspaceLayout(width, app.workspaceKind(ui.activeSession));
  const dock = dockState(ui);
  const panelShown = dock.panelShown && !workspace;
  const detailsShown = dock.detailsShown && !workspace;
  const panelPill = !workspace && ui.view !== "project" && ui.view !== "handoff" && ui.view !== "artifacts" && ui.view !== "connectors" && ui.panelOpen && ui.panelMinimized;
  const pillTab = activeTab(ui);
  // A collapsed sidebar is only its icon strip, so it barely shrinks the panel and never forces the drawer.
  const { narrow, overlay, panelWidth, panelMax, sidebarMax } = layoutFor(width, { sidebarWidth: ui.sidebarCollapsed ? RAIL_W : ui.sidebarWidth, panelOpen: panelShown, panelWidth: ui.panelWidth, detailsOpen: detailsShown });
  const [drawerOpen, setDrawer] = useState(false);
  // The drawer is transient: it closes when the layout widens or the user goes somewhere.
  useEffect(() => {
    if (!overlay) setDrawer(false);
  }, [overlay]);
  useEffect(() => setDrawer(false), [ui.activeSession, ui.activeProject, ui.view, ui.mode]);
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);
  // The drawer takes focus when it opens and hands it back when it closes (unless the user has
  // moved on, e.g. a chat opened and focused its composer).
  const drawerReturn = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (drawerOpen) {
      drawerReturn.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const f = requestAnimationFrame(() => document.querySelector<HTMLElement>(".sidebar .nav-row")?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(f);
    }
    const back = drawerReturn.current;
    drawerReturn.current = null;
    const active = document.activeElement;
    if (back?.isConnected && (!active || active === document.body || active.closest(".sidebar"))) back.focus({ preventScroll: true });
  }, [drawerOpen]);
  const toggleSidebar = useCallback(() => {
    if (overlay) setDrawer((o) => !o);
    else app.setUi({ sidebarCollapsed: !app.ui.sidebarCollapsed });
  }, [app, overlay]);
  // Collapse/expand without re-laying out the window on every frame: the grid takes its final
  // columns at once, then the main column slides from where it was (FLIP) while the sidebar
  // slides by transform (app.css). Page headers keep their own toggle until the sidebar's has
  // slid in, so the button under the pointer is always there.
  const mainRef = useRef<HTMLElement>(null);
  const [expanding, setExpanding] = useState(false);
  const wasCollapsed = useRef(ui.sidebarCollapsed);
  useLayoutEffect(() => {
    const was = wasCollapsed.current;
    wasCollapsed.current = ui.sidebarCollapsed;
    const main = mainRef.current;
    if (was === ui.sidebarCollapsed || overlay || !main || typeof main.animate !== "function" || prefersReducedMotion()) return;
    // The collapsed sidebar keeps a RAIL_W icon strip, so the main column moves by the difference.
    const by = (ui.sidebarCollapsed ? 1 : -1) * (ui.sidebarWidth - RAIL_W);
    const anim = main.animate([{ transform: `translateX(${by}px)` }, { transform: "translateX(0)" }], { duration: SIDEBAR_MS, easing: SIDEBAR_EASE });
    if (ui.sidebarCollapsed) return;
    setExpanding(true);
    const done = () => setExpanding(false);
    anim.finished.then(done, done);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ui.sidebarCollapsed]);
  // Back/forward: Alt+←/→ and the mouse's back/forward buttons, like a browser.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.defaultPrevented || isTypingTarget(e.target)) return;
      if (e.key === "ArrowLeft" && app.canGoBack) (e.preventDefault(), app.goBack());
      else if (e.key === "ArrowRight" && app.canGoForward) (e.preventDefault(), app.goForward());
    };
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3 && app.canGoBack) (e.preventDefault(), app.goBack());
      else if (e.button === 4 && app.canGoForward) (e.preventDefault(), app.goForward());
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouse);
    };
  }, [app]);
  // Panel-tab shortcuts: Cmd/Ctrl+Shift+B shows or hides the Browser tab (t47); Code adds Changes, Files, Terminal, Side chat (⌘;).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // F8 shows or hides the Code penguin (not in the terminal, where programs may want F-keys).
      if (e.key === MASCOT_KEY && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !(e.target as Element | null)?.closest?.(".xterm")) {
        e.preventDefault();
        app.setUi({ codeMascot: toggledMascot(app.ui.codeMascot, app.ui.codeMascotLast) });
        return;
      }
      // Cmd/Ctrl+Shift+S: Element select in the Browser tab (ticket 47).
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "s" && app.ui.activeSession) {
        e.preventDefault();
        app.setSelectingElement(!app.selectingElement);
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      const code = app.ui.mode === "code";
      // Panel tabs: ⇧⌘B Browser, and in Code ⇧⌘D Changes, ⇧⌘F Files, ⌘J Terminal.
      const tab = e.shiftKey ? (k === "b" ? "browser" : code && k === "d" ? "changes" : code && k === "f" ? "files" : null) : code && k === "j" ? "terminal" : code && k === ";" ? "sidechat" : null;
      if (!tab) return;
      e.preventDefault();
      togglePanelTab(app, tab);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [app]);
  // Settings covers the whole window; what is underneath must not take focus or clicks.
  const settingsOpen = ui.view === "settings";
  const sidebarHidden = overlay ? !drawerOpen : ui.sidebarCollapsed;
  const headerControls = sidebarHidden || (expanding && !overlay);
  const shell = useMemo<ShellState>(() => ({ overlay, narrow, drawerOpen, setDrawer, sidebarHidden, headerControls, toggleSidebar, panelWidth, panelMax, sidebarMax }), [overlay, narrow, drawerOpen, sidebarHidden, headerControls, toggleSidebar, panelWidth, panelMax, sidebarMax]);
  const panelExpanded = panelShown && !!ui.panelMaxed && openTabs(ui).includes(ui.panelMaxed);
  const split = (panelShown || detailsShown) && !narrow && !panelExpanded;
  const dockW = [panelShown && "var(--panel-w)", detailsShown && "300px"].filter(Boolean).join(" + ") || "0px";
  const cls = ["shell", split ? "shell--split" : "", panelExpanded ? "shell--panel-max" : "", overlay ? "shell--overlay" : ui.sidebarCollapsed ? "shell--collapsed" : "", overlay && drawerOpen ? "shell--drawer" : "", narrow ? "shell--narrow" : "", workspace ? "shell--workspace" : ""].filter(Boolean).join(" ");
  return (
    <ShellContext.Provider value={shell}>
    <div className={cls} style={{ ["--sidebar-w" as string]: `${ui.sidebarWidth}px`, ["--panel-w" as string]: `${panelWidth}px`, ["--dock-w" as string]: `calc(${dockW})` }}>
      <div className="sidebar-slot" inert={settingsOpen}>
        <Sidebar hidden={sidebarHidden} rail={!overlay && ui.sidebarCollapsed} />
      </div>
      {overlay && <div className="drawer-scrim" aria-hidden onClick={() => setDrawer(false)} />}
      <main className="main" ref={mainRef} inert={settingsOpen}>
        {status.state === "reconnecting" && (
          <div className="top-banner">
            <Banner tone="warning" icon="refresh">
              {t("conn.reconnecting")}
            </Banner>
          </div>
        )}
        {status.storage && (
          <div className="top-banner">
            <Banner
              tone="danger"
              icon="warning"
              actions={
                <Button size="sm" onClick={() => app.setStorageDismissed(false)}>
                  {t("storage.fix")}
                </Button>
              }
            >
              {t("storage.banner")}
            </Banner>
          </div>
        )}
        {status.state === "degraded" && (
          <div className="top-banner">
            <Banner tone="neutral">{t("conn.degraded")}</Banner>
          </div>
        )}
        {ui.view === "handoff" ? (
          <HandoffView />
        ) : ui.view === "artifacts" ? (
          <ArtifactsPage />
        ) : ui.view === "connectors" ? (
          <ConnectorsPage />
        ) : ui.view === "project" ? (
          <ProjectsView />
        ) : ui.view === "folder" && ui.mode === "code" ? (
          <CodeProjectPage key={ui.codeWorkspace} path={ui.codeWorkspace} />
        ) : workspace && ui.activeSession ? (
          <div className="wsplit">
            <div className="wsplit__chat">
              <ChatView key={ui.activeSession} id={ui.activeSession} />
            </div>
            <ArtifactWorkspace key={`ws:${ui.activeSession}`} sessionId={ui.activeSession} />
          </div>
        ) : (
          <ChatView key={ui.activeSession ?? "new"} id={ui.activeSession} />
        )}
      </main>
      {(panelShown || detailsShown) && (
        <div className="dock" inert={settingsOpen}>
          {panelShown && <RightPanel />}
          {detailsShown && <DetailsPane />}
        </div>
      )}
      <WindowControls />
      {panelPill && (
        <button className="panel-pill" onClick={() => app.setUi({ panelMinimized: false })} title={t("panel.restore")}>
          <Icon name={pillTab ? PANEL_ICON[pillTab] : "panel"} size={14} />
          <span>{pillTab ? t(`panel.${pillTab}` as Parameters<typeof t>[0]) : t("panel.show")}</span>
          <Icon name="chevronLeft" size={12} />
        </button>
      )}
      <Dialog
        open={!!app.linkAsk}
        title={t("browser.linkAskTitle")}
        onClose={() => app.answerLinks(null)}
        footer={
          <>
            <Button onClick={() => app.answerLinks(false)}>{t("browser.linkAskSystem")}</Button>
            <Button variant="primary" icon="globe" onClick={() => app.answerLinks(true)}>
              {t("browser.linkAskPane")}
            </Button>
          </>
        }
      >
        <p>{t("browser.linkAskBody")}</p>
        {app.linkAsk && <p className="muted link-ask__url">{app.linkAsk.href}</p>}
      </Dialog>
      {ui.view === "settings" && <SettingsPage />}
      <EnvironmentDialogs />
      <ConfirmHost />
      <Toasts />
      {handoffImport.input}
    </div>
    </ShellContext.Provider>
  );
}

function Toasts() {
  const app = useApp();
  if (!app.toasts.length) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {app.toasts.map((toast) => (
        <div key={toast.id} className={`toast toast--${toast.tone}`}>
          <div className="toast__body">
            <strong>{toast.title}</strong>
            {toast.body && <div className="muted">{toast.body}</div>}
          </div>
          {toast.link && (
            <Button size="sm" onClick={() => (app.openDeepLink(toast.link!), app.dismissToast(toast.id))}>
              {t("common.open")}
            </Button>
          )}
          {toast.action && (
            <Button size="sm" onClick={() => (toast.action!.run(), app.dismissToast(toast.id))}>
              {toast.action.label}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => app.dismissToast(toast.id)} aria-label={t("common.close")}>
            ×
          </Button>
        </div>
      ))}
    </div>
  );
}

function Unlock() {
  const app = useApp();
  const [pass, setPass] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await app.client.secrets.unlock({ passphrase: pass });
      if (!r.ok) setErr(t("unlock.wrong"));
      else {
        app.markUnlocked();
      }
    } catch (e) {
      setErr(app.describeError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Center>
      <Card>
        <h2 style={{ marginTop: 0 }}>{t("unlock.title")}</h2>
        <p className="muted">{t("unlock.body")}</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="stack"
        >
          <Input type="password" aria-label={t("unlock.passphrase")} value={pass} onChange={(e) => setPass(e.target.value)} autoFocus />
          {err && <div className="error-text">{err}</div>}
          <Button type="submit" variant="primary" disabled={!pass || busy}>
            {t("unlock.submit")}
          </Button>
        </form>
      </Card>
    </Center>
  );
}

/** The engine runs without its database (04 §2): say so before anything else, and offer
 *  the recovery key, a fresh start (old files set aside, never deleted) or going on
 *  unsaved. Both fixes restart the engine; the relay reconnects by itself. */
function StorageProblemScreen() {
  const app = useApp();
  const problem = app.status.storage!;
  const keyMissing = problem.reason === "key_missing";
  const [key, setKey] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmFresh, setConfirmFresh] = useState(false);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      await f();
    } catch (e) {
      setErr(app.describeError(e));
      setBusy(false);
    }
  };
  if (busy && !err) return <Splash text={t("storage.restarting")} />;
  return (
    <Center>
      <Card>
        <h2 style={{ marginTop: 0 }}>{t("storage.title")}</h2>
        <p className="muted">{keyMissing ? t("storage.keyMissing") : t("storage.openFailed", { detail: problem.detail })}</p>
        {keyMissing && problem.recovery_available && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => app.client.storage.recover({ recovery_key: key }));
            }}
            className="stack"
          >
            <Input aria-label={t("storage.recoveryLabel")} placeholder="XXXX-XXXX-…" value={key} onChange={(e) => setKey(e.target.value)} autoFocus />
            <Button type="submit" variant="primary" disabled={!key.trim() || busy}>
              {t("storage.recover")}
            </Button>
          </form>
        )}
        {err && <div className="error-text">{err}</div>}
        {confirmFresh ? (
          <div className="stack">
            <p>{t("storage.startFreshConfirm")}</p>
            <div className="row">
              <Button variant="danger" disabled={busy} onClick={() => void run(() => app.client.storage.start_fresh())}>
                {t("storage.startFreshYes")}
              </Button>
              <Button variant="ghost" onClick={() => setConfirmFresh(false)}>
                {t("common.cancel")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="row">
            {keyMissing && <Button onClick={() => setConfirmFresh(true)}>{t("storage.startFresh")}</Button>}
            <Button variant="ghost" onClick={() => app.setStorageDismissed(true)}>
              {t("storage.continue")}
            </Button>
            <Button variant="ghost" onClick={() => (app.setStorageDismissed(true), app.openDeepLink("genie://settings/developer"))}>
              {t("conn.openLogs")}
            </Button>
          </div>
        )}
      </Card>
    </Center>
  );
}

export function Splash({ text }: { text: string }) {
  return (
    <Center>
      <div className="row" role="status">
        <GenieMark size={28} state="thinking" />
        <span>{text}</span>
      </div>
    </Center>
  );
}

function Center({ children }: { children: ReactNode }) {
  return <div className="center-screen">{children}</div>;
}
