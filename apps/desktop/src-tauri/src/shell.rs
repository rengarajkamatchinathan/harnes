//! The Tauri 2 shell: window, IPC commands, the IPC Channel sink and the artifact
//! scheme. Everything the webview can call is here; the webview reaches it only
//! through `src/platform/tauri/` (01 §1.3).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use base64::Engine as _;
use serde_json::{Value, json};
use tauri::http::{Response, StatusCode};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::artifact;
use crate::batch::BATCH_MS;
use crate::env::{self as envs, EnvSpec, SshHost};
use crate::host::{self, StateFile};
use crate::relay::{HostInfo, HostMessage, Relay, Sink, WireError};

struct ChannelSink(Channel<HostMessage>);

impl Sink for ChannelSink {
    fn send(&self, msg: HostMessage) {
        if let Err(e) = self.0.send(msg) {
            tracing::debug!(error = %e, "webview channel closed");
        }
    }
}

struct App {
    relay: Arc<Relay>,
    /// One relay per connected environment other than this computer (`host_env_*`).
    envs: Mutex<HashMap<String, Arc<Relay>>>,
    instance: String,
    runtime: tokio::runtime::Handle,
    batch_ms: u64,
    state: StateFile,
    artifacts: Mutex<HashMap<(String, u32), Arc<artifact::Rendered>>>,
    /// Set in `setup`: the embedded frontend (release) holds `artifact-runtime/`.
    handle: OnceLock<AppHandle>,
    runtime_dirs: OnceLock<Vec<PathBuf>>,
    runtime_cache: Mutex<HashMap<String, Arc<Vec<u8>>>>,
}

/// A file of the React artifact runtime (`packages/artifact-runtime/dist`), from the
/// embedded frontend (`dist/artifact-runtime`) or a runtime folder; cached in memory.
fn runtime_file(app: &App, rel: &str) -> Option<Arc<Vec<u8>>> {
    if let Some(b) = app
        .runtime_cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(rel)
    {
        return Some(b.clone());
    }
    let embedded = app
        .handle
        .get()
        .and_then(|h| h.asset_resolver().get(format!("artifact-runtime/{rel}")))
        .map(|a| a.bytes().to_vec());
    let bytes = match embedded {
        Some(b) => b,
        None => {
            let dirs = app
                .runtime_dirs
                .get_or_init(|| artifact::runtime_dirs(None));
            artifact::read_runtime_file(dirs, rel)?
        }
    };
    let bytes = Arc::new(bytes);
    app.runtime_cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(rel.to_string(), bytes.clone());
    Some(bytes)
}

/// Start (or re-attach after a reload) the stream of [`HostMessage`]s.
#[tauri::command]
fn host_connect(app: State<'_, Arc<App>>, on_message: Channel<HostMessage>) -> HostInfo {
    app.relay.attach(Arc::new(ChannelSink(on_message)))
}

/// One JSON-RPC request to the daemon.
#[tauri::command]
async fn host_request(
    app: State<'_, Arc<App>>,
    method: String,
    params: Option<Value>,
) -> Result<Value, WireError> {
    app.relay
        .request(&method, params.unwrap_or_else(|| json!({})))
        .await
}

/// The answer to a daemon → client request (`permission.ask`).
#[tauri::command]
fn host_respond(
    app: State<'_, Arc<App>>,
    req_id: u64,
    result: Option<Value>,
    error: Option<WireError>,
) -> Result<(), WireError> {
    let res = match error {
        Some(e) => Err(e),
        None => Ok(result.unwrap_or(Value::Null)),
    };
    app.relay.respond(req_id, res)
}

#[tauri::command]
fn host_retry(app: State<'_, Arc<App>>) {
    app.relay.retry_now();
}

fn env_relay(app: &App, env_id: &str) -> Result<Arc<Relay>, WireError> {
    app.envs
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(env_id)
        .cloned()
        .ok_or_else(|| {
            WireError::kind(
                genie_protocol::ErrorKind::InvalidState,
                format!("environment {env_id} is not connected"),
            )
        })
}

/// Connect (or reconnect with a new spec) the engine of an environment other than this
/// computer. Its messages arrive on `on_message`, its own Channel.
#[tauri::command]
fn host_env_connect(
    app: State<'_, Arc<App>>,
    env_id: String,
    spec: EnvSpec,
    on_message: Channel<HostMessage>,
) -> HostInfo {
    let relay = Relay::new(app.runtime.clone(), app.instance.clone());
    let info = relay.attach(Arc::new(ChannelSink(on_message)));
    relay.start_flusher(Duration::from_millis(app.batch_ms.max(1)));
    let client = host::client_info(&app.instance);
    let label = spec.label();
    relay.start_with(label, move || {
        let spec = spec.clone();
        let client = client.clone();
        async move { envs::connect(&spec, &client).await }
    });
    let old = app
        .envs
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(env_id, relay);
    if let Some(old) = old {
        old.shutdown();
    }
    info
}

