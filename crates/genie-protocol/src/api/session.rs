//! Sessions (02 §3.1, §6.2) and asks (§6.3).

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::ask::{Ask, AskAnswer};
use crate::common::{ClientRef, Mode, SessionKind};
use crate::message::{InputPart, Message, SessionInfo, SessionSummary};
use crate::session::{Delivery, LiveStatus};

// ---------------------------------------------------------------- subscribe

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SubscribeParams {
    pub session_id: String,
    /// Omit to replay from the start of the retained log.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after_seq: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SubscribeResult {
    pub head_seq: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub driver: Option<ClientRef>,
    pub status: LiveStatus,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SessionIdParams {
    pub session_id: String,
}

// ---------------------------------------------------------------- list / get

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ListParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<SessionKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ListResult {
    pub items: Vec<SessionSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct GetParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leaf_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct GetResult {
    pub session: SessionInfo,
    /// Root → leaf.
    pub path: Vec<Message>,
    /// For each message on the path with siblings: the sibling ids, in order.
    pub siblings: BTreeMap<String, Vec<String>>,
    /// Subagents of this session still running or queued (the live agent panel after a
    /// reload; `subagent.progress` updates them).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subagents: Vec<SubagentSummary>,
}

/// One subagent in a `session.get` snapshot: every agent the session started this
/// daemon run (nested ones too), running or ended, oldest first (the agent map).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SubagentSummary {
    pub child_session_id: String,
    /// The session that started it: the snapshot's session, or another agent (nested).
    #[serde(default)]
    pub parent_session_id: String,
    /// How its last run ended; absent while it runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<crate::event::TurnStatus>,
    pub agent: String,
    pub description: String,
    pub background: bool,
    /// Foreground only: the parent's waiting `task` call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call_id: Option<String>,
    /// Its last progress (the final numbers once it ended), if any arrived.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<crate::event::SubagentProgress>,
}

// ---------------------------------------------------------------- create / update

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum WorktreeChoice {
    Auto,
    New,
    None,
    #[serde(other)]
    Unknown,
}

/// Session-only settings (the CLI layer, D23 layer 2): `--allow`/`--deny` rules,
/// `--settings <file>` and `--add-dir`. They apply to this session only.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SessionSettingsOverlay {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allow: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub deny: Vec<String>,
    /// A settings file read by the daemon (same user) as the session's CLI layer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings_path: Option<String>,
    /// Extra directories the session may read/edit without asking (`--add-dir`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub add_dirs: Vec<String>,
    /// `--enable-browser`: browser tools in a headless session (SA-28c).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub enable_browser: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CreateParams {
    pub kind: SessionKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_path: Option<String>,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<Mode>,
    #[serde(default)]
    pub incognito: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<WorktreeChoice>,
    /// Name for a new worktree (`--worktree <name>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<SessionSettingsOverlay>,
    /// Per-chat provider web search toggle (06 §8; default on).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_search: Option<bool>,
    /// Per-chat provider code execution toggle (D35; default off).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code_execution: Option<bool>,
    /// Environment variables for the session's processes (shell tool, terminals, dev
    /// servers, hooks), set on top of the inherited environment. Names must be valid
    /// variable names. Kept with the session; values are never logged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<BTreeMap<String, String>>,
    /// A setup script run once when the session is created, in its working directory
    /// (the worktree, if one was made), with `env` applied. A non-zero exit fails
    /// `session.create` and nothing is kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup_script: Option<String>,
    /// A Chat made around one artifact the user edits (`document`, `slides`, `sheet`):
    /// the app opens it as a workspace (chat beside the editor). Kept with the session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact_kind: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CreateResult {
    pub session_id: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct UpdateParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<Mode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_leaf_id: Option<String>,
    /// Move a Chat session into a project; `""` moves it out of its project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    /// Per-chat provider web search toggle (06 §8).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_search: Option<bool>,
    /// Per-chat provider code execution toggle (D35).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code_execution: Option<bool>,
}

impl UpdateParams {
    /// `model`, `effort`, `mode`, `active_leaf_id` and the capability toggles change how
    /// the session runs and need the driver lease; title/pinned/archived/project_id are
    /// list metadata (02 §5).
    pub fn is_mutating(&self) -> bool {
        self.model.is_some()
            || self.effort.is_some()
            || self.mode.is_some()
            || self.active_leaf_id.is_some()
            || self.web_search.is_some()
            || self.code_execution.is_some()
    }
}

