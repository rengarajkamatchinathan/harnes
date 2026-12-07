//! The agent runtime (spec/06-agent-runtime.md §1–§4): the turn loop, context assembly
//! and prompt content, compaction, and the tool framework wiring.
//!
//! [`AgentRunner`] is the [`TurnRunner`] the engine runs per turn. It is built with
//! [`RuntimeBuilder`] from ports (01 §3 explicit wiring):
//!
//! | Port | Default | Real implementation |
//! |---|---|---|
//! | [`SettingsSource`] | — (required) | daemon session registry |
//! | [`ModelResolver`] | — (required) | [`models::CatalogResolver`] |
//! | [`ConversationStore`] | [`MemoryConversation`] | [`StoreConversation`] |
//! | [`ToolAuthorizer`] | [`DefaultAuthorizer`] | [`permissions::PermissionAuthorizer`] (06 §5) |
//! | [`InstructionProvider`] | [`BasicInstructions`] | + config, memory, skills, MCP |
//! | spill / memory | in-memory spill, none | [`bridge::BlobSpill`], [`bridge::StoreMemory`] |
//! | [`ToolProvider`]s | none | [`mcp::McpTools`] (06 §7) |
//!
//! Extra built-in tools (shell, web, browser …) are registered with
//! [`RuntimeBuilder::tools`] / [`RuntimeBuilder::chat_tool`] / [`RuntimeBuilder::code_tool`].
//!
//! Extension points left typed for other specs: code tools, shell,
//! web, browser, skills, subagents (`finish = stop` with children running), hooks
//! (`turn.end` continue), checkpoints, native compaction.

pub mod active;
pub mod agents;
pub mod artifact_formats;
pub mod artifacts;
pub mod ask_user;
pub mod attachments;
pub mod bridge;
pub mod browser;
pub mod chat_search;
pub mod checkpoint;
pub mod code;
pub mod context;
pub mod conversation;
pub mod extract;
pub mod hooks;
pub mod host;
pub mod images;
pub mod mcp;
pub mod memory_ctl;
pub mod models;
pub mod permissions;
pub mod ports;
pub mod projects;
pub mod prompts;
pub mod retrieval;
pub mod skills;
pub mod subagents;
pub mod tool_search;
mod turn;
pub mod wire;

use std::sync::Arc;

use futures::future::BoxFuture;
use genie_protocol::api::session::{ToolInfo, ToolSource};
use genie_tools::{
    MemoryPort, MemorySpill, OutputLimits, SpillStore, Tool, ToolKind, ToolRegistry,
};

pub use bridge::RoutedSpill;
pub use conversation::{
    ConversationStore, MemoryConversation, RoutedConversation, StoreConversation,
};
pub use ports::{
    AllowAllAuthorizer, AuthzDecision, AuthzRequest, BasicInstructions, DefaultAuthorizer,
    FixedSettings, InstructionProvider, ModelResolver, NoModels, ProvidedTool, ProviderApi,
    ResolveError, ResolvedModel, SessionOverlay, SessionSettings, SettingsSource, ToolAuthorizer,
    ToolProvider,
};

use crate::runtime::active::ActiveTurns;

use crate::error::TurnError;
use crate::session::{TurnCtx, TurnRunner};

/// Tunables (06 §1, §2.4, §3).
#[derive(Debug, Clone)]
pub struct RuntimeConfig {
    /// SA-07: 50 steps per turn in Chat, 200 in Code.
    pub max_steps_chat: u32,
    pub max_steps_code: u32,
    /// `finish = length` → "continue in smaller pieces", at most this many in a row.
    pub max_continue: u32,
    /// `compaction.buffer`: tokens kept free; default max(15 % of window, 16k).
    pub compaction_buffer: Option<u64>,
    /// Verbatim tail kept by compaction (~15k tokens).
    pub compaction_tail_tokens: u64,
    /// Overflow retries shrink the tail to these fractions (85/70/50/35 %).
    pub overflow_tail: [f64; 4],
    /// One-shot title after the first reply (D27).
    pub titles: bool,
    pub output_limits: OutputLimits,
    /// Memory tools on unless the session is incognito (D31).
    pub memory: bool,
}

