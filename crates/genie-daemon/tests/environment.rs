//! Environments, engine side: `fs.list` (the remote folder picker), `session.create`
//! with `env` and a `setup_script` (run first; nothing is kept when it fails, worktree
//! included). In-memory transport, real processes.
#![allow(clippy::unwrap_used, clippy::expect_used)] // test code

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;

use futures::future::BoxFuture;
use genie_client::Endpoint;
use genie_client::connection::{ClientError, ClientInfo, Connection};
use genie_core::runtime::MemoryConversation;
use genie_core::{EngineBuilder, TaskScope, TurnCtx, TurnError, TurnRunner};
use genie_daemon::{CodeServices, DaemonConfig, DaemonState, Registry, Services, serve_stream};
use genie_protocol::api::config::FsListParams;
use genie_protocol::api::session::{CreateParams, ListParams, WorktreeChoice};
use genie_protocol::common::SessionKind;
use genie_protocol::handshake::{ClientCapabilities, ClientKind};
use genie_protocol::methods as m;
use genie_protocol::{Channel, ErrorKind, RpcError};
use genie_tools::code::git::Git;

const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

struct Runner;

impl TurnRunner for Runner {
    fn run(&self, _ctx: TurnCtx) -> BoxFuture<'static, Result<(), TurnError>> {
        Box::pin(async { Ok(()) })
    }
}

async fn setup(dir: &Path) -> (Connection, Arc<Registry>) {
    let mut cfg = DaemonConfig::new(Endpoint::in_dir(dir, Channel::Dev).unwrap());
    cfg.engine_version = "1.0.0".into();
    cfg.write_logs = false;
    let root = TaskScope::root();
    let registry = Arc::new(Registry::default());
    let engine = EngineBuilder::new()
        .turn_runner(Arc::new(Runner))
        .build(&root);
    let mut code = CodeServices::new(registry.clone());
    code.conversation = Some(Arc::new(MemoryConversation::new()));
    let services = Services {
        code: Some(Arc::new(code)),
        ..Services::default()
    };
    let state = Arc::new(DaemonState::with_services(
        cfg,
        engine,
        TOKEN.into(),
        root,
        registry.clone(),
        None,
        Some(Arc::new(services)),
    ));
    let (client, server) = genie_testkit::memory_pair();
    tokio::spawn(async move { serve_stream(state, Box::new(server), TaskScope::root()).await });
    let info = ClientInfo {
        kind: ClientKind::Desktop,
        version: "1.0.0".into(),
        instance_id: "desk".into(),
        capabilities: ClientCapabilities::default(),
    };
    let conn = Connection::handshake(Box::new(client), &info, TOKEN.into())
        .await
        .unwrap();
    (conn, registry)
}

fn code(err: &ClientError) -> i64 {
    match err {
        ClientError::Rpc(r) => r.code,
        other => panic!("{other:?}"),
    }
}

fn message(err: &ClientError) -> String {
    match err {
        ClientError::Rpc(r) => r.message.clone(),
        other => panic!("{other:?}"),
    }
}

fn invalid_params() -> i64 {
    RpcError::new(ErrorKind::InvalidParams, "").code
}

fn session(ws: &Path) -> CreateParams {
    CreateParams {
        kind: SessionKind::Code,
        model: "anthropic/claude-test".into(),
        workspace_path: Some(ws.display().to_string()),
        ..CreateParams::default()
    }
}

fn vars() -> BTreeMap<String, String> {
    BTreeMap::from([("GENIE_ENV_TEST".to_string(), "from-env".to_string())])
}

/// Writes `$GENIE_ENV_TEST` to `marker.txt` in the current folder.
fn write_marker() -> String {
    if cfg!(windows) {
        "Set-Content -Path marker.txt -Value $env:GENIE_ENV_TEST".into()
    } else {
        "printf '%s' \"$GENIE_ENV_TEST\" > marker.txt".into()
    }
}

fn failing() -> String {
    "echo setup-went-wrong\nexit 7".into()
}

async fn count_sessions(conn: &Connection) -> usize {
    conn.call::<m::SessionList>(ListParams::default())
        .await
        .unwrap()
        .items
        .len()
}

async fn repo(dir: &Path) {
    let g = Git::new(dir);
    g.ok(&["init", "-q", "-b", "main"]).await.unwrap();
    g.ok(&["config", "user.email", "t@example.com"])
        .await
        .unwrap();
    g.ok(&["config", "user.name", "T"]).await.unwrap();
    g.ok(&["config", "commit.gpgsign", "false"]).await.unwrap();
    std::fs::write(dir.join("a.txt"), "a\n").unwrap();
    g.ok(&["add", "."]).await.unwrap();
    g.ok(&["commit", "-q", "-m", "init"]).await.unwrap();
}

