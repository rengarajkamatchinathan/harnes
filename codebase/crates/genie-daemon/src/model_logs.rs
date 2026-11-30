//! Model logs (Settings → Models → Model logs): the daemon's [`TrafficSink`].
//!
//! Each call is one JSON file `<data>/logs/model/<id>.json` (the full
//! [`CallRecord`]); `index.jsonl` beside it holds one [`ModelLogSummary`] per call so the
//! list never opens the records. Records older than `modelLogs.retentionDays` are pruned
//! on write (at most hourly) and at start. Nothing is recorded unless `modelLogs.enabled`
//! is on and policy does not force it off.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use genie_protocol::api::model_logs::{
    ModelLogSummary, ModelLogsGetResult, ModelLogsListParams, ModelLogsListResult,
};
use genie_protocol::common::Empty;
use genie_protocol::methods::{self as m, Method};
use genie_protocol::{ErrorKind, Request, RpcError};
use genie_providers::{CallRecord, TrafficSink};
use serde_json::{Value, json};

use crate::services::Services;

pub const DEFAULT_RETENTION_DAYS: u32 = 7;
const INDEX: &str = "index.jsonl";
const PRUNE_EVERY: Duration = Duration::from_secs(3600);

/// `modelLogs.*` as currently set (after policy).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LogSettings {
    pub enabled: bool,
    /// Policy forces recording off.
    pub locked: bool,
    pub retention_days: u32,
}

pub type SettingsFn = dyn Fn() -> LogSettings + Send + Sync;

#[derive(Clone)]
pub struct ModelLogs {
    dir: PathBuf,
    settings: Arc<SettingsFn>,
    /// Serialises index writes and pruning; holds when the last prune ran.
    io: Arc<Mutex<Option<Instant>>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Ids come from the executor (`call_<hex>`); anything else never touches the disk.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

impl ModelLogs {
    pub fn new(dir: PathBuf, settings: Arc<SettingsFn>) -> Arc<Self> {
        let logs = Arc::new(ModelLogs {
            dir,
            settings,
            io: Arc::new(Mutex::new(None)),
        });
        logs.prune();
        logs
    }

    /// Settings read from the config hub: `modelLogs.enabled` (default off; policy `false`
    /// wins) and `modelLogs.retentionDays` (default 7, 1–90).
    pub fn hub_settings(hub: Arc<genie_core::config::ConfigHub>) -> Arc<SettingsFn> {
        Arc::new(move || {
            let locked = hub.policy().bool("modelLogs.enabled") == Some(false);
            let enabled = !locked
                && hub
                    .value(None, "modelLogs.enabled")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
            let retention_days = hub
                .value(None, "modelLogs.retentionDays")
                .and_then(|v| v.as_u64())
                .map_or(DEFAULT_RETENTION_DAYS, |d| d.clamp(1, 90) as u32);
            LogSettings {
                enabled,
                locked,
                retention_days,
            }
        })
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn summaries(&self) -> Vec<ModelLogSummary> {
        let Ok(text) = std::fs::read_to_string(self.dir.join(INDEX)) else {
            return vec![];
        };
        text.lines()
            .filter_map(|l| serde_json::from_str::<ModelLogSummary>(l).ok())
            .collect()
    }

    fn write(&self, rec: &CallRecord) -> std::io::Result<()> {
        if !valid_id(&rec.id) {
            return Ok(());
        }
        std::fs::create_dir_all(&self.dir)?;
        let body = serde_json::to_vec(rec).map_err(std::io::Error::other)?;
        std::fs::write(self.dir.join(format!("{}.json", rec.id)), &body)?;
        let mut line = serde_json::to_string(&summary(rec, body.len() as u64))
            .map_err(std::io::Error::other)?;
        line.push('\n');
        let mut last = lock(&self.io);
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.dir.join(INDEX))?
            .write_all(line.as_bytes())?;
        let due = last.is_none_or(|t| t.elapsed() >= PRUNE_EVERY);
        if due {
            *last = Some(Instant::now());
        }
        drop(last);
        if due {
            self.prune();
        }
        Ok(())
    }