impl Default for RuntimeConfig {
    fn default() -> Self {
        RuntimeConfig {
            max_steps_chat: 50,
            max_steps_code: 200,
            max_continue: 2,
            compaction_buffer: None,
            compaction_tail_tokens: 15_000,
            overflow_tail: [0.85, 0.70, 0.50, 0.35],
            titles: true,
            output_limits: OutputLimits::default(),
            memory: true,
        }
    }
}

pub struct AgentRuntime {
    pub cfg: RuntimeConfig,
    pub settings: Arc<dyn SettingsSource>,
    pub models: Arc<dyn ModelResolver>,
    pub conversation: Arc<dyn ConversationStore>,
    pub authorizer: Arc<dyn ToolAuthorizer>,
    pub instructions: Arc<dyn InstructionProvider>,
    pub chat_tools: ToolRegistry,
    pub code_tools: ToolRegistry,
    pub spill: Option<Arc<dyn SpillStore>>,
    pub memory: Option<Arc<dyn MemoryPort>>,
    /// Dynamic tools asked for at each turn start (MCP).
    pub tool_providers: Vec<Arc<dyn ToolProvider>>,
    /// The running turn per session (MCP elicitation/sampling → asks).
    pub turns: Arc<ActiveTurns>,
    /// Skills and slash commands (06 §9).
    pub skills: Option<Arc<skills::SkillsHub>>,
    /// MCP hub for `/server:prompt` commands (06 §9.1); tools come via `tool_providers`.
    pub mcp: Option<Arc<mcp::McpHub>>,
    /// Per-turn taint cells; the web tools' [`genie_tools::web::TaintPort`].
    pub taints: Arc<host::TurnTaints>,
    /// The shell tool's runtime (Code): cwd per session, background jobs.
    pub shell: Option<Arc<genie_tools::shell::ShellRuntime>>,
    /// Dev servers (Code, ticket 47): the `preview_*` tools and auto-verify.
    pub preview: Option<Arc<genie_tools::preview::DevServers>>,
    /// Provider-native web search policy (06 §8); `None`: never declared.
    pub web_search: Option<genie_tools::web::SearchPolicy>,
    /// Artifacts (D28): the `artifact_*` tools and their versions.
    pub artifacts: Option<Arc<artifacts::ArtifactHub>>,
    /// Chat projects: instructions, knowledge, retrieval (D32).
    pub projects: Option<Arc<projects::ProjectsHub>>,
    /// Memory on/paused and memory in the prompt (D31).
    pub memory_ctl: Option<Arc<memory_ctl::MemoryControl>>,
    /// Attachments in prompts (06 §2.5); without it they stay placeholders.
    pub attachments: Option<Arc<attachments::Attachments>>,
    /// Shadow-git checkpoints around mutating steps (Code, D49).
    pub checkpoints: Option<Arc<checkpoint::Checkpoints>>,
    /// Agent definitions (06 §11): `session.create.agent`, subagent agents.
    pub agents: Option<Arc<agents::AgentCatalog>>,
    /// Subagents (06 §11): `task` / `task_wait`, child sessions.
    pub subagents: Option<Arc<subagents::SubagentHub>>,
    /// Hooks (06 §12, Code only).
    pub hooks: Option<Arc<hooks::HooksHub>>,
    /// `tool_search` deferral of large MCP tool sets (06 §7).
    pub tool_search: Arc<tool_search::ToolSearch>,
    /// Settings + policy: the global capability toggles (`webSearch.enabled`,
    /// `codeExecution.enabled`, Settings → Capabilities).
    pub config: Option<Arc<crate::config::ConfigHub>>,
    /// `ask_user` (Chat + Code): questions answered inside the turn. Set at build.
    pub ask_user: Option<Arc<ask_user::AskUserTool>>,
}

