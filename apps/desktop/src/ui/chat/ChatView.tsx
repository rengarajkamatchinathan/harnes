// Main column (05 §2.2, §3.2, D54): header (title menu, right-panel buttons), greeting hero or
// Code folder card when empty, banners, transcript, ask cards, composer with model footer.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Mode, ProjectInfo } from "@genie/protocol";
import { Banner, Button, Dialog, Icon, IconButton, Input, Menu, SearchMenu, type IconName, type MenuItem } from "@genie/ui";
import { t, type MsgKey } from "../../i18n";
import type { ArtifactKind } from "../../state/app";
import { drivenElsewhere } from "../../state/sessionModel";
import type { MessageView } from "../../state/sessionModel";
import { useApp, useSession } from "../context";
import { AgentsChip } from "./AgentsChip";
import { AskCard } from "./AskCard";
import { LastReplyQuestions } from "./QuestionStepper";
import { BrowserMiniSlot } from "../panel/BrowserMini";
import { Composer, ModelPicker } from "./Composer";
import { SessionUsage } from "./Usage";
import { ContextBanner } from "./ContextMeter";
import { CodeProjectPicker, folderName, MoveToProject, NewProject, TitlebarControls } from "../Sidebar";
import { ShareHandoff } from "../Handoff";
import { GenieMark } from "../GenieMark";
import { CodeMascot } from "../code/CodeMascot";
import { ComposerMascot } from "../code/ComposerMascot";
import { NO_MASCOT } from "../code/mascots";
import { useShell } from "../shell";
import { DockToggles } from "../panel/RightPanel";
import { ChatBackground } from "../ChatBackground";
import { FlipWords } from "../Effects";
import { LOCAL_ENV } from "../../state/environments";
import { Transcript } from "./Transcript";
import { RewindDialog, WorktreeFooter } from "../code/CodeExtras";
import { TrustFlow, trustStep, workspaceMissing, type TrustStep } from "../code/NewCodeSession";
import { EnvironmentMenu, EnvironmentStatus } from "../code/Environments";
import { copyText } from "../copy";
import { Loading } from "../Loading";

const MODES: Mode[] = ["default", "accept_edits", "plan", "bypass"];
/** Permission modes: an icon and a one-line description each, in both mode menus. */
const MODE_ICON: Record<Mode, IconName> = { default: "shield", accept_edits: "edit", plan: "list", bypass: "warning", unknown: "shield" };
const modeItems = (current: Mode, pick: (m: Mode) => void): MenuItem[] =>
  MODES.map((md) => ({ id: md, label: t(`code.mode.${md}` as Parameters<typeof t>[0]), icon: MODE_ICON[md], hint: t(`code.modeHint.${md}` as Parameters<typeof t>[0]), checked: current === md, danger: md === "bypass", onSelect: () => pick(md) }));
function ModeButton({ mode, ...p }: { mode: Mode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button className={`textbtn composer-chip composer-chip--mode is-${mode}`} aria-label={t("code.mode")} {...p}>
      <Icon name={MODE_ICON[mode]} size={14} />
      <span className="composer-foot__label">{t(`code.mode.${mode}` as Parameters<typeof t>[0])}</span>
      <Icon name="chevronDown" size={12} />
    </button>
  );
}

export function ChatView({ id }: { id: string | null }) {
  if (!id) return <EmptyChat />;
  return <SessionView id={id} />;
}

/** Time-of-day greeting for the empty chat (pure, for tests). */
export function greeting(name: string, now: Date = new Date()): string {
  const h = now.getHours();
  const key = h >= 5 && h < 12 ? "greeting.morning" : h >= 12 && h < 17 ? "greeting.afternoon" : h >= 17 && h < 23 ? "greeting.evening" : "greeting.late";
  const n = name.trim();
  const base = t(key);
  if (!n) return key === "greeting.late" ? `${base}?` : base;
  return key === "greeting.late" ? `${base}, ${n}?` : `${base}, ${n}`;
}

