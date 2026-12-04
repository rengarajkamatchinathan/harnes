//! Memory state and memory in the prompt (06 §6, D31, ticket 10).
//!
//! - **State:** on by default; `memory.set_state paused` turns the memory tools off and
//!   keeps memory out of the prompt until it is switched back on. Persisted in `kv`
//!   (`memory.state`), so it survives restarts. An admin switch (`set_allowed(false)`)
//!   overrides it.
//! - **Prompt = memory index:** global memory and the session's project memory are
//!   baseline sources (`<memory scope="global|project">`, ranks 5 and 8). Each entry is
//!   one line, its title and id; `more` marks an entry whose text says more than its title
//!   (read with `memory_get`). Entries are **chosen** by rank (pinned, then use count
//!   decayed by recency, `genie_store::memory::ranked`) up to ~8 KiB per scope, and
//!   **shown** oldest first, so recording a use only changes the block when an entry
//!   enters or leaves the index. That keeps `<system-update>` deltas (06 §2.2) and cache
//!   misses rare. Stale entries (`genie_store::memory::is_stale`) stay out of the index.
//!   The model reaches the rest with `memory_search`.
//! - Incognito sessions never read or write memory.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use genie_protocol::common::SessionKind;
use serde_json::json;

use crate::runtime::context::InstructionSource;
use crate::runtime::ports::SessionSettings;

/// `kv` key of the on/paused switch.
pub const STATE_KEY: &str = "memory.state";
/// Memory included in the prompt per scope (06 §6: "up to ~8 KiB").
pub const PROMPT_BYTES: usize = 8 * 1024;

pub struct MemoryControl {
    store: Option<Arc<genie_store::Store>>,
    on: AtomicBool,
    allowed: AtomicBool,
}

impl MemoryControl {
    pub fn new(store: Option<Arc<genie_store::Store>>) -> Arc<Self> {
        let on = store
            .as_ref()
            .and_then(|s| {
                s.read(|c| genie_store::kv::get(c, STATE_KEY))
                    .ok()
                    .flatten()
            })
            .and_then(|v| v.as_str().map(|s| s != "paused"))
            .unwrap_or(true);
        Arc::new(MemoryControl {
            store,
            on: AtomicBool::new(on),
            allowed: AtomicBool::new(true),
        })
    }

    /// On and allowed by policy.
    pub fn is_on(&self) -> bool {
        self.on.load(Ordering::SeqCst) && self.allowed.load(Ordering::SeqCst)
    }

    /// The user's switch (`memory.set_state`).
    pub fn user_state_on(&self) -> bool {
        self.on.load(Ordering::SeqCst)
    }

    pub fn set_on(&self, on: bool) -> Result<(), String> {
        if let Some(s) = &self.store {
            s.write(|tx| {
                genie_store::kv::set(tx, STATE_KEY, &json!(if on { "on" } else { "paused" }))
            })
            .map_err(|e| e.to_string())?;
        }
        self.on.store(on, Ordering::SeqCst);
        Ok(())
    }

    /// False when admin policy turns memory off.
    pub fn is_allowed(&self) -> bool {
        self.allowed.load(Ordering::SeqCst)
    }

    /// Admin policy (memory disabled org-wide).
    pub fn set_allowed(&self, allowed: bool) {
        self.allowed.store(allowed, Ordering::SeqCst);
    }

    /// The memory scope of a session's project: the project id in Chat. Code memory is
    /// global until workspaces get stored ids (README gap).
    pub fn project_scope(settings: &SessionSettings) -> Option<&str> {
        match settings.kind {
            SessionKind::Code => None,
            _ => settings.project_id.as_deref(),
        }
    }

    /// Baseline sources for a session.
    pub fn sources(&self, settings: &SessionSettings) -> Vec<InstructionSource> {
        if settings.incognito || !self.is_on() {
            return vec![];
        }
        self.index(Self::project_scope(settings))
            .into_iter()
            .filter_map(|s| s.source)
            .collect()
    }

    /// The memory index per scope (global, then `project` if given), built the way the
    /// prompt carries it, whatever the on/paused state. Settings → Developer shows it.
    pub fn index(&self, project: Option<&str>) -> Vec<ScopeIndex> {
        let Some(store) = &self.store else {
            return vec![];
        };
        let mut scopes = vec![(genie_store::memory::GLOBAL, "global")];
        if let Some(p) = project {
            scopes.push((p, "project"));
        }
        let mut out = vec![];
        for (scope, label) in scopes {
            let entries = match store.read(|c| genie_store::memory::ranked(c, scope)) {
                Ok(v) => v,
                Err(e) => {
                    tracing::warn!(error = %e, "memory not readable");
                    continue;
                }
            };
            let total = entries.len();
            // Stale entries stay searchable but leave the index.
            let now = genie_store::util::now_ms();
            let (stale, fresh): (Vec<_>, Vec<_>) = entries
                .into_iter()
                .partition(|m| genie_store::memory::is_stale(m, now));
            // Choose by rank until the cap…
            let mut chosen = vec![];
            let mut used = 0usize;
            for m in fresh {
                let line = index_line(&m);
                if used + line.len() > PROMPT_BYTES {
                    break;
                }
                used += line.len();
                chosen.push((m, line));
            }
            // …then show oldest first, so the order doesn't move as uses are recorded.
            chosen.sort_by(|(a, _), (b, _)| a.created.cmp(&b.created).then(a.id.cmp(&b.id)));
            let any_detail = chosen.iter().any(|(m, _)| m.has_detail());
            let included: Vec<String> = chosen.iter().map(|(m, _)| m.id.clone()).collect();
            let mut lines: Vec<String> = chosen.into_iter().map(|(_, l)| l).collect();
            if any_detail {
                lines.push("(`more`: read the full entry with `memory_get`)".into());
            }
            if included.len() < total {
                lines.push("(more memories are stored; use `memory_search` to find them)".into());
            }
            out.push(ScopeIndex {
                scope: scope.to_string(),
                label,
                source: (!lines.is_empty()).then(|| InstructionSource::memory(label, &lines)),
                included,
                total,
                stale: stale.len(),
                bytes: used,
            });
        }
        out
    }
}

/// An entry's line in the index: its title and id, marked `more` when the text says more.
fn index_line(m: &genie_store::memory::Memory) -> String {
    let title = if m.title.trim().is_empty() {
        genie_store::memory::derive_title(&m.text)
    } else {
        m.title.trim().to_string()
    };
    if m.has_detail() {
        format!("{title} (id: {}, more)", m.id)
    } else {
        format!("{title} (id: {})", m.id)
    }
}

/// One scope's slice of the memory index.
#[derive(Debug, Clone)]
pub struct ScopeIndex {
    pub scope: String,
    pub label: &'static str,
    /// The prompt source; `None` when the scope is empty.
    pub source: Option<InstructionSource>,
    /// Ids in the block, in prompt order.
    pub included: Vec<String>,
    /// Memories stored in the scope.
    pub total: usize,
    /// Of those, stale ones (left out of the index; `genie_store::memory::is_stale`).
    pub stale: usize,
    /// Bytes of entries counted against [`PROMPT_BYTES`].
    pub bytes: usize,
}
