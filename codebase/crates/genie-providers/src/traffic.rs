//! Model logs (Settings → Models → Model logs): an opt-in record of every provider call,
//! taken at the [`crate::Executor`] so it holds exactly what went over the wire — the
//! request body as sent (system prompt, memory, tools, history), the response stream as it
//! arrived, retries and timing.
//!
//! The executor only builds a [`CallRecord`] when a [`TrafficSink`] is attached and says it
//! is enabled; where records go (and for how long) is the sink's business. Credentials
//! never reach a record: secret headers are replaced and `key=` query values are masked.

use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::cassette::SECRET_HEADERS;
use crate::error::ProviderError;
use crate::event::StreamEvent;
use crate::model::Usage;
use crate::protocol::RawFrame;
use crate::route::Route;

/// Cap on the response frames kept for one call; the rest is dropped and flagged.
pub const MAX_FRAME_BYTES: usize = 4 * 1024 * 1024;

/// Who made a call, attached to the request by the engine ([`crate::LlmRequest::log`]).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CallTag {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// 1-based model call within the turn (tool loop).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<u32>,
    /// `turn`, `title`, `compact`, … (free text; shown as a badge).
    pub purpose: String,
    /// How the system prompt was put together: the base prompt, then each context source
    /// (`memory:<scope>`, `env`, `file:<path>`, `project_knowledge`, `date`, …).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sections: Vec<PromptSection>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PromptSection {
    pub key: String,
    pub text: String,
}

/// Where call records go. Implemented by the daemon (files under the data dir).
pub trait TrafficSink: Send + Sync {
    /// Checked once per call, before anything is recorded.
    fn enabled(&self) -> bool;
    fn record(&self, call: CallRecord);
}

/// One provider call: the request, every attempt, and the response of the last one.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CallRecord {
    pub id: String,
    /// Unix ms when the call started.
    pub started_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<CallTag>,
    pub provider: String,
    pub protocol: String,
    pub model: String,
    pub url: String,
    /// Headers of the last attempt, secrets redacted.
    pub request_headers: Vec<(String, String)>,
    /// The JSON body exactly as sent.
    pub request_body: String,
    pub attempts: Vec<Attempt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response_status: Option<u16>,
    pub response_headers: Vec<(String, String)>,
    /// Raw SSE frames of the last attempt, with arrival time.
    pub frames: Vec<Frame>,
    #[serde(default)]
    pub frames_truncated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finish: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub cancelled: bool,
    /// Time to the first model output, from the start of the call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttft_ms: Option<u64>,
    pub total_ms: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Attempt {
    /// From the start of the call.
    pub at_ms: u64,
    pub ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// The (capped) error body of a non-2xx answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_body: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub t_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event: Option<String>,
    pub data: String,
}

/// A call being recorded. Hands the record to the sink when dropped, so every way out of
/// the executor's stream — success, error, cancel, the consumer dropping it — is logged.
pub(crate) struct CallLog {
    sink: Arc<dyn TrafficSink>,
    rec: CallRecord,
    start: Instant,
    attempt: Option<Instant>,
    frame_bytes: usize,
    done: bool,
}

impl CallLog {
    pub(crate) fn start(
        sink: &Option<Arc<dyn TrafficSink>>,
        tag: Option<CallTag>,
        route: &Route,
        url: &str,
        body: &[u8],
    ) -> Option<CallLog> {
        let sink = sink.as_ref().filter(|s| s.enabled())?.clone();
        Some(CallLog {
            sink,
            rec: CallRecord {
                id: new_id(),
                started_ms: now_ms(),
                tag,
                provider: route.provider.0.clone(),
                protocol: route.protocol.kind().as_str().to_string(),
                model: route.model.wire_id.clone(),
                url: redact_url(url),
                request_body: String::from_utf8_lossy(body).into_owned(),
                ..CallRecord::default()
            },
            start: Instant::now(),
            attempt: None,
            frame_bytes: 0,
            done: false,
        })
    }

    fn elapsed(&self) -> u64 {
        self.start.elapsed().as_millis() as u64
    }

    pub(crate) fn begin_attempt(&mut self, headers: &http::HeaderMap) {
        self.rec.request_headers = redact_headers(headers);
        self.rec.attempts.push(Attempt {
            at_ms: self.elapsed(),
            ..Attempt::default()
        });
        self.attempt = Some(Instant::now());
        // Only the last attempt's response is kept.
        self.rec.response_status = None;
        self.rec.response_headers.clear();
        self.rec.frames.clear();
        self.rec.frames_truncated = false;
        self.frame_bytes = 0;
    }

    fn close_attempt(&mut self) {
        if let (Some(a), Some(t)) = (self.rec.attempts.last_mut(), self.attempt.take()) {
            a.ms = t.elapsed().as_millis() as u64;
        }
    }

