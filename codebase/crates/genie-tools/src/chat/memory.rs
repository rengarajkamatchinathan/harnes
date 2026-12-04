//! `memory_save / memory_update / memory_delete / memory_search / memory_get`
//! (06 §4.1, D31).
//!
//! Always allowed; available only when memory is on and the session is not incognito.
//! Each change publishes `memory.changed` (the "Memory updated" chip). The prompt carries
//! an index of titles; `memory_get` reads one entry in full and `memory_search` finds the
//! rest. Both count as a use, which ranks the entry for the index.

use std::borrow::Cow;
use std::sync::Arc;

use async_trait::async_trait;
use genie_protocol::event::{MemoryChanged, SessionEvent};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::registry::{parse_input, schema_of};
use crate::tool::{
    Availability, MemoryPort, Tool, ToolCtx, ToolEnv, ToolError, ToolKind, ToolOutput,
};

pub const GLOBAL: &str = "global";
/// Longest title, in characters (as `genie_store::memory::TITLE_MAX`).
pub const TITLE_MAX: usize = 120;

/// Longest text, in bytes (as `genie_store::memory::TEXT_MAX_BYTES`).
pub const TEXT_MAX_BYTES: usize = 2048;

fn check_text(text: &str) -> Result<(), ToolError> {
    if text.len() > TEXT_MAX_BYTES {
        return Err(ToolError::invalid_input(vec![format!(
            "`text` is longer than {TEXT_MAX_BYTES} bytes; keep one fact per entry"
        )]));
    }
    Ok(())
}

fn check_title(title: Option<&str>) -> Result<(), ToolError> {
    match title {
        Some(t) if t.trim().chars().count() > TITLE_MAX => Err(ToolError::invalid_input(vec![
            format!("`title` is longer than {TITLE_MAX} characters; put the detail in `text`"),
        ])),
        _ => Ok(()),
    }
}

fn available(env: &ToolEnv) -> Availability {
    if env.features.incognito {
        Availability::Unavailable(Cow::Borrowed("incognito"))
    } else if !env.features.memory {
        Availability::Unavailable(Cow::Borrowed("memory is off"))
    } else if env.services.memory.is_none() {
        Availability::Unavailable(Cow::Borrowed("no memory store"))
    } else {
        Availability::Available
    }
}

fn port(ctx: &ToolCtx) -> Result<Arc<dyn MemoryPort>, ToolError> {
    ctx.env
        .services
        .memory
        .clone()
        .ok_or_else(|| ToolError::failed("memory is not available"))
}

/// Scopes a session reads: global, plus its project's.
fn scopes(env: &ToolEnv) -> Vec<String> {
    let mut v = vec![GLOBAL.to_string()];
    if let Some(p) = &env.features.project_id {
        v.push(p.clone());
    }
    v
}

