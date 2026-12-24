// The app controller: host connection, workspace feed, open sessions, daemon → client
// requests and UI state persisted to state.json (D23). React reads it through hooks.
import {
  GenieClient,
  type Ask,
  type AskAnswer,
  type AskParams,
  type ClientRef,
  type LeaseLost,
  type Mode,
  type ModelInfo,
  type PreviewChanged,
  type ProjectInfo,
  type ProviderInfo,
  type SessionEventEnvelope,
  type SessionKind,
  type SessionListed,
  type SessionSummary,
  type SessionSynced,
  type TerminalExited,
  type TerminalOutput,
  type UserNotification,
  type WorkspaceSnapshot,
} from "@genie/protocol";
import { DEFAULT_APPEARANCE, type Appearance } from "@genie/ui";
import { errorKind, errorMessage, type HostInfo, type HostMessage, type HostStatus, type Platform, type WireError } from "../platform";
import { Emitter } from "./emitter";
import { BudgetSpend, NO_BUDGETS, normalizeBudgets, type Budgets } from "./budget";
import { SessionStore } from "./session";
import { DevServers } from "./devServers";
import { EnvConnections, LOCAL_ENV, connectionOf, wslId, type Environment, type SavedEnvironment } from "./environments";
import { Terminals } from "./terminals";
import type { Handoff } from "./handoff";
import { chatModels } from "./modelFilter";
import { playChime } from "./sound";

/** Artifacts the user creates and edits in the app (Docs, Slides, Sheets). */
export type ArtifactKind = "document" | "slides" | "sheet";
export const ARTIFACT_KINDS: ArtifactKind[] = ["document", "slides", "sheet"];
export const isArtifactKind = (k: unknown): k is ArtifactKind => typeof k === "string" && (ARTIFACT_KINDS as string[]).includes(k);

export type View = "main" | "settings" | "project" | "folder" | "handoff" | "artifacts" | "connectors";
export type PanelTab = "artifact" | "browser" | "changes" | "files" | "terminal" | "sidechat" | "tasks" | "agent";

/** The chat screens that can carry an animated background, and the backgrounds on offer. */
export type BgScreen = "chatHome" | "chatSession" | "codeHome" | "codeSession";
export type BgKind = "matrix" | "stars" | "sparkles" | "beams" | "threads" | "retro" | "none";

export interface UiState {
  mode: SessionKind;
  view: View;
  activeSession: string | null;
  activeProject: string | null;
  settingsSection: string;
  settingsItem: string | null;
  panelOpen: boolean;
  panelTab: PanelTab;
  /** Tabs open in the right panel, in strip order; none open shows the launcher. */
  panelTabsOpen: PanelTab[];
  /** Stacked panes (ticket 48): each open pane's share of the panel height (default 1). */
  panelWeights: Partial<Record<PanelTab, number>>;
  /** The pane filling the panel (maximize), or null. */
  panelMaxed: PanelTab | null;
  /** The session details column (environment, context, connectors) at the window's right edge. */
  detailsOpen: boolean;
  /** Side chat per Code session (panel tab): main session id → its side chat's session id. */
  sideChats: Record<string, string>;
  /** The subagent session the Agent pane shows (its live transcript), or null. */
  panelAgent: string | null;
  panelWidth: number;
  sidebarWidth: number;
  incognito: boolean;
  appearance: Appearance;
  firstRunDone: boolean;
  /** Last model/effort picked in the composer. */
  model: string | null;
  effort: string | null;
  recentWorkspaces: string[];
  /** Code environment new sessions start in (`local`, `wsl:<distro>`, a saved one's id). */
  codeEnvironment: string;
  /** Saved SSH connections and custom environments (Settings → Environments). */
  environments: SavedEnvironment[];
  /** Recent folders per non-local environment (this computer's are `recentWorkspaces`). */
  envWorkspaces: Record<string, string[]>;
  /** WSL/SSH environments connected last time: reconnected quietly at start. */
  connectedEnvs: string[];
  /** Folders removed from Code's Projects list (their sessions stay under All sessions).
   * Opening one again brings it back. */
  hiddenWorkspaces: string[];
  /** Code mode's current project folder: the sidebar lists its sessions and new sessions open in it ("" = No project). */
  codeWorkspace: string;
  /** Permission mode new Code sessions start in (picked on the empty Code page). */
  codeMode: Mode;
  /** The Code pet (Settings → Code): a pet id from ui/code/mascots.ts PETS, or "none". */
  codeMascot: string;
  /** The last pet picked, which F8 brings back after hiding it. */
  codeMascotLast: string;
  /** Each pet's outfit (ui/code/wardrobe.ts PetLook), by pet id; read through lookFor(). */
  codePetLooks: Record<string, unknown>;
  /** Nicknames given in the pet studio, by pet id (missing: the pet's own name). */
  codePetNames: Record<string, string>;
  /** How much the session mascot moves on its own: Lively, Calm, or Still (no motion). */
  codeMascotActivity: "lively" | "calm" | "still";
  /** How it gets from the empty-page card down to the prompt input. */
  codeMascotEntrance: "random" | "fly" | "hop" | "slide" | "poof" | "drop" | "walk";
  /** Its home spot along the input's top edge, 0 = left corner … 1 = right corner (drag to move). */
  codeMascotPerch: number;
  /** When it first appeared (ISO date), for the anniversary party hat. */
  codeMascotSince: string;
  /** Speech balloons: the first-time greeting, the click menu, "All done!" from the background. */
  codeMascotBalloons: boolean;
  /** The first-time greeting has been shown. */
  codeMascotGreeted: boolean;
  /** Open terminal ids per session, for reattach after a reload (05 §10). */
  terminals: Record<string, { id: string; title: string }[]>;
  /** OS notifications for paused asks when the window is in the background. */
  osNotifications: boolean;
  /** Play a short chime when a turn finishes or Genie needs approval (Settings → General). */
  completionSound: boolean;
  /** Settings → General → Advanced: show the Developer section and model logs. */
  showDeveloper: boolean;
  /** Whole-window zoom, 1 = 100% (Settings → Appearance). */
  zoom: number;
  /** Wrap long lines in chat code blocks instead of scrolling sideways. */
  codeWrap: boolean;
  /** Settings → Appearance → Background: the animated backdrop of each chat screen. */
  backgrounds: Record<BgScreen, BgKind>;
  /** The D35 notice was shown before code execution was first turned on. */
  codeExecNoticeSeen: boolean;
  /** "What should Genie call you?" — greeting and sidebar footer. */
  displayName: string;
  sidebarCollapsed: boolean;
  /** Sidebar sections the user folded (e.g. "pinned", "recents", a workspace path). */
  foldedSections: string[];
  /** Chat list in the sidebar: split into Today / Yesterday / Previous 7 days / Older. */
  /** Chat and session lists grouped by Today / Yesterday / … (was `sidebarGroupByDate`, default off; renamed so the new default reaches everyone). */
  sidebarDateGroups: boolean;
  /** Chat list filter: everything, or only chats that are working or waiting on you. */
  sidebarShow: "all" | "active";
  /** Slash commands used most recently first (the `/` menu's order, D58). */
  recentCommands: string[];
  /** Web links clicked in chat open in the Browser tab (Cmd/Ctrl-click: system browser). */
  browserOpenLinks: boolean;
  /** The first outside link from chat asked "Browser tab or default browser?" (t47). */
  browserLinkAsked: boolean;
  /** The right panel is minimized to a pill (t47); opening any tab restores it. */
  panelMinimized: boolean;
  /** The Browser pane is minimized to a live thumbnail above the composer. */
  browserMini: boolean;
  /** The Browser pane's page size: `responsive` (fills the pane) or a preset id. */
  browserViewport: string;
  /** Budget guard: monthly limits per Chat project and overall (desktop-side; see state/budget.ts). */
  budgets: Budgets;
  /** The Artifacts gallery's layout. */
  artifactsLayout: "grid" | "list";
}

