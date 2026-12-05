//! Artifacts and their versions (04 §3.4, D28).
//!
//! A version is tied to the message that produced it, so each branch has its own
//! versions; the panel shows the versions on the active path.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::error::{Result, StoreError};
use crate::util::{new_id, now_ms};

/// Content above this size is stored as a blob (04 §4).
pub const INLINE_MAX: usize = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Artifact {
    pub id: String,
    pub session_id: String,
    #[serde(rename = "type")]
    pub ty: String,
    pub title: Option<String>,
    pub created: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArtifactVersion {
    pub artifact_id: String,
    pub n: i64,
    /// The message that produced it (model), or the active leaf when the user saved it;
    /// `None` for a user version saved before the chat had any message (on every branch).
    pub message_id: Option<String>,
    /// Inline content (≤ [`INLINE_MAX`]); otherwise `blob_id` is set.
    pub content: Option<String>,
    pub blob_id: Option<String>,
    pub created: i64,
    #[serde(default)]
    pub author: Author,
}

/// Who wrote an artifact version.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Author {
    #[default]
    Model,
    User,
}

impl Author {
    pub fn as_str(self) -> &'static str {
        match self {
            Author::Model => "model",
            Author::User => "user",
        }
    }
    fn parse(s: &str) -> Self {
        if s == "user" { Author::User } else { Author::Model }
    }
}

pub fn create(conn: &Connection, session: &str, ty: &str, title: Option<&str>) -> Result<Artifact> {
    let a = Artifact {
        id: new_id("art"),
        session_id: session.to_string(),
        ty: ty.to_string(),
        title: title.map(String::from),
        created: now_ms(),
    };
    conn.execute(
        "INSERT INTO artifact (id, session_id, type, title, created) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![a.id, a.session_id, a.ty, a.title, a.created],
    )?;
    Ok(a)
}

pub fn get(conn: &Connection, id: &str) -> Result<Option<Artifact>> {
    Ok(conn
        .query_row(
            "SELECT id, session_id, type, title, created FROM artifact WHERE id = ?1",
            [id],
            |r| {
                Ok(Artifact {
                    id: r.get(0)?,
                    session_id: r.get(1)?,
                    ty: r.get(2)?,
                    title: r.get(3)?,
                    created: r.get(4)?,
                })
            },
        )
        .optional()?)
}