/** Top strip of the main column: drag region, title, right-side panel buttons. */
function Header({ children, right, panels = true }: { children?: ReactNode; right?: ReactNode; panels?: boolean }) {
  const shell = useShell();
  return (
    <header className={`chat__header ${shell.headerControls ? "chat__header--collapsed" : ""}`} data-tauri-drag-region>
      {shell.headerControls && <TitlebarControls />}
      {children}
      <span className="grow" data-tauri-drag-region />
      {right}
      {/* The top bar's toggles (details, panes): the strip spans the docked columns too. */}
      {panels && <DockToggles labels />}
    </header>
  );
}

function EmptyChat() {
  const app = useApp();
  // Nothing to talk to until some connected provider offers a model (Ollama is "ready"
  // with no key, so provider status alone isn't enough).
  const noProvider = app.providers.length > 0 && !app.usableModels.length;
  return app.ui.mode === "code" ? <EmptyCode noProvider={noProvider} /> : <EmptyHero noProvider={noProvider} />;
}

function EmptyHero({ noProvider }: { noProvider: boolean }) {
  const app = useApp();
  const [seed, setSeed] = useState<{ text: string; n: number } | undefined>();
  const project = app.projects.find((p) => p.project_id === app.ui.activeProject);
  const [creating, setCreating] = useState(false);
  const ideas = ["chat.idea.brief", "chat.idea.plan", "chat.idea.code"] as const;
  const ideaIcon: IconName[] = ["file", "clock", "code"];
  return (
    <div className="chat">
      <ChatBackground screen="chatHome" />
      <Header
        panels={false}
        right={
          <IconButton
            icon="ghost"
            size="sm"
            className={app.ui.incognito ? "is-on" : ""}
            aria-pressed={app.ui.incognito}
            label={t("sidebar.incognito")}
            onClick={() => app.setUi({ incognito: !app.ui.incognito })}
          />
        }
      />
      <div className="hero">
        <div className="hero__inner">
          <h1 className="hero__title">
            <span className="hero__mark" aria-hidden>
              {app.ui.incognito ? <Icon name="ghost" size={30} /> : <GenieMark size={36} />}
            </span>
            {app.ui.incognito ? t("sidebar.incognito") : greeting(app.userName)}
          </h1>
          {app.ui.incognito ? (
            <p className="muted hero__sub">{t("chat.incognitoBanner")}</p>
          ) : (
            <p className="hero__sub hero__flip">
              <FlipWords prefix={t("hero.flipPrefix")} words={t("hero.flipWords").split("|")} />
            </p>
          )}
          <div className="hero__composer">
            <BrowserMiniSlot sessionId={null} />
            <Composer
              layout="hero"
              store={null}
              seed={seed}
              placeholder={project ? t("composer.placeholderProject", { name: project.name }) : t("composer.placeholderEmpty")}
              onCreate={async () => {
                const id = await app.createSession({ kind: "chat", projectId: app.ui.activeProject });
                const s = app.session(id);
                await waitLoaded(s);
                return s;
              }}
            />
            {/* Under the box, like the reference: project on the left, model + effort on the right. */}
            <div className="composer-foot hero__foot">
              <ProjectSearchMenu
                current={project?.project_id ?? null}
                onNew={() => setCreating(true)}
                trigger={(p) => (
                  <button className={`textbtn composer-foot__item ${project ? "is-set" : ""}`} title={project ? t("chat.inProject", { name: project.name }) : t("chat.pickProject")} {...p}>
                    {project && <Icon name="folder" size={14} />}
                    <span className="projpill__name">{project?.name ?? t("chat.projectOrFolder")}</span>
                    <Icon name="chevronDown" size={12} />
                  </button>
                )}
              />
              <span className="grow" />
              <ModelPicker store={null} placement="down" />
            </div>
          </div>
          {noProvider ? (
            <div className="hero__ideas">
              <Button variant="primary" onClick={() => app.openDeepLink("genie://settings/providers")}>
                {t("chat.addProvider")}
              </Button>
            </div>
          ) : (
            <div className="hero__ideas">
              <div className="hero__ideas-title">{t("chat.ideas")}</div>
              {ideas.map((k, i) => (
                <button key={k} className="idea" onClick={() => setSeed({ text: t(k), n: (seed?.n ?? 0) + 1 })}>
                  <span className="idea__icon">
                    <Icon name={ideaIcon[i]} />
                  </span>
                  {t(k)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {creating && <NewProject stay onClose={() => setCreating(false)} />}
    </div>
  );
}

/** How many projects the picker lists before anything is typed. */
const RECENT_PROJECTS = 5;

/**
 * The new-chat "Project or folder" picker (Claude-style): search, recent projects (those with the
 * latest chats), "New project", and "Add folder", which starts a Code session in that folder.
 */
function ProjectSearchMenu({ current, onNew, trigger }: { current: string | null; onNew: () => void; trigger: Parameters<typeof SearchMenu>[0]["trigger"] }) {
  const app = useApp();
  const [sort, setSort] = useState<"recent" | "name">("recent");
  // Most recent chat per project.
  const last = new Map<string, string>();
  for (const s of app.sessions.values()) {
    if (s.kind !== "chat" || s.archived || !s.project_id) continue;
    if ((last.get(s.project_id) ?? "") < s.updated_at) last.set(s.project_id, s.updated_at);
  }
  const byName = (a: ProjectInfo, b: ProjectInfo) => a.name.localeCompare(b.name);
  const all = [...app.projects].sort(sort === "name" ? byName : (a, b) => (last.get(b.project_id) ?? "").localeCompare(last.get(a.project_id) ?? "") || byName(a, b));
  const item = (p: ProjectInfo): MenuItem => ({ id: p.project_id, label: p.name, icon: "folder", checked: p.project_id === current, onSelect: () => app.setUi({ activeProject: p.project_id }) });
  const recentList = all.filter((p) => last.has(p.project_id) || p.project_id === current).slice(0, RECENT_PROJECTS);
  const addFolder = () =>
    void app.platform.pickFolder(t("code.folder")).then(
      (p) => {
        if (!p) return;
        // The OS picker chose a folder on this computer.
        app.addRecentWorkspace(p, LOCAL_ENV);
        app.setUi({ mode: "code", codeEnvironment: LOCAL_ENV, codeWorkspace: p, activeSession: null, view: "main" });
      },
      () => {},
    );
  return (
    <SearchMenu
      label={t("chat.projectOrFolder")}
      placeholder={t("picker.searchProjects")}
      items={all.map(item)}
      recent={recentList.map(item)}
      empty={t("picker.noRecent")}
      noMatch={t("picker.noMatch")}
      filterLabel={t("picker.sort")}
      filter={[
        { id: "recent", label: t("picker.sortRecent"), checked: sort === "recent", onSelect: () => setSort("recent") },
        { id: "name", label: t("picker.sortName"), checked: sort === "name", onSelect: () => setSort("name") },
      ]}
      actions={[
        ...(current ? [{ id: "none", label: t("row.noProject"), icon: "x" as const, onSelect: () => app.setUi({ activeProject: null }) }] : []),
        { id: "new", label: t("sidebar.newProject"), icon: "plus", keepFocus: true, onSelect: onNew },
        { id: "folder", label: t("picker.addFolder"), icon: "folderPlus", onSelect: addFolder },
      ]}
      trigger={trigger}
    />
  );
}

/** Code mode, nothing open: pick a project in the centre ("No project" by default), describe the task below (05 §3.1). */
function EmptyCode({ noProvider }: { noProvider: boolean }) {
  const app = useApp();
  // Shared with the sidebar's project switcher.
  const path = app.ui.codeWorkspace;
  // Sending with a folder already picked only asks what is still open for it (trust on
  // first open, definition approvals), then starts the session and sends the message.
  const [ask, setAsk] = useState<{ path: string; step: Exclude<TrustStep, { step: "none" }>; done: (go: boolean) => void } | null>(null);
  // A folder that was moved or deleted is flagged as soon as it is picked or shown (and
  // again when the window regains focus, in case it was put back), not after a prompt.
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let live = true;
    if (!path) return setMissing(false);
    const check = () => void workspaceMissing(app, path).then((m) => live && setMissing(m));
    check();
    window.addEventListener("focus", check);
    return () => {
      live = false;
      window.removeEventListener("focus", check);
    };
  }, [app, path]);
  const pick = () =>
    void app.pickFolderIn(app.ui.codeEnvironment, t("code.folder")).then(
      (p) => {
        if (!p) return;
        app.addRecentWorkspace(p);
        app.setUi({ codeWorkspace: p });
      },
      () => {},
    );
  const envId = app.ui.codeEnvironment;
  const [worktree, setWorktree] = useState(false);
  return (
    <div className="chat">
      <ChatBackground screen="codeHome" />
      {/* Terminal, files, diff and browser need a session; their toggles appear once it exists. */}
      <Header panels={false}>
        <span className="chat__title chat__title--muted">{t("sidebar.newSession")}</span>
      </Header>
      <div className="hero hero--code">
        <div className="folder-card">
          <span className="folder-card__mark folder-card__mark--kit" aria-hidden>
            <CodeMascot id={app.ui.codeMascot} />
          </span>
          <div className="folder-card__box folder-card__box--picker">
            <CodeProjectPicker app={app} variant="card" />
          </div>
          <EnvironmentStatus app={app} />
          {missing && (
            <div className="folder-card__box folder-card__missing" role="alert">
              <div className="folder-card__missing-head">
                <Icon name="warning" size={15} />
                <span>{t("code.folderMissing", { name: folderName(path) })}</span>
              </div>
              <div className="folder-card__missing-path" title={path}>
                {path}
              </div>
              <div className="folder-card__missing-actions">
                <Button size="sm" icon="folder" onClick={pick}>
                  {t("code.folderMissingPick")}
                </Button>
                <Button size="sm" variant="ghost" icon="x" onClick={() => app.removeWorkspace(path)}>
                  {t("code.removeProject")}
                </Button>
              </div>
            </div>
          )}
          <div className="folder-card__box">
            {noProvider && (
              <button className="folder-card__row" onClick={() => app.openDeepLink("genie://settings/providers")}>
                <Icon name="plug" />
                <span className="folder-card__label">{t("code.suggest.provider")}</span>
                <span className="folder-card__hint">{t("code.suggest.providerHint")}</span>
              </button>
            )}
            <button className="folder-card__row" onClick={pick}>
              <Icon name="folder" />
              <span className="folder-card__label">{t("code.suggest.folder")}</span>
              <span className="folder-card__hint">{t("code.suggest.folderHint")}</span>
            </button>
            <button className="folder-card__row" onClick={() => app.pickHandoffFile?.()}>
              <Icon name="terminal" />
              <span className="folder-card__label">{t("code.suggest.handoff")}</span>
            </button>
          </div>
        </div>
      </div>
      <div className="chat__bottom">
        <BrowserMiniSlot sessionId={null} />
        <Composer
          store={null}
          placeholder={t("code.placeholder")}
          onCreate={async () => {
            if (path && (await workspaceMissing(app, path))) {
              setMissing(true);
              throw new Error(t("code.folderMissingSend", { path }));
            }
            if (path) {
              // First open of a folder: the trust question (D43). Closing it keeps the draft.
              const step = await trustStep(app, path, envId);
              if (step.step !== "none") {
                const go = await new Promise<boolean>((done) => setAsk({ path, step, done }));
                setAsk(null);
                if (!go) return null;
              }
            }
            const id = await app.createSession({ kind: "code", workspacePath: path || undefined, worktree: worktree && !!path, environment: envId });
            if (app.ui.codeMode !== "default") await app.client.session.update({ session_id: id, mode: app.ui.codeMode }).catch(() => {});
            const s = app.session(id);
            await waitLoaded(s);
            return s;
          }}
        />
        <div className="composer-foot">
          <EnvironmentMenu app={app} />
          <CodeProjectPicker app={app} variant="inline" />
          <label className={`composer-foot__item composer-foot__check composer-chip${worktree ? " is-on" : ""}`} title={t("code.worktree")}>
            <Icon name="branch" size={14} />
            <input type="checkbox" checked={worktree} disabled={!path} onChange={(e) => setWorktree(e.target.checked)} />
            <span className="composer-foot__label">{t("code.worktreeShort")}</span>
          </label>
          <span className="grow" />
          <ModelPicker store={null} />
          <Menu
            label={t("code.mode")}
            placement="up"
            align="right"
            items={modeItems(app.ui.codeMode, (md) => app.setUi({ codeMode: md }))}
            trigger={(p) => <ModeButton mode={app.ui.codeMode} {...p} />}
          />
        </div>
      </div>
      {ask && <TrustFlow path={ask.path} initial={ask.step} onDone={ask.done} envId={envId} />}
    </div>
  );
}

function waitLoaded(s: { loading: boolean; subscribe: (f: () => void) => () => void }): Promise<void> {
  if (!s.loading) return Promise.resolve();
  return new Promise((resolve) => {
    const off = s.subscribe(() => {
      if (!s.loading) {
        off();
        resolve();
      }
    });
    setTimeout(resolve, 5000);
  });
}

function SessionView({ id }: { id: string }) {
  const app = useApp();
  const store = useSession(id)!;
  const m = store.model;
  const info = m.info;
  const code = info?.kind === "code";
  const [rewind, setRewind] = useState<MessageView | null>(null);
  const [now, setNow] = useState(Date.now());
  const wsKind = app.workspaceKind(id);
  const [seed, setSeed] = useState<{ text: string; n: number } | undefined>();
  const elsewhere = drivenElsewhere(m, app.selfId);

  // Retry countdown.
  useEffect(() => {
    if (!m.retry) return;
    const h = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(h);
  }, [m.retry]);
  // Open the artifact panel as soon as an artifact appears (D28) — only for a *new* one: what a
  // chat already had when it was opened (or finished loading) is the baseline, so switching
  // back to a chat never re-opens a panel the user closed.
  const seenArtifacts = useRef<number | null>(null);
  useEffect(() => {
    if (store.loading) return;
    const n = m.artifacts.length;
    const before = seenArtifacts.current;
    seenArtifacts.current = n;
    if (before !== null && n > before && !code) app.setUi({ panelOpen: true, panelTab: "artifact" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.artifacts.length, store.loading]);
  // Show the Browser tab when Genie starts browsing (not for browsing that was already in the
  // history), and whenever it needs the user there (hand-off, approval) (05 §9).
  const browsing = m.browser.actions.length > 0;
  const browserCtl = m.browser.control?.control;
  const needsUser = browserCtl === "handoff" || browserCtl === "waiting_for_approval";
  const wasBrowsing = useRef<boolean | null>(null);
  useEffect(() => {
    if (store.loading) return;
    const before = wasBrowsing.current;
    wasBrowsing.current = browsing;
    if (needsUser || (before === false && browsing)) app.setUi({ panelOpen: true, panelTab: "browser" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browsing, needsUser, store.loading]);

  // The title menu offers what the sidebar row's ··· menu does, so the same chat has one set of actions.
  const summary = app.sessions.get(id);
  const [dialog, setDialog] = useState<null | "rename" | "move" | "share" | "delete">(null);
  const [newTitle, setNewTitle] = useState("");
  const fail = (e: unknown) => app.toast({ title: app.describeError(e), tone: "danger" });
  const exportAs = async (format: "markdown" | "json") => {
    try {
      const r = await app.client.session.export({ session_id: id, format });
      const name = `${(info?.title ?? "chat").slice(0, 60)}.${format === "markdown" ? "md" : "json"}`;
      const path = await app.platform.saveFile(name, { text: r.text ?? "" });
      app.toast({ title: t("row.exported", { path }), tone: "success" });
    } catch (e) {
      fail(e);
    }
  };
  const asks = [...m.asks.values()];
  const statusText =
    // Running and compacting show in the transcript's turn indicator; the header only flags waits.
    m.status === "awaiting_ask" ? t("chat.statusAsk") : m.status === "paused" ? t("chat.statusPaused") : null;

  return (
    <div className="chat">
      <ChatBackground screen={code ? "codeSession" : "chatSession"} />
      <Header
        right={
          statusText && (
            <span className="row muted header-status" role="status">
              <Icon name="hand" size={14} /> {statusText}
            </span>
          )
        }
      >
        {
          <Menu
            label={t("chat.options")}
            items={[
              { id: "pin", label: info?.pinned ? t("row.unpin") : t("row.pin"), onSelect: () => void app.client.session.update({ session_id: id, pinned: !info?.pinned }).catch(fail) },
              { id: "rename", label: t("row.rename"), onSelect: () => (setNewTitle(info?.title ?? ""), setDialog("rename")) },
              ...(!code && summary ? [{ id: "move", label: t("row.moveToProject"), onSelect: () => setDialog("move") }] : []),
              {
                id: "export",
                label: t("row.export"),
                separatorBefore: true,
                submenu: [
                  { id: "md", label: t("row.exportMd"), onSelect: () => void exportAs("markdown") },
                  { id: "json", label: t("row.exportJson"), onSelect: () => void exportAs("json") },
                ],
              },
              ...(summary ? [{ id: "handoff", label: t("handoff.share"), onSelect: () => setDialog("share") }] : []),
              ...(code ? [{ id: "archive", label: t("row.archive"), separatorBefore: true, onSelect: () => void app.client.session.update({ session_id: id, archived: true }).catch(fail) }] : []),
              { id: "delete", label: t("row.delete"), danger: true, separatorBefore: !code, onSelect: () => setDialog("delete") },
            ]}
            trigger={(p) => (
              <button className="titlebtn" title={code ? (info?.workspace_id ?? undefined) : undefined} {...p}>
                <h1 className="chat__title">{info?.title || firstPrompt(m.messages) || (code ? folderName(info?.workspace_id ?? "") || t("code.repo") : t("sidebar.untitled"))}</h1>
                <Icon name="chevronDown" size={14} />
              </button>
            )}
          />
        }
      </Header>
      {dialog === "move" && summary && <MoveToProject s={summary} onClose={() => setDialog(null)} />}
      {dialog === "share" && summary && <ShareHandoff s={summary} onClose={() => setDialog(null)} />}
      <Dialog
        open={dialog === "rename"}
        title={t("row.rename")}
        onClose={() => setDialog(null)}
        footer={
          <>
            <Button onClick={() => setDialog(null)}>{t("common.cancel")}</Button>
            <Button variant="primary" form="chat-rename" type="submit" disabled={!newTitle.trim()}>
              {t("common.save")}
            </Button>
          </>
        }
      >
        <form
          id="chat-rename"
          onSubmit={(e) => {
            e.preventDefault();
            const next = newTitle.trim();
            setDialog(null);
            if (next && next !== (info?.title ?? "")) void app.client.session.update({ session_id: id, title: next }).catch(fail);
          }}
        >
          <Input autoFocus aria-label={t("row.rename")} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} onFocus={(e) => e.currentTarget.select()} />
        </form>
      </Dialog>
      <Dialog
        open={dialog === "delete"}
        title={t("row.delete")}
        onClose={() => setDialog(null)}
        footer={
          <>
            <Button onClick={() => setDialog(null)}>{t("common.cancel")}</Button>
            <Button variant="danger" onClick={() => (setDialog(null), void app.deleteSession(id).catch(fail))}>
              {t("common.delete")}
            </Button>
          </>
        }
      >
        {t("row.deleteConfirm", { title: info?.title || t("sidebar.untitled") })}
      </Dialog>

      <div className="chat__banners">
        {info?.incognito && (
          <Banner tone="neutral" icon="incognito">
            {t("chat.incognitoBanner")}
          </Banner>
        )}
        {(elsewhere || m.leaseLost) && (
          <Banner
            tone="warning"
            icon="lock"
            actions={
              <Button size="sm" onClick={() => void store.takeOver().catch(fail)}>
                {t("chat.takeOver")}
              </Button>
            }
          >
            {m.leaseLost
              ? t("chat.leaseLost", { client: m.driver?.label ?? m.driver?.client_kind ?? "Another client" })
              : t("chat.drivenElsewhere", { client: elsewhere?.label ?? elsewhere?.client_kind ?? "" })}
          </Banner>
        )}
        {m.interrupted && (
          <Banner
            tone="warning"
            actions={
              <Button size="sm" onClick={() => void store.resume().catch(fail)}>
                {t("chat.resume")}
              </Button>
            }
          >
            {t("chat.interrupted")}
          </Banner>
        )}
        {m.retry && (
          <Banner
            tone="warning"
            icon="refresh"
            actions={
              <>
                <Button size="sm" onClick={() => void store.resume().catch(fail)}>
                  {t("chat.retryNow")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void store.interrupt().catch(fail)}>
                  {t("chat.stop")}
                </Button>
              </>
            }
          >
            {t("chat.retrying", { reason: m.retry.error_class === "rate_limit" ? "Rate limited" : m.retry.error_class, s: Math.max(0, Math.ceil((m.retry.at - now) / 1000)) })}
          </Banner>
        )}
        {m.error && (
          <Banner
            tone="danger"
            icon="warning"
            actions={m.error.link?.startsWith("genie://settings") ? <Button size="sm" onClick={() => app.openDeepLink(m.error!.link!)}>{t("chat.errorFix")}</Button> : undefined}
          >
            {t("chat.error", { message: m.error.message })}
          </Banner>
        )}
        {store.loadError && (
          <Banner tone="danger" actions={<Button size="sm" onClick={() => void store.reload()}>{t("common.retry")}</Button>}>
            {store.loadError}
          </Banner>
        )}
      </div>

      {store.loading && !m.messages.length ? (
        <Loading className="chat__empty" />
      ) : wsKind && !m.messages.length ? (
        <WorkspaceHero kind={wsKind} onIdea={(text) => setSeed({ text, n: (seed?.n ?? 0) + 1 })} />
      ) : (
        <Transcript store={store} compact={code} onRewind={code ? setRewind : undefined} lead={code ? <SessionLead sessionId={id} workspace={info?.workspace_id ?? null} onError={fail} /> : undefined} />
      )}

      <div className="chat__bottom">
        <BrowserMiniSlot sessionId={id} />
        {code && app.ui.codeMascot !== NO_MASCOT && !elsewhere && <ComposerMascot key={store.id} store={store} />}
        {asks.map((a, i) => (
          <AskCard
            key={a.id}
            ask={a}
            onAnswer={(ans) => store.answer(a, ans)}
            onBrowserTakeOver={() => (app.setUi({ panelOpen: true, panelTab: "browser" }), void app.client.browser.takeover({ session_id: id }).catch(fail))}
            permission={{
              autoFocus: i === 0,
              project: code ? folderName(info?.workspace_id ?? "") || undefined : undefined,
              mode: code ? (info?.mode ?? "default") : undefined,
              onSetMode: code && !a.subagent ? (md) => app.client.session.update({ session_id: id, mode: md }).then(() => undefined) : undefined,
            }}
          />
        ))}
        {!asks.length && !elsewhere && !m.leaseLost && <LastReplyQuestions store={store} />}
        <ContextBanner store={store} readOnly={!!elsewhere || m.leaseLost} />
        <Composer store={store} seed={seed} readOnly={!!elsewhere || m.leaseLost} placeholder={t("composer.placeholderReply")} />
        <div className="composer-foot">
          <AgentsChip store={store} />
          {code && info?.workspace_id && <WorktreeFooter sessionId={id} />}
          {!code && <span className="composer-foot__item composer-foot__note">{t("chat.disclaimer")}</span>}
          <span className="grow" />
          <ModelPicker store={store} />
          {code && (
            <Menu
              label={t("code.mode")}
              placement="up"
              align="right"
              items={modeItems(info?.mode ?? "default", (md) => void app.client.session.update({ session_id: id, mode: md }).catch(fail))}
              trigger={(p) => <ModeButton mode={info?.mode ?? "default"} {...p} />}
            />
          )}
          <SessionUsage store={store} code={code} />
        </div>
      </div>
      {rewind && <RewindDialog sessionId={id} message={rewind} onClose={() => setRewind(null)} onDone={() => void store.reload()} />}
    </div>
  );
}

/**
 * The line above a Code session's first message ("Started on this computer · AIO ⌄"), like the
 * reference: where the session runs, in place of the composer-footer pickers once it has begun.
 * The folder opens a small menu (show in Finder, copy path).
 */
function SessionLead({ sessionId, workspace, onError }: { sessionId: string; workspace: string | null; onError: (e: unknown) => void }) {
  const app = useApp();
  const name = workspace ? folderName(workspace) : "";
  const envId = app.envOfSession(sessionId);
  const local = envId === LOCAL_ENV;
  return (
    <div className="session-lead">
      <span>{local ? t("code.startedOn") : t("code.startedOnEnv", { name: app.environment(envId)?.name ?? envId })}</span>
      {name && workspace && (
        <>
          <span aria-hidden>·</span>
          <Menu
            label={t("code.folder")}
            items={[
              ...(local ? [{ id: "reveal", label: /Mac/i.test(navigator.platform) ? t("code.revealFolder") : t("code.revealFolderOther"), icon: "folder" as const, onSelect: () => void app.platform.openPath(workspace).catch(onError) }] : []),
              { id: "copy", label: t("code.copyPath"), icon: "copy", onSelect: () => void copyText(app, workspace) },
            ]}
            trigger={(p) => (
              <button className="session-lead__folder" title={workspace} {...p}>
                {name}
              </button>
            )}
          />
        </>
      )}
    </div>
  );
}

/** Until the engine names the chat, the header shows what you asked (first line, trimmed). */
function firstPrompt(messages: MessageView[]): string {
  const first = messages.find((x) => x.role === "user");
  const text = first?.parts.find((p) => p.kind === "text")?.text ?? "";
  return text.split("\n")[0].trim().slice(0, 80);
}

const WS_ICON: Record<ArtifactKind, IconName> = { document: "document", slides: "slides", sheet: "sheet" };

/** The empty Docs/Slides/Sheets chat: what to do, and two starting ideas. */
function WorkspaceHero({ kind, onIdea }: { kind: ArtifactKind; onIdea: (text: string) => void }) {
  const ideas = [t(`ws.idea.${kind}.1` as MsgKey), t(`ws.idea.${kind}.2` as MsgKey)];
  return (
    <div className="ws-hero">
      <span className="ws-hero__icon" aria-hidden>
        <Icon name={WS_ICON[kind]} size={22} />
      </span>
      <h2 className="ws-hero__title">{t(`ws.hero.${kind}` as MsgKey)}</h2>
      <p className="muted ws-hero__hint">{t(`ws.hero.${kind}Hint` as MsgKey)}</p>
      <div className="ws-hero__ideas">
        {ideas.map((text) => (
          <button key={text} className="idea" onClick={() => onIdea(text)}>
            <span className="idea__icon">
              <Icon name="sparkle" />
            </span>
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}