/** The Browser pane's `session_id` with no session open (genie-protocol `STANDALONE_SESSION`):
 * plain browsing, no chat behind it. */
export const STANDALONE_BROWSER = "browser:standalone";

/** Folder paths compared loosely: the engine may report `\\?\C:\x` for a folder picked as `C:\x`. */
export function workspaceKey(p: string | null | undefined): string {
  return (p ?? "")
    .replace(/^\\\\\?\\/, "")
    .replace(/[\\/]+/g, "/")
    .replace(/\/$/, "")
    .toLowerCase();
}
export const sameWorkspace = (a: string | null | undefined, b: string | null | undefined) => workspaceKey(a) === workspaceKey(b);

const DEFAULT_UI: UiState = {
  mode: "chat",
  view: "main",
  activeSession: null,
  activeProject: null,
  settingsSection: "general",
  settingsItem: null,
  panelOpen: false,
  panelTab: "artifact",
  panelTabsOpen: [],
  panelWeights: {},
  panelMaxed: null,
  detailsOpen: false,
  sideChats: {},
  panelAgent: null,
  panelWidth: 600,
  sidebarWidth: 288,
  incognito: false,
  appearance: DEFAULT_APPEARANCE,
  firstRunDone: false,
  model: null,
  effort: null,
  recentWorkspaces: [],
  codeEnvironment: LOCAL_ENV,
  environments: [],
  envWorkspaces: {},
  connectedEnvs: [],
  hiddenWorkspaces: [],
  codeWorkspace: "",
  codeMode: "default",
  codeMascot: "penguin",
  codeMascotLast: "penguin",
  codePetLooks: {},
  codePetNames: {},
  codeMascotActivity: "lively",
  codeMascotEntrance: "fly",
  codeMascotPerch: 1,
  codeMascotSince: "",
  codeMascotBalloons: true,
  codeMascotGreeted: false,
  terminals: {},
  osNotifications: true,
  completionSound: false,
  showDeveloper: false,
  zoom: 1,
  codeWrap: false,
  backgrounds: { chatHome: "matrix", chatSession: "matrix", codeHome: "matrix", codeSession: "matrix" },
  codeExecNoticeSeen: false,
  displayName: "",
  sidebarCollapsed: false,
  foldedSections: [],
  sidebarDateGroups: true,
  sidebarShow: "all",
  recentCommands: [],
  browserOpenLinks: true,
  browserLinkAsked: false,
  panelMinimized: false,
  browserMini: false,
  browserViewport: "responsive",
  budgets: NO_BUDGETS,
  artifactsLayout: "grid",
};

/** Server request ids are per engine: key them with the environment. */
const reqKey = (env: string, reqId: number) => `${env}#${reqId}`;

/** Where the user is, for the title-bar back/forward buttons. */
interface Loc {
  mode: SessionKind;
  view: View;
  activeSession: string | null;
  activeProject: string | null;
  /** Code project page / new-session folder. */
  codeWorkspace: string;
}
const locOf = (u: UiState): Loc => ({ mode: u.mode, view: u.view, activeSession: u.activeSession, activeProject: u.activeProject, codeWorkspace: u.codeWorkspace });
/** An event from just now, not one replayed from history when a session is opened. */
const isLive = (ts: string) => Date.now() - Date.parse(ts) < 15_000;
const sameLoc = (a: Loc, b: Loc) => a.mode === b.mode && a.view === b.view && a.activeSession === b.activeSession && a.activeProject === b.activeProject && (a.view !== "folder" || a.codeWorkspace === b.codeWorkspace);

export interface Toast {
  id: number;
  title: string;
  body?: string;
  tone: "info" | "danger" | "success";
  link?: string | null;
  /** A button on the toast (e.g. "Undo"); the toast closes when it is pressed. */
  action?: { label: string; run: () => void };
  /** How long it stays, in ms (default 8000). */
  duration?: number;
}

type Listener<T> = (v: T) => void;

export class App extends Emitter {
  readonly client: GenieClient;
  status: HostStatus = { state: "connecting" };
  info: HostInfo | null = null;
  ui: UiState = { ...DEFAULT_UI };
  stateLoaded = false;

  /** Workspace feed (02 §3.2). */
  sessions = new Map<string, SessionSummary>();
  /** The Browser pane's latest frame per session (the chat preview card's fallback picture). */
  browserFrames = new Map<string, { url: string; jpeg: string }>();
  pendingAsks = 0;
  clients: ClientRef[] = [];
  projects: ProjectInfo[] = [];
  /** An imported handoff file shown read-only (view "handoff"); not persisted. */
  handoff: Handoff | null = null;
  /** Opens the file picker for "Open handoff file…" (set by Root, which keeps the hidden input mounted). */
  pickHandoffFile: (() => void) | null = null;
  /** Every catalog model, including providers that aren't connected (Settings shows these). */
  models: ModelInfo[] = [];
  providers: ProviderInfo[] = [];
  /** The `model` setting (default model for new sessions), if any. */
  configModel: string | null = null;
  /** The view Settings was opened from; its Back button returns there. */
  settingsFrom: View = "main";
  /** `hiddenModels` from settings: left out of the model pickers. */
  hiddenModels: Set<string> = new Set();
  toasts: Toast[] = [];
  /** Month-to-date spend for the budget guard. */
  readonly budgetSpend = new BudgetSpend((p) => this.client.usage.query(p));