#[tauri::command]
fn host_env_disconnect(app: State<'_, Arc<App>>, env_id: String) {
    let old = app
        .envs
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&env_id);
    if let Some(old) = old {
        old.shutdown();
    }
}

#[tauri::command]
async fn host_env_request(
    app: State<'_, Arc<App>>,
    env_id: String,
    method: String,
    params: Option<Value>,
) -> Result<Value, WireError> {
    let relay = env_relay(&app, &env_id)?;
    relay
        .request(&method, params.unwrap_or_else(|| json!({})))
        .await
}

#[tauri::command]
fn host_env_respond(
    app: State<'_, Arc<App>>,
    env_id: String,
    req_id: u64,
    result: Option<Value>,
    error: Option<WireError>,
) -> Result<(), WireError> {
    let res = match error {
        Some(e) => Err(e),
        None => Ok(result.unwrap_or(Value::Null)),
    };
    env_relay(&app, &env_id)?.respond(req_id, res)
}

#[tauri::command]
fn host_env_retry(app: State<'_, Arc<App>>, env_id: String) -> Result<(), WireError> {
    env_relay(&app, &env_id)?.retry_now();
    Ok(())
}

/// Installed WSL distros (Windows only; empty elsewhere or on error).
#[tauri::command]
async fn host_wsl_distros() -> Vec<String> {
    envs::wsl_distros().await
}

/// Concrete hosts from `~/.ssh/config`.
#[tauri::command]
fn host_ssh_hosts() -> Vec<SshHost> {
    envs::ssh_hosts()
}

#[tauri::command]
fn host_open_external(url: String) -> Result<(), String> {
    host::check_external_url(&url)?;
    host::os_open(&url)
}

/// "Open in editor" / reveal: an existing local path only.
#[tauri::command]
fn host_open_path(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.is_absolute() || !p.exists() {
        return Err("not an existing absolute path".into());
    }
    host::os_open(&path)
}

/// Raw `git log` / `git status` of a project folder for the Code project page's git graph.
/// Read-only git commands on an existing absolute path; no shell. The one user-chosen argument,
/// `branch`, must name an existing local or remote branch (checked against `for-each-ref`).
#[derive(serde::Serialize)]
struct GitGraph {
    /// One record per commit, `\x1e`-terminated, fields `\x1f`-separated:
    /// hash, parents, author, ISO date, refs, subject, body.
    log: String,
    /// `git status --porcelain` lines (uncommitted changes).
    status: String,
    /// Current branch (`HEAD` when detached).
    branch: String,
    /// Local branches, most recently committed first, for the branch picker.
    branches: Vec<String>,
    /// Remote-tracking branches (`origin/main`, …), without `origin/HEAD`.
    remotes: Vec<String>,
}

