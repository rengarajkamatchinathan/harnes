//! A session's setup script (`session.create.setup_script`): run once, before the session
//! exists, in its folder, with its variables, in the shell the `shell` tool would pick.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use genie_process::pipe::{Env, OutputCaps, PipeSpec, RunOutcome, StdinMode, run};
use tokio_util::sync::CancellationToken;

use super::select::{self, Requested, ShellChoice, ShellKind};

/// Longest a setup script may run.
pub const SETUP_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// Lines of output kept in the error when the script fails.
pub const SETUP_ERROR_LINES: usize = 40;

/// Every char allowed in an environment variable name: `[A-Za-z_][A-Za-z0-9_]*`.
pub fn valid_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn args_for(kind: ShellKind, script: &str) -> Vec<String> {
    match kind {
        ShellKind::Zsh => vec!["+o".into(), "nomatch".into(), "-c".into(), script.into()],
        ShellKind::Bash | ShellKind::Sh | ShellKind::GitBash => {
            vec!["-c".into(), script.into()]
        }
        ShellKind::Pwsh | ShellKind::WindowsPowerShell => {
            let mut a: Vec<String> = vec![
                "-NoLogo".into(),
                "-NoProfile".into(),
                "-NonInteractive".into(),
            ];
            if cfg!(windows) {
                a.extend(["-ExecutionPolicy".into(), "Bypass".into()]);
            }
            // Fail on the first error and pass on a native command's exit code.
            let wrapped = format!(
                "$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n{script}\nif ($LASTEXITCODE) {{ exit $LASTEXITCODE }}\n"
            );
            a.extend(["-EncodedCommand".into(), super::tool::encode_ps(&wrapped)]);
            a
        }
    }
}

fn last_lines(s: &str, n: usize) -> String {
    let lines: Vec<&str> = s.trim_end_matches(['\n', '\r']).lines().collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

/// Run `script` in `cwd` with `env` on top of the inherited environment. `Err` carries a
/// message for the user that ends with the last [`SETUP_ERROR_LINES`] lines of output.
pub async fn run_setup_script(
    script: &str,
    cwd: &Path,
    env: &BTreeMap<String, String>,
    shell: Option<ShellChoice>,
    timeout: Duration,
    cancel: &CancellationToken,
) -> Result<(), String> {
    let choice = match shell {
        Some(c) => c,
        None => select::select(&select::Probe::system(), Requested::Default)?,
    };
    let mut child_env = Env::inherit()
        .with("PAGER", "cat")
        .with("GIT_PAGER", "cat")
        .with("GIT_TERMINAL_PROMPT", "0");
    for (k, v) in env {
        child_env = child_env.with(k.clone(), v.clone());
    }
    let spec = PipeSpec::new(choice.program.clone())
        .args(args_for(choice.kind, script))
        .cwd(cwd)
        .env(child_env)
        .stdin(StdinMode::Null);
    let caps = OutputCaps {
        head_bytes: 0,
        tail_bytes: 32 * 1024,
        file: None,
        ..OutputCaps::default()
    };
    let res = run(spec, None, caps, Some(timeout), cancel)
        .await
        .map_err(|e| format!("The setup script couldn't run: {e}"))?;
    let output = res.output.text();
    let tail = last_lines(&crate::output::strip_ansi(&output), SETUP_ERROR_LINES);
    let with_output = |head: String| {
        if tail.trim().is_empty() {
            head
        } else {
            format!("{head}\n{tail}")
        }
    };
    match res.outcome {
        RunOutcome::Exited(s) if s.success() => Ok(()),
        RunOutcome::Exited(s) => Err(with_output(match s.code() {
            Some(c) => format!("The setup script failed (exit code {c}):"),
            None => "The setup script was stopped by a signal:".to_string(),
        })),
        RunOutcome::TimedOut => Err(with_output(format!(
            "The setup script didn't finish within {} minutes:",
            timeout.as_secs() / 60
        ))),
        RunOutcome::Cancelled => Err("The setup script was cancelled.".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_names() {
        for ok in ["A", "_x", "PATH_2", "node_env"] {
            assert!(valid_env_name(ok), "{ok}");
        }
        for bad in ["", "1A", "A-B", "A B", "A=B", "é"] {
            assert!(!valid_env_name(bad), "{bad}");
        }
    }

    #[test]
    fn keeps_the_last_lines() {
        let s: String = (1..=50).map(|i| format!("l{i}\n")).collect();
        let t = last_lines(&s, 40);
        assert!(t.starts_with("l11\n"));
        assert!(t.ends_with("l50"));
    }
}
