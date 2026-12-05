//! Dev servers that don't listen where they were told (ticket 48): Vite and Tauri ignore
//! `PORT`, so readiness must find the real port, a project's pinned port must win over
//! `autoPort`, and the same command must not start twice. Uses `node`; skipped without it.
#![allow(clippy::unwrap_used, clippy::expect_used)] // test code

use std::sync::Arc;
use std::time::Duration;

use genie_protocol::api::browser::PreviewState;
use genie_tools::preview::{DevServers, ServerConfig, pinned_port, printed_url};
use genie_tools::shell::FixedDir;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

fn node() -> bool {
    let ok = std::process::Command::new("node")
        .arg("--version")
        .output()
        .is_ok();
    if !ok {
        eprintln!("skipped: no node");
    }
    ok
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

fn dev(dir: &std::path::Path) -> Arc<DevServers> {
    let mut d = DevServers::new(
        Arc::new(FixedDir(dir.to_path_buf())),
        TaskTracker::new(),
        CancellationToken::new(),
    );
    d.ready_timeout = Duration::from_secs(20);
    Arc::new(d)
}

/// A server that ignores `PORT` and listens on `port`, optionally printing its URL.
fn fixed(name: &str, port: u16, print: bool) -> ServerConfig {
    let say = if print {
        format!("console.log('  Local:   http://localhost:{port}/');")
    } else {
        String::new()
    };
    ServerConfig {
        name: name.into(),
        runtime_executable: Some("node".into()),
        runtime_args: vec![
            "-e".into(),
            format!(
                "require('http').createServer((q,r)=>r.end('ok')).listen({port},'127.0.0.1',()=>{{{say}}});"
            ),
        ],
        auto_port: Some(true),
        ..Default::default()
    }
}

#[test]
fn printed_urls_and_pinned_ports_are_read() {
    assert_eq!(
        printed_url("\n  VITE v5.4.0  ready\n  ➜  Local:   http://localhost:1420/\n"),
        Some(("http://localhost:1420/".into(), 1420))
    );
    assert_eq!(
        printed_url("ready - started server on 0.0.0.0:3000, url: http://0.0.0.0:3000."),
        Some(("http://localhost:3000".into(), 3000))
    );
    assert_eq!(printed_url("see https://vitejs.dev for docs"), None);

    let d = tempfile::tempdir().unwrap();
    assert_eq!(pinned_port(d.path()), None);
    std::fs::write(d.path().join("vite.config.ts"), "export default defineConfig({\n  clearScreen: false,\n  server: {\n    port: 1420,\n    strictPort: true,\n  },\n});\n").unwrap();
    assert_eq!(pinned_port(d.path()), Some(1420));
}

#[tokio::test]
async fn a_server_that_ignores_port_is_found_where_it_listens() {
    if !node() {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let dev = dev(d.path());
    for print in [true, false] {
        let real = free_port();
        let name = if print { "prints" } else { "silent" };
        let s = dev
            .start_config("ses", fixed(name, real, print), &CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(s.state, PreviewState::Running, "{name}: {s:?}");
        assert_eq!(
            s.port,
            Some(real),
            "{name}: the real port, not the one passed as PORT"
        );
        assert!(
            s.url.as_deref().unwrap().contains(&format!(":{real}")),
            "{name}: {s:?}"
        );
    }
    dev.end_session("ses");
}

#[tokio::test]
async fn a_pinned_port_wins_over_auto_port_and_a_taken_one_explains() {
    if !node() {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let pinned = free_port();
    std::fs::write(
        d.path().join("vite.config.js"),
        format!("export default {{ server: {{ port: {pinned}, strictPort: true }} }}\n"),
    )
    .unwrap();
    let dev = dev(d.path());
    let s = dev
        .start_config(
            "ses",
            fixed("app", pinned, false),
            &CancellationToken::new(),
        )
        .await
        .unwrap();
    assert_eq!(s.port, Some(pinned));

    // Another entry for the same pinned app: refused with a clear reason, nothing started.
    let mut other = fixed("app-2", pinned, false);
    other.runtime_args.push("--other".into());
    let err = dev
        .start_config("ses", other, &CancellationToken::new())
        .await
        .unwrap_err();
    assert!(
        err.contains(&format!("port {pinned} is already in use")) && err.contains("pins"),
        "{err}"
    );
    assert_eq!(dev.list("ses").len(), 1);
    dev.end_session("ses");
}

#[tokio::test]
async fn the_same_command_does_not_start_twice() {
    if !node() {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let dev = dev(d.path());
    let real = free_port();
    let first = dev
        .start_config(
            "ses",
            fixed("desktop", real, true),
            &CancellationToken::new(),
        )
        .await
        .unwrap();
    let again = dev
        .start_config(
            "ses",
            fixed("desktop-1420", real, true),
            &CancellationToken::new(),
        )
        .await
        .unwrap();
    assert_eq!(
        again.name, first.name,
        "the running server is returned, not a second copy"
    );
    assert_eq!(dev.list("ses").len(), 1);
    dev.end_session("ses");
}