#[tokio::test]
async fn fs_list_over_the_protocol() {
    let d = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(d.path()).unwrap();
    let (conn, _) = setup(&base.join("daemon")).await;
    let proj = base.join("proj");
    std::fs::create_dir_all(proj.join("zeta")).unwrap();
    std::fs::create_dir_all(proj.join("Alpha")).unwrap();
    std::fs::write(proj.join("b.txt"), "b").unwrap();

    let r = conn
        .call::<m::FsList>(FsListParams {
            path: Some(proj.display().to_string()),
        })
        .await
        .unwrap();
    let names: Vec<(String, bool)> = r.entries.into_iter().map(|e| (e.name, e.dir)).collect();
    assert_eq!(
        names,
        [
            ("Alpha".to_string(), true),
            ("zeta".to_string(), true),
            ("b.txt".to_string(), false)
        ]
    );
    assert!(!r.path.starts_with(r"\\?\"), "{}", r.path);
    assert!(!r.home.is_empty());

    // No path: the home folder.
    let home = conn
        .call::<m::FsList>(FsListParams::default())
        .await
        .unwrap();
    assert_eq!(home.path, home.home);

    let e = conn
        .call::<m::FsList>(FsListParams {
            path: Some(base.join("nope").display().to_string()),
        })
        .await
        .unwrap_err();
    assert_eq!(code(&e), invalid_params());
}

#[tokio::test]
async fn bad_env_names_are_refused() {
    let d = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(d.path()).unwrap();
    let (conn, _) = setup(&base.join("daemon")).await;
    for bad in ["1ABC", "A-B", "A B", ""] {
        let e = conn
            .call::<m::SessionCreate>(CreateParams {
                env: Some(BTreeMap::from([(
                    bad.to_string(),
                    "secret-value".to_string(),
                )])),
                ..session(&base)
            })
            .await
            .unwrap_err();
        assert_eq!(code(&e), invalid_params(), "{bad:?}");
        assert!(
            !message(&e).contains("secret-value"),
            "values are never echoed"
        );
    }
    assert_eq!(count_sessions(&conn).await, 0);
}

#[tokio::test]
async fn env_is_kept_with_the_session() {
    let d = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(d.path()).unwrap();
    let (conn, registry) = setup(&base.join("daemon")).await;
    let sid = conn
        .call::<m::SessionCreate>(CreateParams {
            env: Some(vars()),
            ..session(&base)
        })
        .await
        .unwrap()
        .session_id;
    let x = registry.extra(&sid);
    assert_eq!(x.env, vars());
    assert!(!x.setup_ran);
    let s = genie_core::runtime::SettingsSource::settings(&*registry, &sid).unwrap();
    assert_eq!(s.env, vars(), "the shell and dev servers read it from here");
}

#[tokio::test]
async fn setup_script_runs_in_the_folder_with_env_before_the_session() {
    let d = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(d.path()).unwrap();
    let (conn, registry) = setup(&base.join("daemon")).await;
    let ws = base.join("ws");
    std::fs::create_dir(&ws).unwrap();
    let sid = conn
        .call::<m::SessionCreate>(CreateParams {
            env: Some(vars()),
            setup_script: Some(write_marker()),
            ..session(&ws)
        })
        .await
        .unwrap()
        .session_id;
    let marker = std::fs::read_to_string(ws.join("marker.txt")).unwrap();
    assert_eq!(marker.trim(), "from-env");
    assert!(registry.extra(&sid).setup_ran);
}

#[tokio::test]
async fn failing_setup_script_creates_nothing() {
    let d = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(d.path()).unwrap();
    let (conn, _) = setup(&base.join("daemon")).await;
    let ws = base.join("ws");
    std::fs::create_dir(&ws).unwrap();
    let e = conn
        .call::<m::SessionCreate>(CreateParams {
            setup_script: Some(failing()),
            ..session(&ws)
        })
        .await
        .unwrap_err();
    let msg = message(&e);
    assert!(msg.contains("exit code 7"), "{msg}");
    assert!(msg.contains("setup-went-wrong"), "{msg}");
    assert_eq!(count_sessions(&conn).await, 0);
}

#[tokio::test]
async fn setup_script_needs_a_folder() {
    let d = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(d.path()).unwrap();
    let (conn, _) = setup(&base.join("daemon")).await;
    let e = conn
        .call::<m::SessionCreate>(CreateParams {
            workspace_path: None,
            setup_script: Some(write_marker()),
            ..session(&base)
        })
        .await
        .unwrap_err();
    assert_eq!(code(&e), invalid_params());
    assert_eq!(count_sessions(&conn).await, 0);
}

#[tokio::test]
async fn setup_script_runs_in_the_new_worktree_and_a_failure_removes_it() {
    let d = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(d.path()).unwrap();
    let ws = base.join("repo");
    std::fs::create_dir(&ws).unwrap();
    repo(&ws).await;
    let (conn, registry) = setup(&base.join("daemon")).await;

    // Success: the marker lands in the worktree, not the main checkout.
    let sid = conn
        .call::<m::SessionCreate>(CreateParams {
            worktree: Some(WorktreeChoice::New),
            worktree_name: Some("ok".into()),
            env: Some(vars()),
            setup_script: Some(write_marker()),
            ..session(&ws)
        })
        .await
        .unwrap()
        .session_id;
    let wt = genie_core::runtime::SettingsSource::settings(&*registry, &sid)
        .unwrap()
        .workspace
        .unwrap();
    assert_ne!(wt, ws);
    assert_eq!(
        std::fs::read_to_string(wt.join("marker.txt"))
            .unwrap()
            .trim(),
        "from-env"
    );
    assert!(!ws.join("marker.txt").exists());

    // Failure: no session and no leftover worktree.
    let before = Git::new(&ws)
        .ok(&["worktree", "list", "--porcelain"])
        .await
        .unwrap();
    let e = conn
        .call::<m::SessionCreate>(CreateParams {
            worktree: Some(WorktreeChoice::New),
            worktree_name: Some("bad".into()),
            setup_script: Some(failing()),
            ..session(&ws)
        })
        .await
        .unwrap_err();
    assert!(message(&e).contains("exit code 7"));
    assert_eq!(count_sessions(&conn).await, 1);
    let after = Git::new(&ws)
        .ok(&["worktree", "list", "--porcelain"])
        .await
        .unwrap();
    assert_eq!(before, after, "the failed worktree was removed");
}
