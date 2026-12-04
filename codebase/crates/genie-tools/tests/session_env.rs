//! `session.create.env` reaching the `shell` tool, and the setup script runner, against
//! the platform's default shell (bash/zsh/sh on Unix, PowerShell on Windows).
#![allow(clippy::unwrap_used, clippy::expect_used)] // test code

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use genie_protocol::common::SessionKind;
use genie_tools::shell::setup::run_setup_script;
use genie_tools::shell::{SessionDirs, ShellConfig, ShellRuntime};
use genie_tools::{
    NullSink, PermissionGate, PermissionRequest, ToolCtx, ToolEnv, ToolError, ToolOutput,
};
use serde_json::json;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

struct Allow;

#[async_trait]
impl PermissionGate for Allow {
    async fn assert(&self, _req: PermissionRequest) -> Result<(), ToolError> {
        Ok(())
    }
}

struct Dirs {
    cwd: PathBuf,
    env: BTreeMap<String, String>,
}

impl SessionDirs for Dirs {
    fn initial_cwd(&self, _session_id: &str) -> Option<PathBuf> {
        Some(self.cwd.clone())
    }
    fn session_env(&self, session_id: &str) -> BTreeMap<String, String> {
        // Only "ses" has variables, so a leak to other sessions would show.
        if session_id == "ses" {
            self.env.clone()
        } else {
            BTreeMap::new()
        }
    }
}

fn vars() -> BTreeMap<String, String> {
    BTreeMap::from([
        ("GENIE_TEST_ENV_A".to_string(), "alpha-42".to_string()),
        // The tool's own settings stay: pagers off even if the session says otherwise.
        ("GIT_PAGER".to_string(), "less".to_string()),
    ])
}

/// A command that prints `$GENIE_TEST_ENV_A` and `$GIT_PAGER` in the default shell.
fn echo_vars() -> &'static str {
    if cfg!(windows) {
        "Write-Output \"A=$env:GENIE_TEST_ENV_A P=$env:GIT_PAGER\""
    } else {
        "echo \"A=$GENIE_TEST_ENV_A P=$GIT_PAGER\""
    }
}

async fn run_shell(session: &str) -> String {
    let dir = tempfile::tempdir().unwrap();
    let mut cfg = ShellConfig::new(
        Arc::new(Dirs {
            cwd: dir.path().to_path_buf(),
            env: vars(),
        }),
        TaskTracker::new(),
        CancellationToken::new(),
    );
    cfg.temp_dir = dir.path().join("tmp");
    cfg.server_probe = None;
    let rt = ShellRuntime::new(cfg);
    let tool = rt.tools().remove(0);
    let ctx = ToolCtx {
        env: Arc::new(ToolEnv::new(session, SessionKind::Code)),
        turn_id: "trn".into(),
        call_id: "call".into(),
        tool_name: "shell".into(),
        cancel: CancellationToken::new(),
        detach: CancellationToken::new(),
        permissions: Arc::new(Allow),
        events: Arc::new(NullSink),
    };
    match tool
        .execute(json!({ "command": echo_vars() }), ctx)
        .await
        .unwrap()
    {
        ToolOutput::Text(t) => t,
        ToolOutput::Json(v) => v.to_string(),
    }
}

#[tokio::test]
async fn session_env_reaches_the_shell_tool() {
    let out = run_shell("ses").await;
    assert!(out.contains("A=alpha-42"), "{out}");
    assert!(out.contains("P=cat"), "the tool's GIT_PAGER wins: {out}");
}

#[tokio::test]
async fn other_sessions_do_not_see_it() {
    let out = run_shell("other").await;
    assert!(!out.contains("alpha-42"), "{out}");
}

#[tokio::test]
async fn setup_script_runs_in_the_folder_with_the_env() {
    let dir = tempfile::tempdir().unwrap();
    let script = if cfg!(windows) {
        "Set-Content -Path marker.txt -Value $env:GENIE_TEST_ENV_A"
    } else {
        "printf '%s' \"$GENIE_TEST_ENV_A\" > marker.txt"
    };
    run_setup_script(
        script,
        dir.path(),
        &vars(),
        None,
        Duration::from_secs(120),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    let marker = std::fs::read_to_string(dir.path().join("marker.txt")).unwrap();
    assert_eq!(marker.trim(), "alpha-42");
}

#[tokio::test]
async fn failing_setup_script_reports_exit_code_and_last_lines() {
    let dir = tempfile::tempdir().unwrap();
    let script = if cfg!(windows) {
        "1..60 | ForEach-Object { Write-Output \"line $_\" }\nexit 3"
    } else {
        "for i in $(seq 1 60); do echo \"line $i\"; done\nexit 3"
    };
    let e = run_setup_script(
        script,
        dir.path(),
        &BTreeMap::new(),
        None,
        Duration::from_secs(120),
        &CancellationToken::new(),
    )
    .await
    .unwrap_err();
    assert!(e.contains("exit code 3"), "{e}");
    assert!(e.contains("line 60"), "{e}");
    assert!(!e.contains("line 20\n"), "only the last 40 lines: {e}");
}

#[tokio::test]
async fn setup_script_timeout_is_reported() {
    let dir = tempfile::tempdir().unwrap();
    let script = if cfg!(windows) {
        "Start-Sleep -Seconds 30"
    } else {
        "sleep 30"
    };
    let e = run_setup_script(
        script,
        dir.path(),
        &BTreeMap::new(),
        None,
        Duration::from_secs(2),
        &CancellationToken::new(),
    )
    .await
    .unwrap_err();
    assert!(e.contains("didn't finish"), "{e}");
}
