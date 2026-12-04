//! Execution environments other than this computer: an engine inside a WSL distro or on
//! an SSH host, reached by running `genie daemon bridge` there and speaking the normal
//! protocol over the child's stdin/stdout (the bridge puts the remote token into
//! `initialize`, so the handshake here sends an empty one).
//!
//! Pure helpers (command lines, `wsl.exe -l -q` output, `~/.ssh/config`, error text) are
//! separate from the spawning so they are unit-tested on every OS.

use std::io;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use genie_client::{ClientInfo, Connection};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, ReadBuf};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

/// Where an environment's engine runs (`host_env_connect`'s `spec`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EnvSpec {
    Wsl {
        distro: String,
        #[serde(default)]
        genie_path: Option<String>,
    },
    Ssh {
        host: String,
        #[serde(default)]
        user: Option<String>,
        #[serde(default)]
        port: Option<u16>,
        #[serde(default)]
        identity_file: Option<String>,
        #[serde(default)]
        genie_path: Option<String>,
    },
}

impl EnvSpec {
    /// How the environment is named in messages: `WSL (Ubuntu)`, `user@host`.
    pub fn label(&self) -> String {
        match self {
            EnvSpec::Wsl { distro, .. } => format!("WSL ({distro})"),
            EnvSpec::Ssh { host, user, .. } => match user {
                Some(u) if !u.is_empty() => format!("{u}@{host}"),
                _ => host.clone(),
            },
        }
    }

    /// The program and arguments that start the bridge in the environment.
    pub fn command_line(&self) -> (String, Vec<String>) {
        let remote = |genie_path: &Option<String>| {
            let exe = genie_path
                .as_deref()
                .filter(|p| !p.trim().is_empty())
                .unwrap_or("genie");
            // `~/…` keeps working: quote only what follows the tilde.
            let exe = match exe.strip_prefix("~/") {
                Some(rest) => format!("~/{}", sh_quote(rest)),
                None => sh_quote(exe),
            };
            // A login shell, so PATH from the user's profile (~/.local/bin, …) applies.
            format!("exec {exe} daemon bridge")
        };
        match self {
            EnvSpec::Wsl {
                distro, genie_path, ..
            } => (
                "wsl.exe".into(),
                vec![
                    "-d".into(),
                    distro.clone(),
                    "--exec".into(),
                    "sh".into(),
                    "-lc".into(),
                    remote(genie_path),
                ],
            ),
            EnvSpec::Ssh {
                host,
                user,
                port,
                identity_file,
                genie_path,
            } => {
                let mut a: Vec<String> = vec![
                    "-T".into(),
                    "-o".into(),
                    "BatchMode=yes".into(),
                    "-o".into(),
                    "ServerAliveInterval=15".into(),
                ];
                if let Some(p) = port {
                    a.push("-p".into());
                    a.push(p.to_string());
                }
                if let Some(i) = identity_file.as_deref().filter(|i| !i.trim().is_empty()) {
                    a.push("-i".into());
                    a.push(i.to_string());
                }
                let target = match user.as_deref().filter(|u| !u.is_empty()) {
                    Some(u) => format!("{u}@{host}"),
                    None => host.clone(),
                };
                // `--` so a host can never be read as an ssh option.
                a.push("--".into());
                a.push(target);
                // ssh joins the remote words with spaces and hands them to the remote
                // shell, so pass one already-quoted command.
                a.push(format!("sh -lc {}", sh_quote(&remote(genie_path))));
                ("ssh".into(), a)
            }
        }
    }
}

