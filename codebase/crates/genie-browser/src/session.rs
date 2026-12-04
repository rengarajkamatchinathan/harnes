//! The browser service (one per daemon) and per-session state: tabs, refs, last snapshot
//! per tab, take-over control, per-chat site grants, per-turn taint and step caps, and
//! downloads. Agent actions of one session run one at a time ([`Op`]).

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, Weak};
use std::time::{Duration, Instant};

use genie_protocol::api::browser::{
    BrowserStatus, BrowserTabParams, CaptureParams, CaptureResult, ClearWhat,
    FileChooserAnswerParams, InspectParams, InspectResult, NavAction as UserNav, NavigateParams,
    SiteState, TabActivateParams, TabIdResult, TabInfo, TabNewParams, TabsResult,
};
use genie_protocol::ask::{BrowserConfirm, Preview, SaveSuggestion};
use genie_protocol::common::{Mode, RuleScope, SessionKind};
use genie_protocol::event::{BrowserAction, SessionEvent};
use genie_tools::{PermissionRequest, ToolCtx, ToolError, ToolOutput};
use serde_json::{Value, json};
use tokio::sync::{OwnedMutexGuard, broadcast};
use tokio_util::task::TaskTracker;

use crate::backend::{BrowserBackend, BrowserError};
use crate::cdp::{CdpClient, CdpError, CdpEvent, str_at, wait_event};
use crate::host::{BrowserHost, ConfirmDecision, ConfirmRequest, Control};
use crate::site::{self, Category, Need, Provenance, SitePolicy, Source};
use crate::snapshot::{COMPUTED_STYLES, DIFF_CHARS, PageMeta, RefInfo, Snapshot, origin_of};

/// A setting read when it is needed (e.g. from the config hub).
#[derive(Clone)]
pub struct Flag(pub Arc<dyn Fn() -> bool + Send + Sync>);

impl Flag {
    pub fn get(&self) -> bool {
        (self.0)()
    }
}

impl std::fmt::Debug for Flag {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Flag({})", self.get())
    }
}

#[derive(Debug, Clone)]
pub struct BrowserConfig {
    /// Thumbnail after each `act` step in the audit record (research §4.5, default on).
    pub thumbnails: bool,
    /// Check in with the user after this many browser actions in one turn (06 §10).
    pub max_steps: u32,
    /// …or after this long.
    pub max_duration: Duration,
    /// Page load wait after navigation.
    pub load_timeout: Duration,
    /// Download quarantine (`<data dir>/browser/downloads`).
    pub downloads_dir: Option<PathBuf>,
    /// **Keep cookies** (ticket 47; default on). Off: cookies are cleared when the daemon
    /// exits, and once when the browser first starts in a daemon's life (after a crash).
    pub keep_cookies: Option<Flag>,
    /// **Local network access** (⋯ menu): `true` lets public pages reach local addresses.
    /// Unset or `false`: blocked ([`crate::network`]).
    pub local_network: Option<Flag>,
}

impl Default for BrowserConfig {
    fn default() -> Self {
        BrowserConfig {
            thumbnails: true,
            max_steps: 50,
            max_duration: Duration::from_secs(15 * 60),
            load_timeout: Duration::from_secs(20),
            downloads_dir: None,
            keep_cookies: None,
            local_network: None,
        }
    }
}

/// Every action's status (06 §10).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Ok,
    Blocked,
    NeedsConfirmation,
    UserInControl,
    /// The result was lost; never retried.
    Unknown,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Status::Ok => "ok",
            Status::Blocked => "blocked",
            Status::NeedsConfirmation => "needs_confirmation",
            Status::UserInControl => "user_in_control",
            Status::Unknown => "unknown",
        }
    }
}

/// What a browser tool returns to the model.
#[derive(Debug, Clone, PartialEq)]
pub struct Outcome {
    pub status: Status,
    pub tab_id: Option<String>,
    pub url: String,
    pub title: String,
    pub note: Option<String>,
    /// Page-derived text, framed as untrusted.
    pub body: Option<String>,
    pub origin: String,
}

impl Outcome {
    pub fn status(status: Status, note: impl Into<String>) -> Outcome {
        Outcome {
            status,
            tab_id: None,
            url: String::new(),
            title: String::new(),
            note: Some(note.into()),
            body: None,
            origin: String::new(),
        }
    }

    /// Plain text for the model. Page text is wrapped in `untrusted_web_content` with its
    /// origin (research §4.4 layer 1).
    pub fn to_text(&self) -> String {
        let mut s = format!("status: {}\n", self.status.as_str());
        if let Some(t) = &self.tab_id {
            s.push_str(&format!("tab: {t}\n"));
        }
        if !self.url.is_empty() {
            s.push_str(&format!("url: {}\n", self.url));
        }
        if !self.title.is_empty() {
            s.push_str(&format!("title: {}\n", self.title.replace('\n', " ")));
        }
        if let Some(n) = &self.note {
            s.push_str(&format!("note: {n}\n"));
        }
        if let Some(b) = &self.body {
            let b = b.replace("</untrusted_web_content", "&lt;/untrusted_web_content");
            s.push_str(&format!(
                "<untrusted_web_content origin=\"{}\">\n{}{}</untrusted_web_content>\n",
                self.origin,
                b,
                if b.ends_with('\n') { "" } else { "\n" }
            ));
        }
        s
    }
}

/// Early end of an action: an outcome for the model, or a tool error.
#[derive(Debug)]
pub enum Stop {
    Out(Box<Outcome>),
    Err(ToolError),
}

impl Stop {
    pub fn boxed(o: Outcome) -> Stop {
        Stop::Out(Box::new(o))
    }
}

impl From<ToolError> for Stop {
    fn from(e: ToolError) -> Self {
        Stop::Err(e)
    }
}

fn lost() -> Stop {
    Stop::boxed(Outcome::status(
        Status::Unknown,
        "the browser didn't answer; the action may or may not have happened. It was not \
         retried. Take a snapshot before continuing.",
    ))
}

/// Map a CDP failure during an action.
pub(crate) fn cdp_stop(e: CdpError) -> Stop {
    if e.result_lost() {
        lost()
    } else {
        Stop::Err(ToolError::failed(e.to_string()))
    }
}

/// A tab of one session.
#[derive(Debug, Clone, PartialEq)]
pub struct TabHandle {
    pub tab_id: String,
    pub target_id: String,
    pub cdp_session: String,
}

#[derive(Default)]
struct Shared {
    tabs: Vec<TabHandle>,
    active: Option<String>,
    control: Option<Control>,
    handed_back: bool,
    /// Tabs were re-created on a new connection (pop out): drop per-tab refs.
    stale: bool,
    next_tab: u32,
    client: Option<CdpClient>,
    /// The Browser tab's size (`browser.viewport`), applied to tabs as they are shown.
    viewport: Option<crate::view::Viewport>,
    /// Last known URL per tab, to re-open the tabs when the browser went away.
    urls: HashMap<String, String>,
    /// Tabs detached outside our tools, recently: closing the popped-out window detaches
    /// every tab just before the connection drops, and recovery re-opens them.
    lost: Vec<(TabHandle, Instant)>,
    /// The active tab when tabs started going away (`lost`).
    lost_active: Option<(String, Instant)>,
    /// Tab icons per tab: (origin read for, `data:` URL or `None` when it has none).
    icons: HashMap<String, (String, Option<String>)>,
}

#[derive(Default)]
struct TabState {
    refs: crate::snapshot::RefTable,
    last: Option<Snapshot>,
}

struct Turn {
    id: String,
    steps: u32,
    started: Instant,
    read_origins: Vec<String>,
    source: Option<String>,
}

#[derive(Default)]
pub(crate) struct Ops {
    tabs: HashMap<String, TabState>,
    /// "Allow for this chat" grants by site key.
    grants: HashMap<String, SiteState>,
    turn: Option<Turn>,
    /// `(origin, visible text)` of pages seen (exfiltration guard), newest last.
    seen: VecDeque<(String, String)>,
    /// Link targets seen on pages (page-provided URLs).
    links: HashSet<String>,
    approved_downloads: HashSet<String>,
}

/// How long a tab detached outside our tools is kept for re-opening: a closed window
/// detaches its tabs and then drops the connection a moment later.
const LOST_FOR: Duration = Duration::from_secs(10);

/// One Genie session's browser state.
pub struct BrowserSession {
    pub id: String,
    shared: StdMutex<Shared>,
    ops: Arc<tokio::sync::Mutex<Ops>>,
}

impl BrowserSession {
    fn new(id: &str) -> BrowserSession {
        BrowserSession {
            id: id.to_string(),
            shared: StdMutex::new(Shared::default()),
            ops: Arc::new(tokio::sync::Mutex::new(Ops::default())),
        }
    }

    fn with<R>(&self, f: impl FnOnce(&mut Shared) -> R) -> Option<R> {
        self.shared.lock().ok().map(|mut g| f(&mut g))
    }

    pub fn control(&self) -> Control {
        self.with(|s| s.control.unwrap_or(Control::Agent))
            .unwrap_or(Control::Agent)
    }

    pub(crate) fn viewport(&self) -> Option<crate::view::Viewport> {
        self.with(|s| s.viewport).flatten()
    }

    pub(crate) fn set_viewport(&self, v: crate::view::Viewport) {
        self.with(|s| s.viewport = Some(v));
    }

    pub(crate) fn set_control(&self, c: Control) {
        self.with(|s| s.control = Some(c));
    }

    /// The connection this session's tabs live on.
    pub(crate) fn client(&self) -> Option<CdpClient> {
        self.with(|s| s.client.clone()).flatten()
    }

    pub fn tabs(&self) -> Vec<TabHandle> {
        self.with(|s| s.tabs.clone()).unwrap_or_default()
    }

    pub fn active_tab(&self) -> Option<TabHandle> {
        self.with(|s| {
            let a = s.active.clone()?;
            s.tabs.iter().find(|t| t.tab_id == a).cloned()
        })
        .flatten()
    }

    pub fn tab(&self, tab_id: &str) -> Option<TabHandle> {
        self.with(|s| s.tabs.iter().find(|t| t.tab_id == tab_id).cloned())
            .flatten()
    }

    /// Tabs detached outside our tools within [`LOST_FOR`].
    fn recently_lost(&self) -> Vec<TabHandle> {
        self.with(|g| {
            g.lost
                .iter()
                .filter(|(_, at)| at.elapsed() < LOST_FOR)
                .map(|(t, _)| t.clone())
                .collect()
        })
        .unwrap_or_default()
    }

    fn owns_target(&self, target_id: &str) -> bool {
        self.with(|s| s.tabs.iter().any(|t| t.target_id == target_id))
            .unwrap_or(false)
    }
}