// ---------------------------------------------------------------- prompt / inbox

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PromptParams {
    pub session_id: String,
    pub parts: Vec<InputPart>,
    pub delivery: Delivery,
    /// Edit = prompt with `parent_id` set to the edited message's parent (D24).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    /// Edit: the id of the user message being replaced. The engine branches from that
    /// message's parent (none for the first message), so the new prompt and its reply become a
    /// sibling branch instead of being appended. Takes precedence over `parent_id`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edit_of: Option<String>,
    /// Idempotency key: a retry with the same id returns the first result.
    pub client_msg_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PromptResult {
    pub message_id: String,
    pub inbox_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct RegenerateParams {
    pub session_id: String,
    pub message_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct InterruptParams {
    pub session_id: String,
    #[serde(default)]
    pub stop_subagents: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct InterruptResult {
    /// False when no turn was running.
    pub interrupted: bool,
}

/// Move a running tool call out of the foreground (ticket 43). Only `shell` acts on it:
/// the command keeps running as a background job and the turn continues.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct BackgroundToolParams {
    pub session_id: String,
    pub call_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct BackgroundToolResult {
    /// False when that call isn't running in the current turn.
    pub backgrounded: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ForkParams {
    pub session_id: String,
    pub message_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CompactParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct InboxRemoveParams {
    pub session_id: String,
    pub inbox_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ExportFormat {
    Json,
    Markdown,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ExportParams {
    pub session_id: String,
    pub format: ExportFormat,
    #[serde(default)]
    pub sanitize: bool,
}

/// Either a blob (large exports) or inline text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ExportResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blob_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SearchScope {
    All,
    Project,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SearchParams {
    pub query: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<SearchScope>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SearchHit {
    pub session_id: String,
    pub message_id: String,
    pub snippet: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SearchResult {
    pub hits: Vec<SearchHit>,
}

/// `session.import`: the session JSON from a file path or a blob (`blob.put.*`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SessionImportParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blob_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SessionImportResult {
    pub session_id: String,
    /// Some ids already existed and were replaced by new ones.
    pub remapped: bool,
    pub messages: u64,
}

// ---------------------------------------------------------------- agents (06 §11)

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum AgentSourceKind {
    Builtin,
    User,
    Project,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct AgentInfo {
    pub name: String,
    pub description: String,
    pub source: AgentSourceKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

/// A definition file that failed to parse.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct AgentProblemInfo {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct AgentListResult {
    pub agents: Vec<AgentInfo>,
    #[serde(default)]
    pub problems: Vec<AgentProblemInfo>,
}

// ---------------------------------------------------------------- asks (§6.3)

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PendingParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PendingResult {
    pub asks: Vec<Ask>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct RespondParams {
    pub ask_id: String,
    #[serde(flatten)]
    pub answer: AskAnswer,
}

/// Daemon → client request `permission.ask`; the result is an [`AskAnswer`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct AskParams {
    pub ask: Ask,
}

// ---------------------------------------------------------------- tools

/// Where a tool comes from (`tools.list`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ToolSource {
    // Built into the engine.
    Builtin,
    // An MCP server tool (`mcp__<server>__<tool>`).
    Mcp,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ToolInfo {
    pub name: String,
    pub description: String,
    pub source: ToolSource,
    /// The MCP server, for `source: "mcp"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ToolsListResult {
    pub tools: Vec<ToolInfo>,
}

#[cfg(test)]
mod env_tests {
    #![allow(clippy::unwrap_used)] // test code
    use super::*;
    use serde_json::json;

    #[test]
    fn create_params_env_and_setup_are_optional_and_round_trip() {
        // Old clients: neither field.
        let old: CreateParams =
            serde_json::from_value(json!({ "kind": "code", "model": "m" })).unwrap();
        assert_eq!(old.env, None);
        assert_eq!(old.setup_script, None);
        let v = serde_json::to_value(&old).unwrap();
        assert!(v.get("env").is_none() && v.get("setup_script").is_none());

        let p = CreateParams {
            kind: SessionKind::Code,
            model: "m".into(),
            env: Some(BTreeMap::from([("A".into(), "1".into())])),
            setup_script: Some("npm ci".into()),
            ..CreateParams::default()
        };
        let v = serde_json::to_value(&p).unwrap();
        assert_eq!(v["env"], json!({ "A": "1" }));
        assert_eq!(v["setup_script"], json!("npm ci"));
        assert_eq!(serde_json::from_value::<CreateParams>(v).unwrap(), p);
    }
}