/// POSIX shell single-quoting (`'it'\''s'`); plain words stay bare.
pub fn sh_quote(s: &str) -> String {
    if !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_./=:@%+,".contains(c))
    {
        return s.to_string();
    }
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// Text from `wsl.exe`, which writes UTF-16LE on Windows (sometimes UTF-8 when
/// `WSL_UTF8=1`): guess by the NUL bytes.
pub fn decode_console(bytes: &[u8]) -> String {
    let nuls = bytes.iter().skip(1).step_by(2).filter(|b| **b == 0).count();
    if bytes.len() >= 2 && nuls * 2 >= bytes.len() / 2 {
        let units: Vec<u16> = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes(*c))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

/// Distro names from `wsl.exe -l -q`.
pub fn parse_wsl_list(bytes: &[u8]) -> Vec<String> {
    decode_console(bytes)
        .lines()
        .map(|l| {
            l.trim_matches(|c: char| c == '\u{feff}' || c == '\0' || c.is_whitespace())
                .to_string()
        })
        .filter(|l| !l.is_empty())
        .collect()
}

/// One concrete `Host` from `~/.ssh/config` (`host_ssh_hosts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SshHost {
    pub alias: String,
    pub host: Option<String>,
    pub user: Option<String>,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
}

/// `Host` blocks of an OpenSSH client config. Wildcard patterns (`*`, `?`) and negated
/// ones are not hosts you can pick, so they are skipped; a line with several aliases
/// gives one entry per alias. Keys are case-insensitive and may use `=`.
pub fn parse_ssh_config(text: &str) -> Vec<SshHost> {
    let mut out: Vec<SshHost> = Vec::new();
    // Indexes in `out` the current block applies to.
    let mut current: Vec<usize> = Vec::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (key, value) = split_kv(line);
        let key = key.to_ascii_lowercase();
        let value = unquote(value);
        match key.as_str() {
            "host" => {
                current.clear();
                for alias in value.split_whitespace() {
                    if alias.contains(['*', '?']) || alias.starts_with('!') {
                        continue;
                    }
                    if out.iter().any(|h| h.alias == alias) {
                        continue;
                    }
                    out.push(SshHost {
                        alias: alias.to_string(),
                        host: None,
                        user: None,
                        port: None,
                        identity_file: None,
                    });
                    current.push(out.len() - 1);
                }
            }
            // A Match block's settings are conditional: stop applying to the last Host.
            "match" => current.clear(),
            "hostname" | "user" | "port" | "identityfile" => {
                for &i in &current {
                    let h = &mut out[i];
                    // First value wins, as in ssh.
                    match key.as_str() {
                        "hostname" if h.host.is_none() => h.host = Some(value.to_string()),
                        "user" if h.user.is_none() => h.user = Some(value.to_string()),
                        "port" if h.port.is_none() => h.port = value.parse().ok(),
                        "identityfile" if h.identity_file.is_none() => {
                            h.identity_file = Some(value.to_string());
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    out
}

fn split_kv(line: &str) -> (&str, &str) {
    let end = line
        .find(|c: char| c.is_whitespace() || c == '=')
        .unwrap_or(line.len());
    let key = &line[..end];
    let rest = line[end..].trim_start();
    let rest = rest.strip_prefix('=').unwrap_or(rest).trim();
    (key, rest)
}

fn unquote(v: &str) -> &str {
    v.strip_prefix('"')
        .and_then(|x| x.strip_suffix('"'))
        .unwrap_or(v)
}

/// `~/.ssh/config`'s hosts, or none.
pub fn ssh_hosts() -> Vec<SshHost> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    let Some(home) = home else {
        return Vec::new();
    };
    let path = std::path::PathBuf::from(home).join(".ssh").join("config");
    std::fs::read_to_string(path)
        .map(|t| parse_ssh_config(&t))
        .unwrap_or_default()
}

/// Installed WSL distros (Windows); none elsewhere or on any error.
pub async fn wsl_distros() -> Vec<String> {
    if !cfg!(windows) {
        return Vec::new();
    }
    let mut cmd = Command::new("wsl.exe");
    cmd.args(["-l", "-q"])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    no_window(&mut cmd);
    match tokio::time::timeout(Duration::from_secs(10), cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => parse_wsl_list(&out.stdout),
        _ => Vec::new(),
    }
}

#[cfg(windows)]
fn no_window(cmd: &mut Command) {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn no_window(_cmd: &mut Command) {}

/// A useful message for a failed connection, from the child's stderr where it says why.
pub fn describe_failure(spec: &EnvSpec, stderr: &str, error: &str) -> String {
    let target = spec.label();
    let s = stderr.to_ascii_lowercase();
    let tail = stderr_tail(stderr);
    let with_tail = |msg: String| {
        if tail.is_empty() {
            msg
        } else {
            format!("{msg}\n{tail}")
        }
    };
    if s.contains("genie: not found")
        || s.contains("genie: command not found")
        || (s.contains("genie") && (s.contains("not found") || s.contains("no such file")))
    {
        return format!(
            "Genie isn't installed on {target}. Install the genie CLI there (Linux build) and make sure it is on PATH."
        );
    }
    if let EnvSpec::Wsl { distro, .. } = spec
        && (s.contains("no distribution") || s.contains("wsl_e_distro_not_found"))
    {
        return format!("There is no WSL distribution named \"{distro}\".");
    }
    if s.contains("permission denied (publickey") || s.contains("permission denied (") {
        return with_tail(format!(
            "SSH refused the login to {target}. Add an identity file to this connection or load your key into ssh-agent (password prompts are not supported)."
        ));
    }
    if s.contains("host key verification failed") {
        return with_tail(format!(
            "The host key of {target} isn't trusted yet. Connect once with `ssh {target}` in a terminal to accept it, then retry."
        ));
    }
    if s.contains("could not resolve hostname") {
        return with_tail(format!("Can't find the host {target}."));
    }
    if s.contains("connection refused") || s.contains("timed out") || s.contains("no route to host")
    {
        return with_tail(format!("Can't reach {target}."));
    }
    with_tail(format!("Couldn't connect to {target}: {error}"))
}

/// The last few non-empty lines of stderr, for the error card.
pub fn stderr_tail(stderr: &str) -> String {
    let lines: Vec<&str> = stderr
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let tail = lines[lines.len().saturating_sub(4)..].join("\n");
    if tail.len() > 600 {
        let mut cut = tail.len() - 600;
        while !tail.is_char_boundary(cut) {
            cut += 1;
        }
        tail[cut..].to_string()
    } else {
        tail
    }
}

/// The child's stdout (read) + stdin (write) as one byte stream.
struct ChildStream {
    out: ChildStdout,
    inp: ChildStdin,
}

impl AsyncRead for ChildStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.out).poll_read(cx, buf)
    }
}

impl AsyncWrite for ChildStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.inp).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inp).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inp).poll_shutdown(cx)
    }
}

