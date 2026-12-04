//! Memory entries per scope (04 §3.4, D31) and `memory_search` over `memory_fts` (§6).
//! Incognito sessions never reach this table (they are never stored).
//!
//! Each entry has a short `title` (the line in the prompt's memory index) and a `text`
//! (the detail, read with `memory_get`). `uses` and `last_used` rank entries for the
//! index ([`ranked`]); `pinned` entries always rank first.

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use crate::error::{Result, StoreError};
use crate::util::{fts_query, new_id, now_ms};

/// The scope value for global memory; otherwise a project or workspace id.
pub const GLOBAL: &str = "global";
/// Longest title, in characters.
pub const TITLE_MAX: usize = 120;
/// A use counts half as much after this long (ranking, [`score`]).
pub const HALF_LIFE_MS: i64 = 30 * DAY_MS;
/// Longest text, in bytes.
pub const TEXT_MAX_BYTES: usize = 2048;
/// Most entries in one scope.
pub const SCOPE_MAX: usize = 500;
/// Word overlap (Jaccard) at which a new entry counts as a near-duplicate.
pub const SIMILAR_AT: f64 = 0.8;
/// An entry with detail that was never read goes stale this long after its last change.
pub const STALE_UNUSED_MS: i64 = 60 * DAY_MS;
/// Any entry goes stale this long after its last use or change.
pub const STALE_IDLE_MS: i64 = 180 * DAY_MS;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Memory {
    pub id: String,
    pub scope: String,
    #[serde(default)]
    pub title: String,
    pub text: String,
    pub source_session: Option<String>,
    pub source_message: Option<String>,
    pub created: i64,
    pub updated: i64,
    pub last_used: Option<i64>,
    #[serde(default)]
    pub uses: i64,
    #[serde(default)]
    pub pinned: bool,
}

impl Memory {
    /// The text says more than the title, so `memory_get` has something to add.
    pub fn has_detail(&self) -> bool {
        self.text.trim() != self.title.trim()
    }
}

const COLS: &str = "m.id, m.scope, m.text, m.source_session, m.source_message, m.created, \
                    m.updated, m.last_used, m.title, m.uses, m.pinned";

fn row(r: &Row<'_>) -> rusqlite::Result<Memory> {
    Ok(Memory {
        id: r.get(0)?,
        scope: r.get(1)?,
        text: r.get(2)?,
        source_session: r.get(3)?,
        source_message: r.get(4)?,
        created: r.get(5)?,
        updated: r.get(6)?,
        last_used: r.get(7)?,
        title: r.get(8)?,
        uses: r.get(9)?,
        pinned: r.get(10)?,
    })
}

/// A title from the text: its first line, cut at a word to [`TITLE_MAX`] characters.
pub fn derive_title(text: &str) -> String {
    let line = text.trim().lines().next().unwrap_or("").trim();
    if line.chars().count() <= TITLE_MAX {
        return line.to_string();
    }
    let cut: String = line.chars().take(TITLE_MAX - 1).collect();
    let cut = match cut.rfind(char::is_whitespace) {
        Some(i) if i > TITLE_MAX / 2 => &cut[..i],
        _ => cut.as_str(),
    };
    format!("{}…", cut.trim_end())
}

/// A title as given, or derived from the text when absent or blank.
fn title_for(title: Option<&str>, text: &str) -> String {
    match title.map(str::trim).filter(|t| !t.is_empty()) {
        Some(t) => t.to_string(),
        None => derive_title(text),
    }
}

/// Out of the prompt index (still searchable), never deleted. Pinned entries never go
/// stale. The 60-day "never read" rule only applies to entries with detail: a short entry
/// is read from its title, so it never gets a `memory_get` and its use count says nothing.
pub fn is_stale(m: &Memory, now: i64) -> bool {
    if m.pinned {
        return false;
    }
    let idle = now - m.last_used.unwrap_or(m.updated).max(m.updated);
    idle > STALE_IDLE_MS || (m.uses == 0 && m.has_detail() && now - m.updated > STALE_UNUSED_MS)
}