impl AgentRuntime {
    /// Resolve skill parts and `/commands` in a user message (06 §9).
    pub fn resolve_input(
        &self,
        session_id: &str,
        parts: &[genie_protocol::message::InputPart],
    ) -> Vec<genie_protocol::message::InputPart> {
        match &self.skills {
            Some(s) => s.resolve_input(session_id, parts),
            None => parts.to_vec(),
        }
    }

    /// Replace `command` parts that name an MCP prompt (`server:prompt`) with the prompt's
    /// text (`prompts/get`). Other parts are returned unchanged; [`Self::resolve_input`]
    /// handles them.
    pub async fn expand_mcp_commands(
        &self,
        session_id: &str,
        parts: &[genie_protocol::message::InputPart],
    ) -> Vec<genie_protocol::message::InputPart> {
        use genie_protocol::message::InputPart;
        let Some(hub) = &self.mcp else {
            return parts.to_vec();
        };
        let mut out = Vec::with_capacity(parts.len());
        for p in parts {
            match p {
                InputPart::Command { name, args }
                    if name.contains(':')
                        // A Markdown command in a subfolder (`git:pr`) wins over MCP.
                        && !self
                            .skills
                            .as_ref()
                            .is_some_and(|s| s.has_command(session_id, name)) =>
                {
                    match hub.expand_prompt(name, args).await {
                        Some(Ok(text)) => out.push(InputPart::text(text)),
                        Some(Err(e)) => out.push(InputPart::text(format!(
                            "[/{name} could not be loaded: {e}]"
                        ))),
                        None => out.push(p.clone()),
                    }
                }
                _ => out.push(p.clone()),
            }
        }
        out
    }

    /// Canonical parts of a user message: skills/commands resolved, attachments read
    /// (06 §2.5).
    pub fn user_parts(
        &self,
        session_id: &str,
        parts: &[genie_protocol::message::InputPart],
    ) -> Vec<genie_providers::model::Part> {
        let resolved = self.resolve_input(session_id, parts);
        match &self.attachments {
            Some(a) => a.input_parts(&resolved),
            None => wire::input_parts(&resolved),
        }
    }