    /// Drop records older than the retention window, and index lines without a file.
    pub fn prune(&self) {
        let _g = lock(&self.io);
        let days = (self.settings)().retention_days.max(1) as u64;
        let cutoff = now_ms().saturating_sub(days * 86_400_000);
        let all = self.summaries();
        if all.is_empty() {
            return;
        }
        let (keep, old): (Vec<_>, Vec<_>) = all.into_iter().partition(|s| s.started_ms >= cutoff);
        if old.is_empty() {
            return;
        }
        for s in &old {
            if valid_id(&s.id) {
                let _ = std::fs::remove_file(self.dir.join(format!("{}.json", s.id)));
            }
        }
        let text: String = keep
            .iter()
            .filter_map(|s| serde_json::to_string(s).ok())
            .map(|l| l + "\n")
            .collect();
        let tmp = self.dir.join("index.jsonl.tmp");
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, self.dir.join(INDEX));
        }
    }

    pub fn list(&self, p: &ModelLogsListParams) -> ModelLogsListResult {
        let set = (self.settings)();
        let all = self.summaries();
        let total_count = all.len() as u64;
        let total_bytes = all.iter().map(|s| s.bytes).sum();
        let limit = p.limit.unwrap_or(100).clamp(1, 1000) as usize;
        let needle = p
            .query
            .as_deref()
            .map(str::trim)
            .filter(|q| !q.is_empty())
            .map(str::to_lowercase);
        let items = all
            .into_iter()
            .rev()
            .filter(|s| p.before_ms.is_none_or(|b| s.started_ms < b))
            .filter(|s| p.session_id.is_none() || s.session_id == p.session_id)
            .filter(|s| !p.issues_only || s.error.is_some() || s.cancelled || s.retries > 0)
            .filter(|s| match &needle {
                None => true,
                Some(n) => {
                    s.model.to_lowercase().contains(n)
                        || std::fs::read_to_string(self.dir.join(format!("{}.json", s.id)))
                            .is_ok_and(|t| t.to_lowercase().contains(n))
                }
            })
            .take(limit)
            .collect();
        ModelLogsListResult {
            items,
            total_count,
            total_bytes,
            recording: set.enabled,
            locked: set.locked,
            retention_days: set.retention_days,
            dir: self.dir.display().to_string(),
        }
    }

    pub fn get(&self, id: &str) -> Option<Value> {
        if !valid_id(id) {
            return None;
        }
        let text = std::fs::read_to_string(self.dir.join(format!("{id}.json"))).ok()?;
        serde_json::from_str(&text).ok()
    }

    pub fn clear(&self) -> std::io::Result<()> {
        let _g = lock(&self.io);
        match std::fs::remove_dir_all(&self.dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }
}

fn summary(r: &CallRecord, bytes: u64) -> ModelLogSummary {
    let tag = r.tag.as_ref();
    ModelLogSummary {
        id: r.id.clone(),
        started_ms: r.started_ms,
        session_id: tag.and_then(|t| t.session_id.clone()),
        turn_id: tag.and_then(|t| t.turn_id.clone()),
        step: tag.and_then(|t| t.step),
        purpose: tag.map(|t| t.purpose.clone()),
        provider: r.provider.clone(),
        protocol: r.protocol.clone(),
        model: r.model.clone(),
        status: r.response_status,
        finish: r.finish.clone(),
        error: r.error.clone(),
        cancelled: r.cancelled,
        retries: r.attempts.len().saturating_sub(1) as u32,
        input_tokens: r.usage.map_or(0, |u| u.input_total),
        cache_read_tokens: r.usage.map_or(0, |u| u.cache_read),
        output_tokens: r.usage.map_or(0, |u| u.output_total),
        ttft_ms: r.ttft_ms,
        total_ms: r.total_ms,
        bytes,
    }
}

impl TrafficSink for ModelLogs {
    fn enabled(&self) -> bool {
        (self.settings)().enabled
    }

    fn record(&self, call: CallRecord) {
        // Called from the executor's stream (often on drop): write off the async threads.
        let me = self.clone();
        let run = move || {
            if let Err(e) = me.write(&call) {
                tracing::warn!(error = %e, "model log not written");
            }
        };
        match tokio::runtime::Handle::try_current() {
            Ok(h) => {
                h.spawn_blocking(run);
            }
            Err(_) => run(),
        }
    }
}