  private open = new Map<string, SessionStore>();
  /** server request id → ask id, for asks the daemon asked us directly. */
  private askReqs = new Map<string, { env: string; reqId: number }>();
  /** `reqKey(env, reqId)` → ask id. */
  private reqAsks = new Map<string, string>();
  private everReady = false;
  private toastId = 0;
  private configListeners = new Set<Listener<string[]>>();
  /** Bumped on `commands.changed`; `/` menus reload `command.list` (06 §9.1). */
  commandsVersion = 0;
  /** Bumped on every `mcp.status` change: connector views reload their list. */
  mcpVersion = 0;
  /** Bumped by `/resume`: the sidebar opens its search dialog. */
  searchRequest = 0;
  /** An artifact the Artifact panel should select next (from the gallery); the panel clears it. */
  pendingArtifact: { sessionId: string; artifactId: string } | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  readonly terminals: Terminals;
  readonly devServers: DevServers;

  // ---------- environments ----------

  /** Relays to WSL/SSH engines (Code environments). */
  readonly envs: EnvConnections;
  /** Installed WSL distributions (Windows), each offered as an environment. */
  wslDistros: string[] = [];
  /** session id → the environment whose engine has it (absent = this computer). */
  private sessionEnv = new Map<string, string>();
  /** terminal id → its environment, for `terminal.*` calls that carry no session id. */
  private terminalEnv = new Map<string, string>();
  private envClients = new Map<string, GenieClient>();

  /** This computer, the WSL distros, then saved SSH connections and custom environments. */
  get environments(): Environment[] {
    return [{ id: LOCAL_ENV, kind: "local", name: "This computer" }, ...this.wslDistros.map((d) => ({ id: wslId(d), kind: "wsl" as const, name: d, distro: d })), ...this.ui.environments];
  }

  environment(id: string): Environment | undefined {
    return this.environments.find((e) => e.id === id);
  }

  /** The environment Code's picker is on (falls back to this computer if it went away). */
  get codeEnv(): Environment {
    return this.environment(this.ui.codeEnvironment) ?? this.environments[0]!;
  }

  /** The id of the engine an environment's sessions run on (`local` for this computer). */
  connectionId(envId: string): string {
    const env = this.environment(envId);
    return (env && connectionOf(env, this.environments)?.id) ?? LOCAL_ENV;
  }

  /** Which environment's engine owns a session. */
  envOfSession(id: string | null | undefined): string {
    return (id && this.sessionEnv.get(id)) || LOCAL_ENV;
  }

  /** A client pinned to one engine (session.create, workspace/trust checks, fs.list). */
  clientFor(envId: string): GenieClient {
    const conn = this.connectionId(envId);
    if (conn === LOCAL_ENV) return this.client;
    let c = this.envClients.get(conn);
    if (!c) {
      c = new GenieClient({ request: (m, p) => this.requestEnv(conn, m, p) });
      this.envClients.set(conn, c);
    }
    return c;
  }

  /** `app.client`'s transport: requests about a session (or its terminal / ask) go to the
   * engine that owns it; everything else to this computer's. */
  private route(method: string, params: unknown): Promise<unknown> {
    const p = (params ?? {}) as { session_id?: unknown; terminal_id?: unknown };
    let env = LOCAL_ENV;
    if (typeof p.session_id === "string") env = this.envOfSession(p.session_id);
    else if (typeof p.terminal_id === "string") env = this.terminalEnv.get(p.terminal_id) ?? this.envOfSession(this.terminals.get(p.terminal_id)?.sessionId);
    return env === LOCAL_ENV ? this.platform.request(method, params) : this.requestEnv(env, method, params);
  }

  private async requestEnv(env: string, method: string, params: unknown): Promise<unknown> {
    const r = await this.envs.request(env, method, params);
    const out = (r ?? {}) as { session_id?: unknown; terminal_id?: unknown };
    if (typeof out.session_id === "string") this.sessionEnv.set(out.session_id, env);
    if (typeof out.terminal_id === "string") this.terminalEnv.set(out.terminal_id, env);
    return r;
  }

  /** Pick the environment for new Code sessions; connects to it if it runs elsewhere. */
  setCodeEnvironment(id: string) {
    if (id === this.ui.codeEnvironment) return;
    this.setUi({ codeEnvironment: id, codeWorkspace: this.recentIn(id)[0] ?? "", activeSession: null, view: "main" });
    void this.connectEnv(id);
  }

  /** Connect to the engine `envId` runs on (no-op for this computer). */
  async connectEnv(envId: string) {
    const env = this.environment(this.connectionId(envId));
    if (!env || env.kind === "local") return;
    if (!this.ui.connectedEnvs.includes(env.id)) this.setUi({ connectedEnvs: [...this.ui.connectedEnvs, env.id] });
    await this.envs.ensure(env);
  }

  async disconnectEnv(envId: string) {
    this.setUi({ connectedEnvs: this.ui.connectedEnvs.filter((e) => e !== envId) });
    await this.envs.disconnect(envId);
    this.dropEnvSessions(envId);
  }

  retryEnv(envId: string) {
    const env = this.environment(this.connectionId(envId));
    if (env && env.kind !== "local") void this.envs.retry(env);
  }

  /** Add or update a saved SSH connection / custom environment. */
  saveEnvironment(env: SavedEnvironment) {
    const list = this.ui.environments.some((e) => e.id === env.id) ? this.ui.environments.map((e) => (e.id === env.id ? env : e)) : [...this.ui.environments, env];
    this.setUi({ environments: list });
    // A changed SSH target needs a fresh connection.
    if (env.kind === "ssh" && this.envs.get(env.id)) void this.envs.disconnect(env.id).then(() => this.connectEnv(env.id));
  }

  /** Forget a saved environment (custom environments built on it go too). */
  deleteEnvironment(id: string) {
    const gone = new Set([id, ...this.ui.environments.filter((e) => e.kind === "custom" && e.base === id).map((e) => e.id)]);
    const { [id]: _drop, ...envWorkspaces } = this.ui.envWorkspaces;
    this.setUi({ environments: this.ui.environments.filter((e) => !gone.has(e.id)), envWorkspaces, ...(gone.has(this.ui.codeEnvironment) ? { codeEnvironment: LOCAL_ENV, codeWorkspace: "" } : {}) });
    if (this.envs.get(id)) void this.disconnectEnv(id);
  }