/// Keeps the bridge process alive while its connection is served; dropping it kills
/// the process (`kill_on_drop`).
pub struct ChildGuard {
    _child: Child,
}

/// Start the bridge for `spec` and handshake over its stdio.
pub async fn connect(
    spec: &EnvSpec,
    info: &ClientInfo,
) -> Result<(Connection, ChildGuard), String> {
    let (program, args) = spec.command_line();
    let mut cmd = Command::new(&program);
    cmd.args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    no_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == io::ErrorKind::NotFound {
            match spec {
                EnvSpec::Wsl { .. } => "WSL isn't available on this computer (wsl.exe was not found).".to_string(),
                EnvSpec::Ssh { .. } => "The ssh command isn't available on this computer. Install the OpenSSH client and retry.".to_string(),
            }
        } else {
            format!("Couldn't start {program}: {e}")
        }
    })?;
    let (Some(inp), Some(out)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(format!("Couldn't start {program}: no stdio"));
    };
    // Collect stderr in the background: it says why a connection failed.
    let err_buf: Arc<Mutex<Vec<u8>>> = Arc::default();
    if let Some(mut stderr) = child.stderr.take() {
        let buf = err_buf.clone();
        tokio::spawn(async move {
            let mut chunk = [0u8; 4096];
            while let Ok(n) = stderr.read(&mut chunk).await {
                if n == 0 {
                    break;
                }
                let mut b = buf.lock().unwrap_or_else(|e| e.into_inner());
                b.extend_from_slice(&chunk[..n]);
                // Keep the end only.
                if b.len() > 16 * 1024 {
                    let drop_n = b.len() - 16 * 1024;
                    b.drain(..drop_n);
                }
            }
        });
    }
    let stream = Box::new(ChildStream { out, inp });
    match Connection::handshake(stream, info, String::new()).await {
        Ok(conn) => Ok((conn, ChildGuard { _child: child })),
        Err(e) => {
            // Give the child a moment to exit and finish its stderr.
            let _ = tokio::time::timeout(Duration::from_millis(1500), child.wait()).await;
            tokio::time::sleep(Duration::from_millis(50)).await;
            let text = {
                let b = err_buf.lock().unwrap_or_else(|e| e.into_inner());
                decode_console(&b)
            };
            let _ = child.start_kill();
            Err(describe_failure(spec, &text, &e.to_string()))
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    fn utf16(s: &str) -> Vec<u8> {
        let mut v = vec![0xff, 0xfe];
        for u in s.encode_utf16() {
            v.extend_from_slice(&u.to_le_bytes());
        }
        v
    }

    #[test]
    fn wsl_list_utf16_and_utf8() {
        let bytes = utf16("Ubuntu-22.04\r\ndocker-desktop\r\n\r\n");
        assert_eq!(
            parse_wsl_list(&bytes),
            vec!["Ubuntu-22.04", "docker-desktop"]
        );
        assert_eq!(
            parse_wsl_list(b"Debian\nUbuntu\n"),
            vec!["Debian", "Ubuntu"]
        );
        assert!(parse_wsl_list(b"").is_empty());
        // Stray NULs (a UTF-16 line read as UTF-8) are trimmed.
        assert_eq!(parse_wsl_list(&utf16("Arch\0")), vec!["Arch"]);
    }

    #[test]
    fn ssh_config_hosts() {
        let cfg = r#"
# global
Host *
  User nobody

Host dev box2
  HostName dev.example.com
  User = alice
  Port 2222
  IdentityFile "~/.ssh/id dev"
  IdentityFile ~/.ssh/second

host prod
  hostname=10.0.0.5
Host *.internal !bad ?x
Match host prod
  User ignored
Host dev
  User late
"#;
        let h = parse_ssh_config(cfg);
        assert_eq!(h.len(), 3);
        assert_eq!(h[0].alias, "dev");
        assert_eq!(h[0].host.as_deref(), Some("dev.example.com"));
        assert_eq!(h[0].user.as_deref(), Some("alice"));
        assert_eq!(h[0].port, Some(2222));
        assert_eq!(h[0].identity_file.as_deref(), Some("~/.ssh/id dev"));
        assert_eq!(h[1].alias, "box2");
        assert_eq!(h[1].host.as_deref(), Some("dev.example.com"));
        assert_eq!(h[2].alias, "prod");
        assert_eq!(h[2].host.as_deref(), Some("10.0.0.5"));
        assert_eq!(h[2].user, None);
    }

    #[test]
    fn wsl_command_line() {
        let spec = EnvSpec::Wsl {
            distro: "Ubuntu".into(),
            genie_path: None,
        };
        let (p, a) = spec.command_line();
        assert_eq!(p, "wsl.exe");
        assert_eq!(
            a,
            vec![
                "-d",
                "Ubuntu",
                "--exec",
                "sh",
                "-lc",
                "exec genie daemon bridge"
            ]
        );
        let spec = EnvSpec::Wsl {
            distro: "Ubuntu".into(),
            genie_path: Some("/opt/my genie/genie".into()),
        };
        assert_eq!(
            spec.command_line().1[5],
            "exec '/opt/my genie/genie' daemon bridge"
        );
    }

    #[test]
    fn ssh_command_line() {
        let spec = EnvSpec::Ssh {
            host: "dev.example.com".into(),
            user: Some("alice".into()),
            port: Some(2222),
            identity_file: Some(r"C:\Users\a\.ssh\id_ed25519".into()),
            genie_path: None,
        };
        let (p, a) = spec.command_line();
        assert_eq!(p, "ssh");
        assert_eq!(
            a,
            vec![
                "-T",
                "-o",
                "BatchMode=yes",
                "-o",
                "ServerAliveInterval=15",
                "-p",
                "2222",
                "-i",
                r"C:\Users\a\.ssh\id_ed25519",
                "--",
                "alice@dev.example.com",
                "sh -lc 'exec genie daemon bridge'",
            ]
        );
        let spec = EnvSpec::Ssh {
            host: "box".into(),
            user: None,
            port: None,
            identity_file: None,
            genie_path: Some("~/bin/it's genie".into()),
        };
        let a = spec.command_line().1;
        assert_eq!(a[a.len() - 2], "box");
        let inner = format!("exec ~/{} daemon bridge", sh_quote("bin/it's genie"));
        assert_eq!(a[a.len() - 1], format!("sh -lc {}", sh_quote(&inner)));
        assert_eq!(spec.label(), "box");
    }

    #[test]
    fn quoting() {
        assert_eq!(sh_quote("genie"), "genie");
        assert_eq!(sh_quote("/usr/local/bin/genie"), "/usr/local/bin/genie");
        assert_eq!(sh_quote("a b"), "'a b'");
        assert_eq!(sh_quote("it's"), r"'it'\''s'");
        assert_eq!(sh_quote(""), "''");
        assert_eq!(sh_quote("$(rm -rf /)"), "'$(rm -rf /)'");
    }

    #[test]
    fn spec_json_shape() {
        let s: EnvSpec = serde_json::from_str(r#"{"kind":"ssh","host":"h","port":22}"#).unwrap();
        assert_eq!(
            s,
            EnvSpec::Ssh {
                host: "h".into(),
                user: None,
                port: Some(22),
                identity_file: None,
                genie_path: None
            }
        );
        let s: EnvSpec = serde_json::from_str(r#"{"kind":"wsl","distro":"Ubuntu"}"#).unwrap();
        assert_eq!(s.label(), "WSL (Ubuntu)");
    }

    #[test]
    fn failure_messages() {
        let ssh = EnvSpec::Ssh {
            host: "h".into(),
            user: Some("u".into()),
            port: None,
            identity_file: None,
            genie_path: None,
        };
        assert!(
            describe_failure(&ssh, "sh: 1: exec: genie: not found\n", "closed")
                .starts_with("Genie isn't installed on u@h.")
        );
        assert!(
            describe_failure(&ssh, "u@h: Permission denied (publickey).\n", "closed")
                .starts_with("SSH refused the login to u@h.")
        );
        assert!(
            describe_failure(
                &ssh,
                "ssh: Could not resolve hostname h: Name or service not known",
                "closed"
            )
            .starts_with("Can't find the host u@h.")
        );
        let generic = describe_failure(&ssh, "", "handshake timed out");
        assert_eq!(generic, "Couldn't connect to u@h: handshake timed out");
        let wsl = EnvSpec::Wsl {
            distro: "Nope".into(),
            genie_path: None,
        };
        let err = decode_console(&utf16(
            "There is no distribution with the supplied name.\r\n",
        ));
        assert_eq!(
            describe_failure(&wsl, &err, "closed"),
            "There is no WSL distribution named \"Nope\"."
        );
    }
}