/// A download seen in the browser (quarantine folder, research §4.1).
#[derive(Debug, Clone, PartialEq)]
pub struct Download {
    pub seq: u64,
    pub guid: String,
    pub url: String,
    pub filename: String,
    pub frame_id: String,
    pub session_id: Option<String>,
    /// `in_progress | completed | canceled`.
    pub state: String,
    pub received: u64,
    pub total: u64,
}

/// The browser subsystem: one per daemon.
pub struct Browser {
    me: Weak<Browser>,
    pub(crate) backend: Arc<dyn BrowserBackend>,
    pub sites: Arc<SitePolicy>,
    pub(crate) host: Arc<dyn BrowserHost>,
    pub(crate) cfg: BrowserConfig,
    pub(crate) tasks: TaskTracker,
    sessions: StdMutex<HashMap<String, Arc<BrowserSession>>>,
    watched: tokio::sync::Mutex<Option<CdpClient>>,
    downloads: StdMutex<Vec<Download>>,
    download_seq: AtomicU64,
    pub(crate) casts: crate::screencast::Casts,
    /// File pickers opened during take-over, waiting for `browser.file_chooser.answer`.
    choosers: StdMutex<HashMap<String, Chooser>>,
    chooser_seq: AtomicU64,
    /// Console messages per tab (`browser_console`, auto-verify; ticket 47).
    pub(crate) console: StdMutex<crate::console::ConsoleLog>,
    /// Cookies were cleared at the first start (Keep cookies off).
    cookies_cleared: std::sync::atomic::AtomicBool,
    /// Serialises re-opening tabs on a new browser (recovery, pop out).
    reopening: tokio::sync::Mutex<()>,
}

/// A pending file picker (SA-24).
struct Chooser {
    session_id: String,
    cdp_session: String,
    backend_node: i64,
}

/// The element at viewport point `(x, y)`: a selector (id, else up to 5 levels of tag,
/// two stable classes and `:nth-of-type`), text, HTML, box and scroll offset.
const INSPECT_JS: &str = r#"(x, y) => {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  const esc = (s) => (window.CSS && CSS.escape) ? CSS.escape(s) : s;
  const unique = (q) => { try { return document.querySelectorAll(q).length === 1; } catch (_) { return false; } };
  const part = (e) => {
    if (e.id && unique('#' + esc(e.id))) return { s: '#' + esc(e.id), done: true };
    let p = e.tagName.toLowerCase();
    const cls = [...e.classList].filter((c) => !/^(css|sc|jsx|svelte|emotion)-|^_|\d{3,}/.test(c)).slice(0, 2);
    if (cls.length) p += '.' + cls.map(esc).join('.');
    const par = e.parentElement;
    if (par) {
      const same = [...par.children].filter((c) => c.tagName === e.tagName);
      if (same.length > 1) p += ':nth-of-type(' + (same.indexOf(e) + 1) + ')';
    }
    return { s: p, done: false };
  };
  const parts = [];
  for (let e = el; e && e.nodeType === 1 && e !== document.documentElement && parts.length < 5; e = e.parentElement) {
    const { s, done } = part(e);
    parts.unshift(s);
    if (done || unique(parts.join(' > '))) break;
  }
  const r = el.getBoundingClientRect();
  return { selector: parts.join(' > '), tag: el.tagName.toLowerCase(),
    text: (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 500),
    html: el.outerHTML.slice(0, 1500), x: r.left, y: r.top, w: r.width, h: r.height,
    sx: window.scrollX, sy: window.scrollY, url: location.href };
}"#;

/// The most text `browser.copy` returns.
const MAX_COPY_CHARS: usize = 1_000_000;

/// The selection, or the selected part of a focused text field (`getSelection` doesn't see
/// inside inputs).
const SELECTION_JS: &str = "(() => { const a = document.activeElement; \
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && typeof a.selectionStart === 'number') \
      return a.value.slice(a.selectionStart, a.selectionEnd); \
    return String(window.getSelection() || ''); })()";

/// Attach to a page target (flat session), enable page events and intercept file pickers
/// (they are answered by the user during take-over, never by the agent).
pub(crate) async fn attach_page(c: &CdpClient, target: &str) -> Result<String, CdpError> {
    let a = c
        .call(
            "Target.attachToTarget",
            json!({"targetId": target, "flatten": true}),
        )
        .await?;
    let sid = str_at(&a, &["sessionId"]).unwrap_or("").to_string();
    c.call_in(Some(&sid), "Page.enable", json!({})).await?;
    // Headless: client hints (`Sec-CH-UA`, `navigator.userAgentData`) matching the headed
    // User-Agent of the launch flags; sites challenge `HeadlessChrome` on sight.
    if let Ok(v) = c.call("Browser.getVersion", json!({})).await
        && let Some(o) = crate::backend::headed_ua_override(&v)
        && let Err(e) = c
            .call_in(Some(&sid), "Emulation.setUserAgentOverride", o)
            .await
    {
        tracing::warn!(error = %e, "user agent override failed");
    }
    if let Err(e) = c
        .call_in(
            Some(&sid),
            "Page.setInterceptFileChooserDialog",
            json!({"enabled": true}),
        )
        .await
    {
        tracing::warn!(error = %e, "file chooser interception unavailable");
    }
    // Local network access: requests to local addresses pause for `crate::network::allow`.
    if let Err(e) = c
        .call_in(
            Some(&sid),
            "Fetch.enable",
            crate::network::fetch_enable_params(),
        )
        .await
    {
        tracing::warn!(error = %e, "local network guard unavailable");
    }
    // Console messages, exceptions and browser log entries (`browser_console`).
    for domain in ["Runtime.enable", "Log.enable"] {
        if let Err(e) = c.call_in(Some(&sid), domain, json!({})).await {
            tracing::warn!(error = %e, domain, "console capture unavailable");
        }
    }
    Ok(sid)
}

impl Browser {
    pub fn new(
        backend: Arc<dyn BrowserBackend>,
        host: Arc<dyn BrowserHost>,
        sites: Arc<SitePolicy>,
        cfg: BrowserConfig,
        tasks: TaskTracker,
    ) -> Arc<Browser> {
        Arc::new_cyclic(|me| Browser {
            me: me.clone(),
            backend,
            sites,
            host,
            cfg,
            tasks,
            sessions: StdMutex::new(HashMap::new()),
            watched: tokio::sync::Mutex::new(None),
            downloads: StdMutex::new(Vec::new()),
            download_seq: AtomicU64::new(0),
            casts: crate::screencast::Casts::default(),
            choosers: StdMutex::new(HashMap::new()),
            chooser_seq: AtomicU64::new(0),
            console: StdMutex::new(crate::console::ConsoleLog::default()),
            cookies_cleared: std::sync::atomic::AtomicBool::new(false),
            reopening: tokio::sync::Mutex::new(()),
        })
    }

    pub(crate) fn weak(&self) -> Weak<Browser> {
        self.me.clone()
    }

    /// The session's browser state (created on first use).
    pub fn session(&self, session_id: &str) -> Arc<BrowserSession> {
        let Ok(mut g) = self.sessions.lock() else {
            return Arc::new(BrowserSession::new(session_id));
        };
        g.entry(session_id.to_string())
            .or_insert_with(|| Arc::new(BrowserSession::new(session_id)))
            .clone()
    }

    fn existing(&self, session_id: &str) -> Option<Arc<BrowserSession>> {
        self.sessions.lock().ok()?.get(session_id).cloned()
    }

    pub(crate) fn existing_session(&self, session_id: &str) -> Option<Arc<BrowserSession>> {
        self.existing(session_id)
    }

    /// `browser.status`.
    pub async fn status(&self) -> BrowserStatus {
        self.backend.status().await
    }

