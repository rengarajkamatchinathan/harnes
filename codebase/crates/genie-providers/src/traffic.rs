//! Model traffic log: what was sent to the model and what came back, for Settings → Logs.
//!
//! Every HTTP attempt the [`crate::Executor`] makes is recorded here: the request (method,
//! URL, headers, JSON body) and the response (status, headers, each SSE event's data, or
//! the error body), plus a decoded summary (text, reasoning, tool calls, usage).
//!
//! Kept **in memory only**, in a small ring (newest [`CAPACITY`] exchanges); nothing is
//! written to disk and it is gone when the daemon restarts. Credentials never land here:
//! auth headers and key-like URL parameters are replaced with `[redacted]`. Very long JSON
//! strings (base64 images, file contents) are shortened so the log stays readable.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::event::StreamEvent;

/// Exchanges kept.
pub const CAPACITY: usize = 50;
/// JSON strings longer than this are shortened.
const MAX_STRING: usize = 16 * 1024;
/// Response events kept per exchange; the rest are counted, not stored.
const MAX_EVENTS: usize = 4000;
/// Bodies that aren't JSON are kept up to this many bytes.
const MAX_RAW_BODY: usize = 256 * 1024;

#[derive(Clone, Debug, Serialize)]
pub struct Exchange {
    pub id: u64,
    /// Unix milliseconds when the request was sent.
    pub started_at_ms: u64,
    pub duration_ms: Option<u64>,
    pub provider: String,
    pub model: String,
    pub protocol: String,
    /// 0 for the first attempt, then 1, 2… for retries.
    pub attempt: u32,
    /// `pending`, `ok`, `error` or `cancelled`.
    pub state: String,
    pub status: Option<u16>,
    pub error: Option<String>,
    /// `{method, url, headers, body}`.
    pub request: Value,
    /// `{status, headers, events | body}`.
    pub response: Value,
    /// Decoded output: `{text, reasoning, tool_calls, finish_reason, usage}`.
    pub summary: Value,
}

struct Log {
    ring: VecDeque<Exchange>,
}

static LOG: Mutex<Log> = Mutex::new(Log {
    ring: VecDeque::new(),
});
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static ENABLED: AtomicBool = AtomicBool::new(true);

/// Turn recording on or off (off also stops new entries; existing ones stay until cleared).
pub fn set_enabled(on: bool) {
    ENABLED.store(on, Ordering::Relaxed);
}

pub fn enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

/// Newest first.
pub fn list() -> Vec<Exchange> {
    let log = LOG.lock().unwrap_or_else(|e| e.into_inner());
    log.ring.iter().rev().cloned().collect()
}

pub fn get(id: u64) -> Option<Exchange> {
    let log = LOG.lock().unwrap_or_else(|e| e.into_inner());
    log.ring.iter().find(|e| e.id == id).cloned()
}

pub fn clear() {
    LOG.lock().unwrap_or_else(|e| e.into_inner()).ring.clear();
}