fn changed(ctx: &ToolCtx, id: &str, op: &str, scope: &str) {
    ctx.events
        .publish(SessionEvent::MemoryChanged(MemoryChanged {
            memory_id: id.to_string(),
            op: op.to_string(),
            scope: scope.to_string(),
        }));
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Scope {
    Global,
    Project,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct SaveInput {
    /// One line for the memory index (at most 120 characters), e.g. "Prefers Rust for new
    /// services". Defaults to the first line of `text`.
    #[serde(default)]
    title: Option<String>,
    /// The fact or preference in full: what it is and, if useful, why.
    text: String,
    /// `project` saves to the current project's memory (only inside a project).
    #[serde(default)]
    scope: Option<Scope>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct UpdateInput {
    id: String,
    /// New index line; omit to keep it.
    #[serde(default)]
    title: Option<String>,
    /// New full text; omit to keep it.
    #[serde(default)]
    text: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct GetInput {
    id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct DeleteInput {
    id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct SearchInput {
    query: String,
    /// Default 10, max 50.
    #[serde(default)]
    limit: Option<u32>,
}

macro_rules! memory_tool {
    ($ty:ident, $name:literal, $input:ty) => {
        pub struct $ty {
            schema: Value,
        }
        impl Default for $ty {
            fn default() -> Self {
                $ty {
                    schema: schema_of::<$input>(),
                }
            }
        }
        impl $ty {
            pub const NAME: &'static str = $name;
        }
    };
}

memory_tool!(MemorySave, "memory_save", SaveInput);
memory_tool!(MemoryUpdate, "memory_update", UpdateInput);
memory_tool!(MemoryDelete, "memory_delete", DeleteInput);
memory_tool!(MemorySearch, "memory_search", SearchInput);
memory_tool!(MemoryGet, "memory_get", GetInput);

#[async_trait]
impl Tool for MemorySave {
    fn name(&self) -> &str {
        Self::NAME
    }
    fn description(&self, _env: &ToolEnv) -> Cow<'_, str> {
        Cow::Borrowed(
            "Save a durable fact or preference about the user to memory. Use only for things \
             the user would expect you to remember in later chats. Give a short `title` (it is \
             what later chats see in the memory index) and the full `text`. Check the index \
             first: if an entry already covers it, update that one instead.",
        )
    }
    fn input_schema(&self) -> &Value {
        &self.schema
    }
    fn kind(&self) -> ToolKind {
        ToolKind::Mutating
    }
    /// Memory tools are always allowed (06 §4.1); the policy switch hides them instead.
    fn authorizes(&self) -> bool {
        false
    }
    fn availability(&self, env: &ToolEnv) -> Availability {
        available(env)
    }
    async fn execute(&self, input: Value, ctx: ToolCtx) -> Result<ToolOutput, ToolError> {
        let i: SaveInput = parse_input(input, &self.schema)?;
        let text = i.text.trim();
        if text.is_empty() {
            return Err(ToolError::invalid_input(vec!["`text` is empty".into()]));
        }
        check_title(i.title.as_deref())?;
        check_text(text)?;
        let scope = match (i.scope, &ctx.env.features.project_id) {
            (Some(Scope::Project), Some(p)) => p.clone(),
            (Some(Scope::Project), None) => {
                return Err(ToolError::invalid_input(vec![
                    "this chat is not in a project; use scope `global`".into(),
                ]));
            }
            _ => GLOBAL.to_string(),
        };
        let m = port(&ctx)?
            .save(&scope, i.title.as_deref(), text, Some(&ctx.env.session_id))
            .map_err(ToolError::failed)?;
        changed(&ctx, &m.id, "add", &m.scope);
        Ok(ToolOutput::Json(json!({"id": m.id, "scope": m.scope, "title": m.title})))
    }
}

#[async_trait]
impl Tool for MemoryUpdate {
    fn name(&self) -> &str {
        Self::NAME
    }
    fn description(&self, _env: &ToolEnv) -> Cow<'_, str> {
        Cow::Borrowed(
            "Change a memory entry by id: its `title` (the index line), its `text`, or both. \
             Use it when a fact changed or was wrong.",
        )
    }
    fn input_schema(&self) -> &Value {
        &self.schema
    }
    fn kind(&self) -> ToolKind {
        ToolKind::Mutating
    }
    /// Memory tools are always allowed (06 §4.1); the policy switch hides them instead.
    fn authorizes(&self) -> bool {
        false
    }
    fn availability(&self, env: &ToolEnv) -> Availability {
        available(env)
    }
    async fn execute(&self, input: Value, ctx: ToolCtx) -> Result<ToolOutput, ToolError> {
        let i: UpdateInput = parse_input(input, &self.schema)?;
        let text = i.text.as_deref().map(str::trim);
        if text.is_some_and(str::is_empty) {
            return Err(ToolError::invalid_input(vec!["`text` is empty".into()]));
        }
        if i.title.is_none() && text.is_none() {
            return Err(ToolError::invalid_input(vec![
                "give `title`, `text` or both".into(),
            ]));
        }
        check_title(i.title.as_deref())?;
        if let Some(t) = text {
            check_text(t)?;
        }
        let m = port(&ctx)?
            .update(&i.id, i.title.as_deref(), text)
            .map_err(ToolError::failed)?;
        changed(&ctx, &m.id, "update", &m.scope);
        Ok(ToolOutput::Json(json!({"id": m.id, "updated": true})))
    }
}

#[async_trait]
impl Tool for MemoryDelete {
    fn name(&self) -> &str {
        Self::NAME
    }
    fn description(&self, _env: &ToolEnv) -> Cow<'_, str> {
        Cow::Borrowed("Delete a memory entry by id.")
    }
    fn input_schema(&self) -> &Value {
        &self.schema
    }
    fn kind(&self) -> ToolKind {
        ToolKind::Mutating
    }
    /// Memory tools are always allowed (06 §4.1); the policy switch hides them instead.
    fn authorizes(&self) -> bool {
        false
    }
    fn availability(&self, env: &ToolEnv) -> Availability {
        available(env)
    }
    async fn execute(&self, input: Value, ctx: ToolCtx) -> Result<ToolOutput, ToolError> {
        let i: DeleteInput = parse_input(input, &self.schema)?;
        match port(&ctx)?.delete(&i.id).map_err(ToolError::failed)? {
            Some(m) => {
                changed(&ctx, &m.id, "delete", &m.scope);
                Ok(ToolOutput::Json(json!({"id": m.id, "deleted": true})))
            }
            None => Err(ToolError::failed(format!("no memory with id {}", i.id))),
        }
    }
}

#[async_trait]
impl Tool for MemorySearch {
    fn name(&self) -> &str {
        Self::NAME
    }
    fn description(&self, _env: &ToolEnv) -> Cow<'_, str> {
        Cow::Borrowed(
            "Search saved memory (global and this project's) for entries the memory index in              your prompt doesn't show. Don't search for what the index already lists.",
        )
    }
    fn input_schema(&self) -> &Value {
        &self.schema
    }
    fn kind(&self) -> ToolKind {
        ToolKind::ReadOnly
    }
    fn availability(&self, env: &ToolEnv) -> Availability {
        available(env)
    }
    async fn execute(&self, input: Value, ctx: ToolCtx) -> Result<ToolOutput, ToolError> {
        let i: SearchInput = parse_input(input, &self.schema)?;
        let scopes = scopes(&ctx.env);
        let refs: Vec<&str> = scopes.iter().map(String::as_str).collect();
        let hits = port(&ctx)?
            .search(&refs, &i.query, i.limit.unwrap_or(10).clamp(1, 50))
            .map_err(ToolError::failed)?;
        Ok(ToolOutput::Json(json!({
            "results": hits.iter().map(|m| json!({"id": m.id, "scope": m.scope, "title": m.title, "text": m.text})).collect::<Vec<_>>()
        })))
    }
}

#[async_trait]
impl Tool for MemoryGet {
    fn name(&self) -> &str {
        Self::NAME
    }
    fn description(&self, _env: &ToolEnv) -> Cow<'_, str> {
        Cow::Borrowed(
            "Read one memory entry in full by the id shown in the memory index. Use it when an \
             index line is relevant and marked as having more detail.",
        )
    }
    fn input_schema(&self) -> &Value {
        &self.schema
    }
    fn kind(&self) -> ToolKind {
        ToolKind::ReadOnly
    }
    fn availability(&self, env: &ToolEnv) -> Availability {
        available(env)
    }
    async fn execute(&self, input: Value, ctx: ToolCtx) -> Result<ToolOutput, ToolError> {
        let i: GetInput = parse_input(input, &self.schema)?;
        // Only this session's scopes: another project's memory stays out of reach.
        let scopes = scopes(&ctx.env);
        let refs: Vec<&str> = scopes.iter().map(String::as_str).collect();
        match port(&ctx)?.get(&refs, &i.id).map_err(ToolError::failed)? {
            Some(m) => Ok(ToolOutput::Json(json!({
                "id": m.id, "scope": m.scope, "title": m.title, "text": m.text
            }))),
            None => Err(ToolError::failed(format!("no memory with id {}", i.id))),
        }
    }
}