fn params<M: Method>(r: &Request) -> Result<M::Params, RpcError> {
    let v = if r.params.is_null() {
        json!({})
    } else {
        r.params.clone()
    };
    serde_json::from_value(v).map_err(|e| RpcError::invalid_params(e.to_string()))
}

fn to_result<T: serde::Serialize>(v: &T) -> Result<Value, RpcError> {
    serde_json::to_value(v).map_err(|e| RpcError::internal(e.to_string()))
}

/// `model_logs.*`.
pub(crate) fn dispatch(svc: &Services, r: &Request) -> Option<Result<Value, RpcError>> {
    let name = r.method.as_str();
    if !name.starts_with("model_logs.") {
        return None;
    }
    let Some(logs) = svc.model_logs.as_ref() else {
        return Some(Err(crate::services::not_implemented(name)));
    };
    Some(match name {
        n if n == m::ModelLogsList::NAME => {
            params::<m::ModelLogsList>(r).and_then(|p| to_result(&logs.list(&p)))
        }
        n if n == m::ModelLogsGet::NAME => {
            params::<m::ModelLogsGet>(r).and_then(|p| match logs.get(&p.id) {
                Some(record) => to_result(&ModelLogsGetResult { record }),
                None => Err(RpcError::new(
                    ErrorKind::NotFound,
                    format!("no model log `{}`", p.id),
                )),
            })
        }
        n if n == m::ModelLogsClear::NAME => logs
            .clear()
            .map_err(|e| RpcError::internal(e.to_string()))
            .and_then(|()| to_result(&Empty {})),
        _ => Err(crate::services::not_implemented(name)),
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn logs(dir: &Path, enabled: bool) -> Arc<ModelLogs> {
        ModelLogs::new(
            dir.to_path_buf(),
            Arc::new(move || LogSettings {
                enabled,
                locked: false,
                retention_days: 7,
            }),
        )
    }

    fn rec(id: &str, started_ms: u64, error: Option<&str>) -> CallRecord {
        CallRecord {
            id: id.into(),
            started_ms,
            provider: "anthropic".into(),
            model: "claude-sonnet-5-5".into(),
            request_body: format!("{{\"messages\":[\"needle-{id}\"]}}"),
            error: error.map(Into::into),
            tag: Some(genie_providers::CallTag {
                session_id: Some("ses_1".into()),
                purpose: "turn".into(),
                ..Default::default()
            }),
            ..CallRecord::default()
        }
    }

    #[test]
    fn write_list_get_search_prune_clear() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join("model");
        let l = logs(&dir, true);
        let now = now_ms();
        l.write(&rec("call_a", now - 2000, None)).unwrap();
        l.write(&rec("call_b", now - 1000, Some("overloaded")))
            .unwrap();
        l.write(&rec("call_old", now - 30 * 86_400_000, None))
            .unwrap();
        l.write(&rec("../evil", now, None)).unwrap();

        let all = l.list(&ModelLogsListParams::default());
        assert!(all.recording);
        // Newest first; the old one is pruned on the first write's prune pass or at list.
        l.prune();
        let all = l.list(&ModelLogsListParams::default());
        assert_eq!(
            all.items.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            ["call_b", "call_a"]
        );
        assert!(!dir.join("call_old.json").exists());
        assert_eq!(all.items[0].session_id.as_deref(), Some("ses_1"));

        let issues = l.list(&ModelLogsListParams {
            issues_only: true,
            ..Default::default()
        });
        assert_eq!(issues.items.len(), 1);
        let found = l.list(&ModelLogsListParams {
            query: Some("NEEDLE-call_a".into()),
            ..Default::default()
        });
        assert_eq!(found.items.len(), 1);

        assert_eq!(l.get("call_a").unwrap()["id"], "call_a");
        assert!(l.get("../index").is_none());

        l.clear().unwrap();
        assert_eq!(l.list(&ModelLogsListParams::default()).total_count, 0);
    }

    #[test]
    fn sink_follows_the_setting() {
        let d = tempfile::tempdir().unwrap();
        assert!(!logs(d.path(), false).enabled());
        assert!(logs(d.path(), true).enabled());
    }
}