fn update(id: u64, f: impl FnOnce(&mut Exchange)) {
    let mut log = LOG.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(e) = log.ring.iter_mut().find(|e| e.id == id) {
        f(e);
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// One HTTP attempt being recorded. Dropping it without [`Recorder::finish`] marks the
/// exchange `cancelled` (the stream was dropped or cancelled mid-flight).
pub struct Recorder {
    id: u64,
    started: Instant,
    events: Vec<Value>,
    dropped_events: usize,
    text: String,
    reasoning: String,
    tool_calls: Vec<Value>,
    finish: Value,
    usage: Value,
    done: bool,
}

pub struct Start<'a> {
    pub provider: &'a str,
    pub model: &'a str,
    pub protocol: &'a str,
    pub attempt: u32,
    pub method: &'a str,
    pub url: &'a str,
    pub headers: &'a http::HeaderMap,
    pub body: &'a [u8],
}

impl Recorder {
    /// Records the request; `None` when recording is off.
    pub fn start(s: Start<'_>) -> Option<Recorder> {
        if !enabled() {
            return None;
        }
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let entry = Exchange {
            id,
            started_at_ms: now_ms(),
            duration_ms: None,
            provider: s.provider.to_string(),
            model: s.model.to_string(),
            protocol: s.protocol.to_string(),
            attempt: s.attempt,
            state: "pending".into(),
            status: None,
            error: None,
            request: json!({
                "method": s.method,
                "url": redact_url(s.url),
                "headers": headers_json(s.headers),
                "body": body_json(s.body),
            }),
            response: Value::Null,
            summary: Value::Null,
        };
        {
            let mut log = LOG.lock().unwrap_or_else(|e| e.into_inner());
            log.ring.push_back(entry);
            while log.ring.len() > CAPACITY {
                log.ring.pop_front();
            }
        }
        Some(Recorder {
            id,
            started: Instant::now(),
            events: Vec::new(),
            dropped_events: 0,
            text: String::new(),
            reasoning: String::new(),
            tool_calls: Vec::new(),
            finish: Value::Null,
            usage: Value::Null,
            done: false,
        })
    }

    /// Response headers arrived.
    pub fn headers(&mut self, status: u16, headers: &http::HeaderMap) {
        let h = headers_json(headers);
        update(self.id, |e| {
            e.status = Some(status);
            e.response = json!({ "status": status, "headers": h });
        });
    }

    /// One SSE frame of a successful response.
    pub fn frame(&mut self, event: Option<&str>, data: &str) {
        if self.events.len() >= MAX_EVENTS {
            self.dropped_events += 1;
            return;
        }
        let data = match serde_json::from_str::<Value>(data) {
            Ok(v) => shorten(v),
            Err(_) => Value::String(data.to_string()),
        };
        self.events.push(match event {
            Some(ev) => json!({ "event": ev, "data": data }),
            None => json!({ "data": data }),
        });
    }

    /// A decoded event, folded into the summary.
    pub fn decoded(&mut self, ev: &StreamEvent) {
        match ev {
            StreamEvent::TextDelta { delta, .. } => self.text.push_str(delta),
            StreamEvent::ReasoningDelta { delta, .. } => self.reasoning.push_str(delta),
            StreamEvent::ToolInputEnd { call, .. } => {
                self.tool_calls
                    .push(serde_json::to_value(call).unwrap_or(Value::Null));
            }
            StreamEvent::Finish { reason, usage } => {
                self.finish = serde_json::to_value(reason).unwrap_or(Value::Null);
                self.usage = serde_json::to_value(usage).unwrap_or(Value::Null);
            }
            _ => {}
        }
    }

    /// The error body of a non-2xx response.
    pub fn error_body(&mut self, body: &str) {
        let b = match serde_json::from_str::<Value>(body) {
            Ok(v) => v,
            Err(_) => Value::String(body.to_string()),
        };
        update(self.id, |e| {
            if let Value::Object(m) = &mut e.response {
                m.insert("body".into(), b);
            } else {
                e.response = json!({ "body": b });
            }
        });
    }

    /// The attempt ended; `error` is `None` on success.
    pub fn finish(mut self, error: Option<String>) {
        self.done = true;
        let state = if error.is_some() { "error" } else { "ok" };
        self.commit(state, error);
    }

    fn commit(&mut self, state: &str, error: Option<String>) {
        let elapsed = self.started.elapsed().as_millis() as u64;
        let events = std::mem::take(&mut self.events);
        let dropped = self.dropped_events;
        let summary = json!({
            "text": std::mem::take(&mut self.text),
            "reasoning": std::mem::take(&mut self.reasoning),
            "tool_calls": std::mem::take(&mut self.tool_calls),
            "finish_reason": self.finish.take(),
            "usage": self.usage.take(),
        });
        let state = state.to_string();
        update(self.id, |e| {
            e.duration_ms = Some(elapsed);
            e.state = state;
            e.error = error;
            e.summary = summary;
            if !events.is_empty() {
                if !e.response.is_object() {
                    e.response = json!({});
                }
                if let Value::Object(m) = &mut e.response {
                    m.insert("events".into(), Value::Array(events));
                    if dropped > 0 {
                        m.insert("events_not_kept".into(), json!(dropped));
                    }
                }
            }
        });
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        if !self.done {
            self.commit("cancelled", None);
        }
    }
}

fn sensitive(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n == "authorization"
        || n == "proxy-authorization"
        || n == "cookie"
        || n == "set-cookie"
        || n.contains("api-key")
        || n.contains("apikey")
        || n.contains("token")
        || n.contains("secret")
        || n.ends_with("-key")
        || n.starts_with("x-amz-security")
}

fn headers_json(h: &http::HeaderMap) -> Value {
    let mut m = Map::new();
    for (k, v) in h {
        let v = if sensitive(k.as_str()) {
            "[redacted]".to_string()
        } else {
            v.to_str().unwrap_or("[binary]").to_string()
        };
        m.insert(k.as_str().to_string(), Value::String(v));
    }
    Value::Object(m)
}

fn redact_url(u: &str) -> String {
    let Ok(mut url) = url::Url::parse(u) else {
        return u.to_string();
    };
    if url.query().is_none() {
        return u.to_string();
    }
    let pairs: Vec<(String, String)> = url
        .query_pairs()
        .map(|(k, v)| {
            let lk = k.to_ascii_lowercase();
            let hide = lk == "key" || lk == "sig" || lk == "code" || sensitive(&lk);
            (
                k.into_owned(),
                if hide { "[redacted]".into() } else { v.into_owned() },
            )
        })
        .collect();
    url.query_pairs_mut().clear().extend_pairs(pairs);
    url.to_string()
}

fn body_json(b: &[u8]) -> Value {
    match serde_json::from_slice::<Value>(b) {
        Ok(v) => shorten(v),
        Err(_) => {
            let s = String::from_utf8_lossy(&b[..b.len().min(MAX_RAW_BODY)]).into_owned();
            Value::String(s)
        }
    }
}

/// Shortens very long strings (base64 images, file dumps) so the JSON stays readable.
fn shorten(v: Value) -> Value {
    match v {
        Value::String(s) if s.len() > MAX_STRING => {
            let mut cut = 512;
            while !s.is_char_boundary(cut) {
                cut -= 1;
            }
            Value::String(format!("{}… [{} chars not shown]", &s[..cut], s.len() - cut))
        }
        Value::Array(a) => Value::Array(a.into_iter().map(shorten).collect()),
        Value::Object(o) => Value::Object(o.into_iter().map(|(k, v)| (k, shorten(v))).collect()),
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_credentials() {
        let mut h = http::HeaderMap::new();
        h.insert("authorization", "Bearer sk-123".parse().unwrap());
        h.insert("x-api-key", "sk-123".parse().unwrap());
        h.insert("api-key", "abc".parse().unwrap());
        h.insert("anthropic-version", "2023-06-01".parse().unwrap());
        let j = headers_json(&h);
        assert_eq!(j["authorization"], "[redacted]");
        assert_eq!(j["x-api-key"], "[redacted]");
        assert_eq!(j["api-key"], "[redacted]");
        assert_eq!(j["anthropic-version"], "2023-06-01");
        let u = redact_url("https://g.example/v1/m:stream?alt=sse&key=SECRET");
        assert!(!u.contains("SECRET"), "{u}");
        assert!(u.contains("alt=sse"));
    }

    #[test]
    fn shortens_long_strings() {
        let v = shorten(json!({ "data": "a".repeat(MAX_STRING + 10) }));
        let s = v["data"].as_str().unwrap();
        assert!(s.len() < 1000);
        assert!(s.contains("not shown"));
    }
}