#[tauri::command]
async fn host_git_graph(path: String, limit: Option<u32>, branch: Option<String>) -> Result<GitGraph, String> {
    let p = std::path::PathBuf::from(&path);
    if !p.is_absolute() || !p.is_dir() {
        return Err("not an existing absolute folder".into());
    }
    let limit = limit.unwrap_or(200).clamp(1, 2000).to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let git = |args: &[&str]| -> Result<String, String> {
            let mut c = std::process::Command::new("git");
            c.arg("-C").arg(&p).args(args);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flash
            }
            let out = c.output().map_err(|e| format!("git not available: {e}"))?;
            if !out.status.success() {
                return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
            }
            Ok(String::from_utf8_lossy(&out.stdout).into_owned())
        };
        let refs = git(&[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)",
            "refs/heads",
            "refs/remotes",
        ])
        .unwrap_or_default();
        let mut branches = Vec::new();
        let mut remotes = Vec::new();
        for r in refs.lines().map(str::trim) {
            if let Some(b) = r.strip_prefix("refs/heads/") {
                branches.push(b.to_string());
            } else if let Some(b) = r.strip_prefix("refs/remotes/") {
                // `origin/HEAD` is an alias of the default branch, not a branch.
                if !b.ends_with("/HEAD") {
                    remotes.push(b.to_string());
                }
            }
        }
        // One branch's history, or every branch's. Only a listed name is passed to git, after
        // `--end-of-options`, so it can't be read as an option.
        let rev = branch.filter(|b| branches.iter().chain(&remotes).any(|x| x == b));
        let mut args = vec!["log", "--date-order", "-n", &limit, "--format=%H%x1f%P%x1f%an%x1f%aI%x1f%D%x1f%s%x1f%b%x1e"];
        match rev.as_deref() {
            Some(b) => args.extend(["--end-of-options", b]),
            None => args.push("--all"),
        }
        let log = git(&args)?;
        let status = git(&["status", "--porcelain"]).unwrap_or_default();
        let branch = git(&["rev-parse", "--abbrev-ref", "HEAD"])
            .unwrap_or_default()
            .trim()
            .to_string();
        Ok(GitGraph {
            log,
            status,
            branch,
            branches,
            remotes,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn host_state_load(app: State<'_, Arc<App>>) -> Value {
    app.state.load()
}

#[tauri::command]
fn host_state_save(app: State<'_, Arc<App>>, state: Value) -> Result<(), String> {
    app.state.save(&state).map_err(|e| e.to_string())
}

/// Save an export (`text`, or `base64`) to Downloads; returns the path.
#[tauri::command]
fn host_save_file(
    name: String,
    text: Option<String>,
    base64: Option<String>,
) -> Result<String, String> {
    let bytes = match (text, base64) {
        (Some(t), _) => t.into_bytes(),
        (None, Some(b)) => base64::engine::general_purpose::STANDARD
            .decode(b)
            .map_err(|e| e.to_string())?,
        (None, None) => return Err("nothing to save".into()),
    };
    host::save_download(&name, &bytes)
        .map(|p| p.display().to_string())
        .map_err(|e| e.to_string())
}

/// "Install `genie` command in PATH" (05 §4 General, D40): link/shim the bundled CLI.
#[tauri::command]
fn host_install_cli() -> Result<host::CliInstall, String> {
    let target = host::daemon_exe().ok_or("the genie binary was not found next to the app")?;
    let target = std::fs::canonicalize(&target).unwrap_or(target);
    let dir = host::cli_bin_dir().ok_or("no home folder")?;
    host::install_cli(&target, &dir).map_err(|e| e.to_string())
}

/// Third-party licences (05 §4 Account & licence).
#[tauri::command]
fn host_notices(app: AppHandle) -> Option<String> {
    let resources = app.path().resource_dir().ok();
    host::notices_text(resources.as_deref())
}

#[tauri::command]
fn host_log(level: String, message: String) {
    match level.as_str() {
        "error" => tracing::error!(target: "webview", "{message}"),
        "warn" => tracing::warn!(target: "webview", "{message}"),
        _ => tracing::info!(target: "webview", "{message}"),
    }
}

fn respond(status: StatusCode, mime: &str, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", mime)
        .header("Content-Security-Policy", artifact::CSP)
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store")
        .body(body)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

async fn load_artifact(app: &App, id: &str, n: u32) -> Result<Arc<artifact::Rendered>, String> {
    if let Some(r) = app
        .artifacts
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&(id.to_string(), n))
    {
        return Ok(r.clone());
    }
    let got = app
        .relay
        .request("artifact.get", json!({"artifact_id": id, "n": n}))
        .await
        .map_err(|e| e.message)?;
    let kind = got["type"].as_str().unwrap_or("code").to_string();
    let title = got["title"].as_str().unwrap_or("").to_string();
    let content = match got["content"].as_str() {
        Some(c) => c.to_string(),
        None => match got["blob_id"].as_str() {
            Some(blob) => read_blob(&app.relay, blob).await?,
            None => String::new(),
        },
    };
    let rendered = Arc::new(artifact::render(&kind, &title, &content));
    let mut cache = app.artifacts.lock().unwrap_or_else(|e| e.into_inner());
    if cache.len() > 64 {
        cache.clear();
    }
    cache.insert((id.to_string(), n), rendered.clone());
    Ok(rendered)
}

async fn read_blob(relay: &Relay, blob: &str) -> Result<String, String> {
    const CHUNK: u64 = 1 << 20;
    let mut out = Vec::new();
    let mut offset = 0u64;
    loop {
        let r = relay
            .request(
                "blob.get",
                json!({"blob_id": blob, "offset": offset, "len": CHUNK}),
            )
            .await
            .map_err(|e| e.message)?;
        let data = base64::engine::general_purpose::STANDARD
            .decode(r["data_b64"].as_str().unwrap_or(""))
            .map_err(|e| e.to_string())?;
        let size = r["size"].as_u64().unwrap_or(0);
        if data.is_empty() {
            break;
        }
        offset += data.len() as u64;
        out.extend_from_slice(&data);
        if offset >= size || out.len() > 32 << 20 {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}

async fn serve_artifact(app: Arc<App>, path: String) -> Response<Vec<u8>> {
    if path == "/_genie/bridge.js" {
        return respond(
            StatusCode::OK,
            "text/javascript; charset=utf-8",
            artifact::BRIDGE_JS.as_bytes().to_vec(),
        );
    }
    if path.starts_with("/_genie/runtime/") {
        let Some(rel) = artifact::runtime_rel(&path) else {
            return respond(StatusCode::NOT_FOUND, "text/plain", b"not found".to_vec());
        };
        return match runtime_file(&app, rel) {
            Some(bytes) => respond(
                StatusCode::OK,
                artifact::runtime_mime(rel),
                (*bytes).clone(),
            ),
            None => respond(
                StatusCode::NOT_FOUND,
                "text/plain",
                b"artifact runtime not built: run `bun run build:runtime` at the repo root".to_vec(),
            ),
        };
    }
    let Some((id, n, file)) = artifact::parse_path(&path) else {
        return respond(StatusCode::NOT_FOUND, "text/plain", b"not found".to_vec());
    };
    let rendered = match load_artifact(&app, &id, n).await {
        Ok(r) => r,
        Err(e) => return respond(StatusCode::BAD_GATEWAY, "text/plain", e.into_bytes()),
    };
    if file == "index.html" {
        return respond(
            StatusCode::OK,
            rendered.mime,
            rendered.body.clone().into_bytes(),
        );
    }
    if file == "source.js"
        && let Some(js) = &rendered.source_js
    {
        return respond(
            StatusCode::OK,
            "text/javascript; charset=utf-8",
            js.clone().into_bytes(),
        );
    }
    let script = file
        .strip_prefix("inline-")
        .and_then(|s| s.strip_suffix(".js"))
        .and_then(|k| k.parse::<usize>().ok())
        .and_then(|k| rendered.scripts.get(k));
    match script {
        Some(s) => respond(
            StatusCode::OK,
            "text/javascript; charset=utf-8",
            s.clone().into_bytes(),
        ),
        None => respond(StatusCode::NOT_FOUND, "text/plain", b"not found".to_vec()),
    }
}

/// Build and run the app. Returns when the last window closes.
pub fn run() -> Result<(), String> {
    crate::init_tracing();
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_name("genie-desktop")
        .build()
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::set(rt.handle().clone());

    let endpoint =
        genie_client::Endpoint::for_channel(host::channel()).map_err(|e| e.to_string())?;
    let dir = host::desktop_dir(&endpoint);
    let instance = host::instance_id(&dir);
    let relay = Relay::new(rt.handle().clone(), instance.clone());
    let batch_ms = std::env::var("GENIE_COALESCE_MS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(BATCH_MS);
    relay.start_flusher(Duration::from_millis(batch_ms.max(1)));
    relay.start(host::ensure_options(endpoint, &instance));

    let app = Arc::new(App {
        relay: relay.clone(),
        envs: Mutex::new(HashMap::new()),
        instance: instance.clone(),
        runtime: rt.handle().clone(),
        batch_ms,
        state: StateFile::new(&dir),
        artifacts: Mutex::new(HashMap::new()),
        handle: OnceLock::new(),
        runtime_dirs: OnceLock::new(),
        runtime_cache: Mutex::new(HashMap::new()),
    });
    let setup_app = app.clone();
    let exit_app = app.clone();
    let scheme_app = app.clone();

    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(app)
        .register_asynchronous_uri_scheme_protocol(
            "genie-artifact",
            move |_ctx, request, responder| {
                let app = scheme_app.clone();
                let path = request.uri().path().to_string();
                let relay = app.relay.clone();
                relay.spawn(async move {
                    responder.respond(serve_artifact(app, path).await);
                });
            },
        )
        .invoke_handler(tauri::generate_handler![
            host_connect,
            host_request,
            host_respond,
            host_retry,
            host_env_connect,
            host_env_disconnect,
            host_env_request,
            host_env_respond,
            host_env_retry,
            host_wsl_distros,
            host_ssh_hosts,
            host_open_external,
            host_open_path,
            host_git_graph,
            host_state_load,
            host_state_save,
            host_save_file,
            host_install_cli,
            host_notices,
            host_log
        ])
        .setup(move |app| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_title("Genie");
            }
            let _ = setup_app.handle.set(app.handle().clone());
            let resources = app.path().resource_dir().ok();
            let _ = setup_app
                .runtime_dirs
                .set(artifact::runtime_dirs(resources.as_deref()));
            Ok(())
        })
        .run(tauri::generate_context!())
        .map_err(|e| e.to_string());
    relay.shutdown();
    for r in exit_app
        .envs
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .drain()
        .map(|(_, r)| r)
    {
        r.shutdown();
    }
    drop(exit_app);
    drop(rt);
    result
}