    pub(crate) fn response(
        &mut self,
        status: u16,
        headers: &http::HeaderMap,
        error_body: Option<&[u8]>,
    ) {
        self.rec.response_status = Some(status);
        self.rec.response_headers = redact_headers(headers);
        if let Some(a) = self.rec.attempts.last_mut() {
            a.status = Some(status);
            a.error_body = error_body.map(|b| String::from_utf8_lossy(b).into_owned());
        }
    }

    pub(crate) fn frame(&mut self, f: &RawFrame) {
        let size = f.data.len() + f.event.as_ref().map_or(0, String::len);
        if self.frame_bytes + size > MAX_FRAME_BYTES {
            self.rec.frames_truncated = true;
            return;
        }
        self.frame_bytes += size;
        let t_ms = self.elapsed();
        self.rec.frames.push(Frame {
            t_ms,
            event: f.event.clone(),
            data: f.data.clone(),
        });
    }

    pub(crate) fn event(&mut self, ev: &StreamEvent) {
        if self.rec.ttft_ms.is_none()
            && ev.is_output()
            && !matches!(ev, StreamEvent::StepStart { .. })
        {
            self.rec.ttft_ms = Some(self.elapsed());
        }
        match ev {
            StreamEvent::StepFinish { reason, usage, .. }
            | StreamEvent::Finish { reason, usage } => {
                self.rec.usage = Some(*usage);
                self.rec.finish = Some(
                    serde_json::to_value(reason)
                        .ok()
                        .and_then(|v| v.as_str().map(str::to_string))
                        .unwrap_or_else(|| format!("{reason:?}")),
                );
            }
            _ => {}
        }
    }

    pub(crate) fn attempt_failed(&mut self, e: &ProviderError) {
        if let Some(a) = self.rec.attempts.last_mut() {
            a.error = Some(e.to_string());
        }
        self.close_attempt();
    }

    /// The call ended with `e` (no more retries).
    pub(crate) fn failed(mut self, e: &ProviderError) {
        if self.attempt.is_some() {
            self.attempt_failed(e);
        }
        self.rec.error = Some(e.to_string());
        self.done = true;
    }

    pub(crate) fn finished(mut self) {
        self.done = true;
    }
}

impl Drop for CallLog {
    fn drop(&mut self) {
        self.close_attempt();
        if !self.done {
            self.rec.cancelled = true;
        }
        self.rec.total_ms = self.elapsed();
        self.sink.record(std::mem::take(&mut self.rec));
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn new_id() -> String {
    let mut b = [0u8; 8];
    let _ = getrandom::fill(&mut b);
    format!("call_{}", hex::encode(b))
}

pub fn redact_headers(h: &http::HeaderMap) -> Vec<(String, String)> {
    h.iter()
        .map(|(k, v)| {
            let name = k.as_str().to_ascii_lowercase();
            let value = if SECRET_HEADERS.contains(&name.as_str()) {
                "[REDACTED]".to_string()
            } else {
                v.to_str().unwrap_or("<binary>").to_string()
            };
            (name, value)
        })
        .collect()
}

/// Mask credential-looking query values (`?key=…`, `api-key=…`, `sig=…`).
pub fn redact_url(url: &str) -> String {
    let Some((base, query)) = url.split_once('?') else {
        return url.to_string();
    };
    let q: Vec<String> = query
        .split('&')
        .map(|kv| match kv.split_once('=') {
            Some((k, _))
                if matches!(
                    k.to_ascii_lowercase().as_str(),
                    "key" | "api-key" | "api_key" | "sig" | "access_token" | "token"
                ) =>
            {
                format!("{k}=[REDACTED]")
            }
            _ => kv.to_string(),
        })
        .collect();
    format!("{base}?{}", q.join("&"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_and_headers_are_redacted() {
        assert_eq!(
            redact_url("https://g.example/v1/m:stream?alt=sse&key=AIza123"),
            "https://g.example/v1/m:stream?alt=sse&key=[REDACTED]"
        );
        assert_eq!(
            redact_url("https://a.example/v1/messages"),
            "https://a.example/v1/messages"
        );
        let mut h = http::HeaderMap::new();
        h.insert("x-api-key", "sk-secret".parse().unwrap());
        h.insert("Authorization", "Bearer t".parse().unwrap());
        h.insert("anthropic-version", "2023-06-01".parse().unwrap());
        let r = redact_headers(&h);
        assert!(r.contains(&("x-api-key".into(), "[REDACTED]".into())));
        assert!(r.contains(&("authorization".into(), "[REDACTED]".into())));
        assert!(r.contains(&("anthropic-version".into(), "2023-06-01".into())));
    }
}