/// Why a new entry is refused ([`check_add`]).
#[derive(Debug, Clone, PartialEq)]
pub enum Refusal {
    /// `text` is over [`TEXT_MAX_BYTES`].
    TooLong,
    /// The scope holds [`SCOPE_MAX`] entries.
    Full,
    /// An entry in the scope already says nearly the same.
    Similar(Box<Memory>),
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Refusal::TooLong => write!(
                f,
                "the text is longer than {TEXT_MAX_BYTES} bytes; keep one fact per entry"
            ),
            Refusal::Full => write!(
                f,
                "memory is full ({SCOPE_MAX} entries in this scope); delete or merge entries first"
            ),
            Refusal::Similar(m) => write!(
                f,
                "entry {} already says nearly the same (\"{}\"); update it with memory_update instead",
                m.id, m.title
            ),
        }
    }
}

fn words(s: &str) -> std::collections::BTreeSet<String> {
    s.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect()
}

/// Word overlap of two texts, 0.0–1.0.
pub fn similarity(a: &str, b: &str) -> f64 {
    let (a, b) = (words(a), words(b));
    if a.is_empty() && b.is_empty() {
        return 1.0;
    }
    let inter = a.intersection(&b).count();
    inter as f64 / (a.len() + b.len() - inter) as f64
}

/// The checks a new entry must pass: length, scope capacity, near-duplicates.
pub fn check_add(conn: &Connection, scope: &str, text: &str) -> Result<Option<Refusal>> {
    if text.len() > TEXT_MAX_BYTES {
        return Ok(Some(Refusal::TooLong));
    }
    let existing = list(conn, scope)?;
    if existing.len() >= SCOPE_MAX {
        return Ok(Some(Refusal::Full));
    }
    Ok(existing
        .into_iter()
        .find(|m| similarity(&m.text, text) >= SIMILAR_AT)
        .map(|m| Refusal::Similar(Box::new(m))))
}

/// Ranking weight: `(uses + 1)` halved every [`HALF_LIFE_MS`] since the entry was last
/// used (or, if never, last changed).
pub fn score(m: &Memory, now: i64) -> f64 {
    let since = m.last_used.unwrap_or(m.updated).max(m.updated);
    let age = (now - since).max(0) as f64;
    (m.uses as f64 + 1.0) * 0.5f64.powf(age / HALF_LIFE_MS as f64)
}

/// Adds an entry titled from its text.
pub fn add(
    conn: &Connection,
    scope: &str,
    text: &str,
    source_session: Option<&str>,
    source_message: Option<&str>,
) -> Result<Memory> {
    add_titled(conn, scope, None, text, source_session, source_message)
}

/// Adds an entry; `title` falls back to one derived from the text.
pub fn add_titled(
    conn: &Connection,
    scope: &str,
    title: Option<&str>,
    text: &str,
    source_session: Option<&str>,
    source_message: Option<&str>,
) -> Result<Memory> {
    let id = new_id("mem");
    let now = now_ms();
    let title = title_for(title, text);
    conn.execute(
        "INSERT INTO memory (id, scope, title, text, source_session, source_message, created, updated)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        params![id, scope, title, text, source_session, source_message, now],
    )?;
    get(conn, &id)?.ok_or(StoreError::NotFound(id))
}

pub fn get(conn: &Connection, id: &str) -> Result<Option<Memory>> {
    Ok(conn
        .query_row(
            &format!("SELECT {COLS} FROM memory m WHERE m.id = ?1"),
            [id],
            row,
        )
        .optional()?)
}

/// Replaces the text. A title that was derived from the old text follows the new one.
pub fn update_text(conn: &Connection, id: &str, text: &str) -> Result<()> {
    update(conn, id, None, Some(text))
}