    /// A live connection; (re)arms the download watcher on a new one.
    pub async fn client(&self) -> Result<CdpClient, BrowserError> {
        let c = self.backend.connect().await?;
        let mut w = self.watched.lock().await;
        if !w.as_ref().is_some_and(|x| x.same_connection(&c)) {
            let mut p = json!({"behavior": "allowAndName", "eventsEnabled": true});
            if let Some(d) = &self.cfg.downloads_dir {
                p["downloadPath"] = json!(d.to_string_lossy());
            } else {
                p["behavior"] = json!("deny");
            }
            if !self.keep_cookies()
                && !self.cookies_cleared.swap(true, Ordering::SeqCst)
                && let Err(e) = c.call("Storage.clearCookies", json!({})).await
            {
                tracing::warn!(error = %e, "clearing cookies at start failed");
            }
            if let Err(e) = c.call("Browser.setDownloadBehavior", p).await {
                tracing::warn!(error = %e, "setDownloadBehavior failed");
            }
            // Pop-ups from the user's clicks join the tab strip (`Target.targetCreated`).
            if let Err(e) = c
                .call("Target.setDiscoverTargets", json!({"discover": true}))
                .await
            {
                tracing::warn!(error = %e, "setDiscoverTargets failed");
            }
            let me = self.me.clone();
            let mut rx = c.subscribe();
            let conn = c.clone();
            self.tasks.spawn(async move {
                loop {
                    match rx.recv().await {
                        Ok(e) => match me.upgrade() {
                            Some(b) if e.method == "Fetch.requestPaused" => {
                                b.answer_paused(&conn, e)
                            }
                            Some(b) => b.on_download_event(&e),
                            None => break,
                        },
                        Err(broadcast::error::RecvError::Lagged(_)) => {}
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
            });
            *w = Some(c.clone());
        }
        Ok(c)
    }

    fn local_network_allowed(&self) -> bool {
        self.cfg.local_network.as_ref().is_some_and(Flag::get)
    }

    /// A request to a local address paused (`Fetch.enable` in `attach_page`): continue it
    /// or fail it as blocked, per **Local network access**.
    fn answer_paused(&self, c: &CdpClient, e: CdpEvent) {
        let Some(id) = e.params["requestId"].as_str().map(String::from) else {
            return;
        };
        let ok = crate::network::allow(&e.params, self.local_network_allowed());
        let c = c.clone();
        self.tasks.spawn(async move {
            let (method, params) = if ok {
                ("Fetch.continueRequest", json!({"requestId": id}))
            } else {
                (
                    "Fetch.failRequest",
                    json!({"requestId": id, "errorReason": "BlockedByClient"}),
                )
            };
            if let Err(err) = c.call_in(e.session_id.as_deref(), method, params).await {
                tracing::debug!(error = %err, method, "answering a paused request failed");
            }
        });
    }

    fn on_download_event(&self, e: &CdpEvent) {
        if let Some(cdp) = e.session_id.as_deref() {
            if let Some(entry) = crate::console::from_event(&e.method, &e.params) {
                if let Ok(mut log) = self.console.lock() {
                    log.push(cdp, entry);
                }
                return;
            }
            // A new document in the tab: its log starts over.
            if e.method == "Page.frameNavigated"
                && e.params["frame"]["parentId"].is_null()
                && let Ok(mut log) = self.console.lock()
            {
                log.clear(cdp);
            }
        }
        match e.method.as_str() {
            // A page opened a file picker. Only the user, while in control, answers it.
            "Page.fileChooserOpened" => {
                let Some(cdp) = e.session_id.as_deref() else {
                    return;
                };
                let found = self.sessions.lock().ok().and_then(|g| {
                    g.values().find_map(|s| {
                        s.tabs()
                            .into_iter()
                            .find(|t| t.cdp_session == cdp)
                            .map(|t| (s.clone(), t))
                    })
                });
                let Some((s, tab)) = found else { return };
                if s.control() != Control::User {
                    tracing::debug!(tab = %tab.tab_id, "file chooser opened by the agent ignored");
                    return;
                }
                let Some(node) = e.params["backendNodeId"].as_i64() else {
                    return;
                };
                let id = format!("fc{}", self.chooser_seq.fetch_add(1, Ordering::SeqCst) + 1);
                if let Ok(mut g) = self.choosers.lock() {
                    g.insert(
                        id.clone(),
                        Chooser {
                            session_id: s.id.clone(),
                            cdp_session: cdp.to_string(),
                            backend_node: node,
                        },
                    );
                }
                self.host.file_chooser(
                    &s.id,
                    genie_protocol::event::BrowserFileChooser {
                        chooser_id: id,
                        tab_id: tab.tab_id,
                        multiple: e.params["mode"] == "selectMultiple",
                    },
                );
            }
            // A page opened a pop-up. Outside a turn it came from the user's click, so it
            // joins the tab strip and is shown; during a turn the agent adopts it itself.
            "Target.targetCreated" => {
                let info = &e.params["targetInfo"];
                let opener = info["openerId"].as_str().unwrap_or("");
                let Some(target) = info["targetId"].as_str().map(String::from) else {
                    return;
                };
                if info["type"] != "page" || opener.is_empty() {
                    return;
                }
                let owner = self
                    .sessions
                    .lock()
                    .ok()
                    .and_then(|g| g.values().find(|s| s.owns_target(opener)).cloned());
                let Some(s) = owner else { return };
                if self.host.turn_active(&s.id) {
                    return;
                }
                let me = self.me.clone();
                self.tasks.spawn(async move {
                    if let Some(b) = me.upgrade() {
                        b.adopt_user_popup(&s, &target).await;
                    }
                });
            }
            // A tab went away outside our tools (closed in the popped-out window, crashed).
            "Target.detachedFromTarget" => {
                let Some(cdp) = str_at(&e.params, &["sessionId"]) else {
                    return;
                };
                let owner = self.sessions.lock().ok().and_then(|g| {
                    g.values()
                        .find(|s| s.tabs().iter().any(|t| t.cdp_session == cdp))
                        .cloned()
                });
                if let Ok(mut log) = self.console.lock() {
                    log.clear(cdp);
                }
                if let Some(s) = owner {
                    s.with(|g| {
                        let gone = g
                            .tabs
                            .iter()
                            .find(|t| t.cdp_session == cdp)
                            .map(|t| t.tab_id.clone());
                        let now = Instant::now();
                        g.lost.retain(|(_, at)| now.duration_since(*at) < LOST_FOR);
                        if let Some(t) = g.tabs.iter().find(|t| t.cdp_session == cdp) {
                            g.lost.push((t.clone(), now));
                        }
                        if !g
                            .lost_active
                            .as_ref()
                            .is_some_and(|(_, at)| now.duration_since(*at) < LOST_FOR)
                        {
                            g.lost_active = g.active.clone().map(|a| (a, now));
                        }
                        g.tabs.retain(|t| t.cdp_session != cdp);
                        if g.active.is_some() && g.active == gone {
                            g.active = g.tabs.last().map(|t| t.tab_id.clone());
                        }
                    });
                    self.spawn_sync(&s.id);
                }
            }
            "Browser.downloadWillBegin" => {
                let frame = str_at(&e.params, &["frameId"]).unwrap_or("").to_string();
                let session = self.sessions.lock().ok().and_then(|g| {
                    g.values()
                        .find(|s| s.owns_target(&frame))
                        .map(|s| s.id.clone())
                });
                let d = Download {
                    seq: self.download_seq.fetch_add(1, Ordering::SeqCst) + 1,
                    guid: str_at(&e.params, &["guid"]).unwrap_or("").into(),
                    url: str_at(&e.params, &["url"]).unwrap_or("").into(),
                    filename: str_at(&e.params, &["suggestedFilename"])
                        .unwrap_or("")
                        .into(),
                    frame_id: frame,
                    session_id: session,
                    state: "in_progress".into(),
                    received: 0,
                    total: 0,
                };
                if let Ok(mut g) = self.downloads.lock() {
                    g.push(d);
                }
            }
            "Browser.downloadProgress" => {
                let guid = str_at(&e.params, &["guid"]).unwrap_or("");
                if let Ok(mut g) = self.downloads.lock()
                    && let Some(d) = g.iter_mut().find(|d| d.guid == guid)
                {
                    d.received = e.params["receivedBytes"].as_f64().unwrap_or(0.0) as u64;
                    d.total = e.params["totalBytes"].as_f64().unwrap_or(0.0) as u64;
                    d.state = match str_at(&e.params, &["state"]) {
                        Some("completed") => "completed",
                        Some("canceled") => "canceled",
                        _ => "in_progress",
                    }
                    .into();
                }
            }
            _ => {}
        }
    }

    pub fn downloads(&self, session_id: &str) -> Vec<Download> {
        self.downloads
            .lock()
            .map(|g| {
                g.iter()
                    .filter(|d| d.session_id.as_deref() == Some(session_id))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }

    // ------------------------------------------------------------ daemon controls (05 §9)

    /// `browser.takeover`: the agent pauses; tools return `user_in_control`.
    pub fn takeover(&self, session_id: &str) {
        let s = self.session(session_id);
        s.set_control(Control::User);
        self.host.control_changed(session_id, Control::User);
    }

    /// `browser.handback`: the next tool result carries a fresh snapshot and a note that
    /// the user acted (D56).
    pub fn handback(&self, session_id: &str) {
        let s = self.session(session_id);
        s.with(|g| {
            g.control = Some(Control::Agent);
            g.handed_back = true;
        });
        self.host.control_changed(session_id, Control::Agent);
    }

    /// `browser.stop`: the agent stops driving. The daemon interrupts the turn, which
    /// cancels the running browser tool; tabs and the live view stay so the user can look
    /// at the page or take over. A pending approval card is answered by the interrupt.
    pub async fn stop(&self, session_id: &str) {
        let s = self.session(session_id);
        let was_waiting = s
            .with(|g| {
                let w = g.control == Some(Control::WaitingForApproval);
                if w {
                    g.control = Some(Control::Agent);
                }
                w
            })
            .unwrap_or(false);
        if was_waiting {
            self.host.control_changed(session_id, Control::Agent);
        }
    }

    /// Close the session's tabs (session deleted or evicted).
    pub async fn end_session(&self, session_id: &str) {
        crate::screencast::stop_session(self, session_id).await;
        let s = self
            .sessions
            .lock()
            .ok()
            .and_then(|mut g| g.remove(session_id));
        if let Some(s) = s
            && let Some(c) = s.with(|g| g.client.clone()).flatten()
        {
            for t in s.tabs() {
                let _ = c
                    .call("Target.closeTarget", json!({"targetId": t.target_id}))
                    .await;
            }
        }
    }

    /// `browser.copy` (SA-24): the selected text of a tab, only while the user is in
    /// control (a user keypress in the take-over view asks for it).
    pub async fn copy_selection(
        &self,
        session_id: &str,
        tab_id: &str,
    ) -> Result<String, BrowserError> {
        let s = self.session(session_id);
        // While the agent is idle the page is the user's to use directly (t47).
        if s.control() != Control::User && self.host.turn_active(session_id) {
            return Err(BrowserError::Launch(
                "copying from the page needs you in control (Take over)".into(),
            ));
        }
        let (Some(t), Some(c)) = (s.tab(tab_id), s.client()) else {
            return Err(BrowserError::Launch(format!("no tab {tab_id}")));
        };
        let r = c
            .call_in(
                Some(&t.cdp_session),
                "Runtime.evaluate",
                json!({"expression": SELECTION_JS, "returnByValue": true}),
            )
            .await?;
        let text = r["result"]["value"].as_str().unwrap_or("");
        Ok(text.chars().take(MAX_COPY_CHARS).collect())
    }

    /// `browser.inspect` (Element select, ticket 47): the element under a screencast point,
    /// with a selector, its text and HTML, its box and optionally a JPEG crop. Read-only:
    /// it works whoever is in control.
    /// `browser.capture` (ticket 48): a JPEG of the viewport of the tab showing `p.url`
    /// (or the active tab), with its title, for chat's preview card. Never launches a
    /// browser or opens a tab.
    pub async fn capture(&self, p: &CaptureParams) -> Result<CaptureResult, BrowserError> {
        if self.existing(&p.session_id).is_none() {
            return Err(BrowserError::Invalid(
                "no browser is open for this session".into(),
            ));
        }
        let tabs = self.tabs(&p.session_id).await.tabs;
        let want = p
            .url
            .as_deref()
            .map(|u| u.trim_end_matches('/').to_string());
        let info = match &want {
            Some(w) => tabs
                .iter()
                .find(|t| t.url.trim_end_matches('/').starts_with(w.as_str())),
            None => tabs.iter().find(|t| t.active),
        }
        .cloned()
        .ok_or_else(|| BrowserError::Invalid("no tab shows that page".into()))?;
        let s = self.session(&p.session_id);
        let (Some(t), Some(c)) = (s.tab(&info.tab_id), s.client()) else {
            return Err(BrowserError::Invalid(format!("no tab {}", info.tab_id)));
        };
        let shot = c
            .call_in(
                Some(t.cdp_session.as_str()),
                "Page.captureScreenshot",
                json!({"format": "jpeg", "quality": 70}),
            )
            .await?;
        let image_b64 = shot["data"]
            .as_str()
            .ok_or_else(|| BrowserError::Invalid("the page could not be captured".into()))?
            .to_string();
        Ok(CaptureResult {
            tab_id: info.tab_id,
            url: info.url,
            title: info.title,
            image_b64,
        })
    }

    pub async fn inspect(&self, p: &InspectParams) -> Result<InspectResult, BrowserError> {
        let s = self.session(&p.session_id);
        let (Some(t), Some(c)) = (s.tab(&p.tab_id), s.client()) else {
            return Err(BrowserError::Invalid(format!("no tab {}", p.tab_id)));
        };
        let sid = Some(t.cdp_session.as_str());
        let expr = format!("({INSPECT_JS})({}, {})", p.x, p.y);
        let r = c
            .call_in(
                sid,
                "Runtime.evaluate",
                json!({"expression": expr, "returnByValue": true}),
            )
            .await?;
        let v = &r["result"]["value"];
        if v.is_null() {
            return Err(BrowserError::Invalid("no element there".into()));
        }
        let f = |k: &str| v[k].as_f64().unwrap_or(0.0);
        let st = |k: &str| v[k].as_str().unwrap_or("").to_string();
        let mut out = InspectResult {
            selector: st("selector"),
            tag: st("tag"),
            text: st("text"),
            html: st("html"),
            x: f("x"),
            y: f("y"),
            w: f("w"),
            h: f("h"),
            url: st("url"),
            image_b64: None,
        };
        if p.capture && out.w >= 1.0 && out.h >= 1.0 {
            // Page coordinates; a little margin, capped so a huge element stays a cheap crop.
            let pad = 4.0;
            let clip = json!({
                "x": (out.x + f("sx") - pad).max(0.0),
                "y": (out.y + f("sy") - pad).max(0.0),
                "width": (out.w + 2.0 * pad).min(1600.0),
                "height": (out.h + 2.0 * pad).min(1200.0),
                "scale": 1,
            });
            let shot = c
                .call_in(
                    sid,
                    "Page.captureScreenshot",
                    json!({"format": "jpeg", "quality": 80, "clip": clip, "captureBeyondViewport": true}),
                )
                .await?;
            out.image_b64 = shot["data"].as_str().map(String::from);
        }
        Ok(out)
    }

    /// `browser.file_chooser.answer`: put the user's files into the input that opened the
    /// picker (empty `files` cancels).
    pub async fn file_chooser_answer(
        &self,
        p: &FileChooserAnswerParams,
    ) -> Result<(), BrowserError> {
        let ch = self
            .choosers
            .lock()
            .ok()
            .and_then(|mut g| g.remove(&p.chooser_id))
            .filter(|c| c.session_id == p.session_id)
            .ok_or_else(|| BrowserError::Launch(format!("no file picker {}", p.chooser_id)))?;
        if p.files.is_empty() {
            return Ok(());
        }
        if let Some(bad) = p.files.iter().find(|f| !std::path::Path::new(f).is_file()) {
            return Err(BrowserError::Launch(format!("not a file: {bad}")));
        }
        let c = self
            .session(&p.session_id)
            .client()
            .ok_or_else(|| BrowserError::Launch("the browser isn't running".into()))?;
        c.call_in(
            Some(&ch.cdp_session),
            "DOM.setFileInputFiles",
            json!({"files": p.files, "backendNodeId": ch.backend_node}),
        )
        .await?;
        Ok(())
    }

    /// `browser.popout` (05 §9): show the real browser window. A headless browser is
    /// restarted with windows and every session's tabs are re-opened at their URLs; the
    /// profile keeps cookies, so sign-ins survive (unsaved form input doesn't). The next
    /// tool result tells the agent the page may have changed.
    pub async fn popout(&self, session_id: &str) -> Result<(), BrowserError> {
        let _reopening = self.reopening.lock().await;
        // The popped-out window was closed: pop out again (re-open the tabs headed).
        let gone = self
            .session(session_id)
            .client()
            .is_some_and(|c| c.is_closed());
        if !self.backend.headed() || gone {
            let sessions: Vec<Arc<BrowserSession>> = self
                .sessions
                .lock()
                .map(|g| g.values().cloned().collect())
                .unwrap_or_default();
            let mut open = Vec::new();
            for s in &sessions {
                if s.tabs().is_empty() {
                    continue;
                }
                let c = s.client().filter(|c| !c.is_closed());
                let known = s.with(|g| g.urls.clone()).unwrap_or_default();
                let mut tabs = Vec::new();
                for t in s.tabs() {
                    let live = match &c {
                        Some(c) => target_info(c, &t.target_id)
                            .await
                            .map(|(u, _)| u)
                            .unwrap_or_default(),
                        None => String::new(),
                    };
                    let url = if live.is_empty() {
                        known.get(&t.tab_id).cloned().unwrap_or_default()
                    } else {
                        live
                    };
                    tabs.push((t.tab_id, url));
                }
                open.push((s.clone(), tabs, s.active_tab().map(|t| t.tab_id)));
            }
            let c = self.backend.relaunch_headed().await?;
            // The new window opens on its own blank tab; ours replace it.
            let initial: Vec<String> = c
                .call("Target.getTargets", json!({}))
                .await?
                .get("targetInfos")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter(|t| t["type"] == "page")
                .filter_map(|t| t["targetId"].as_str().map(String::from))
                .collect();
            for (s, tabs, active) in open {
                let mut handles = Vec::new();
                for (tab_id, url) in tabs {
                    let url = if is_web(&url) {
                        url
                    } else {
                        "about:blank".into()
                    };
                    let r = c.call("Target.createTarget", json!({"url": url})).await?;
                    let target = str_at(&r, &["targetId"]).unwrap_or("").to_string();
                    let sid = attach_page(&c, &target).await?;
                    handles.push(TabHandle {
                        tab_id,
                        target_id: target,
                        cdp_session: sid,
                    });
                }
                s.with(|g| {
                    let keep = active.filter(|a| handles.iter().any(|t| &t.tab_id == a));
                    g.active = keep.or_else(|| handles.last().map(|t| t.tab_id.clone()));
                    g.tabs = handles;
                    g.client = Some(c.clone());
                    g.stale = true;
                    g.handed_back = true;
                });
            }
            if self.session(session_id).tabs().is_empty() {
                // Nothing of this session was open: keep the window's own tab instead.
                let s = self.session(session_id);
                if let Some(target) = initial.first() {
                    let sid = attach_page(&c, target).await?;
                    s.with(|g| {
                        g.next_tab += 1;
                        let h = TabHandle {
                            tab_id: format!("t{}", g.next_tab),
                            target_id: target.clone(),
                            cdp_session: sid,
                        };
                        g.active = Some(h.tab_id.clone());
                        g.tabs = vec![h];
                        g.client = Some(c.clone());
                    });
                }
            } else {
                for t in &initial {
                    let _ = c.call("Target.closeTarget", json!({"targetId": t})).await;
                }
            }
            // Re-arm the download watcher on the new connection.
            self.client().await?;
            for s in &sessions {
                self.sync_casts(&s.id).await;
            }
            self.sync_casts(session_id).await;
        }
        let s = self.session(session_id);
        if let (Some(t), Some(c)) = (s.active_tab(), s.client()) {
            c.call_in(Some(&t.cdp_session), "Page.bringToFront", json!({}))
                .await?;
        }
        Ok(())
    }

    /// `browser.tabs`.
    pub async fn tabs(&self, session_id: &str) -> TabsResult {
        let Some(s) = self.existing(session_id) else {
            return TabsResult { tabs: vec![] };
        };
        // The panel polls this: a closed popped-out window comes back into the panel.
        if let Err(e) = self.recover(&s).await {
            tracing::warn!(error = %e, "re-opening the session's tabs failed");
        }
        let c = s.with(|g| g.client.clone()).flatten();
        let active = s.active_tab().map(|t| t.tab_id);
        let mut tabs = Vec::new();
        for t in s.tabs() {
            let (url, title) = match &c {
                Some(c) => target_info(c, &t.target_id).await.unwrap_or_default(),
                None => Default::default(),
            };
            let mut favicon = None;
            if is_web(&url) {
                s.with(|g| g.urls.insert(t.tab_id.clone(), url.clone()));
                let origin = origin_of(&url);
                let cached = s.with(|g| g.icons.get(&t.tab_id).cloned()).flatten();
                match cached {
                    Some((o, icon)) if o == origin => favicon = icon,
                    _ => {
                        if let Some(c) = c.clone() {
                            // Read once per tab and origin, off the poll; the next one shows it.
                            s.with(|g| g.icons.insert(t.tab_id.clone(), (origin.clone(), None)));
                            let (s2, tab, cdp) =
                                (s.clone(), t.tab_id.clone(), t.cdp_session.clone());
                            self.tasks.spawn(async move {
                                let icon = read_favicon(&c, &cdp).await;
                                s2.with(|g| g.icons.insert(tab, (origin, icon)));
                            });
                        }
                    }
                }
            }
            tabs.push(TabInfo {
                active: active.as_deref() == Some(t.tab_id.as_str()),
                tab_id: t.tab_id,
                url,
                title,
                favicon,
            });
        }
        TabsResult { tabs }
    }

    /// `browser.tab.activate`: the user switched the viewed tab.
    pub async fn tab_activate(&self, p: &TabActivateParams) -> Result<(), BrowserError> {
        let s = self.session(&p.session_id);
        let Some(t) = s.tab(&p.tab_id) else {
            return Err(BrowserError::Launch(format!("no tab {}", p.tab_id)));
        };
        s.with(|g| g.active = Some(t.tab_id.clone()));
        if let Some(c) = s.client() {
            c.call("Target.activateTarget", json!({"targetId": t.target_id}))
                .await?;
        }
        self.sync_casts(&p.session_id).await;
        Ok(())
    }

    fn keep_cookies(&self) -> bool {
        self.cfg.keep_cookies.as_ref().is_none_or(Flag::get)
    }

    /// Daemon exit: with **Keep cookies** off, clear them in the running browser (never
    /// starts one just for that).
    pub async fn before_shutdown(&self) {
        if self.keep_cookies() {
            return;
        }
        let live = self.watched.lock().await.clone().filter(|c| !c.is_closed());
        if let Some(c) = live
            && let Err(e) = c.call("Storage.clearCookies", json!({})).await
        {
            tracing::warn!(error = %e, "clearing cookies at exit failed");
        }
    }

    /// `browser.data.clear`.
    pub async fn clear_data(&self, what: ClearWhat) -> Result<(), BrowserError> {
        let c = self.client().await?;
        c.call("Storage.clearCookies", json!({})).await?;
        if what == ClearWhat::All {
            // Cache and site storage need a page session.
            let r = c
                .call("Target.createTarget", json!({"url": "about:blank"}))
                .await?;
            let target = str_at(&r, &["targetId"]).unwrap_or("").to_string();
            let a = c
                .call(
                    "Target.attachToTarget",
                    json!({"targetId": target, "flatten": true}),
                )
                .await?;
            let sid = str_at(&a, &["sessionId"]).map(String::from);
            let _ = c
                .call_in(sid.as_deref(), "Network.clearBrowserCache", json!({}))
                .await;
            let _ = c
                .call("Target.closeTarget", json!({"targetId": target}))
                .await;
        }
        Ok(())
    }

    // ------------------------------------------------- the user's own browsing (t47)

    /// The user did something in the browser. During a turn that pauses the agent (D56);
    /// otherwise the agent's next action just gets the "user acted" note.
    pub(crate) fn user_acted(&self, s: &BrowserSession) {
        if self.host.turn_active(&s.id) {
            if s.control() != Control::User {
                s.set_control(Control::User);
                self.host.control_changed(&s.id, Control::User);
            }
        } else {
            s.with(|g| g.handed_back = true);
        }
    }

    /// A `browser.navigate` happened. The client's own opens (`auto`, a dev server that
    /// came up) never pause the agent; they only mark the page as changed so the agent's
    /// next action gets a fresh snapshot.
    fn navigated(&self, s: &BrowserSession, auto: bool) {
        if auto {
            s.with(|g| g.handed_back = true);
        } else {
            self.user_acted(s);
        }
    }

    /// The session's browser went away (the user closed the popped-out window, a crash):
    /// start it again and re-open the session's tabs at their last known URLs, so the
    /// Browser tab, take over and pop out keep working. Cookies live in the profile, so
    /// sign-ins survive.
    pub(crate) async fn recover(&self, s: &BrowserSession) -> Result<(), BrowserError> {
        let dead = |s: &BrowserSession| {
            s.client().is_some_and(|c| c.is_closed())
                && (!s.tabs().is_empty() || !s.recently_lost().is_empty())
        };
        if !dead(s) {
            return Ok(());
        }
        let _reopening = self.reopening.lock().await;
        if !dead(s) {
            return Ok(()); // pop out or another caller re-opened them meanwhile
        }
        let c = self.client().await?;
        let known = s.with(|g| g.urls.clone()).unwrap_or_default();
        let lost_active = s
            .with(|g| g.lost_active.clone())
            .flatten()
            .filter(|(_, at)| at.elapsed() < LOST_FOR)
            .map(|(a, _)| a);
        let active = s.active_tab().map(|t| t.tab_id).or(lost_active);
        // The tabs still listed plus those that went away with the window, in tab order.
        let mut reopen = s.tabs();
        for t in s.recently_lost() {
            if !reopen.iter().any(|x| x.tab_id == t.tab_id) {
                reopen.push(t);
            }
        }
        reopen.sort_by_key(|t| t.tab_id.trim_start_matches('t').parse::<u32>().unwrap_or(0));
        let mut handles = Vec::new();
        for t in reopen {
            let url = known
                .get(&t.tab_id)
                .filter(|u| is_web(u))
                .cloned()
                .unwrap_or_else(|| "about:blank".into());
            let r = c.call("Target.createTarget", json!({"url": url})).await?;
            let target = str_at(&r, &["targetId"]).unwrap_or("").to_string();
            let sid = attach_page(&c, &target).await?;
            handles.push(TabHandle {
                tab_id: t.tab_id,
                target_id: target,
                cdp_session: sid,
            });
        }
        s.with(|g| {
            let keep = active.filter(|a| handles.iter().any(|t| &t.tab_id == a));
            g.active = keep.or_else(|| handles.last().map(|t| t.tab_id.clone()));
            g.tabs = handles;
            g.client = Some(c.clone());
            g.stale = true;
            g.handed_back = true;
            g.lost.clear();
            g.lost_active = None;
        });
        tracing::info!(session = %s.id, "browser went away; tabs re-opened");
        self.sync_casts(&s.id).await;
        Ok(())
    }

    /// The live connection with the session attached to it, as an agent action would
    /// (tabs from an older connection are dropped).
    async fn user_client(&self, s: &BrowserSession) -> Result<CdpClient, BrowserError> {
        self.recover(s).await?;
        let c = self.client().await?;
        let changed = s
            .with(|g| {
                let changed = !g.client.as_ref().is_some_and(|x| x.same_connection(&c));
                if changed {
                    g.tabs.clear();
                    g.active = None;
                    g.client = Some(c.clone());
                    g.stale = true;
                }
                changed
            })
            .unwrap_or(false);
        if changed {
            self.spawn_sync(&s.id);
        }
        Ok(c)
    }

    /// Open a page target, attach it and make it the session's active tab.
    async fn user_new_tab(
        &self,
        s: &BrowserSession,
        c: &CdpClient,
        url: &str,
    ) -> Result<TabHandle, BrowserError> {
        let r = c.call("Target.createTarget", json!({"url": url})).await?;
        let target = str_at(&r, &["targetId"]).unwrap_or("").to_string();
        let sid = attach_page(c, &target).await?;
        let h = s
            .with(|g| {
                g.next_tab += 1;
                let h = TabHandle {
                    tab_id: format!("t{}", g.next_tab),
                    target_id: target.clone(),
                    cdp_session: sid.clone(),
                };
                g.tabs.push(h.clone());
                g.active = Some(h.tab_id.clone());
                h
            })
            .ok_or_else(|| BrowserError::Invalid("browser state poisoned".into()))?;
        self.sync_casts(&s.id).await;
        Ok(h)
    }

    /// Attach a pop-up the user opened and show it, unless something adopted it first.
    async fn adopt_user_popup(&self, s: &BrowserSession, target: &str) {
        let Some(c) = s.client().filter(|c| !c.is_closed()) else {
            return;
        };
        let sid = match attach_page(&c, target).await {
            Ok(sid) => sid,
            Err(e) => {
                tracing::debug!(error = %e, "pop-up attach failed");
                return;
            }
        };
        let added = s
            .with(|g| {
                if g.tabs.iter().any(|t| t.target_id == target) {
                    return false;
                }
                g.next_tab += 1;
                let h = TabHandle {
                    tab_id: format!("t{}", g.next_tab),
                    target_id: target.to_string(),
                    cdp_session: sid.clone(),
                };
                g.active = Some(h.tab_id.clone());
                g.tabs.push(h);
                g.handed_back = true;
                true
            })
            .unwrap_or(false);
        if added {
            self.sync_casts(&s.id).await;
        } else {
            c.send(None, "Target.detachFromTarget", json!({"sessionId": sid}));
        }
    }

    /// `browser.navigate`: the address bar, back, forward and reload. The user's own
    /// navigation never prompts (research §4.2).
    pub async fn navigate(&self, p: &NavigateParams) -> Result<TabIdResult, BrowserError> {
        let s = self.session(&p.session_id);
        let url = match (&p.url, p.action) {
            (Some(u), None) => Some(
                normalize_url(u)
                    .ok_or_else(|| BrowserError::Invalid(format!("`{u}` isn't a web address")))?,
            ),
            (None, Some(_)) => None,
            _ => {
                return Err(BrowserError::Invalid(
                    "give either `url` or `action`".into(),
                ));
            }
        };
        if let Some(u) = &url {
            self.sites
                .local_only_check(u, false)
                .map_err(BrowserError::Invalid)?;
        }
        let c = self.user_client(&s).await?;
        let t = match &p.tab_id {
            Some(id) => s
                .tab(id)
                .ok_or_else(|| BrowserError::Invalid(format!("no tab {id}")))?,
            None => match s.active_tab() {
                Some(t) => t,
                // The first page: open the tab straight at the URL.
                None => {
                    let t = self
                        .user_new_tab(&s, &c, url.as_deref().unwrap_or("about:blank"))
                        .await?;
                    self.navigated(&s, p.auto);
                    return Ok(TabIdResult { tab_id: t.tab_id });
                }
            },
        };
        self.navigated(&s, p.auto);
        let sid = Some(t.cdp_session.as_str());
        match (url, p.action) {
            (Some(u), _) => {
                c.call_in(sid, "Page.navigate", json!({"url": u})).await?;
            }
            (None, Some(UserNav::Reload)) => {
                c.call_in(sid, "Page.reload", json!({})).await?;
            }
            (None, Some(a)) => {
                let h = c
                    .call_in(sid, "Page.getNavigationHistory", json!({}))
                    .await?;
                let cur = h["currentIndex"].as_i64().unwrap_or(0);
                let idx = if a == UserNav::Back { cur - 1 } else { cur + 1 };
                // Nothing that way: a no-op, like a greyed-out button.
                if let Some(entry) = usize::try_from(idx).ok().and_then(|i| h["entries"].get(i)) {
                    c.call_in(
                        sid,
                        "Page.navigateToHistoryEntry",
                        json!({"entryId": entry["id"]}),
                    )
                    .await?;
                }
            }
            (None, None) => {}
        }
        Ok(TabIdResult { tab_id: t.tab_id })
    }

    /// `browser.tab.new`: a tab the user opened; it becomes the active (shown) tab.
    pub async fn tab_new(&self, p: &TabNewParams) -> Result<TabIdResult, BrowserError> {
        let url = match &p.url {
            Some(u) => normalize_url(u)
                .ok_or_else(|| BrowserError::Invalid(format!("`{u}` isn't a web address")))?,
            None => "about:blank".to_string(),
        };
        self.sites
            .local_only_check(&url, false)
            .map_err(BrowserError::Invalid)?;
        let s = self.session(&p.session_id);
        let c = self.user_client(&s).await?;
        let t = self.user_new_tab(&s, &c, &url).await?;
        self.user_acted(&s);
        Ok(TabIdResult { tab_id: t.tab_id })
    }

    /// `browser.open_file`: a local file the user clicked in chat, in a new tab. The caller
    /// checked that `path` is a previewable file inside the session's folder.
    pub async fn open_file(
        &self,
        session_id: &str,
        path: &std::path::Path,
    ) -> Result<TabIdResult, BrowserError> {
        let url = url::Url::from_file_path(path)
            .map_err(|()| BrowserError::Invalid(format!("{} isn't a file path", path.display())))?;
        let s = self.session(session_id);
        let c = self.user_client(&s).await?;
        let t = self.user_new_tab(&s, &c, url.as_str()).await?;
        self.user_acted(&s);
        Ok(TabIdResult { tab_id: t.tab_id })
    }

    /// `browser.tab.close`: the user closed a tab; the last remaining one becomes active.
    pub async fn tab_close(&self, p: &BrowserTabParams) -> Result<(), BrowserError> {
        let s = self.session(&p.session_id);
        let t = s
            .tab(&p.tab_id)
            .ok_or_else(|| BrowserError::Invalid(format!("no tab {}", p.tab_id)))?;
        s.with(|g| {
            g.tabs.retain(|x| x.tab_id != t.tab_id);
            if g.active.as_deref() == Some(t.tab_id.as_str()) {
                g.active = g.tabs.last().map(|x| x.tab_id.clone());
            }
        });
        if let Ok(mut ops) = s.ops.try_lock() {
            ops.tabs.remove(&t.tab_id);
        }
        if let Some(c) = s.client().filter(|c| !c.is_closed()) {
            let _ = c
                .call("Target.closeTarget", json!({"targetId": t.target_id}))
                .await;
        }
        self.user_acted(&s);
        self.sync_casts(&s.id).await;
        Ok(())
    }
}

/// The page's icon (its `<link rel=icon>`, else `/favicon.ico`) read in the page as a
/// `data:image/…` URL: the panel's CSP loads no remote images. `None` when it has none,
/// it is over 64 KB, or the page doesn't answer within 2 s.
const FAVICON_JS: &str = "(async () => { try {     const l = [...document.querySelectorAll('link[rel~=\"icon\" i]')].map((x) => x.href).find(Boolean);     const r = await fetch(l || new URL('/favicon.ico', location.href).href, { credentials: 'omit' });     if (!r.ok) return ''; const b = await r.blob();     if (b.size > 65536 || !b.type.startsWith('image/')) return '';     return await new Promise((res) => { const f = new FileReader(); f.onload = () => res(String(f.result)); f.onerror = () => res(''); f.readAsDataURL(b); });   } catch { return ''; } })()";

async fn read_favicon(c: &CdpClient, cdp_session: &str) -> Option<String> {
    let call = c.call_in(
        Some(cdp_session),
        "Runtime.evaluate",
        json!({"expression": FAVICON_JS, "awaitPromise": true, "returnByValue": true}),
    );
    let r = tokio::time::timeout(Duration::from_secs(2), call)
        .await
        .ok()?
        .ok()?;
    let v = r["result"]["value"].as_str()?;
    // Page-controlled: only a modest image data URL is passed on.
    (v.starts_with("data:image/") && v.len() <= 96 * 1024).then(|| v.to_string())
}

/// What the user typed in the address bar → a URL to open, or `None` when it isn't a web
/// address. Only http(s) and `about:blank` (no `file:`, `javascript:` or `chrome:`).
pub fn normalize_url(input: &str) -> Option<String> {
    let t = input.trim();
    if t.is_empty() || t.chars().any(char::is_whitespace) {
        return None;
    }
    if t == "about:blank" || is_web(t) {
        return Some(t.to_string());
    }
    // `localhost:3000` would otherwise parse as a scheme.
    let host = t.split(['/', '?', '#']).next().unwrap_or("");
    let name = host.rsplit_once(':').map_or(host, |(h, port)| {
        if port.chars().all(|c| c.is_ascii_digit()) {
            h
        } else {
            host
        }
    });
    let local = matches!(name, "localhost" | "127.0.0.1" | "0.0.0.0" | "[::1]")
        || name.ends_with(".localhost");
    if local {
        return Some(format!("http://{t}"));
    }
    if t.contains("://") || name.contains(':') || !name.contains('.') || name.starts_with('.') {
        return None;
    }
    Some(format!("https://{t}"))
}

pub(crate) async fn target_info(
    c: &CdpClient,
    target_id: &str,
) -> Result<(String, String), CdpError> {
    let r = c
        .call("Target.getTargetInfo", json!({"targetId": target_id}))
        .await?;
    Ok((
        str_at(&r, &["targetInfo", "url"]).unwrap_or("").to_string(),
        str_at(&r, &["targetInfo", "title"])
            .unwrap_or("")
            .to_string(),
    ))
}

fn is_web(url: &str) -> bool {
    url.starts_with("http://") || url.starts_with("https://")
}

fn without_fragment(u: &str) -> &str {
    u.split('#').next().unwrap_or(u)
}

const SNAPSHOT_TEXT_ORIGINS: usize = 16;

// ---------------------------------------------------------------- one agent action

/// One browser tool call, holding the session's action lock.
pub struct Op<'a> {
    pub(crate) b: &'a Browser,
    pub(crate) s: Arc<BrowserSession>,
    ops: OwnedMutexGuard<Ops>,
    pub(crate) c: CdpClient,
    pub(crate) ctx: &'a ToolCtx,
    pub(crate) tool: &'static str,
    decision: String,
    tab_id: Option<String>,
    origin: String,
    note: Option<String>,
    fresh: bool,
    act: bool,
    thumbnail: Option<String>,
    start_seq: u64,
    events: broadcast::Receiver<CdpEvent>,
}

impl<'a> Op<'a> {
    /// Start an action: control check, connection, step caps.
    pub async fn begin(
        b: &'a Browser,
        ctx: &'a ToolCtx,
        tool: &'static str,
    ) -> Result<Op<'a>, Stop> {
        let s = b.session(&ctx.env.session_id);
        if s.control() == Control::User {
            return Err(Stop::boxed(Outcome::status(
                Status::UserInControl,
                "the user is in control of the browser. Wait until they hand back, then continue.",
            )));
        }
        let ops = s.ops.clone().lock_owned().await;
        let c = b
            .client()
            .await
            .map_err(|e| Stop::Err(ToolError::failed(e.to_string())))?;
        let mut ops = ops;
        let (changed, stale) = s
            .with(|g| {
                let changed = !g.client.as_ref().is_some_and(|x| x.same_connection(&c));
                if changed {
                    g.tabs.clear();
                    g.active = None;
                    g.client = Some(c.clone());
                }
                (changed, std::mem::take(&mut g.stale))
            })
            .unwrap_or((false, false));
        if changed || stale {
            ops.tabs.clear();
        }
        if changed {
            b.spawn_sync(&ctx.env.session_id);
        }
        // The banner shows "Genie is browsing" from the first action on.
        let announce = s
            .with(|g| {
                let a = g.control != Some(Control::Agent);
                g.control = Some(Control::Agent);
                a
            })
            .unwrap_or(false);
        if announce {
            b.host.control_changed(&ctx.env.session_id, Control::Agent);
        }
        let fresh = s
            .with(|g| std::mem::take(&mut g.handed_back))
            .unwrap_or(false);
        let events = c.subscribe();
        let mut op = Op {
            b,
            s,
            ops,
            c,
            ctx,
            tool,
            decision: "none".into(),
            tab_id: None,
            origin: String::new(),
            note: fresh
                .then(|| "the user acted in the browser; state may have changed".to_string()),
            fresh,
            act: false,
            thumbnail: None,
            start_seq: b.download_seq.load(Ordering::SeqCst),
            events,
        };
        op.count_step().await?;
        Ok(op)
    }

    /// 50 actions or 15 minutes per turn before checking in with the user (06 §10).
    async fn count_step(&mut self) -> Result<(), Stop> {
        let turn_id = self.ctx.turn_id.clone();
        let t = self.ops.turn.get_or_insert_with(|| Turn {
            id: turn_id.clone(),
            steps: 0,
            started: Instant::now(),
            read_origins: vec![],
            source: None,
        });
        if t.id != turn_id {
            *t = Turn {
                id: turn_id,
                steps: 0,
                started: Instant::now(),
                read_origins: vec![],
                source: None,
            };
        }
        t.steps += 1;
        let (steps, elapsed) = (t.steps, t.started.elapsed());
        if steps > self.b.cfg.max_steps || elapsed > self.b.cfg.max_duration {
            let summary = format!(
                "Genie has taken {} browser steps over {} min in this turn. Continue browsing?",
                steps - 1,
                elapsed.as_secs() / 60
            );
            self.confirm("continue", summary, false).await?;
            if let Some(t) = self.ops.turn.as_mut() {
                t.steps = 1;
                t.started = Instant::now();
            }
        }
        Ok(())
    }

    // -------------------------------------------------------------- tabs

    /// The tab to act on: the given one, the active one, or a new one.
    pub async fn tab(&mut self, tab_id: Option<&str>) -> Result<TabHandle, Stop> {
        let t = match tab_id {
            Some(id) => self.s.tab(id).ok_or_else(|| {
                Stop::Err(ToolError::invalid_input(vec![format!(
                    "no tab `{id}`; use browser_tabs to list tabs"
                )]))
            })?,
            None => match self.s.active_tab() {
                Some(t) => t,
                None => self.new_tab().await?,
            },
        };
        self.tab_id = Some(t.tab_id.clone());
        Ok(t)
    }

    pub async fn new_tab(&mut self) -> Result<TabHandle, Stop> {
        let r = self
            .c
            .call("Target.createTarget", json!({"url": "about:blank"}))
            .await
            .map_err(cdp_stop)?;
        let target = str_at(&r, &["targetId"]).unwrap_or("").to_string();
        self.adopt(&target).await
    }

    /// Attach to a page target and register it as a tab of this session.
    pub(crate) async fn adopt(&mut self, target: &str) -> Result<TabHandle, Stop> {
        let sid = attach_page(&self.c, target).await.map_err(cdp_stop)?;
        let handle = self
            .s
            .with(|g| {
                g.next_tab += 1;
                let h = TabHandle {
                    tab_id: format!("t{}", g.next_tab),
                    target_id: target.to_string(),
                    cdp_session: sid.clone(),
                };
                g.tabs.push(h.clone());
                g.active = Some(h.tab_id.clone());
                h
            })
            .ok_or_else(|| Stop::Err(ToolError::failed("browser state poisoned")))?;
        self.tab_id = Some(handle.tab_id.clone());
        self.b.spawn_sync(&self.s.id);
        Ok(handle)
    }

    /// Pop-ups opened by our tabs join the tab strip (not auto-focused, SA-24).
    pub(crate) async fn adopt_popups(&mut self) -> Result<(), Stop> {
        let r = self
            .c
            .call("Target.getTargets", json!({}))
            .await
            .map_err(cdp_stop)?;
        let ours: HashSet<String> = self.s.tabs().into_iter().map(|t| t.target_id).collect();
        let active = self.s.with(|g| g.active.clone()).flatten();
        for t in r["targetInfos"].as_array().into_iter().flatten() {
            let id = t["targetId"].as_str().unwrap_or("");
            let opener = t["openerId"].as_str().unwrap_or("");
            if t["type"] == "page" && !ours.contains(id) && ours.contains(opener) {
                self.adopt(id).await?;
                self.s.with(|g| g.active.clone_from(&active));
            }
        }
        // Adopting moved the active tab for a moment; make the live view settle on it.
        self.b.spawn_sync(&self.s.id);
        Ok(())
    }

    pub(crate) async fn close_tab(&mut self, t: &TabHandle) -> Result<(), Stop> {
        self.c
            .call("Target.closeTarget", json!({"targetId": t.target_id}))
            .await
            .map_err(cdp_stop)?;
        self.s.with(|g| {
            g.tabs.retain(|x| x.tab_id != t.tab_id);
            if g.active.as_deref() == Some(t.tab_id.as_str()) {
                g.active = g.tabs.last().map(|x| x.tab_id.clone());
            }
        });
        self.ops.tabs.remove(&t.tab_id);
        self.b.spawn_sync(&self.s.id);
        Ok(())
    }

    pub(crate) fn activate(&mut self, t: &TabHandle) {
        let changed = self
            .s
            .with(|g| {
                let c = g.active.as_deref() != Some(t.tab_id.as_str());
                g.active = Some(t.tab_id.clone());
                c
            })
            .unwrap_or(false);
        self.c.send(
            None,
            "Target.activateTarget",
            json!({"targetId": t.target_id}),
        );
        if changed {
            self.b.spawn_sync(&self.s.id);
        }
    }

    // -------------------------------------------------------------- page state

    pub async fn page_info(&self, t: &TabHandle) -> Result<(String, String), Stop> {
        target_info(&self.c, &t.target_id).await.map_err(cdp_stop)
    }

    /// AX tree + DOMSnapshot → [`Snapshot`]; refs reset when the document changed.
    pub async fn capture(&mut self, t: &TabHandle) -> Result<Snapshot, Stop> {
        let sid = Some(t.cdp_session.as_str());
        let (url, title) = self.page_info(t).await?;
        let ax = self
            .c
            .call_in(sid, "Accessibility.getFullAXTree", json!({}))
            .await
            .map_err(cdp_stop)?;
        let dom = self
            .c
            .call_in(
                sid,
                "DOMSnapshot.captureSnapshot",
                json!({"computedStyles": COMPUTED_STYLES}),
            )
            .await
            .map_err(cdp_stop)?;
        let viewport = self
            .c
            .call_in(sid, "Page.getLayoutMetrics", json!({}))
            .await
            .ok()
            .and_then(|m| {
                let v = &m["cssLayoutViewport"];
                Some((v["pageY"].as_f64()?, v["clientHeight"].as_f64()?))
            });
        let st = self.ops.tabs.entry(t.tab_id.clone()).or_default();
        if st
            .last
            .as_ref()
            .is_some_and(|l| without_fragment(&l.meta.url) != without_fragment(&url))
        {
            st.refs.clear();
        }
        let snap = Snapshot::build(
            &ax,
            &dom,
            PageMeta {
                url,
                title,
                viewport,
            },
            &mut st.refs,
        );
        self.origin = snap.origin();
        Ok(snap)
    }

    /// Keep `snap` as the tab's latest snapshot; returns the previous one.
    pub fn store(&mut self, t: &TabHandle, snap: Snapshot) -> Option<Snapshot> {
        for l in &snap.links {
            if self.ops.links.len() < 10_000 {
                self.ops.links.insert(l.clone());
            }
        }
        self.mark_read(&snap);
        let st = self.ops.tabs.entry(t.tab_id.clone()).or_default();
        st.last.replace(snap)
    }

    pub fn last(&self, t: &TabHandle) -> Option<&Snapshot> {
        self.ops.tabs.get(&t.tab_id)?.last.as_ref()
    }

    /// Page content entered the turn: taint (SA-29) and remember its text for the
    /// exfiltration guard.
    fn mark_read(&mut self, snap: &Snapshot) {
        self.mark_read_text(&snap.origin(), &snap.text);
    }

    /// As [`Op::mark_read`] for content that isn't a snapshot (screenshots).
    pub fn mark_read_text(&mut self, origin: &str, text: &str) {
        let origin = origin.to_string();
        if origin.is_empty() {
            return;
        }
        if let Some(t) = self.ops.turn.as_mut() {
            if !t.read_origins.contains(&origin) {
                t.read_origins.push(origin.clone());
            }
            t.source = Some(origin.clone());
        }
        self.b
            .host
            .taint(&self.ctx.env.session_id, &self.ctx.turn_id, &origin);
        self.ops.seen.retain(|(o, _)| *o != origin);
        self.ops.seen.push_back((origin, text.to_string()));
        while self.ops.seen.len() > SNAPSHOT_TEXT_ORIGINS {
            self.ops.seen.pop_front();
        }
    }

    /// The element behind a ref of the tab's latest snapshot.
    pub fn ref_info(&self, t: &TabHandle, r: &str) -> Result<RefInfo, Stop> {
        let Some(last) = self.last(t) else {
            return Err(Stop::Err(ToolError::invalid_input(vec![
                "no snapshot of this tab yet; call browser_snapshot first".into(),
            ])));
        };
        last.refs.get(r).cloned().ok_or_else(|| {
            Stop::Err(ToolError::invalid_input(vec![format!(
                "unknown ref `{r}`; the page may have changed, take a new snapshot"
            )]))
        })
    }

    pub fn current_url(&self, t: &TabHandle) -> String {
        self.last(t).map(|s| s.meta.url.clone()).unwrap_or_default()
    }

    // -------------------------------------------------------------- gates

    /// Per-site permission (D21): blocked → `blocked`; not covered → ask *Allow for this
    /// chat · Always allow · Decline* (a permission ask with a `Browser(site:…)`
    /// suggestion; `once` = this chat). `act` in plan mode is blocked; messaging sites
    /// confirm every `act`; a tainted turn asks before `act` on an origin it didn't read.
    pub async fn gate(&mut self, url: &str, need: Need) -> Result<(), Stop> {
        if need == Need::Act {
            self.act = true;
        }
        if need == Need::Act && self.ctx.env.mode == Mode::Plan {
            self.decision = "blocked:mode".into();
            return Err(Stop::boxed(Outcome::status(
                Status::Blocked,
                "plan mode: the browser can navigate and read only",
            )));
        }
        if !is_web(url) {
            return Ok(());
        }
        if let Err(why) = self.b.sites.local_only_check(url, true) {
            self.decision = "blocked:policy".into();
            return Err(Stop::boxed(Outcome::status(Status::Blocked, why)));
        }
        let eff = self.b.sites.effective(url);
        let host = site::host_of(url).unwrap_or_default();
        let key = site::site_key(&host);
        self.origin = origin_of(url);
        if eff.state == SiteState::Blocked {
            let why = match (eff.source, eff.category) {
                (Source::Policy, _) => "blocked by your organization's policy".to_string(),
                (Source::Category, Some(c)) => format!(
                    "{host} is a {} site, blocked by default; the user can allow it in Settings → Browser",
                    c.label()
                ),
                _ => format!("{host} is blocked in browser site settings"),
            };
            self.decision = match eff.source {
                Source::Policy => "blocked:policy",
                Source::Category => "blocked:category",
                _ => "blocked:user",
            }
            .into();
            return Err(Stop::boxed(Outcome::status(Status::Blocked, why)));
        }
        let granted = self.ops.grants.get(&key).copied();
        let auto = site::covers(eff.state, need) || granted.is_some_and(|g| site::covers(g, need));
        if auto {
            self.decision = match eff.source {
                Source::Policy => "allowed:policy",
                _ if granted.is_some() && !site::covers(eff.state, need) => "allowed:chat",
                _ => "allowed:site",
            }
            .into();
        } else {
            let scope = match self.ctx.env.kind {
                SessionKind::Code => RuleScope::Local,
                _ => RuleScope::User,
            };
            self.ctx
                .authorize(PermissionRequest {
                    resource: Some(key.clone()),
                    preview: Some(Preview::Url {
                        url: url.to_string(),
                    }),
                    save_suggestions: vec![SaveSuggestion {
                        rule: format!("Browser(site:{key})"),
                        scope,
                    }],
                })
                .await
                .map_err(|e| {
                    self.decision = "denied:user".into();
                    Stop::Err(e)
                })?;
            let level = if need == Need::Act {
                SiteState::Act
            } else {
                granted.unwrap_or(SiteState::Read)
            };
            self.ops.grants.insert(key.clone(), level);
            self.decision = "allowed:user".into();
        }
        if need == Need::Act {
            if eff.category == Some(Category::Messaging) {
                self.confirm(
                    "act",
                    format!("{} on {host} (email / messaging site)", self.tool),
                    true,
                )
                .await?;
            }
            let origin = origin_of(url);
            let tainted_elsewhere = self.ops.turn.as_ref().and_then(|t| {
                (t.source.is_some() && !t.read_origins.contains(&origin))
                    .then(|| t.source.clone())
                    .flatten()
            });
            if let Some(src) = tainted_elsewhere
                && auto
                && self.ctx.env.mode != Mode::Bypass
            {
                self.ctx
                    .authorize(PermissionRequest {
                        resource: Some(key),
                        preview: Some(Preview::Text {
                            text: format!("This step follows content from {src}"),
                        }),
                        save_suggestions: vec![],
                    })
                    .await
                    .map_err(Stop::Err)?;
            }
        }
        Ok(())
    }

    /// Navigation guard for a URL the agent asks for: scheme, exfiltration, category
    /// confirmation, then the site gate.
    pub async fn gate_navigation(&mut self, t: &TabHandle, url: &str) -> Result<(), Stop> {
        if url != "about:blank" && !is_web(url) {
            self.decision = "blocked:scheme".into();
            return Err(Stop::boxed(Outcome::status(
                Status::Blocked,
                "only http(s) URLs can be opened",
            )));
        }
        let provenance = if self.ops.links.contains(url) {
            Provenance::Page
        } else if self.b.host.user_supplied_url(&self.ctx.env.session_id, url) {
            Provenance::User
        } else {
            Provenance::Model
        };
        let current = origin_of(&self.current_url(t));
        let seen: Vec<(String, String)> = self.ops.seen.iter().cloned().collect();
        if let Err(why) = site::exfiltration_check(
            url,
            provenance,
            (!current.is_empty()).then_some(current.as_str()),
            &seen,
        ) {
            self.decision = "blocked:exfiltration".into();
            return Err(Stop::boxed(Outcome::status(Status::Blocked, why)));
        }
        self.gate(url, Need::Read).await?;
        let eff = self.b.sites.effective(url);
        if let Some(c) = eff.category
            && c != Category::Messaging
        {
            self.confirm(
                "navigate",
                format!("Open {} ({} site)", url, c.label()),
                false,
            )
            .await?;
        }
        Ok(())
    }

    /// A D21 confirmation card (`browser_confirm` ask; applies in bypass too).
    pub async fn confirm(&mut self, action: &str, summary: String, shot: bool) -> Result<(), Stop> {
        let screenshot_blob = if shot {
            self.screenshot_ref(60).await
        } else {
            None
        };
        let sid = self.ctx.env.session_id.clone();
        self.b
            .host
            .control_changed(&sid, Control::WaitingForApproval);
        let d = self
            .b
            .host
            .confirm(ConfirmRequest {
                session_id: sid.clone(),
                turn_id: self.ctx.turn_id.clone(),
                call_id: self.ctx.call_id.clone(),
                confirm: BrowserConfirm {
                    origin: self.origin.clone(),
                    action: action.to_string(),
                    summary: summary.clone(),
                    screenshot_blob,
                },
            })
            .await;
        let back = if d == ConfirmDecision::TakeOver {
            Control::User
        } else {
            Control::Agent
        };
        self.s.set_control(back);
        self.b.host.control_changed(&sid, back);
        match d {
            ConfirmDecision::Approve => {
                self.decision = "confirmed:user".into();
                Ok(())
            }
            ConfirmDecision::Deny => {
                self.decision = "denied:user".into();
                Err(Stop::boxed(Outcome::status(
                    Status::Blocked,
                    format!("the user declined: {summary}"),
                )))
            }
            ConfirmDecision::TakeOver => {
                self.decision = "takeover:user".into();
                Err(Stop::boxed(Outcome::status(
                    Status::UserInControl,
                    "the user took over instead of approving. Wait until they hand back.",
                )))
            }
            ConfirmDecision::Unavailable => {
                self.decision = "needs_confirmation".into();
                Err(Stop::boxed(Outcome::status(
                    Status::NeedsConfirmation,
                    format!(
                        "this needs the user's confirmation, and nobody can answer now: {summary}"
                    ),
                )))
            }
        }
    }

    async fn screenshot_ref(&self, quality: u8) -> Option<String> {
        let t = self.tab_id.as_deref().and_then(|id| self.s.tab(id))?;
        let r = self
            .c
            .call_in(
                Some(&t.cdp_session),
                "Page.captureScreenshot",
                json!({"format": "jpeg", "quality": quality}),
            )
            .await
            .ok()?;
        let bytes = decode_b64(r["data"].as_str()?)?;
        self.b
            .host
            .store_image(&self.ctx.env.session_id, &bytes, "image/jpeg")
    }

    // -------------------------------------------------------------- element helpers

    /// Centre of an element in viewport CSS pixels, after scrolling it into view.
    pub async fn center(&self, t: &TabHandle, backend: i64) -> Result<(f64, f64), Stop> {
        let sid = Some(t.cdp_session.as_str());
        let _ = self
            .c
            .call_in(
                sid,
                "DOM.scrollIntoViewIfNeeded",
                json!({"backendNodeId": backend}),
            )
            .await;
        let q = self
            .c
            .call_in(
                sid,
                "DOM.getContentQuads",
                json!({"backendNodeId": backend}),
            )
            .await
            .map_err(cdp_stop)?;
        let quad: Vec<f64> = q["quads"][0]
            .as_array()
            .map(|a| a.iter().filter_map(Value::as_f64).collect())
            .unwrap_or_default();
        if quad.len() != 8 {
            return Err(Stop::Err(ToolError::failed(
                "the element is not visible on the page; scroll or take a new snapshot",
            )));
        }
        let x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4.0;
        let y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4.0;
        Ok((x, y))
    }

    pub async fn mouse(&self, t: &TabHandle, p: Value) -> Result<(), Stop> {
        self.c
            .call_in(Some(&t.cdp_session), "Input.dispatchMouseEvent", p)
            .await
            .map(|_| ())
            .map_err(cdp_stop)
    }

    pub async fn call_fn(
        &self,
        t: &TabHandle,
        backend: i64,
        function: &str,
        args: Vec<Value>,
    ) -> Result<Value, Stop> {
        let sid = Some(t.cdp_session.as_str());
        let r = self
            .c
            .call_in(sid, "DOM.resolveNode", json!({"backendNodeId": backend}))
            .await
            .map_err(cdp_stop)?;
        let obj = str_at(&r, &["object", "objectId"])
            .unwrap_or("")
            .to_string();
        let args: Vec<Value> = args.into_iter().map(|v| json!({"value": v})).collect();
        let r = self
            .c
            .call_in(
                sid,
                "Runtime.callFunctionOn",
                json!({
                    "objectId": obj, "functionDeclaration": function,
                    "arguments": args, "returnByValue": true, "awaitPromise": true,
                }),
            )
            .await
            .map_err(cdp_stop)?;
        Ok(r["result"]["value"].clone())
    }

    // -------------------------------------------------------------- after an action

    /// Wait briefly for the page to settle: if a navigation started, until it loads.
    pub async fn settle(&mut self, t: &TabHandle) {
        let sid = t.cdp_session.clone();
        let started = wait_event(&mut self.events, Duration::from_millis(150), |e| {
            e.session_id.as_deref() == Some(sid.as_str())
                && (e.method == "Page.frameStartedLoading" || e.method == "Page.frameNavigated")
        })
        .await;
        if started.is_some() {
            self.wait_load(t).await;
        }
    }

    pub async fn wait_load(&mut self, t: &TabHandle) -> bool {
        let sid = t.cdp_session.clone();
        wait_event(&mut self.events, self.b.cfg.load_timeout, |e| {
            e.session_id.as_deref() == Some(sid.as_str())
                && (e.method == "Page.loadEventFired" || e.method == "Page.frameStoppedLoading")
        })
        .await
        .is_some()
    }

    /// Downloads started during this action need confirmation (D21): cancel, ask, and
    /// fetch again into quarantine when approved.
    async fn check_downloads(&mut self, t: &TabHandle) -> Result<(), Stop> {
        let me = self.s.id.clone();
        let new: Vec<Download> = self
            .b
            .downloads
            .lock()
            .map(|mut g| {
                g.iter_mut()
                    .filter(|d| {
                        d.seq > self.start_seq
                            && d.session_id.as_deref().is_none_or(|s| s == me)
                            && d.state != "canceled"
                    })
                    .map(|d| {
                        d.session_id = Some(me.clone());
                        d.clone()
                    })
                    .collect()
            })
            .unwrap_or_default();
        for d in new {
            if self.ops.approved_downloads.contains(&d.url) {
                continue;
            }
            let _ = self
                .c
                .call("Browser.cancelDownload", json!({"guid": d.guid}))
                .await;
            if let Ok(mut g) = self.b.downloads.lock()
                && let Some(x) = g.iter_mut().find(|x| x.guid == d.guid)
            {
                x.state = "canceled".into();
            }
            self.confirm(
                "download",
                format!(
                    "Download {} from {}",
                    if d.filename.is_empty() {
                        &d.url
                    } else {
                        &d.filename
                    },
                    origin_of(&d.url)
                ),
                false,
            )
            .await?;
            self.ops.approved_downloads.insert(d.url.clone());
            let _ = self
                .c
                .call_in(Some(&t.cdp_session), "Page.navigate", json!({"url": d.url}))
                .await;
        }
        Ok(())
    }

    /// The common tail of an action: settle, downloads, the landing page's read gate,
    /// snapshot + compact diff, audit thumbnail.
    pub async fn finish(&mut self, t: &TabHandle) -> Result<Outcome, Stop> {
        self.settle(t).await;
        self.check_downloads(t).await?;
        let (url, _) = self.page_info(t).await?;
        let decision = self.decision.clone();
        if is_web(&url)
            && let Err(stop) = self.gate(&url, Need::Read).await
        {
            // Landed somewhere not allowed (redirect, link to another site): leave it.
            let _ = self
                .c
                .call_in(
                    Some(&t.cdp_session),
                    "Page.navigate",
                    json!({"url": "about:blank"}),
                )
                .await;
            return Err(stop);
        }
        if decision != "none" {
            self.decision = decision;
        }
        let snap = self.capture(t).await?;
        let prev = self.store(t, snap);
        let fresh = self.fresh;
        let cur = self.last(t).cloned().unwrap_or_default();
        let body =
            crate::snapshot::diff(if fresh { None } else { prev.as_ref() }, &cur, DIFF_CHARS);
        if self.act && self.b.cfg.thumbnails {
            self.thumbnail = self.screenshot_ref(30).await;
        }
        Ok(self.outcome(t, &cur, Some(body)))
    }

    pub fn outcome(&self, t: &TabHandle, snap: &Snapshot, body: Option<String>) -> Outcome {
        Outcome {
            status: Status::Ok,
            tab_id: Some(t.tab_id.clone()),
            url: snap.meta.url.clone(),
            title: snap.meta.title.clone(),
            note: self.note.clone(),
            body,
            origin: snap.origin(),
        }
    }

    pub fn is_fresh(&self) -> bool {
        self.fresh
    }

    pub fn set_note(&mut self, n: impl Into<String>) {
        let n = n.into();
        self.note = Some(match self.note.take() {
            Some(o) => format!("{o}; {n}"),
            None => n,
        });
    }

    /// Record the `browser.action` audit event and turn the result into tool output.
    pub fn conclude(self, r: Result<Outcome, Stop>) -> Result<ToolOutput, ToolError> {
        let (out, err) = match r {
            Ok(o) => (Some(o), None),
            Err(Stop::Out(o)) => (Some(*o), None),
            Err(Stop::Err(e)) => (None, Some(e)),
        };
        let status = match (&out, &err) {
            (Some(o), _) => o.status.as_str().to_string(),
            (_, Some(ToolError::Declined { .. })) => "declined".into(),
            (_, Some(ToolError::Blocked { .. })) => "blocked".into(),
            (_, Some(ToolError::Cancelled)) => "cancelled".into(),
            _ => "error".into(),
        };
        let origin = out
            .as_ref()
            .map(|o| o.origin.clone())
            .filter(|o| !o.is_empty())
            .unwrap_or_else(|| self.origin.clone());
        let tab_id = out
            .as_ref()
            .and_then(|o| o.tab_id.clone())
            .or_else(|| self.tab_id.clone())
            .unwrap_or_default();
        audit(
            self.ctx,
            BrowserAction {
                tab_id,
                tool: self.tool.to_string(),
                origin,
                decision: self.decision.clone(),
                status,
                thumbnail_ref: self.thumbnail.clone(),
            },
        );
        match (out, err) {
            (Some(mut o), _) => {
                if o.tab_id.is_none() {
                    o.tab_id.clone_from(&self.tab_id);
                }
                if o.note.is_none() {
                    o.note.clone_from(&self.note);
                }
                Ok(ToolOutput::Text(o.to_text()))
            }
            (None, Some(e)) => Err(e),
            (None, None) => Err(ToolError::failed("no result")),
        }
    }
}

/// `browser.action` (durable, research §4.5).
pub(crate) fn audit(ctx: &ToolCtx, a: BrowserAction) {
    ctx.events.publish(SessionEvent::BrowserAction(a));
}

/// An action that ended before it began (user in control, no browser).
pub(crate) fn conclude_early(
    ctx: &ToolCtx,
    tool: &str,
    stop: Stop,
) -> Result<ToolOutput, ToolError> {
    let (status, out) = match stop {
        Stop::Out(o) => (
            o.status.as_str().to_string(),
            Ok(ToolOutput::Text(o.to_text())),
        ),
        Stop::Err(e) => ("error".to_string(), Err(e)),
    };
    audit(
        ctx,
        BrowserAction {
            tab_id: String::new(),
            tool: tool.to_string(),
            origin: String::new(),
            decision: "none".into(),
            status,
            thumbnail_ref: None,
        },
    );
    out
}

pub(crate) fn decode_b64(s: &str) -> Option<Vec<u8>> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(s).ok()
}