  /** Recent folders of an environment, newest first. */
  recentIn(envId: string): string[] {
    return envId === LOCAL_ENV ? this.ui.recentWorkspaces : (this.ui.envWorkspaces[envId] ?? []);
  }

  /** Remember `path` as the newest folder of `envId` (default: the picker's). */
  addRecentWorkspace(path: string, envId = this.ui.codeEnvironment) {
    const list = [path, ...this.recentIn(envId).filter((w) => !sameWorkspace(w, path))].slice(0, 8);
    this.setUi(envId === LOCAL_ENV ? { recentWorkspaces: list } : { envWorkspaces: { ...this.ui.envWorkspaces, [envId]: list } });
  }

  /** A folder picker for `envId`: the OS dialog here, a remote folder browser elsewhere. */
  pickFolderIn(envId = this.ui.codeEnvironment, title?: string): Promise<string | null> {
    if (this.connectionId(envId) === LOCAL_ENV) return this.platform.pickFolder(title);
    return new Promise((done) => {
      this.folderBrowse = {
        envId,
        title: title ?? "",
        done: (p) => {
          this.folderBrowse = null;
          this.changedNow();
          done(p);
        },
      };
      this.changedNow();
    });
  }

  /** "Add SSH connection" / "New environment" / edit dialog (rendered by Root). */
  envDialog: { kind: "ssh" | "custom"; edit?: SavedEnvironment } | null = null;

  openEnvDialog(d: { kind: "ssh" | "custom"; edit?: SavedEnvironment } | null) {
    this.envDialog = d;
    this.changedNow();
  }

  /** The remote folder browser waiting for a choice (rendered by Root). */
  folderBrowse: { envId: string; title: string; done: (path: string | null) => void } | null = null;

  private dropEnvSessions(envId: string) {
    const next = new Map(this.sessions);
    for (const [id] of this.sessions) if (this.sessionEnv.get(id) === envId) next.delete(id);
    this.sessions = next;
    this.changed();
  }

  /** At start: WSL distros, then the environments that were connected last time. */
  private async startEnvironments() {
    if (!this.envs.supported) return;
    this.wslDistros = await this.platform.environments!.wslDistros().catch(() => []);
    this.changed();
    const want = new Set([...this.ui.connectedEnvs, this.connectionId(this.ui.codeEnvironment)]);
    for (const id of want) if (id !== LOCAL_ENV) void this.connectEnv(id);
  }

  private async onEnvReady(envId: string) {
    try {
      await this.clientFor(envId).workspace.subscribe({});
    } catch (e) {
      this.platform.log("warn", `workspace.subscribe (${envId}): ${errorMessage(e)}`);
    }
    for (const [id, s] of this.open) if (this.envOfSession(id) === envId) void s.open();
    this.terminals.reattachAll();
  }

  constructor(readonly platform: Platform) {
    super();
    this.client = new GenieClient({ request: (m, p) => this.route(m, p) });
    this.envs = new EnvConnections(platform, (env, m) => this.onHost(m, env), () => this.changed());
    this.terminals = new Terminals({ client: this.client, persistTerminals: (terminals) => this.setUi({ terminals }) });
    this.devServers = new DevServers(this.client);
  }

  /** Element select (Cmd/Ctrl+Shift+S, ticket 47): the Browser tab picks an element. */
  selectingElement = false;
  /** Text and files for a session's composer (Element select); `n` changes per inject. */
  composerInject: { sessionId: string; text: string; files: File[]; n: number } | null = null;

  setSelectingElement(on: boolean) {
    this.selectingElement = on;
    if (on) this.setUi({ panelOpen: true, panelTab: "browser" });
    this.changedNow();
  }

  injectComposer(sessionId: string, text: string, files: File[] = []) {
    this.composerInject = { sessionId, text, files, n: (this.composerInject?.n ?? 0) + 1 };
    this.changedNow();
  }

  /** The first outside link from chat, waiting for "Browser tab or default browser?". */
  linkAsk: { sid: string; href: string } | null = null;
  /** The user chose "Continue without saving" on the storage problem screen. */
  storageDismissed = false;

  askLinks(sid: string, href: string) {
    this.linkAsk = { sid, href };
    this.changedNow();
  }

  /** `true`: Browser tab, `false`: default browser (both remembered), `null`: dismissed. */
  answerLinks(pane: boolean | null) {
    const ask = this.linkAsk;
    this.linkAsk = null;
    if (!ask || pane === null) return this.changedNow();
    this.setUi({ browserOpenLinks: pane, browserLinkAsked: true });
    const external = () => void this.platform.openExternal(ask.href).catch(() => {});
    if (pane) {
      this.setUi({ panelOpen: true, panelTab: "browser" });
      void this.client.browser.tab.new({ session_id: ask.sid, url: ask.href }).catch(external);
    } else external();
  }

  /** A local file clicked in chat (HTML, PDF, video, SVG) in the session's Browser tab. */
  openFile(sessionId: string, path: string) {
    this.setUi({ panelOpen: true, panelTab: "browser" });
    void this.client.browser.open_file({ session_id: sessionId, path }).catch((e) => this.toast({ title: this.describeError(e), tone: "danger" }));
  }

  /** ▶ on a command block: show the Terminal pane and type `command` into its terminal
   * (the pane opens one if none is running yet). */
  async runInTerminal(sessionId: string, command: string) {
    this.setUi({ panelOpen: true, panelTab: "terminal" });
    const live = () => this.terminals.list(sessionId).find((x) => !x.exited);
    let term = live();
    for (let i = 0; !term && i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      term = live();
    }
    term ??= await this.terminals.open(sessionId, 100, 30);
    await this.terminals.input(term.id, `${command}\r`);
  }

  /** Show `url` in the session's Browser tab (a dev server, a server card's Open). */
  openInBrowser(sessionId: string, url: string, auto = false) {
    this.setUi({ panelOpen: true, panelTab: "browser" });
    // Automatic opens (a dev server came up) don't take control from the agent mid-turn,
    // and stay quiet: with no browser installed the tab already says so.
    void this.client.browser
      .navigate({ session_id: sessionId, url, ...(auto ? { auto: true } : {}) })
      .catch((e) => auto || this.toast({ title: this.describeError(e), tone: "danger" }));
  }