pub fn for_session(conn: &Connection, session: &str) -> Result<Vec<Artifact>> {
    let mut st = conn.prepare(
        "SELECT id, session_id, type, title, created FROM artifact WHERE session_id = ?1
         ORDER BY created, id",
    )?;
    let rows = st.query_map([session], |r| {
        Ok(Artifact {
            id: r.get(0)?,
            session_id: r.get(1)?,
            ty: r.get(2)?,
            title: r.get(3)?,
            created: r.get(4)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Append version `n = max + 1`. Exactly one of `content` / `blob_id` is set; use
/// `Store::add_artifact_version` to spill large content to a blob automatically.
pub fn add_version(
    conn: &Connection,
    artifact_id: &str,
    message_id: &str,
    content: Option<&str>,
    blob_id: Option<&str>,
) -> Result<ArtifactVersion> {
    if content.is_some() == blob_id.is_some() {
        return Err(StoreError::Invalid(
            "artifact version needs content or a blob, not both".into(),
        ));
    }
    let n: i64 = conn.query_row(
        "SELECT coalesce(max(n), 0) + 1 FROM artifact_version WHERE artifact_id = ?1",
        [artifact_id],
        |r| r.get(0),
    )?;
    let v = ArtifactVersion {
        artifact_id: artifact_id.to_string(),
        n,
        message_id: Some(message_id.to_string()),
        content: content.map(String::from),
        blob_id: blob_id.map(String::from),
        created: now_ms(),
        author: Author::Model,
    };
    insert_version(conn, &v)?;
    Ok(v)
}

fn insert_version(conn: &Connection, v: &ArtifactVersion) -> Result<()> {
    conn.execute(
        "INSERT INTO artifact_version (artifact_id, n, message_id, content, blob_id, created, author)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            v.artifact_id,
            v.n,
            v.message_id,
            v.content,
            v.blob_id,
            v.created,
            v.author.as_str()
        ],
    )?;
    Ok(())
}

/// The newest version of an artifact (any branch).
pub fn latest(conn: &Connection, artifact_id: &str) -> Result<Option<ArtifactVersion>> {
    Ok(conn
        .query_row(
            &format!(
                "SELECT {VERSION_COLS} FROM artifact_version v WHERE v.artifact_id = ?1
                 ORDER BY v.n DESC LIMIT 1"
            ),
            [artifact_id],
            version_row,
        )
        .optional()?)
}

/// Save the user's edit (Docs, Sheets, Slides). `base_n` is the version the edit was made
/// on; it must be the newest version, otherwise [`StoreError::Conflict`]. Autosaves merge:
/// when the newest version is the user's own (`n == base_n`), it is updated in place;
/// otherwise version `base_n + 1` is added. The version is anchored to the session's active
/// leaf, or to no message when the chat has none yet. Exactly one of `content` / `blob_id`.
pub fn save_user_version(
    conn: &Connection,
    artifact_id: &str,
    base_n: i64,
    content: Option<&str>,
    blob_id: Option<&str>,
) -> Result<ArtifactVersion> {
    if content.is_some() == blob_id.is_some() {
        return Err(StoreError::Invalid(
            "artifact version needs content or a blob, not both".into(),
        ));
    }
    let art = get(conn, artifact_id)?.ok_or_else(|| StoreError::NotFound("artifact".into()))?;
    let newest = latest(conn, artifact_id)?;
    let newest_n = newest.as_ref().map_or(0, |v| v.n);
    if base_n != newest_n {
        return Err(StoreError::Conflict(format!(
            "artifact changed: version {newest_n} is newer than {base_n}"
        )));
    }
    let anchor: Option<String> = conn
        .query_row(
            "SELECT active_leaf_id FROM session WHERE id = ?1",
            [&art.session_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    let now = now_ms();
    if let Some(v) = newest.filter(|v| v.author == Author::User) {
        conn.execute(
            "UPDATE artifact_version SET content = ?3, blob_id = ?4, created = ?5, message_id = ?6
             WHERE artifact_id = ?1 AND n = ?2",
            params![artifact_id, v.n, content, blob_id, now, anchor],
        )?;
        return Ok(ArtifactVersion {
            content: content.map(String::from),
            blob_id: blob_id.map(String::from),
            created: now,
            message_id: anchor,
            ..v
        });
    }
    let v = ArtifactVersion {
        artifact_id: artifact_id.to_string(),
        n: newest_n + 1,
        message_id: anchor,
        content: content.map(String::from),
        blob_id: blob_id.map(String::from),
        created: now,
        author: Author::User,
    };
    insert_version(conn, &v)?;
    Ok(v)
}

const VERSION_COLS: &str =
    "v.artifact_id, v.n, v.message_id, v.content, v.blob_id, v.created, v.author";

fn version_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ArtifactVersion> {
    Ok(ArtifactVersion {
        artifact_id: r.get(0)?,
        n: r.get(1)?,
        message_id: r.get(2)?,
        content: r.get(3)?,
        blob_id: r.get(4)?,
        created: r.get(5)?,
        author: Author::parse(&r.get::<_, String>(6)?),
    })
}

pub fn versions(conn: &Connection, artifact_id: &str) -> Result<Vec<ArtifactVersion>> {
    let mut st = conn.prepare(&format!(
        "SELECT {VERSION_COLS} FROM artifact_version v WHERE v.artifact_id = ?1 ORDER BY v.n"
    ))?;
    let rows = st.query_map([artifact_id], version_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Versions of `artifact_id` produced by messages on the session's active path.
pub fn versions_on_active_path(
    conn: &Connection,
    artifact_id: &str,
) -> Result<Vec<ArtifactVersion>> {
    let mut st = conn.prepare(&format!(
        "WITH RECURSIVE up(id) AS (
             SELECT s.active_leaf_id FROM artifact a JOIN session s ON s.id = a.session_id
             WHERE a.id = ?1 AND s.active_leaf_id IS NOT NULL
             UNION ALL
             SELECT m.parent_id FROM message m JOIN up ON m.id = up.id WHERE m.parent_id IS NOT NULL
         )
         SELECT {VERSION_COLS} FROM artifact_version v
         WHERE v.artifact_id = ?1 AND (v.message_id IS NULL OR v.message_id IN (SELECT id FROM up))
         ORDER BY v.n"
    ))?;
    let rows = st.query_map([artifact_id], version_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// One row of the cross-session artifact gallery: the artifact, its session's title, and
/// its latest version (`latest_n`, `updated` = that version's time).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecentArtifact {
    pub artifact: Artifact,
    pub session_title: Option<String>,
    pub latest_n: i64,
    pub updated: i64,
}

/// Artifacts of every non-archived session that have at least one version, most recently
/// updated first. `query` filters on the artifact title (case-insensitive substring).
pub fn recent(
    conn: &Connection,
    query: Option<&str>,
    limit: u32,
    offset: u32,
) -> Result<Vec<RecentArtifact>> {
    let pattern = query
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .map(|q| format!("%{}%", q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")));
    let mut st = conn.prepare(
        "SELECT a.id, a.session_id, a.type, a.title, a.created, s.title, v.latest_n, v.updated
         FROM artifact a
         JOIN session s ON s.id = a.session_id
         JOIN (SELECT artifact_id, max(n) AS latest_n, max(created) AS updated
               FROM artifact_version GROUP BY artifact_id) v ON v.artifact_id = a.id
         WHERE s.archived = 0
           AND (?1 IS NULL OR coalesce(a.title, '') LIKE ?1 ESCAPE '\\')
         ORDER BY v.updated DESC, a.id
         LIMIT ?2 OFFSET ?3",
    )?;
    let rows = st.query_map(params![pattern, limit, offset], |r| {
        Ok(RecentArtifact {
            artifact: Artifact {
                id: r.get(0)?,
                session_id: r.get(1)?,
                ty: r.get(2)?,
                title: r.get(3)?,
                created: r.get(4)?,
            },
            session_title: r.get(5)?,
            latest_n: r.get(6)?,
            updated: r.get(7)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Insert an artifact row with a caller-chosen id (the engine hands the id to the model
/// before the producing message is stored, D28). An existing id is left as it is.
pub fn insert(conn: &Connection, a: &Artifact) -> Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO artifact (id, session_id, type, title, created)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![a.id, a.session_id, a.ty, a.title, a.created],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let mut c = Connection::open_in_memory().unwrap();
        crate::migrate::apply_from(&mut c, 0).unwrap();
        c.execute_batch(
            "INSERT INTO session (id, kind, created, updated) VALUES ('ses_1', 'chat', 1, 1);
             INSERT INTO artifact (id, session_id, type, title, created) VALUES ('art_1', 'ses_1', 'sheet', 'Budget', 1);",
        )
        .unwrap();
        c
    }

    fn msg(c: &Connection, id: &str, parent: Option<&str>) {
        c.execute(
            "INSERT INTO message (id, session_id, parent_id, role, created) VALUES (?1, 'ses_1', ?2, 'assistant', 1)",
            params![id, parent],
        )
        .unwrap();
        c.execute("UPDATE session SET active_leaf_id = ?1 WHERE id = 'ses_1'", [id]).unwrap();
    }

    #[test]
    fn user_saves_merge_until_the_model_writes() {
        let c = db();
        // Before any message: version 1, anchored to no message.
        let v1 = save_user_version(&c, "art_1", 0, Some("a"), None).unwrap();
        assert_eq!((v1.n, v1.author, v1.message_id.as_deref()), (1, Author::User, None));
        // Autosaves on top of the user's own version update it in place.
        let v1b = save_user_version(&c, "art_1", 1, Some("ab"), None).unwrap();
        assert_eq!(v1b.n, 1);
        assert_eq!(versions(&c, "art_1").unwrap().len(), 1);
        assert_eq!(latest(&c, "art_1").unwrap().unwrap().content.as_deref(), Some("ab"));
        // The model writes version 2; the next user save is a new version 3 on the leaf.
        msg(&c, "msg_1", None);
        add_version(&c, "art_1", "msg_1", Some("abc"), None).unwrap();
        let v3 = save_user_version(&c, "art_1", 2, Some("abcd"), None).unwrap();
        assert_eq!((v3.n, v3.message_id.as_deref()), (3, Some("msg_1")));
        // A save based on an old version is refused.
        let e = save_user_version(&c, "art_1", 2, Some("x"), None).unwrap_err();
        assert!(matches!(e, StoreError::Conflict(_)), "{e}");
        assert!(matches!(save_user_version(&c, "art_none", 0, Some("x"), None).unwrap_err(), StoreError::NotFound(_)));
    }

    #[test]
    fn versions_without_a_message_are_on_every_branch() {
        let c = db();
        save_user_version(&c, "art_1", 0, Some("start"), None).unwrap();
        msg(&c, "msg_a", None);
        add_version(&c, "art_1", "msg_a", Some("branch a"), None).unwrap();
        msg(&c, "msg_b", None); // a sibling branch, now active
        let on_b: Vec<i64> = versions_on_active_path(&c, "art_1").unwrap().iter().map(|v| v.n).collect();
        assert_eq!(on_b, vec![1], "the user's first version, not branch a's");
        c.execute("UPDATE session SET active_leaf_id = 'msg_a' WHERE id = 'ses_1'", []).unwrap();
        let on_a: Vec<i64> = versions_on_active_path(&c, "art_1").unwrap().iter().map(|v| v.n).collect();
        assert_eq!(on_a, vec![1, 2]);
    }
}
