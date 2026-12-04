//! `genie daemon bridge`: stdin/stdout ↔ this machine's shared daemon.
//!
//! The desktop reaches an engine inside WSL or on an SSH host by running this command
//! there (`wsl.exe … genie daemon bridge`, `ssh host genie daemon bridge`) and speaking
//! the normal NDJSON protocol over the child's stdio. The bridge:
//!
//! 1. makes sure the per-user shared daemon on this machine is running (same `ensure`
//!    as every other client), so sessions outlive the bridge and survive reconnects;
//! 2. opens a raw stream to the daemon's socket / pipe;
//! 3. puts the local daemon token into the first `initialize` request (the far end never
//!    sees the token: being able to run this command as this user is the authorization,
//!    exactly like being able to read `run/daemon.token`);
//! 4. pumps bytes both ways until either side closes.
//!
//! Nothing but protocol traffic may go to stdout; diagnostics go to stderr.

use std::ffi::OsString;

use anyhow::{Context, Result, bail};
use genie_client::{Endpoint, EnsureOptions, EnsureOutcome, ensure, framing};
use genie_protocol::Channel;
use genie_protocol::handshake::ClientKind;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::connect::client_info;

/// The first line from the far end, with the daemon token put into `initialize`.
/// Anything else (not JSON, another method) passes through unchanged; the daemon then
/// refuses it as it would any client.
pub fn inject_token(line: &str, token: &str) -> String {
    let trimmed = line.trim_end_matches(['\r', '\n']);
    let Ok(mut v) = serde_json::from_str::<Value>(trimmed) else {
        return trimmed.to_string();
    };
    if v.get("method").and_then(Value::as_str) != Some("initialize") {
        return trimmed.to_string();
    }
    match v.get_mut("params") {
        Some(Value::Object(p)) => {
            p.insert("token".into(), Value::String(token.to_string()));
        }
        _ => return trimmed.to_string(),
    }
    v.to_string()
}

/// Run the bridge until either side closes.
pub async fn run(channel: Channel) -> Result<u8> {
    let endpoint = Endpoint::for_channel(channel)?;
    let exe = std::env::current_exe().context("locating the genie binary")?;
    let args: Vec<OsString> = vec!["daemon".into(), "--channel".into(), channel.as_str().into()];
    let opts = EnsureOptions::new(
        endpoint.clone(),
        client_info(ClientKind::Cli),
        Some(exe),
        args,
    );
    // Start the daemon if needed; the probe connection is only for that.
    match ensure(&opts, |_| {}).await? {
        EnsureOutcome::Ready(c) | EnsureOutcome::Degraded(c) => c.close().await,
        EnsureOutcome::BusyUpdating { running } => {
            bail!("Genie is finishing {running} task(s) before updating. Try again shortly.")
        }
    }
    let token = endpoint.read_token().context("reading the engine token")?;
    let stream = framing::connect(&endpoint.address)
        .await
        .context("connecting to the engine")?;
    let (mut daemon_r, mut daemon_w) = tokio::io::split(stream);

    let mut stdin = BufReader::new(tokio::io::stdin());
    let mut stdout = tokio::io::stdout();

    let up = async {
        let mut first = String::new();
        if stdin.read_line(&mut first).await? == 0 {
            return Ok::<(), std::io::Error>(());
        }
        let mut line = inject_token(&first, &token);
        line.push('\n');
        daemon_w.write_all(line.as_bytes()).await?;
        daemon_w.flush().await?;
        // `copy_buf` drains what the BufReader already holds before reading more.
        tokio::io::copy_buf(&mut stdin, &mut daemon_w).await?;
        daemon_w.shutdown().await
    };
    let down = async {
        tokio::io::copy(&mut daemon_r, &mut stdout).await?;
        stdout.flush().await
    };
    // Either side closing ends the bridge.
    tokio::select! {
        r = up => r.context("reading from the client")?,
        r = down => r.context("reading from the engine")?,
    }
    Ok(0)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;
    use serde_json::json;

    #[test]
    fn puts_the_token_into_initialize() {
        let line = json!({"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {"protocol": "1.0.0", "token": ""}}).to_string();
        let out: Value =
            serde_json::from_str(&inject_token(&format!("{line}\r\n"), "secret")).unwrap();
        assert_eq!(out["params"]["token"], "secret");
        assert_eq!(out["params"]["protocol"], "1.0.0");
        assert_eq!(out["method"], "initialize");
    }

    #[test]
    fn adds_a_missing_token_field() {
        let line =
            json!({"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {}}).to_string();
        let out: Value = serde_json::from_str(&inject_token(&line, "t")).unwrap();
        assert_eq!(out["params"]["token"], "t");
    }

    #[test]
    fn leaves_everything_else_alone() {
        let other =
            json!({"jsonrpc": "2.0", "id": 1, "method": "session.list", "params": {"token": "x"}})
                .to_string();
        assert_eq!(inject_token(&other, "t"), other);
        assert_eq!(inject_token("not json\n", "t"), "not json");
        let no_params = json!({"jsonrpc": "2.0", "id": 0, "method": "initialize"}).to_string();
        assert_eq!(inject_token(&no_params, "t"), no_params);
    }
}