  async start() {
    const [state] = await Promise.all([this.platform.loadState().catch(() => ({}))]);
    this.ui = { ...DEFAULT_UI, ...(state as Partial<UiState>), view: "main", appearance: { ...DEFAULT_APPEARANCE, ...((state as Partial<UiState>).appearance ?? {}) }, backgrounds: { ...DEFAULT_UI.backgrounds, ...((state as Partial<UiState>).backgrounds ?? {}) }, budgets: normalizeBudgets((state as Partial<UiState>).budgets) };
    // The right panel's old default (420px) was too tight for diffs; a width the user never changed moves to the new default.
    if (this.ui.panelWidth === 420) this.ui.panelWidth = DEFAULT_UI.panelWidth;
    if ((state as { firstRunDone?: boolean }).firstRunDone) this.ui.firstRunDone = true;
    this.stateLoaded = true;
    this.terminals.restore(this.ui.terminals);
    this.info = await this.platform.connect((m) => this.onHost(m));
    this.changedNow();
  }

  // ---------- UI state ----------

  private backStack: Loc[] = [];
  private fwdStack: Loc[] = [];
  private navigating = false;

  get canGoBack() {
    return this.backStack.length > 0;
  }
  get canGoForward() {
    return this.fwdStack.length > 0;
  }
  goBack() {
    this.travel(this.backStack, this.fwdStack);
  }
  goForward() {
    this.travel(this.fwdStack, this.backStack);
  }
  private travel(from: Loc[], to: Loc[]) {
    const loc = from.pop();
    if (!loc) return;
    to.push(locOf(this.ui));
    this.navigating = true;
    try {
      this.setUi({ ...loc, activeSession: loc.activeSession && this.sessions.has(loc.activeSession) ? loc.activeSession : null });
    } finally {
      this.navigating = false;
    }
  }