/// Replaces the title and/or the text (`None` keeps it). A blank title is derived from
/// the text; a title derived from the old text follows a new text.
pub fn update(conn: &Connection, id: &str, title: Option<&str>, text: Option<&str>) -> Result<()> {
    let old = get(conn, id)?.ok_or_else(|| StoreError::NotFound(id.to_string()))?;
    let text = text.unwrap_or(&old.text);
    let title = match title {
        Some(t) => title_for(Some(t), text),
        None if old.title == derive_title(&old.text) => derive_title(text),
        None => old.title,
    };
    conn.execute(
        "UPDATE memory SET title = ?2, text = ?3, updated = ?4 WHERE id = ?1",
        params![id, title, text, now_ms()],
    )?;
    Ok(())
}

/// Records that a turn used these entries: `uses + 1`, `last_used = now`.
pub fn record_use(conn: &Connection, ids: &[&str]) -> Result<()> {
    let now = now_ms();
    let mut st =
        conn.prepare("UPDATE memory SET uses = uses + 1, last_used = ?2 WHERE id = ?1")?;
    for id in ids {
        st.execute(params![id, now])?;
    }
    Ok(())
}

/// [`record_use`] for one entry.
pub fn touch(conn: &Connection, id: &str) -> Result<()> {
    record_use(conn, &[id])
}

pub fn set_pinned(conn: &Connection, id: &str, pinned: bool) -> Result<()> {
    let n = conn.execute(
        "UPDATE memory SET pinned = ?2 WHERE id = ?1",
        params![id, pinned],
    )?;
    if n == 0 {
        return Err(StoreError::NotFound(id.to_string()));
    }
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> Result<bool> {
    Ok(conn.execute("DELETE FROM memory WHERE id = ?1", [id])? > 0)
}

/// Entries of a scope, most recently used first.
pub fn list(conn: &Connection, scope: &str) -> Result<Vec<Memory>> {
    let mut st = conn.prepare(&format!(
        "SELECT {COLS} FROM memory m WHERE m.scope = ?1
         ORDER BY m.last_used DESC NULLS LAST, m.updated DESC"
    ))?;
    let rows = st.query_map([scope], row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Entries of a scope in index order: pinned first, then by [`score`], then newest.
pub fn ranked(conn: &Connection, scope: &str) -> Result<Vec<Memory>> {
    let mut v = list(conn, scope)?;
    let now = now_ms();
    v.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| score(b, now).total_cmp(&score(a, now)))
            .then_with(|| b.updated.cmp(&a.updated))
    });
    Ok(v)
}

/// Full-text search within the given scopes, best match first.
pub fn search(conn: &Connection, scopes: &[&str], query: &str, limit: u32) -> Result<Vec<Memory>> {
    let Some(q) = fts_query(query) else {
        return Ok(vec![]);
    };
    let placeholders = (0..scopes.len())
        .map(|i| format!("?{}", i + 2))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT {COLS} FROM memory_fts f JOIN memory m ON m.rowid = f.rowid
         WHERE memory_fts MATCH ?1 AND m.scope IN ({placeholders})
         ORDER BY bm25(memory_fts) LIMIT {limit}"
    );
    let mut args: Vec<&dyn rusqlite::ToSql> = vec![&q];
    for s in scopes {
        args.push(s);
    }
    let mut st = conn.prepare(&sql)?;
    let rows = st.query_map(args.as_slice(), row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Every entry, most recently used first (`memory.list` without a scope).
pub fn all(conn: &Connection) -> Result<Vec<Memory>> {
    let mut st = conn.prepare(&format!(
        "SELECT {COLS} FROM memory m ORDER BY m.last_used DESC NULLS LAST, m.updated DESC"
    ))?;
    let rows = st.query_map([], row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// `memory.reset`: delete one scope, or everything with `None`. Returns the count.
pub fn reset(conn: &Connection, scope: Option<&str>) -> Result<usize> {
    Ok(match scope {
        Some(s) => conn.execute("DELETE FROM memory WHERE scope = ?1", [s])?,
        None => conn.execute("DELETE FROM memory", [])?,
    })
}