    /// Retrieval-mode `<project_excerpts>` for a user message (06 §2.1, D32).
    pub async fn excerpts(
        &self,
        session_id: &str,
        settings: &SessionSettings,
        parts: &[genie_protocol::message::InputPart],
    ) -> Option<genie_providers::model::Part> {
        let hub = self.projects.as_ref()?;
        let query: Vec<&str> = parts
            .iter()
            .filter_map(|p| match p {
                genie_protocol::message::InputPart::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        hub.excerpts_for(session_id, settings, &query.join("\n"))
            .await
            .map(genie_providers::model::Part::text)
    }

    /// Resolve attachment media for a request (06 §2.5).
    pub fn prepare_media(
        &self,
        messages: Vec<genie_providers::model::Message>,
        model: &genie_providers::compat::ModelSpec,
    ) -> Vec<genie_providers::model::Message> {
        match &self.attachments {
            Some(a) => a.prepare(messages, model),
            None => messages,
        }
    }

    /// Memory is on (not paused, allowed by policy).
    pub fn memory_on(&self) -> bool {
        self.memory_ctl.as_ref().is_none_or(|m| m.is_on())
    }

    /// The session's registry: the static tools of its kind plus provider tools.
    pub fn registry_for(&self, session_id: &str, settings: &SessionSettings) -> ToolRegistry {
        let mut r = match settings.kind {
            genie_protocol::common::SessionKind::Code => self.code_tools.clone(),
            _ => self.chat_tools.clone(),
        };
        for p in &self.tool_providers {
            for t in p.tools(session_id, settings) {
                r.register(t.tool);
            }
        }
        if let Some(def) = self.agents.as_ref().and_then(|a| a.for_session(settings)) {
            def.filter_registry(&mut r);
        }
        if !self.web_search_on(settings) {
            r.retain(|n| n != "web_search");
        }
        r
    }

    /// A capability toggle from settings + policy (`<key>.enabled`); absent = `default`.
    pub fn capability(&self, key: &str, default: bool) -> bool {
        let Some(hub) = &self.config else {
            return default;
        };
        if hub.policy().bool(&format!("{key}.enabled")) == Some(false) {
            return false;
        }
        hub.value(None, &format!("{key}.enabled"))
            .and_then(|v| v.as_bool())
            .unwrap_or(default)
    }

    /// Web search for this session: the chat toggle and Settings → Capabilities.
    pub fn web_search_on(&self, settings: &SessionSettings) -> bool {
        !settings.web_search_off && self.capability("webSearch", true)
    }

    /// Provider code execution for this session (D35): the chat toggle (off by default)
    /// and Settings → Capabilities / policy `codeExecution.enabled`.
    pub fn code_execution_on(&self, settings: &SessionSettings) -> bool {
        settings.code_execution && self.capability("codeExecution", true)
    }

    /// The taint a successful result of `tool` adds to the turn (SA-29): the provider's
    /// answer for its own tools, else every `External` tool (web fetch …) taints.
    pub fn taint_source(&self, tool: &str, kind: ToolKind) -> Option<String> {
        for p in &self.tool_providers {
            if let Some(t) = p.taint(tool) {
                return t;
            }
        }
        // Generated images carry no third-party text the model reads: no taint.
        (kind == ToolKind::External && tool != genie_tools::image::NAME)
            .then(|| format!("the `{tool}` tool"))
    }

    /// `tools.list`: what the session's model sees, with each tool's source.
    pub fn tool_list(&self, session_id: &str) -> Option<Vec<ToolInfo>> {
        let settings = self.settings.settings(session_id)?;
        let env = turn::tool_env(self, session_id, &settings);
        let mut provided: std::collections::HashMap<String, (ToolSource, Option<String>)> =
            std::collections::HashMap::new();
        for p in &self.tool_providers {
            for t in p.tools(session_id, &settings) {
                provided.insert(t.tool.name().to_string(), (t.source, t.server.clone()));
            }
        }
        let reg = self.registry_for(session_id, &settings);
        Some(
            reg.specs(&env)
                .into_iter()
                .map(|s| {
                    let (source, server) = provided
                        .remove(&s.name)
                        .unwrap_or((ToolSource::Builtin, None));
                    ToolInfo {
                        name: s.name,
                        description: s.description,
                        source,
                        server,
                    }
                })
                .collect(),
        )
    }
}

/// Builds an [`AgentRuntime`].
pub struct RuntimeBuilder {
    rt: AgentRuntime,
    subagents: Option<(subagents::SubagentConfig, crate::task::TaskScope)>,
    config_hub: Option<Arc<crate::config::ConfigHub>>,
}

impl RuntimeBuilder {
    pub fn new(settings: Arc<dyn SettingsSource>, models: Arc<dyn ModelResolver>) -> Self {
        let chat = genie_tools::chat::registry();
        RuntimeBuilder {
            rt: AgentRuntime {
                cfg: RuntimeConfig::default(),
                settings,
                models,
                conversation: Arc::new(MemoryConversation::new()),
                authorizer: Arc::new(DefaultAuthorizer),
                instructions: Arc::new(BasicInstructions::default()),
                code_tools: chat.clone(),
                chat_tools: chat,
                spill: Some(Arc::new(MemorySpill::new())),
                memory: None,
                tool_providers: Vec::new(),
                turns: Arc::new(ActiveTurns::new()),
                skills: None,
                mcp: None,
                taints: Arc::new(host::TurnTaints::default()),
                shell: None,
                preview: None,
                web_search: None,
                artifacts: None,
                projects: None,
                memory_ctl: None,
                attachments: None,
                checkpoints: None,
                agents: None,
                subagents: None,
                hooks: None,
                tool_search: tool_search::ToolSearch::new(tool_search::DEFAULT_FRACTION),
                config: None,
                ask_user: None,
            },
            subagents: None,
            config_hub: None,
        }
    }

    pub fn config(mut self, cfg: RuntimeConfig) -> Self {
        self.rt.cfg = cfg;
        self
    }

    pub fn conversation(mut self, c: Arc<dyn ConversationStore>) -> Self {
        self.rt.conversation = c;
        self
    }

    pub fn authorizer(mut self, a: Arc<dyn ToolAuthorizer>) -> Self {
        self.rt.authorizer = a;
        self
    }

    pub fn instructions(mut self, i: Arc<dyn InstructionProvider>) -> Self {
        self.rt.instructions = i;
        self
    }

    pub fn chat_tools(mut self, r: ToolRegistry) -> Self {
        self.rt.chat_tools = r;
        self
    }

    pub fn code_tools(mut self, r: ToolRegistry) -> Self {
        self.rt.code_tools = r;
        self
    }

    /// Register extra built-in tools for both Chat and Code (each tool's
    /// `availability` decides where it shows).
    pub fn tools(mut self, tools: impl IntoIterator<Item = Arc<dyn Tool>>) -> Self {
        for t in tools {
            self.rt.chat_tools.register(t.clone());
            self.rt.code_tools.register(t);
        }
        self
    }

    pub fn chat_tool(mut self, t: Arc<dyn Tool>) -> Self {
        self.rt.chat_tools.register(t);
        self
    }

    pub fn code_tool(mut self, t: Arc<dyn Tool>) -> Self {
        self.rt.code_tools.register(t);
        self
    }

    /// Add a dynamic tool source (MCP).
    pub fn tool_provider(mut self, p: Arc<dyn ToolProvider>) -> Self {
        self.rt.tool_providers.push(p);
        self
    }

    /// Skills (06 §9): `<available_skills>` in the baseline, the `skill` / `skill_read`
    /// tools for Chat and Code, skill parts and user commands in prompts.
    pub fn skills(mut self, hub: Arc<skills::SkillsHub>) -> Self {
        self.rt.skills = Some(hub);
        self
    }

    /// `/server:prompt` commands expand through this hub's `prompts/get` (06 §9.1).
    pub fn mcp_prompts(mut self, hub: Arc<mcp::McpHub>) -> Self {
        self.rt.mcp = Some(hub);
        self
    }

    /// The per-turn taint cells (for ports built before the runtime, e.g. the browser host).
    pub fn taints(&self) -> Arc<host::TurnTaints> {
        self.rt.taints.clone()
    }

    /// The `shell` tool (Code registry only, 06 §13).
    pub fn shell(mut self, shell: Arc<genie_tools::shell::ShellRuntime>) -> Self {
        for t in shell.tools() {
            self.rt.code_tools.register(t);
        }
        self.rt.shell = Some(shell);
        self
    }

    /// `preview_start/stop/logs` (Code registry only, ticket 47): dev servers from
    /// `.genie/launch.json`.
    pub fn preview(mut self, servers: &Arc<genie_tools::preview::DevServers>) -> Self {
        for t in genie_tools::preview::tools(servers) {
            self.rt.code_tools.register(t);
        }
        self.rt.preview = Some(servers.clone());
        self
    }

    /// `web_fetch` (and a local `web_search` when `cfg.search` is set) for Chat and Code
    /// (06 §8). Results taint the turn through [`AgentRuntime::taints`].
    pub fn web(self, mut cfg: genie_tools::web::WebConfig) -> Self {
        if cfg.taint.is_none() {
            cfg.taint = Some(self.rt.taints.clone());
        }
        self.tools(genie_tools::web::tools(cfg))
    }

    /// `image_generate` for Chat and Code; hidden while image generation is off or its
    /// provider isn't set up (see [`images::EngineImages`]).
    pub fn images(self, cfg: genie_tools::image::ImageConfig) -> Self {
        self.tools([Arc::new(genie_tools::image::ImageGenerate::new(cfg)) as Arc<dyn Tool>])
    }

    /// The 19 `browser_*` tools for Chat and Code (06 §10), hidden in headless sessions
    /// unless enabled.
    pub fn browser(self, b: &Arc<genie_browser::Browser>) -> Self {
        let settings = self.rt.settings.clone();
        let tools: Vec<Arc<dyn Tool>> = genie_browser::tools(b)
            .into_iter()
            .map(|t| {
                Arc::new(browser::HeadlessGated {
                    inner: t,
                    settings: settings.clone(),
                }) as Arc<dyn Tool>
            })
            .collect();
        self.tools(tools)
    }

    /// Declare provider-native web search when the model supports it (06 §8).
    pub fn web_search(mut self, policy: Option<genie_tools::web::SearchPolicy>) -> Self {
        self.rt.web_search = policy;
        self
    }

    /// Share the active-turn index (the MCP handler resolves asks through it).
    pub fn turns(mut self, t: Arc<ActiveTurns>) -> Self {
        self.rt.turns = t;
        self
    }

    pub fn spill(mut self, s: Option<Arc<dyn SpillStore>>) -> Self {
        self.rt.spill = s;
        self
    }

    pub fn memory(mut self, m: Option<Arc<dyn MemoryPort>>) -> Self {
        self.rt.memory = m;
        self
    }

    /// Artifacts (D28): `artifact_create/update/rewrite` for Chat; versions committed with
    /// the assistant message that produced them.
    pub fn artifacts(mut self, hub: Arc<artifacts::ArtifactHub>) -> Self {
        self.rt.artifacts = Some(hub);
        self
    }

    /// Projects (D32): project instructions and knowledge in the baseline, retrieval
    /// excerpts, `project_search`.
    pub fn projects(mut self, hub: Arc<projects::ProjectsHub>) -> Self {
        self.rt.projects = Some(hub);
        self
    }

    /// Memory state and memory in the prompt (D31).
    pub fn memory_control(mut self, m: Arc<memory_ctl::MemoryControl>) -> Self {
        self.rt.memory_ctl = Some(m);
        self
    }

    /// Read attachments into prompts (06 §2.5).
    pub fn attachments(mut self, a: Arc<attachments::Attachments>) -> Self {
        self.rt.attachments = Some(a);
        self
    }

    /// `chat_search` over the store (Chat, D31).
    pub fn chat_search(self, store: Arc<genie_store::Store>) -> Self {
        let t = Arc::new(chat_search::ChatSearch::new(
            store,
            self.rt.settings.clone(),
        ));
        self.chat_tool(t)
    }

    /// Wire the store: messages, memory and blob spill (spec 04).
    pub fn store(self, store: Arc<genie_store::Store>) -> Self {
        self.conversation(Arc::new(StoreConversation::new(store.clone())))
            .memory(Some(Arc::new(bridge::StoreMemory::new(store.clone()))))
            .spill(Some(Arc::new(bridge::BlobSpill::new(store))))
    }

    /// Agent definitions (06 §11): built-ins + `~/.genie/agents` + trusted project agents.
    pub fn agents(mut self, catalog: Arc<agents::AgentCatalog>) -> Self {
        self.rt.agents = Some(catalog);
        self
    }

    /// Subagents (06 §11): the `task` / `task_wait` tools (Code) and the child-session
    /// supervisor, whose tasks run on `scope`. Bind the engine afterwards with
    /// [`subagents::SubagentHub::bind`].
    pub fn subagents(
        mut self,
        cfg: subagents::SubagentConfig,
        scope: crate::task::TaskScope,
    ) -> Self {
        self.subagents = Some((cfg, scope));
        self
    }

    /// Hooks (06 §12): Code sessions only.
    pub fn hooks(mut self, hooks: Arc<hooks::HooksHub>) -> Self {
        self.rt.hooks = Some(hooks);
        self
    }

    /// Settings for `subagents.maxDepth` (and its policy cap).
    pub fn config_hub(mut self, hub: Arc<crate::config::ConfigHub>) -> Self {
        self.rt.config = Some(hub.clone());
        self.config_hub = Some(hub);
        self
    }

    pub fn build(mut self) -> AgentRunner {
        if self.rt.projects.is_some() || self.rt.memory_ctl.is_some() {
            self.rt.instructions = Arc::new(projects::ContextSources {
                base: self.rt.instructions.clone(),
                projects: self.rt.projects.clone(),
                memory: self.rt.memory_ctl.clone(),
            });
        }
        if let Some(hub) = self.rt.projects.clone() {
            let t: Arc<dyn Tool> = Arc::new(projects::ProjectSearch::new(hub));
            self.rt.chat_tools.register(t.clone());
            self.rt.code_tools.register(t);
        }
        if let Some(hub) = self.rt.artifacts.clone() {
            self.rt.conversation = hub.wrap(self.rt.conversation.clone());
            for t in artifacts::tools(&hub) {
                self.rt.chat_tools.register(t);
            }
        }
        if let Some(hub) = self.rt.skills.clone() {
            self.rt.instructions = Arc::new(skills::SkillsInstructions {
                base: self.rt.instructions.clone(),
                skills: hub.clone(),
            });
            let tools: [Arc<dyn Tool>; 3] = [
                Arc::new(skills::SkillTool::new(hub.clone())),
                Arc::new(skills::SkillReadTool::new(hub.clone())),
                Arc::new(skills::SkillSaveTool::new(hub)),
            ];
            for t in tools {
                self.rt.chat_tools.register(t.clone());
                self.rt.code_tools.register(t);
            }
        }
        // After `.turns(…)`: the tool reaches the running turn through the shared map.
        let ask = Arc::new(ask_user::AskUserTool::new(self.rt.turns.clone()));
        self.rt.chat_tools.register(ask.clone());
        self.rt.code_tools.register(ask.clone());
        self.rt.ask_user = Some(ask);
        self.wire_agents();
        AgentRunner(Arc::new(self.rt))
    }
}

impl RuntimeBuilder {
    /// Agents + subagents: child-aware settings, agent-narrowed instructions and
    /// authorisation, and the `task` / `task_wait` tools.
    fn wire_agents(&mut self) {
        if self.subagents.is_some() && self.rt.agents.is_none() {
            self.rt.agents = Some(Arc::new(agents::AgentCatalog::builtin_only()));
        }
        let Some(catalog) = self.rt.agents.clone() else {
            return;
        };
        if let Some((cfg, scope)) = self.subagents.take() {
            let hub = subagents::SubagentHub::new(
                cfg,
                scope,
                subagents::HubParts {
                    base: self.rt.settings.clone(),
                    models: self.rt.models.clone(),
                    conversation: self.rt.conversation.clone(),
                    agents: catalog.clone(),
                    config: self.config_hub.clone(),
                    hooks: self.rt.hooks.clone(),
                },
            );
            self.rt.settings = Arc::new(subagents::WithChildren(hub.clone()));
            self.rt
                .code_tools
                .register(Arc::new(subagents::TaskTool::new(hub.clone())));
            self.rt
                .code_tools
                .register(Arc::new(subagents::TaskWaitTool::new(hub.clone())));
            self.rt.subagents = Some(hub);
        }
        self.rt.instructions = Arc::new(agents::AgentInstructions {
            base: self.rt.instructions.clone(),
            agents: catalog.clone(),
        });
        self.rt.authorizer = Arc::new(agents::AgentAuthorizer {
            inner: self.rt.authorizer.clone(),
            agents: catalog,
            settings: self.rt.settings.clone(),
        });
    }
}

/// The real [`TurnRunner`] (06 §1).
#[derive(Clone)]
pub struct AgentRunner(Arc<AgentRuntime>);

impl AgentRunner {
    pub fn runtime(&self) -> &Arc<AgentRuntime> {
        &self.0
    }

    pub fn conversation(&self) -> Arc<dyn ConversationStore> {
        self.0.conversation.clone()
    }
}

impl TurnRunner for AgentRunner {
    fn run(&self, turn: TurnCtx) -> BoxFuture<'static, Result<(), TurnError>> {
        let rt = self.0.clone();
        Box::pin(async move { turn::run(rt, Arc::new(turn)).await })
    }
}