  setUi(patch: Partial<UiState>) {
    // Showing a panel tab brings a minimized panel back.
    if (patch.panelOpen === true && patch.panelMinimized === undefined) patch = { ...patch, panelMinimized: false };
    // Opening the Browser pane (a link, a dev server, take over…) replaces its thumbnail.
    if (patch.panelTab === "browser" && patch.panelOpen === true && patch.browserMini === undefined) patch = { ...patch, browserMini: false };
    // Picking a panel tab (header button, shortcut, a link opening the browser…) opens it in the strip.
    if (patch.panelTab && !patch.panelTabsOpen && !this.ui.panelTabsOpen.includes(patch.panelTab)) patch = { ...patch, panelTabsOpen: [...this.ui.panelTabsOpen, patch.panelTab] };
    // A folder opened again (it lands in the recent list) comes back to Projects.
    if (patch.recentWorkspaces && !patch.hiddenWorkspaces && this.ui.hiddenWorkspaces.length) {
      const back = patch.recentWorkspaces;
      patch = { ...patch, hiddenWorkspaces: this.ui.hiddenWorkspaces.filter((h) => !back.some((w) => sameWorkspace(w, h))) };
    }
    const before = locOf(this.ui);
    this.ui = { ...this.ui, ...patch };
    const after = locOf(this.ui);
    // Back from Settings returns to the page it was opened from.
    if (after.view === "settings" && before.view !== "settings") this.settingsFrom = before.view;
    // Settings covers the current place rather than replacing it, so it is not a history step.
    if (!this.navigating && !sameLoc(before, after) && before.view !== "settings" && after.view !== "settings") {
      this.backStack.push(before);
      if (this.backStack.length > 50) this.backStack.shift();
      this.fwdStack = [];
    }
    this.changedNow();
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      const { view: _v, ...persist } = this.ui;
      void this.platform.saveState(persist as unknown as Record<string, unknown>).catch(() => {});
    }, 300);
  }

  /** `genie://session/<id>[#part]`, `genie://settings/<section>[/<item>]`, `genie://connectors` (D34, D42). */
  openDeepLink(link: string) {
    if (/^genie:\/\/connectors\/?$/.test(link)) {
      this.setUi({ view: "connectors", activeSession: null });
      return true;
    }
    const m = /^genie:\/\/(session|settings)\/([^/#]+)(?:[/#](.+))?$/.exec(link);
    if (!m) return false;
    if (m[1] === "session") this.selectSession(m[2]);
    else this.setUi({ view: "settings", settingsSection: m[2], settingsItem: m[3] ?? null });
    return true;
  }

  /** Show an imported handoff file (read-only replay). */
  openHandoff(h: Handoff) {
    this.handoff = h;
    this.setUi({ view: "handoff", activeSession: null, activeProject: null });
  }

  /** Open the session switcher with search (`/resume`). */
  openSearch() {
    this.searchRequest++;
    this.changed();
  }

  /** Open a session with one of its artifacts showing in the Artifact panel. */
  openArtifact(sessionId: string, artifactId: string) {
    this.pendingArtifact = { sessionId, artifactId };
    this.selectSession(sessionId);
    this.setUi({ panelOpen: true, panelTab: "artifact" });
  }

  selectSession(id: string | null) {
    const s = id ? this.sessions.get(id) : null;
    this.setUi({
      activeSession: id,
      view: "main",
      ...(s && s.kind !== "unknown" ? { mode: s.kind } : {}),
      // Opening a Code session (from search, a link…) switches to its project and environment.
      ...(s?.kind === "code" ? { codeWorkspace: s.workspace_id ?? "", ...(this.connectionId(this.ui.codeEnvironment) !== this.envOfSession(id) ? { codeEnvironment: this.envOfSession(id) } : {}) } : {}),
    });
  }

  /** Is this session on the engine Code's environment picker is on? */
  inCodeEnv(s: SessionSummary): boolean {
    return this.envOfSession(s.session_id) === this.connectionId(this.ui.codeEnvironment);
  }

  /** Project folders known to Code mode in the current environment: recently used ones plus
   * every folder that has sessions there. */
  get codeWorkspaces(): string[] {
    const out: string[] = [];
    const hidden = this.ui.codeEnvironment === LOCAL_ENV ? (this.ui.hiddenWorkspaces ?? []) : [];
    const add = (w: string | null | undefined) => {
      if (w && !out.some((x) => sameWorkspace(x, w)) && !hidden.some((h) => sameWorkspace(h, w))) out.push(w);
    };
    this.recentIn(this.ui.codeEnvironment).forEach(add);
    [...this.sessions.values()]
      .filter((s) => s.kind === "code" && !s.archived && this.inCodeEnv(s))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .forEach((s) => add(s.workspace_id));
    return out;
  }

  /** Take a folder off Code's Projects list (and the recent folders); its sessions stay. */
  removeWorkspace(w: string) {
    const here = sameWorkspace(this.ui.codeWorkspace, w);
    if (this.ui.codeEnvironment !== LOCAL_ENV) {
      const env = this.ui.codeEnvironment;
      this.setUi({ envWorkspaces: { ...this.ui.envWorkspaces, [env]: this.recentIn(env).filter((r) => !sameWorkspace(r, w)) }, ...(here ? { codeWorkspace: "" } : {}) });
      return;
    }
    this.setUi({
      hiddenWorkspaces: [...this.ui.hiddenWorkspaces.filter((h) => !sameWorkspace(h, w)), w],
      recentWorkspaces: this.ui.recentWorkspaces.filter((r) => !sameWorkspace(r, w)),
      ...(here ? { codeWorkspace: "", ...(this.ui.view === "folder" ? { view: "main" as const } : {}) } : {}),
    });
  }

  // ---------- host messages ----------

  private onHost(m: HostMessage, env: string = LOCAL_ENV) {
    if (env !== LOCAL_ENV) return this.onEnvHost(env, m);
    switch (m.kind) {
      case "status": {
        const { kind: _k, ...status } = m;
        this.status = status;
        if ((status.state === "ready" || status.state === "degraded") && !status.locked) void this.onReady();
        this.changedNow();
        break;
      }
      default:
        this.onEngineMessage(LOCAL_ENV, m);
    }
  }

  /** A WSL/SSH engine's message: its own status card, the rest as for this computer's. */
  private onEnvHost(env: string, m: HostMessage) {
    if (m.kind === "status") {
      if ((m.state === "ready" || m.state === "degraded") && !m.locked) void this.onEnvReady(env);
      return;
    }
    this.onEngineMessage(env, m);
  }

  private onEngineMessage(env: string, m: Exclude<HostMessage, { kind: "status" }>) {
    switch (m.kind) {
      case "batch":
        for (const n of m.messages) this.onNotification(n.method, n.params, env);
        break;
      case "server_request":
        this.onServerRequest(env, m.req_id, m.method, m.params);
        break;
      case "request_cancelled": {
        const key = reqKey(env, m.req_id);
        const askId = this.reqAsks.get(key);
        this.reqAsks.delete(key);
        if (askId) this.askReqs.delete(askId);
        break;
      }
      case "reload":
        void this.open.get(m.session_id)?.reload();
        break;
    }
  }

  /** Hide (or, with `false`, show again) the storage problem screen. */
  setStorageDismissed(v: boolean) {
    this.storageDismissed = v;
    this.changedNow();
  }

  /** `secrets.unlock` succeeded: the engine is usable now (D26). */
  markUnlocked() {
    this.status = { ...this.status, locked: undefined };
    this.changedNow();
    void this.onReady();
  }

  private async onReady() {
    if (this.everReady) {
      // The relay resubscribed sessions and the workspace feed itself (02 §3.1).
      void this.refreshLists();
      this.terminals.reattachAll();
      this.devServers.refreshAll();
      return;
    }
    this.everReady = true;
    try {
      await this.client.workspace.subscribe({});
    } catch (e) {
      this.platform.log("warn", `workspace.subscribe: ${errorMessage(e)}`);
    }
    await this.refreshLists();
    // Re-open sessions that were open before a webview reload.
    for (const [id, s] of this.open) if (this.envOfSession(id) === LOCAL_ENV) void s.open();
    void this.startEnvironments();
  }

  async refreshLists() {
    const [projects, models, providers, cfg] = await Promise.allSettled([this.client.project.list({}), this.client.model.list({ include_hidden: true }), this.client.provider.list({}), this.client.config.get({ keys: ["model", "hiddenModels"] })]);
    if (projects.status === "fulfilled") this.projects = projects.value.projects;
    if (models.status === "fulfilled") this.models = models.value.models;
    if (providers.status === "fulfilled") this.providers = providers.value.providers;
    if (cfg.status === "fulfilled") {
      this.configModel = typeof cfg.value.values.model === "string" && cfg.value.values.model ? cfg.value.values.model : null;
      const hidden = cfg.value.values.hiddenModels;
      this.hiddenModels = new Set(Array.isArray(hidden) ? hidden.filter((x): x is string => typeof x === "string") : []);
    }
    this.changed();
  }

  /**
   * Models a new turn can actually use: the catalog lists every provider's models, but only
   * a provider that is Ready (credential present, endpoint set, not blocked) can serve one.
   */
  get usableModels(): ModelInfo[] {
    // Models turned off in Settings → Models stay out of the pickers.
    return this.chatReadyModels.filter((m) => !this.hiddenModels.has(m.id));
  }

  /** Chat models from ready providers, including ones hidden from the pickers (Settings → Models lists these). */
  get chatReadyModels(): ModelInfo[] {
    const ready = new Set(this.providers.filter((p) => p.status === "ready").map((p) => p.id));
    // Only models that can chat: special-purpose families (computer use, deep research…) are left out.
    return chatModels(this.models, ready);
  }

  /** Model for new sessions: last picked, else the configured default, else the first usable; never one whose provider isn't connected. */
  preferredModel(): string | null {
    const usable = this.usableModels;
    const ok = (id: string | null | undefined) => !!id && usable.some((m) => m.id === id);
    if (ok(this.ui.model)) return this.ui.model!;
    if (ok(this.configModel)) return this.configModel;
    return usable[0]?.id ?? null;
  }

  private onNotification(method: string, params: unknown, env: string = LOCAL_ENV) {
    switch (method) {
      case "event": {
        const env = params as SessionEventEnvelope;
        if (env.event.type === "terminal.output") {
          this.terminals.onOutput(env.event as unknown as TerminalOutput);
          return;
        }
        this.open.get(env.session_id)?.apply(env);
        if (env.event.type === "turn.settled" && !env.subagent_of && isLive(env.ts)) this.chime();
        return;
      }
      case "terminal.exited":
        this.terminals.onExited(params as TerminalExited);
        return;
      case "preview.changed": {
        // A dev server that comes up in the session on screen opens in its Browser tab.
        const p = params as PreviewChanged;
        const up = this.devServers.onChanged(p);
        const first = up.find((s) => s.url);
        if (first?.url && p.session_id === this.ui.activeSession) this.openInBrowser(p.session_id, first.url, true);
        return;
      }
      case "session.synced":
        this.open.get((params as SessionSynced).session_id)?.markSynced();
        return;
      case "lease.lost": {
        const p = params as LeaseLost;
        this.open.get(p.session_id)?.onLeaseLost(p.new_driver ?? null);
        return;
      }
      case "workspace.snapshot": {
        const p = params as WorkspaceSnapshot;
        // Each engine's snapshot replaces only its own sessions.
        const next = new Map([...this.sessions].filter(([id]) => this.envOfSession(id) !== env));
        for (const s of p.sessions) {
          next.set(s.session_id, s);
          if (env === LOCAL_ENV) this.sessionEnv.delete(s.session_id);
          else this.sessionEnv.set(s.session_id, env);
        }
        this.sessions = next;
        if (env === LOCAL_ENV) {
          this.pendingAsks = p.pending_asks;
          this.clients = p.clients;
        }
        this.changed();
        return;
      }
      case "session.listed": {
        const p = params as SessionListed;
        this.sessions = new Map(this.sessions);
        if (p.change === "deleted") {
          this.sessions.delete(p.session.session_id);
          if (this.terminals.list(p.session.session_id).length) this.terminals.forgetSession(p.session.session_id);
        }
        else {
          this.sessions.set(p.session.session_id, p.session);
          if (env !== LOCAL_ENV) this.sessionEnv.set(p.session.session_id, env);
        }
        this.changed();
        return;
      }
      case "config.changed":
      case "policy.changed": {
        const keys = (params as { keys?: string[] }).keys ?? [];
        this.configListeners.forEach((f) => f(keys));
        if (!keys.length || keys.some((k) => k === "model" || k === "hiddenModels" || k.startsWith("providers"))) void this.refreshLists();
        return;
      }
      case "mcp.status":
        this.mcpVersion++;
        this.changed();
        return;
      case "commands.changed":
        this.commandsVersion++;
        this.changed();
        return;
      case "catalog.updated":
      case "provider.status":
        void this.refreshLists();
        return;
      case "notification": {
        const n = params as UserNotification;
        this.toast({ title: n.title, body: n.body, tone: "info", link: n.link });
        this.osNotify(n.title, n.body ?? undefined);
        return;
      }
      case "daemon.restarting":
        this.toast({ title: "Engine is restarting", tone: "info" });
        return;
      default:
        return;
    }
  }

  private respondTo(env: string, reqId: number, result: { ok: unknown } | { error: WireError }): Promise<void> {
    return env === LOCAL_ENV ? this.platform.respond(reqId, result) : this.envs.respond(env, reqId, result);
  }

  private onServerRequest(env: string, reqId: number, method: string, params: unknown) {
    if (method !== "permission.ask") {
      void this.respondTo(env, reqId, { error: { code: -32601, message: `method not found: ${method}`, data: { kind: "method_not_found" } } });
      return;
    }
    const ask = (params as AskParams).ask;
    if (!ask?.id) return;
    if (env !== LOCAL_ENV) this.sessionEnv.set(ask.session_id, env);
    this.askReqs.set(ask.id, { env, reqId });
    this.reqAsks.set(reqKey(env, reqId), ask.id);
    // The turn is paused on us: tell the user if Genie isn't in front (05 §4 notifications).
    const title = this.sessions.get(ask.session_id)?.title;
    this.osNotify("Genie needs your approval", [ask.tool ?? ask.kind, title].filter(Boolean).join(" · "));
    this.chime();
    const s = this.open.get(ask.session_id);
    if (s) s.addAsk(ask);
    else this.toast({ title: "Genie needs your approval", body: ask.tool ?? ask.kind, tone: "info", link: `genie://session/${ask.session_id}` });
  }

  /** Answer an ask: as the reply to the daemon's request if it asked us, else `permission.respond`. */
  async answerAsk(ask: Ask, answer: AskAnswer) {
    const req = this.askReqs.get(ask.id);
    if (req) {
      this.askReqs.delete(ask.id);
      this.reqAsks.delete(reqKey(req.env, req.reqId));
      try {
        await this.respondTo(req.env, req.reqId, { ok: answer });
        this.open.get(ask.session_id)?.dropAsk(ask.id);
        return;
      } catch {
        /* the request went stale (reconnect): fall through to permission.respond */
      }
    }
    await this.clientFor(this.envOfSession(ask.session_id)).permission.respond({ ask_id: ask.id, ...answer });
    this.open.get(ask.session_id)?.dropAsk(ask.id);
  }

  // ---------- sessions ----------

  /** The store for an open session (subscribes on first use). */
  session(id: string): SessionStore {
    let s = this.open.get(id);
    if (!s) {
      s = new SessionStore(this, id);
      this.open.set(id, s);
      const env = this.envOfSession(id);
      // The session-less Browser pane's id: browser events only, nothing to load.
      if (id === STANDALONE_BROWSER) return s;
      if (env === LOCAL_ENV ? this.status.state === "ready" || this.status.state === "degraded" : this.envs.isReady(env)) void s.open();
    }
    return s;
  }

  closeSession(id: string) {
    const s = this.open.get(id);
    this.open.delete(id);
    void s?.close();
  }

  /** Model for new sessions (see `preferredModel`). */
  async defaultModel(): Promise<string | null> {
    return this.preferredModel();
  }

  async createSession(opts: {
    kind: SessionKind;
    workspacePath?: string;
    worktree?: boolean;
    agent?: string | null;
    projectId?: string | null;
    /** false: create it without opening it (side chat). */ select?: boolean;
    /** Code: the environment (default: the picker's). Chat always runs on this computer. */
    environment?: string;
    /** A Docs/Slides/Sheets workspace chat. */
    artifactKind?: ArtifactKind;
  }) {
    const model = await this.defaultModel();
    if (!model) throw new Error("no_provider_configured");
    const envId = opts.kind === "code" ? (opts.environment ?? this.ui.codeEnvironment) : LOCAL_ENV;
    const env = this.environment(envId);
    const custom = env?.kind === "custom" ? env : null;
    const conn = this.connectionId(envId);
    if (conn !== LOCAL_ENV && !this.envs.isReady(conn)) {
      await this.connectEnv(envId);
      if (!this.envs.isReady(conn)) throw new Error(this.envs.get(conn)?.status.detail ?? `${this.environment(conn)?.name ?? "That environment"} isn't connected yet.`);
    }
    const r = await this.clientFor(envId).session.create({
      ...(custom && Object.keys(custom.vars).length ? { env: custom.vars } : {}),
      ...(custom?.setupScript.trim() ? { setup_script: custom.setupScript } : {}),
      kind: opts.kind,
      model,
      effort: this.ui.effort,
      incognito: opts.kind === "chat" ? this.ui.incognito : false,
      project_id: opts.projectId ?? null,
      workspace_path: opts.workspacePath ?? null,
      worktree: opts.kind === "code" ? (opts.worktree ? "new" : "auto") : null,
      agent: opts.agent ?? null,
      ...(opts.artifactKind ? { artifact_kind: opts.artifactKind } : {}),
    });
    const summary: SessionSummary = { session_id: r.session_id, kind: opts.kind, status: "idle", updated_at: new Date().toISOString(), project_id: opts.projectId ?? null, workspace_id: opts.workspacePath ?? null, title: null, ...(opts.artifactKind ? { artifact_kind: opts.artifactKind } : {}) };
    if (conn !== LOCAL_ENV) this.sessionEnv.set(r.session_id, conn);
    if (!this.sessions.has(r.session_id)) {
      this.sessions = new Map(this.sessions).set(r.session_id, summary);
    }
    if (opts.workspacePath) this.addRecentWorkspace(opts.workspacePath, envId);
    if (opts.select === false) return r.session_id;
    if (opts.kind === "code") this.setUi({ codeWorkspace: opts.workspacePath ?? "" });
    this.selectSession(r.session_id);
    return r.session_id;
  }

  /** The Docs/Slides/Sheets kind of a workspace chat, or null for an ordinary session. */
  workspaceKind(id: string | null | undefined): ArtifactKind | null {
    const k = id ? this.sessions.get(id)?.artifact_kind : null;
    return isArtifactKind(k) ? k : null;
  }

  /** Docs/Slides/Sheets tile: a workspace chat with an empty artifact of that kind, opened. */
  async createArtifactSession(kind: ArtifactKind) {
    const sid = await this.createSession({ kind: "chat", artifactKind: kind, select: false });
    const title = { document: "Untitled document", slides: "Untitled presentation", sheet: "Untitled spreadsheet" }[kind];
    const r = await this.client.artifact.create({ session_id: sid, type: kind, title });
    this.pendingArtifact = { sessionId: sid, artifactId: r.artifact_id };
    this.selectSession(sid);
    return sid;
  }

  /** Move a Chat into a project, or out of it with `null` (`session.update.project_id`, `""` = out). */
  async moveToProject(id: string, projectId: string | null) {
    await this.client.session.update({ session_id: id, project_id: projectId ?? "" });
    const s = this.sessions.get(id);
    if (s) {
      this.sessions = new Map(this.sessions).set(id, { ...s, project_id: projectId });
      this.changed();
    }
  }

  /** After "Delete all data": forget everything local and reload from a fresh snapshot. */
  async reloadAfterDeleteAll() {
    for (const id of [...this.open.keys()]) this.closeSession(id);
    for (const id of [...this.sessions.keys()]) this.terminals.forgetSession(id);
    this.sessions = new Map();
    this.setUi({ activeSession: null, activeProject: null, view: "main", terminals: {} });
    try {
      await this.client.workspace.subscribe({});
    } catch (e) {
      this.platform.log("warn", `workspace.subscribe: ${errorMessage(e)}`);
    }
    await this.refreshLists();
  }

  async deleteSession(id: string) {
    await this.client.session.delete({ session_id: id });
    this.closeSession(id);
    this.terminals.forgetSession(id);
    this.sessions = new Map(this.sessions);
    this.sessions.delete(id);
    if (this.ui.activeSession === id) this.setUi({ activeSession: null });
    this.changed();
  }

  // ---------- misc ----------

  /** Is the app window in front? (OS notifications only go out when it isn't.) */
  isForeground: () => boolean = () => typeof document !== "undefined" && !document.hidden && document.hasFocus();

  /** OS notification when the window is in the background and the user allows them. */
  osNotify(title: string, body?: string) {
    if (!this.ui.osNotifications || this.isForeground()) return;
    void this.platform.notify(title, body).catch((e) => this.platform.log("warn", `notification: ${errorMessage(e)}`));
  }

  /** The completion sound, when it is on. */
  chime() {
    if (this.ui.completionSound) playChime();
  }

  onConfigChanged(f: Listener<string[]>) {
    this.configListeners.add(f);
    return () => {
      this.configListeners.delete(f);
    };
  }

  toast(t: Omit<Toast, "id">): number {
    const toast = { ...t, id: ++this.toastId };
    this.toasts = [...this.toasts.slice(-3), toast];
    this.changedNow();
    setTimeout(() => this.dismissToast(toast.id), t.duration ?? 8000);
    return toast.id;
  }

  /** The open confirmation (one at a time), answered through `confirm()`'s promise. */
  confirmAsk: { title: string; body?: string; action: string; danger?: boolean; resolve: (ok: boolean) => void } | null = null;

  /** Ask before something destructive; resolves true when the user confirms. Rendered by the
   *  shell's single confirm dialog (Cancel has the focus, Esc cancels). */
  confirm(o: { title: string; body?: string; action: string; danger?: boolean }): Promise<boolean> {
    this.confirmAsk?.resolve(false);
    return new Promise((resolve) => {
      this.confirmAsk = { ...o, resolve };
      this.changedNow();
    });
  }

  answerConfirm(ok: boolean) {
    const ask = this.confirmAsk;
    this.confirmAsk = null;
    this.changedNow();
    ask?.resolve(ok);
  }

  /** Unsent composer text and uploaded attachments per chat ("new" for a chat not yet created),
   *  so switching chats never throws away what the user was writing. In memory only. */
  drafts = new Map<string, { text: string; atts: import("./attachments").Attachment[] }>();

  dismissToast(id: number) {
    this.toasts = this.toasts.filter((t) => t.id !== id);
    this.changedNow();
  }

  describeError(e: unknown): string {
    const kind = errorKind(e);
    if (kind === "not_driver") return "Another client is driving this session. Take over to continue.";
    if (kind === "method_not_found") return "This engine doesn't support that yet.";
    return errorMessage(e);
  }

  get selfId(): string {
    return this.info?.client_instance_id ?? "";
  }

  /** Name for the greeting and profile row: the one set in Settings, else the OS account's. */
  get userName(): string {
    return this.ui.displayName.trim() || this.info?.user_name?.trim() || "";
  }
}
