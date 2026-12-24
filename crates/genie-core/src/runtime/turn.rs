//! The turn loop (06 §1).
//!
//! ```text
//! admit → (baseline delta) → loop step:
//!   assemble (§2) → compact if estimate ≥ threshold (§3)
//!   stream: deltas → ephemeral events; tool calls dispatch as their input ends (D20)
//!   join calls; write results (spill, §2.4); inject steer items (D20)
//!   decide: tool_calls → next | length → "continue smaller" (≤2) | overflow → compact
//!           with a shrinking tail and retry | steer injected → next | else settle
//!   step == maxSteps → final step with tool_choice none + "summarise and stop"
//! ```

// `ProviderError` is a flat, inspectable struct (03 §7), as in `genie-providers`.
#![allow(clippy::result_large_err)]

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use futures::StreamExt;
use genie_protocol::common::{Cost, SessionKind};
use genie_protocol::event::{
    Activity, PartDelta, PartEnded, PartStarted, RetryScheduled, SessionCompacted, SessionEvent,
    SessionUpdated, StatusEvent, StepEnded, StepFinish, StepStarted, ToolEnded, ToolOutcome,
    UsageUpdated,
};
use genie_protocol::message::PartKind;
use genie_protocol::session::LiveStatus;
use genie_providers::error::{ErrorKind, ProviderError};
use genie_providers::event::StreamEvent;
use genie_providers::model::{
    Citation, CompactionPart, FinishReason, LlmRequest, Message, MessageId, Origin, Part,
    ReasoningPart, Role, TextPart, ToolCall, ToolChoice, ToolDef, ToolOutput, ToolResult, Usage,
    WireRecord,
};
use genie_tools::{Features, Services, ToolCtx, ToolEnv, ToolRegistry, apply_limits};
use serde_json::json;

use crate::error::{Defect, ToolError, TurnError};
use crate::ids::new_id;
use crate::runtime::AgentRuntime;
use crate::runtime::bridge::{CallGate, Started, TurnEvents};
use crate::runtime::context::{
    FrozenBaseline, compaction_threshold, effective_history, estimate_message, estimate_messages,
    estimate_text, lower_updates,
};
use crate::runtime::conversation::{MsgKind, SessionMeta, StoredMessage, UsageLine};
use crate::runtime::models::{cost, parse_effort};
use crate::runtime::ports::{ResolveError, ResolvedModel, SessionSettings};
use crate::runtime::prompts::{self, BasePromptInput, PromptFeatures, fragments};
use crate::runtime::wire::{self, part_id};
use crate::session::{BranchFrom, InboxKind, TurnCtx};

fn resolve_err(e: ResolveError) -> TurnError {
    tracing::warn!(class = e.class, message = %e.message, "model not resolved");
    TurnError::Provider {
        class: e.class.to_string(),
        detail: Some(e.message),
        fix_link: e.fix_link,
    }
}

/// `rate_limited`, `context_overflow` … (03 §7).
/// The result of a mutating call skipped because an earlier one in its step was declined.
const SKIPPED_AFTER_DECLINE: &str = "Not run: the user declined an earlier tool call in this \
     step, and this one may depend on it. Ask or adjust before trying again.";

/// A message's text parts, joined.
fn message_text(m: &Message) -> String {
    m.parts
        .iter()
        .filter_map(|p| match p {
            Part::Text(t) => Some(t.text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// At most `max` characters, marking a cut.
fn clip_chars(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_string(),
    }
}

pub(crate) fn error_class(k: &ErrorKind) -> String {
    serde_json::to_value(k)
        .ok()
        .and_then(|v| v.get("kind").and_then(|k| k.as_str()).map(String::from))
        .unwrap_or_else(|| "unknown".into())
}

fn provider_err(e: &ProviderError) -> TurnError {
    if e.kind == ErrorKind::Cancelled {
        return TurnError::Cancelled;
    }
    TurnError::Provider {
        class: error_class(&e.kind),
        detail: Some(e.message.trim().to_string()).filter(|m| !m.is_empty()),
        fix_link: match e.kind {
            ErrorKind::Authentication | ErrorKind::QuotaExceeded => {
                Some("genie://settings/providers".into())
            }
            _ => None,
        },
    }
}

pub(crate) async fn run(rt: Arc<AgentRuntime>, turn: Arc<TurnCtx>) -> Result<(), TurnError> {
    let sid = turn.session_id.clone();
    let settings = rt
        .settings
        .settings(&sid)
        .ok_or_else(|| TurnError::Provider {
            class: "no_model_selected".into(),
            detail: None,
            fix_link: None,
        })?;
    // The session's agent (06 §11): model, effort and a narrowed mode.
    let (settings, agent) = crate::runtime::agents::turn_settings(&rt, &sid, settings);
    let model = rt.models.resolve(&settings.model).map_err(resolve_err)?;
    let meta = rt.conversation.meta(&sid)?;
    let path = rt.conversation.path(&sid)?;
    let first_reply = !path.iter().any(|m| m.message.role == Role::Assistant);
    let env = Arc::new(tool_env(&rt, &sid, &settings));
    // Dynamic tools (MCP) join the static registry at turn start (06 §7: 2 s grace for
    // servers still starting before the first model call).
    for p in &rt.tool_providers {
        p.ready(&settings).await;
    }
    let registry = rt.registry_for(&sid, &settings);
    // Large MCP tool sets are deferred behind `tool_search` (06 §7).
    let registry = rt
        .tool_search
        .prepare(&sid, registry, &env, model.context_window());
    let turns = rt.turns.clone();
    let _active = turns.enter(&turn);
    // A new turn commits a staged rewind (D49 two-phase).
    if let Some(c) = &rt.checkpoints {
        c.commit_staged(&sid);
    }
    let taint_cell = rt.taints.enter(&sid, &turn.turn_id);
    let hooks = rt
        .hooks
        .as_ref()
        .and_then(|h| crate::runtime::hooks::TurnHooks::new(h, &turn, &settings));
    let mut r = Run {
        agent,
        hooks,
        leaf: path.last().map(|m| m.id().to_string()),
        rt,
        turn,
        sid,
        settings,
        model,
        meta,
        env,
        registry,
        taint: taint_cell,
        step_cp: None,
        serial: Mutex::new(None),
        verify: Verify::default(),
    };
    let res = r.go().await;
    r.rt.taints.leave(&r.sid, &r.turn.turn_id);
    if let Err(e) = r.save_meta() {
        tracing::error!(incident_id = %e.incident_id, "saving runtime meta failed");
    }
    res?;
    if first_reply && r.settings.title.is_none() && r.rt.cfg.titles {
        // Off the turn's critical path: the turn settles now (the UI stops showing it as
        // running) and the title arrives as a later `session.updated` (D27). It runs on the
        // session scope, so closing the session or stopping the daemon cancels it.
        let scope = r.turn.session_scope().child("title");
        let token = scope.token().clone();
        let job = TitleJob {
            rt: r.rt.clone(),
            turn: r.turn.clone(),
            sid: r.sid.clone(),
            settings: r.settings.clone(),
        };
        scope.spawn_cancellable(async move { job.run(token).await });
    }
    Ok(())
}

pub(crate) fn tool_env(rt: &AgentRuntime, sid: &str, s: &SessionSettings) -> ToolEnv {
    ToolEnv {
        session_id: sid.to_string(),
        kind: s.kind,
        mode: s.mode,
        features: Features {
            memory: rt.cfg.memory && rt.memory.is_some() && !s.incognito && rt.memory_on(),
            incognito: s.incognito,
            chat_search: false,
            artifacts: false,
            project_id: s.project_id.clone(),
        },
        output_limits: rt.cfg.output_limits,
        services: Services {
            spill: rt.spill.clone(),
            memory: rt.memory.clone(),
        },
    }
}

/// A streamed part that has started but not ended.
struct Open {
    ordinal: u32,
    kind: PartKind,
    text: String,
    citations: Vec<Citation>,
}

/// A dispatched or already-settled tool call.
struct Call {
    call: ToolCall,
    started: Option<Arc<Started>>,
    task: Option<tokio::task::JoinHandle<Result<genie_tools::ToolOutput, genie_tools::ToolError>>>,
    immediate: Option<ToolError>,
}

enum StepResult {
    Done {
        finish: FinishReason,
        client_calls: bool,
        /// The user declined a call without feedback: end the turn after this step.
        user_stopped: bool,
    },
    Overflow,
}

struct Run {
    rt: Arc<AgentRuntime>,
    turn: Arc<TurnCtx>,
    sid: String,
    settings: SessionSettings,
    model: ResolvedModel,
    meta: SessionMeta,
    env: Arc<ToolEnv>,
    registry: ToolRegistry,
    leaf: Option<String>,
    /// Untrusted content seen in this turn (SA-29): the source label.
    taint: Arc<Mutex<Option<String>>>,
    /// The running step's checkpoint (Code, D49).
    step_cp: Option<Arc<crate::runtime::checkpoint::StepCheckpoint>>,
    /// The step's last mutating call: the next one waits for its verdict (ticket 45).
    /// `false` = it was declined or skipped, so later mutating calls are skipped too.
    serial: Mutex<Option<tokio::sync::oneshot::Receiver<bool>>>,
    /// The agent this session runs as (06 §11).
    agent: Option<crate::runtime::agents::AgentDef>,
    /// Hooks of this turn (06 §12; Code with hooks configured).
    hooks: Option<Arc<crate::runtime::hooks::TurnHooks>>,
    /// Auto-verify bookkeeping (ticket 47 phase 3).
    verify: Verify,
}

/// Auto-verify (ticket 47 phase 3): did this turn change files after it last looked at the
/// running app, and has it been asked to check already?
#[derive(Debug, Default)]
struct Verify {
    edited: bool,
    asked: bool,
}

impl Verify {
    /// Track one successful call.
    fn saw(&mut self, tool: &str) {
        if matches!(
            tool,
            "edit" | "write" | "patch" | "apply_patch" | "multi_edit"
        ) {
            self.edited = true;
        } else if matches!(
            tool,
            "browser_screenshot" | "browser_snapshot" | "browser_console" | "browser_read"
        ) {
            self.edited = false;
        }
    }
}

impl Run {
    fn save_meta(&self) -> Result<(), Defect> {
        self.rt.conversation.set_meta(&self.sid, &self.meta)
    }

    fn publish(&self, e: SessionEvent) -> Result<(), TurnError> {
        self.turn.publish(e).map(|_| ())
    }

    fn append(&mut self, message: Message, kind: MsgKind) -> Result<(), TurnError> {
        let mut sm = StoredMessage::new(message, kind);
        sm.parent_id.clone_from(&self.leaf);
        sm.turn_id = Some(self.turn.turn_id.clone());
        if sm.message.role == Role::Assistant {
            sm.model = Some(self.settings.model.clone());
        }
        self.rt.conversation.append(&self.sid, &sm)?;
        self.leaf = Some(sm.id().to_string());
        Ok(())
    }

    fn append_synthetic(&mut self, text: &str) -> Result<(), TurnError> {
        self.append(
            Message::new(new_id("msg"), Role::User, vec![Part::text(text)]),
            MsgKind::Synthetic,
        )
    }

    async fn go(&mut self) -> Result<(), TurnError> {
        match self.turn.input.kind.clone() {
            InboxKind::Compact { focus } => {
                self.baseline_delta()?;
                return self.compact("manual", focus.as_deref(), 1.0).await;
            }
            InboxKind::Regenerate { message_id } => self.regenerate_from(&message_id)?,
            InboxKind::Resume { .. } => {
                self.baseline_delta()?;
                self.repair_unsettled()?;
                self.append_synthetic(fragments::INTERRUPTED_RESUME.trim_end())?;
            }
            InboxKind::User | InboxKind::Synthetic { .. } => {
                let first = self.leaf.is_none();
                if let Some(from) = self.turn.input.branch_from.clone() {
                    self.branch_for_edit(from)?;
                }
                self.baseline_delta()?;
                // `prompt.submit` / `session.start` hooks (06 §12).
                let extra = match self.prompt_hooks(first).await {
                    Ok(extra) => extra,
                    Err(message) => {
                        self.publish(SessionEvent::SessionError(
                            genie_protocol::event::SessionError {
                                code: "hook_blocked".into(),
                                message,
                                link: None,
                            },
                        ))?;
                        return Ok(());
                    }
                };
                let turn = self.turn.clone();
                let input = &turn.input;
                let expanded = self.rt.expand_mcp_commands(&self.sid, &input.parts).await;
                let mut parts = self.rt.user_parts(&self.sid, &expanded);
                if let Some(p) = self
                    .rt
                    .excerpts(&self.sid, &self.settings, &input.parts)
                    .await
                {
                    parts.push(p);
                }
                parts.extend(extra.into_iter().map(Part::text));
                if let Some(note) = self.user_edits_note() {
                    parts.push(Part::text(note));
                }
                let msg = Message::new(input.message_id.clone(), Role::User, parts);
                let kind = if matches!(input.kind, InboxKind::Synthetic { .. }) {
                    MsgKind::Synthetic
                } else {
                    MsgKind::Normal
                };
                self.append(msg, kind)?;
            }
        }
        self.steps().await
    }

    /// Artifacts the user edited in the app since the model last saw them: a note on the
    /// user message so the model re-reads before editing (its copy is stale).
    fn user_edits_note(&self) -> Option<String> {
        let hub = self.rt.artifacts.as_ref()?;
        let edits = match hub.take_user_edits(&self.sid) {
            Ok(e) => e,
            Err(d) => {
                tracing::warn!(incident_id = %d.incident_id, "user artifact edits not checked");
                return None;
            }
        };
        if edits.is_empty() {
            return None;
        }
        /// Current text quoted per edited artifact, at most (chars); longer is cut.
        const QUOTE_MAX: usize = 24_000;
        let mut out = String::from(
            "<system-reminder>The user edited these artifacts in the app since you last saw them. \
             Your earlier copy is out of date: base any `artifact_update` on the current text below, \
             and keep the user's changes.",
        );
        for (a, n) in &edits {
            let text = hub
                .current(&self.sid, &a.id)
                .ok()
                .flatten()
                .map(|(_, t)| t)
                .unwrap_or_default();
            let cut = text.chars().count() > QUOTE_MAX;
            let shown: String = text.chars().take(QUOTE_MAX).collect();
            out.push_str(&format!(
                "\n\n{} \"{}\" ({}, version {n}){}:\n<artifact_content>\n{shown}\n</artifact_content>",
                a.id,
                a.title,
                a.ty,
                if cut { ", cut short; use `artifact_rewrite` only if you have the whole text" } else { "" }
            ));
        }
        out.push_str("\n</system-reminder>");
        Some(out)
    }

    /// Freeze the baseline at the first turn; later changes become a frozen
    /// `<system-update>` before the user message (06 §2.2).
    fn baseline_delta(&mut self) -> Result<(), TurnError> {
        let sources = self.rt.instructions.sources(&self.sid, &self.settings);
        match self.meta.baseline.as_mut() {
            None => self.meta.baseline = Some(FrozenBaseline::freeze(sources, 1)),
            Some(b) => {
                if let Some(text) = b.delta(&sources) {
                    self.append(
                        Message::new(new_id("sup"), Role::System, vec![Part::text(text)]),
                        MsgKind::SystemUpdate,
                    )?;
                }
            }
        }
        Ok(())
    }

    /// Edit (D24): move the active leaf so the edited prompt is appended as a sibling of the
    /// message it replaces, not after the current leaf.
    fn branch_for_edit(&mut self, from: BranchFrom) -> Result<(), TurnError> {
        let parent = match from {
            BranchFrom::Parent(p) => p,
            BranchFrom::SiblingOf(id) => {
                let edited = self.rt.conversation.get(&self.sid, &id)?.ok_or_else(|| {
                    TurnError::Internal(Defect::new(format!("edit: no message {id}")))
                })?;
                edited.parent_id
            }
        };
        self.rt
            .conversation
            .set_leaf(&self.sid, parent.as_deref())?;
        self.leaf = parent;
        self.meta.measured = None;
        Ok(())
    }

    /// `session.regenerate`: branch from the user message above `message_id` (D24).
    fn regenerate_from(&mut self, message_id: &str) -> Result<(), TurnError> {
        let conv = &self.rt.conversation;
        let mut cur = conv.get(&self.sid, message_id)?.ok_or_else(|| {
            TurnError::Internal(Defect::new(format!("regenerate: no message {message_id}")))
        })?;
        loop {
            if cur.message.role == Role::User && cur.kind == MsgKind::Normal {
                break;
            }
            let Some(p) = cur.parent_id.clone() else {
                return Err(TurnError::Internal(Defect::new(
                    "regenerate: no user message above",
                )));
            };
            cur = conv.get(&self.sid, &p)?.ok_or_else(|| {
                TurnError::Internal(Defect::new(format!("regenerate: dangling {p}")))
            })?;
        }
        conv.set_leaf(&self.sid, Some(cur.id()))?;
        self.leaf = Some(cur.id().to_string());
        self.meta.measured = None;
        Ok(())
    }

    /// Resume (01 §5.4): tool calls without results are failed with `interrupted`.
    fn repair_unsettled(&mut self) -> Result<(), TurnError> {
        let path = self.rt.conversation.path(&self.sid)?;
        let Some(last) = path.last() else {
            return Ok(());
        };
        if last.message.role != Role::Assistant {
            return Ok(());
        }
        let results: Vec<Part> = last
            .message
            .parts
            .iter()
            .filter_map(|p| match p {
                Part::ToolCall(c) if !c.provider_executed => Some(Part::ToolResult(ToolResult {
                    call_id: c.id.clone(),
                    content: ToolOutput::Text(
                        "interrupted: Genie stopped before this call finished.".into(),
                    ),
                    is_error: true,
                    cache: None,
                    opaque: None,
                })),
                _ => None,
            })
            .collect();
        if !results.is_empty() {
            self.append(
                Message::new(new_id("msg"), Role::Tool, results),
                MsgKind::Normal,
            )?;
        }
        Ok(())
    }

    fn max_steps(&self) -> u32 {
        if let Some(n) = self.agent.as_ref().and_then(|a| a.max_steps) {
            return n.max(1);
        }
        match self.settings.kind {
            SessionKind::Code => self.rt.cfg.max_steps_code,
            _ => self.rt.cfg.max_steps_chat,
        }
        .max(1)
    }

    async fn steps(&mut self) -> Result<(), TurnError> {
        let max = self.max_steps();
        let mut step = 0u32;
        let mut continues = 0u32;
        let mut overflow = 0usize;
        let mut compacted_for: Option<u32> = None;
        let mut hook_continues = 0u32;
        loop {
            if self.turn.token().is_cancelled() {
                return Err(TurnError::Cancelled);
            }
            step += 1;
            let final_step = step >= max;
            if final_step {
                self.append_synthetic(fragments::MAX_STEPS.trim_end())?;
            }
            let (req, estimate) = self.assemble(final_step)?;
            let threshold =
                compaction_threshold(self.model.context_window(), self.rt.cfg.compaction_buffer);
            // At most once per step, and never on back-to-back steps: if one step's growth
            // already crosses the threshold again, another summary can't help and would loop
            // ("Summarising…" before every tool call). Real overflow still compacts below.
            let just_compacted = compacted_for.is_some_and(|c| c + 1 >= step);
            if estimate >= threshold && !just_compacted {
                compacted_for = Some(step);
                self.compact("auto", None, 1.0).await?;
                step -= 1;
                if final_step {
                    // The max-steps note is re-added on the retried step.
                    self.drop_last_synthetic()?;
                }
                continue;
            }
            match self.step(step, final_step, req).await? {
                StepResult::Overflow => {
                    let Some(scale) = self.rt.cfg.overflow_tail.get(overflow).copied() else {
                        return Err(TurnError::Provider {
                            class: "context_overflow".into(),
                            detail: None,
                            fix_link: None,
                        });
                    };
                    overflow += 1;
                    self.compact("overflow", None, scale).await?;
                    step -= 1;
                    if final_step {
                        self.drop_last_synthetic()?;
                    }
                    continue;
                }
                StepResult::Done {
                    finish,
                    client_calls,
                    user_stopped,
                } => {
                    overflow = 0;
                    let steered = self.inject_steer().await?;
                    if final_step {
                        return Ok(());
                    }
                    // A plain "Deny" waits for the user (Claude's "No"); a steer typed
                    // meanwhile is that instruction, so the turn goes on with it.
                    if user_stopped && !steered {
                        return Ok(());
                    }
                    if client_calls {
                        continues = 0;
                        continue;
                    }
                    if finish == FinishReason::Length && continues < self.rt.cfg.max_continue {
                        continues += 1;
                        self.append_synthetic(fragments::CONTINUE_SMALLER.trim_end())?;
                        continue;
                    }
                    continues = 0;
                    if steered || finish == FinishReason::Paused {
                        continue;
                    }
                    // `finish = stop` with subagents running waits for their reports (D47);
                    // a `turn.end` hook may ask to continue (D48).
                    if self.wait_for_children().await?
                        || self.turn_end_hook(&mut hook_continues).await?
                        || self.auto_verify()?
                    {
                        continue;
                    }
                    return Ok(());
                }
            }
        }
    }

    /// Children still running (D47): wait for a report (it is steered in) or until none
    /// run. `true` = something was injected, take another step.
    ///
    /// Only a **subagent's** turn waits: its parent treats `turn.settled` as "done", so it
    /// must not report before its own children. A main session's turn ends normally and
    /// each report wakes it later as a new turn (Claude Code's background flow).
    async fn wait_for_children(&mut self) -> Result<bool, TurnError> {
        use crate::runtime::subagents::SubagentHub;
        let Some(hub) = self.rt.subagents.clone() else {
            return Ok(false);
        };
        if !hub.is_child(&self.sid) {
            return Ok(false);
        }
        let mut waiting = false;
        let r = loop {
            match self.inject_steer().await {
                Ok(true) => break Ok(true),
                Ok(false) => {}
                Err(e) => break Err(e),
            }
            if !hub.has_running(&self.sid) {
                break Ok(false);
            }
            if !waiting {
                SubagentHub::show_waiting(&self.turn, true);
                waiting = true;
            }
            if let Err(e) = hub.wait_change(&self.turn).await {
                break Err(e);
            }
        };
        if waiting && !self.turn.token().is_cancelled() {
            SubagentHub::show_waiting(&self.turn, false);
        }
        r
    }

    /// `turn.end` hooks may ask to continue, at most 3 times per turn (D48).
    async fn turn_end_hook(&mut self, n: &mut u32) -> Result<bool, TurnError> {
        let Some(h) = self.hooks.clone() else {
            return Ok(false);
        };
        if *n >= crate::runtime::hooks::MAX_TURN_END_CONTINUES {
            return Ok(false);
        }
        let Some(message) = h.turn_end(*n).await else {
            return Ok(false);
        };
        *n += 1;
        let text = prompts::render(
            fragments::HOOK_CONTINUE.trim_end(),
            &[("message", message.trim())],
            &[],
        );
        self.append_synthetic(&text)?;
        Ok(true)
    }

    /// Auto-verify (ticket 47 phase 3): the turn is about to end after changing files while
    /// one of the session's dev servers runs with `autoVerify` on, and it hasn't looked at
    /// the app since. Ask once per turn to check the change there.
    fn auto_verify(&mut self) -> Result<bool, TurnError> {
        if self.verify.asked || !self.verify.edited || self.settings.kind != SessionKind::Code {
            return Ok(false);
        }
        let Some(dev) = self.rt.preview.clone() else {
            return Ok(false);
        };
        let servers = dev.verify_targets(&self.sid);
        if servers.is_empty() {
            return Ok(false);
        }
        self.verify.asked = true;
        let names: Vec<String> = servers
            .iter()
            .map(|s| match &s.url {
                Some(u) => format!("the dev server `{}` ({u})", s.name),
                None => format!("the dev server `{}`", s.name),
            })
            .collect();
        let text = prompts::render(
            fragments::AUTO_VERIFY.trim_end(),
            &[("servers", &names.join(" and "))],
            &[],
        );
        self.append_synthetic(&text)?;
        Ok(true)
    }

    /// `prompt.submit` (user prompts) and `session.start` (first turn): extra context, or
    /// `Err(message)` when a hook blocks the prompt.
    async fn prompt_hooks(&self, first: bool) -> Result<Vec<String>, String> {
        let Some(h) = &self.hooks else {
            return Ok(Vec::new());
        };
        let mut extra = Vec::new();
        if first && let Some(c) = h.session_start().await {
            extra.push(c);
        }
        if self.turn.input.kind == InboxKind::User
            && let Some(c) = h.prompt_submit(&self.turn.input.text).await?
        {
            extra.push(c);
        }
        Ok(extra)
    }

    /// Undo the max-steps note when the step is retried after compaction.
    fn drop_last_synthetic(&mut self) -> Result<(), TurnError> {
        // The note stays in the tree; moving the leaf back hides it from this branch.
        let path = self.rt.conversation.path(&self.sid)?;
        if let Some(last) = path.last()
            && last.kind == MsgKind::Synthetic
        {
            self.rt
                .conversation
                .set_leaf(&self.sid, last.parent_id.as_deref())?;
            self.leaf.clone_from(&last.parent_id);
        }
        Ok(())
    }

    /// Steer items become user messages at the step boundary (01 §5.2, D20).
    async fn inject_steer(&mut self) -> Result<bool, TurnError> {
        let items = self.turn.step_boundary();
        let any = !items.is_empty();
        for i in items {
            let expanded = self.rt.expand_mcp_commands(&self.sid, &i.parts).await;
            let msg = Message::new(
                i.message_id.clone(),
                Role::User,
                self.rt.user_parts(&self.sid, &expanded),
            );
            // A subagent's report steered into a running turn is still synthetic: saved as
            // a normal message it would come back from the store as the user's prompt.
            let kind = if matches!(i.kind, InboxKind::Synthetic { .. }) {
                MsgKind::Synthetic
            } else {
                MsgKind::Normal
            };
            self.append(msg, kind)?;
        }
        Ok(any)
    }

    fn base_prompt(&self, tool_names: Vec<String>) -> String {
        let spec = &self.model.route.model;
        let memory_on = tool_names.iter().any(|t| t == "memory_save");
        let artifacts_on = tool_names
            .iter()
            .any(|t| t == crate::runtime::artifacts::CREATE)
            .then(|| crate::runtime::artifacts::ARTIFACT_LIBRARIES.to_string());
        let chat_search_on = tool_names
            .iter()
            .any(|t| t == crate::runtime::chat_search::CHAT_SEARCH);
        let project_search_on = tool_names
            .iter()
            .any(|t| t == crate::runtime::projects::PROJECT_SEARCH);
        let skills_on = tool_names.iter().any(|t| t == "skill");
        let mcp_on = tool_names.iter().any(|t| t.starts_with("mcp__"));
        prompts::base_prompt(&BasePromptInput {
            kind: self.settings.kind,
            model_display_name: self.model.display_name.clone(),
            provider_display_name: self.model.provider_display_name.clone(),
            workspace_display: self
                .settings
                .workspace
                .as_ref()
                .map(|w| w.display().to_string())
                .unwrap_or_else(|| "the workspace".into()),
            mode: self.settings.mode,
            tools: tool_names,
            shell: None,
            features: PromptFeatures {
                memory: memory_on,
                skills: skills_on,
                mcp: mcp_on,
                artifacts: artifacts_on,
                chat_search: chat_search_on,
                project_search: project_search_on,
                ..PromptFeatures::default()
            },
            family: spec.family.clone(),
            provider: spec.provider.0.clone(),
            agent_body: self.agent.as_ref().and_then(|a| a.body.clone()),
        })
    }

    /// The request for the next call, and its estimated context size (§2.3).
    fn assemble(&self, final_step: bool) -> Result<(LlmRequest, u64), TurnError> {
        let path = self.rt.conversation.path(&self.sid)?;
        let history = effective_history(&path, &self.meta);
        let compat = &self.model.route.compat;
        let messages = lower_updates(history, self.model.route.protocol.kind(), compat);
        let messages = self.rt.prepare_media(messages, &self.model.route.model);
        let specs = self
            .rt
            .tool_search
            .filter(&self.sid, self.registry.specs(&self.env));
        let names = specs.iter().map(|s| s.name.clone()).collect();
        let baseline = self.meta.baseline.clone().unwrap_or_default();
        let mut req = LlmRequest::new(self.model.route.model.clone(), messages);
        let base = self.base_prompt(names);
        // Model logs: how system block 2 was put together (memory, env, files, …).
        let mut sections = vec![genie_providers::PromptSection {
            key: "system".into(),
            text: base.clone(),
        }];
        sections.extend(
            baseline
                .sources
                .iter()
                .map(|s| genie_providers::PromptSection {
                    key: s.key.clone(),
                    text: s.text.clone(),
                }),
        );
        req.log = Some(genie_providers::CallTag {
            sections,
            ..self.call_tag("turn")
        });
        req.system = vec![
            TextPart {
                text: base,
                ..TextPart::default()
            },
            TextPart {
                text: baseline.render(),
                ..TextPart::default()
            },
        ];
        req.tools = specs
            .into_iter()
            .map(|s| ToolDef {
                name: s.name,
                description: s.description,
                input_schema: s.input_schema,
                cache: None,
            })
            .collect();
        req.tool_choice = if final_step {
            ToolChoice::None
        } else {
            ToolChoice::Auto
        };
        req.effort = self.settings.effort.as_deref().and_then(parse_effort);
        if let Some(policy) = &self.rt.web_search
            && !final_step
        {
            use genie_providers::model::ProtocolKind as P;
            use genie_tools::web::search::NativeSearchInput;
            use genie_tools::web::{NativeSearch, SearchProtocol, native_search};
            let protocol = match self.model.route.protocol.kind() {
                P::AnthropicMessages => SearchProtocol::AnthropicMessages,
                P::OpenaiResponses => SearchProtocol::OpenAiResponses,
                P::Gemini => SearchProtocol::Gemini,
                _ => SearchProtocol::Other,
            };
            if let NativeSearch::Declare {
                allowed_domains,
                blocked_domains,
                max_uses,
            } = native_search(&NativeSearchInput {
                protocol,
                model_supports: self.model.route.model.web_search_native,
                global_toggle: self.rt.capability("webSearch", true),
                chat_toggle: !self.settings.web_search_off,
                policy,
                max_uses: genie_tools::web::search::DEFAULT_MAX_USES,
            }) && !req.tools.iter().any(|t| t.name == "web_search")
            {
                req.server_tools.web_search = Some(genie_providers::model::WebSearchConfig {
                    allowed_domains,
                    blocked_domains,
                    max_uses,
                });
            }
        }
        // Provider-hosted code execution (D35): the chat toggle, the global toggle /
        // policy and a model that supports it.
        if !final_step
            && self.model.route.model.code_execution_native
            && self.rt.code_execution_on(&self.settings)
        {
            req.server_tools.code_execution = true;
        }
        req.baseline_long_ttl = baseline.has_project_knowledge();
        req.prompt_cache_key = Some(self.sid.clone());
        req.wire_records = self.rt.conversation.wire_records(&self.sid);

        let fixed: u64 = req
            .system
            .iter()
            .map(|s| estimate_text(&s.text))
            .sum::<u64>()
            + req
                .tools
                .iter()
                .map(|t| estimate_text(&t.description) + estimate_text(&t.input_schema.to_string()))
                .sum::<u64>();
        // Measured usage from the last same-model step + estimate for what followed (t11).
        let estimate = match &self.meta.measured {
            Some((key, tokens, n)) if *key == self.model.key() && *n <= path.len() => {
                tokens
                    + path[*n..]
                        .iter()
                        .map(|m| estimate_message(&m.message))
                        .sum::<u64>()
            }
            _ => fixed + estimate_messages(&req.messages),
        };
        // `max_tokens` fitted to the remaining room.
        let cap = u64::from(self.model.route.model.max_output.unwrap_or(8_192));
        let room = self.model.context_window().saturating_sub(estimate);
        if room < cap {
            req.max_output_tokens = Some(u32::try_from(room.max(1_024)).unwrap_or(u32::MAX));
        }
        Ok((req, estimate))
    }

    fn origin(&self) -> Origin {
        let r = &self.model.route;
        Origin {
            provider: r.provider.clone(),
            model: r.model.wire_id.clone(),
            protocol: r.protocol.kind(),
            account: r.account,
        }
    }

    fn dispatch(&self, call: &ToolCall, final_step: bool) -> Call {
        let immediate = |e: ToolError| Call {
            call: call.clone(),
            started: None,
            task: None,
            immediate: Some(e),
        };
        if final_step {
            return immediate(ToolError::Failed {
                message: "tools are disabled for this step".into(),
                may_have_run: false,
            });
        }
        let Some(tool) = self.registry.resolve(&call.name) else {
            let names: Vec<String> = self
                .registry
                .specs(&self.env)
                .into_iter()
                .map(|s| s.name)
                .collect();
            return immediate(ToolError::invalid_input(vec![format!(
                "unknown tool `{}`; available: {}",
                call.name,
                names.join(", ")
            )]));
        };
        if !tool.availability(&self.env).is_available() {
            return immediate(ToolError::Failed {
                message: format!("`{}` is not available in this session", tool.name()),
                may_have_run: false,
            });
        }
        let name = tool.name().to_string();
        let kind = tool.kind();
        let started = Started::new(self.turn.clone(), call.id.0.clone(), name.clone(), kind);
        if !tool.authorizes() {
            started.mark(None);
        }
        let scope = self.turn.scope().child("tool");
        let call_hooks = self.hooks.as_ref().map(|h| h.call(&name));
        let ctx = ToolCtx {
            env: self.env.clone(),
            turn_id: self.turn.turn_id.clone(),
            call_id: call.id.0.clone(),
            tool_name: name.clone(),
            cancel: scope.token().clone(),
            detach: self.turn.detach_token(&call.id.0),
            permissions: Arc::new(CallGate {
                turn: self.turn.clone(),
                authorizer: self.rt.authorizer.clone(),
                tool: name,
                kind,
                mode: self.settings.mode,
                settings: self.rt.settings.clone(),
                agent_mode: self.agent.as_ref().and_then(|a| a.permission_mode),
                started: started.clone(),
                taint: self.taint.clone(),
                hooks: call_hooks.clone(),
            }),
            events: Arc::new(TurnEvents(self.turn.clone())),
        };
        let input = call.input.clone();
        let token = scope.token().clone();
        let cp = self
            .step_cp
            .clone()
            .filter(|_| crate::runtime::checkpoint::StepCheckpoint::captures(tool.name()));
        let started2 = started.clone();
        // Calls that change things run one at a time, in the order the model wrote them
        // (ticket 45): a step's commands often depend on each other ("check the port, then
        // start the server"), and parallel calls also put several approval prompts up at
        // once. Read-only calls still run in parallel.
        let gate = (kind == genie_tools::ToolKind::Mutating).then(|| {
            let (done, next) = tokio::sync::oneshot::channel::<bool>();
            let prev = self
                .serial
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .replace(next);
            (prev, done)
        });
        let task = scope.spawn(async move {
            let (prev, done) = match gate {
                Some((p, d)) => (p, Some(d)),
                None => (None, None),
            };
            let run = async {
                if let Some(prev) = prev
                    && matches!(prev.await, Ok(false))
                {
                    return (
                        Err(genie_tools::ToolError::Failed {
                            message: SKIPPED_AFTER_DECLINE.into(),
                            may_have_run: false,
                        }),
                        false,
                    );
                }
                if let Some(cp) = cp {
                    cp.before().await;
                }
                let r =
                    crate::runtime::hooks::run_tool(tool, input, ctx, call_hooks, started2).await;
                let go_on = !matches!(r, Err(genie_tools::ToolError::Declined { .. }));
                (r, go_on)
            };
            let (r, go_on) = tokio::select! {
                x = run => x,
                () = token.cancelled() => (Err(genie_tools::ToolError::Cancelled), false),
            };
            if let Some(done) = done {
                let _ = done.send(go_on);
            }
            r
        });
        Call {
            call: call.clone(),
            started: Some(started),
            task: Some(task),
            immediate: None,
        }
    }

    fn end_part(&self, msg_id: &str, ordinal: u32, part: &Part) -> Result<(), TurnError> {
        self.publish(SessionEvent::PartEnded(PartEnded {
            part_id: part_id(msg_id, ordinal as usize),
            part: wire::wire_part(part_id(msg_id, ordinal as usize), part, None),
        }))
    }

    fn start_part(&self, msg_id: &str, ordinal: u32, kind: PartKind) -> Result<(), TurnError> {
        self.publish(SessionEvent::PartStarted(PartStarted {
            message_id: msg_id.to_string(),
            part_id: part_id(msg_id, ordinal as usize),
            kind,
        }))
    }

    /// One provider call with its tool calls (06 §1).
    async fn step(
        &mut self,
        n: u32,
        final_step: bool,
        mut req: LlmRequest,
    ) -> Result<StepResult, TurnError> {
        if let Some(tag) = req.log.as_mut() {
            tag.step = Some(n);
        }
        let msg_id = new_id("msg");
        *self.serial.get_mut().unwrap_or_else(|e| e.into_inner()) = None;
        let route = &self.model.route;
        self.publish(SessionEvent::StepStarted(StepStarted {
            step: n,
            model: self.settings.model.clone(),
            route: format!("{}/{}", route.provider, route.protocol.kind().as_str()),
        }))?;
        self.step_cp = match &self.rt.checkpoints {
            Some(c) if !final_step => c.step(&self.sid, &self.settings, &self.turn.turn_id).await,
            _ => None,
        };
        let step_scope = self.turn.scope().child("step");
        let mut stream = self
            .model
            .client
            .stream(route, req, step_scope.token().clone());

        let mut open: BTreeMap<u32, Open> = BTreeMap::new();
        let mut done: BTreeMap<u32, Part> = BTreeMap::new();
        let mut calls: Vec<Call> = vec![];
        let mut usage = Usage::default();
        let mut finish = FinishReason::Unknown;
        let mut wire_records: Vec<WireRecord> = vec![];
        let mut failure: Option<ProviderError> = None;

        loop {
            let item = tokio::select! {
                i = stream.next() => i,
                () = self.turn.token().cancelled() => {
                    failure = Some(ProviderError::cancelled());
                    break;
                }
            };
            let Some(item) = item else { break };
            let ev = match item {
                Ok(ev) => ev,
                Err(e) => {
                    failure = Some(e);
                    break;
                }
            };
            match ev {
                StreamEvent::TextStart { part } | StreamEvent::ReasoningStart { part } => {
                    let kind = if matches!(ev, StreamEvent::TextStart { .. }) {
                        PartKind::Text
                    } else {
                        PartKind::Reasoning
                    };
                    self.start_part(&msg_id, part, kind)?;
                    open.insert(
                        part,
                        Open {
                            ordinal: part,
                            kind,
                            text: String::new(),
                            citations: vec![],
                        },
                    );
                }
                StreamEvent::TextDelta { part, delta }
                | StreamEvent::ReasoningDelta { part, delta } => {
                    if let Some(o) = open.get_mut(&part) {
                        o.text.push_str(&delta);
                        self.turn
                            .emit_part_delta(part_id(&msg_id, o.ordinal as usize), delta);
                    }
                }
                StreamEvent::Citation { part, citation } => {
                    if let Some(o) = open.get_mut(&part) {
                        o.citations.push(citation);
                    }
                }
                StreamEvent::TextEnd {
                    part,
                    citations,
                    opaque,
                } => {
                    let o = open.remove(&part);
                    let mut cites = o.as_ref().map(|o| o.citations.clone()).unwrap_or_default();
                    cites.extend(citations);
                    let p = Part::Text(TextPart {
                        text: o.map(|o| o.text).unwrap_or_default(),
                        citations: cites,
                        cache: None,
                        opaque,
                    });
                    self.end_part(&msg_id, part, &p)?;
                    done.insert(part, p);
                }
                StreamEvent::ReasoningEnd {
                    part,
                    final_text,
                    opaque,
                } => {
                    let o = open.remove(&part);
                    let text = final_text.unwrap_or_else(|| o.map(|o| o.text).unwrap_or_default());
                    let p = Part::Reasoning(ReasoningPart {
                        redacted: text.is_empty() && opaque.is_some(),
                        text,
                        opaque,
                    });
                    self.end_part(&msg_id, part, &p)?;
                    done.insert(part, p);
                }
                StreamEvent::ToolInputStart { part, .. } => {
                    self.start_part(&msg_id, part, PartKind::ToolCall)?;
                    open.insert(
                        part,
                        Open {
                            ordinal: part,
                            kind: PartKind::ToolCall,
                            text: String::new(),
                            citations: vec![],
                        },
                    );
                }
                StreamEvent::ToolInputDelta {
                    part,
                    json_fragment,
                } => {
                    if let Some(o) = open.get_mut(&part) {
                        o.text.push_str(&json_fragment);
                        self.turn
                            .publish_ephemeral(SessionEvent::PartDelta(PartDelta {
                                part_id: part_id(&msg_id, o.ordinal as usize),
                                text: None,
                                json: Some(json_fragment),
                            }));
                    }
                }
                StreamEvent::ToolInputEnd { part, call } => {
                    open.remove(&part);
                    let p = Part::ToolCall(call.clone());
                    self.end_part(&msg_id, part, &p)?;
                    done.insert(part, p);
                    if !call.provider_executed {
                        // D20: dispatch as soon as the input is complete.
                        calls.push(self.dispatch(&call, final_step));
                    }
                }
                StreamEvent::ToolInputError {
                    part,
                    call_id,
                    raw,
                    error,
                } => {
                    let name = open
                        .remove(&part)
                        .map(|_| String::new())
                        .unwrap_or_default();
                    let call = ToolCall {
                        id: call_id,
                        name,
                        input: json!({}),
                        provider_executed: false,
                        opaque: None,
                    };
                    let p = Part::ToolCall(call.clone());
                    self.end_part(&msg_id, part, &p)?;
                    done.insert(part, p);
                    tracing::debug!(%raw, "unparseable tool input");
                    calls.push(Call {
                        call,
                        started: None,
                        task: None,
                        immediate: Some(ToolError::invalid_input(vec![format!(
                            "the tool input was not valid JSON: {error}"
                        )])),
                    });
                }
                StreamEvent::ProviderToolResult { part, result } => {
                    let p = Part::ToolResult(result);
                    self.start_part(&msg_id, part, PartKind::ToolResult)?;
                    self.end_part(&msg_id, part, &p)?;
                    done.insert(part, p);
                }
                StreamEvent::OpaqueBlock { part, value } => {
                    done.insert(part, value);
                }
                StreamEvent::StepFinish {
                    reason, usage: u, ..
                } => {
                    finish = reason;
                    usage = u;
                }
                StreamEvent::Finish { reason, usage: u } => {
                    if finish == FinishReason::Unknown {
                        finish = reason;
                    }
                    if usage == Usage::default() {
                        usage = u;
                    }
                }
                StreamEvent::RetryScheduled {
                    attempt,
                    delay_ms,
                    kind,
                    ..
                } => {
                    self.publish(SessionEvent::RetryScheduled(RetryScheduled {
                        attempt,
                        after_ms: delay_ms,
                        error_class: error_class(&kind),
                    }))?;
                    self.turn
                        .publish_ephemeral(SessionEvent::Status(StatusEvent {
                            state: LiveStatus::Running,
                            activity: Some(Activity::Retrying),
                        }));
                }
                StreamEvent::WireRecorded { records } => wire_records.extend(records),
                StreamEvent::ModelSwitched { from, to } => {
                    tracing::info!(%from, %to, "provider switched model");
                }
                StreamEvent::Warning { message } => tracing::debug!(%message, "provider warning"),
                StreamEvent::StepStart { .. } | StreamEvent::Raw { .. } => {}
            }
        }
        drop(stream);
        if !wire_records.is_empty() {
            self.rt
                .conversation
                .add_wire_records(&self.sid, wire_records);
        }

        let overflow = failure
            .as_ref()
            .is_some_and(|e| e.kind == ErrorKind::ContextOverflow);
        let cancelled = self.turn.token().is_cancelled()
            || failure
                .as_ref()
                .is_some_and(|e| e.kind == ErrorKind::Cancelled);
        if failure.is_some() {
            // Settle partial text: it stays visible and in history (01 §5.3).
            for (idx, o) in std::mem::take(&mut open) {
                let p = match o.kind {
                    PartKind::Text if !o.text.is_empty() => Part::text(o.text),
                    PartKind::Reasoning if !o.text.is_empty() => Part::Reasoning(ReasoningPart {
                        text: o.text,
                        redacted: false,
                        opaque: None,
                    }),
                    _ => continue,
                };
                self.end_part(&msg_id, idx, &p)?;
                done.insert(idx, p);
            }
            if !cancelled {
                // Don't leave tools running for a failed step.
                for c in &calls {
                    if let Some(t) = &c.task {
                        t.abort();
                    }
                }
            }
        }

        let mut user_stopped = false;
        // Join every call; results in emitted order.
        let tool_msg = new_id("msg");
        let mut results: Vec<Part> = vec![];
        let mut ended: Vec<ToolEnded> = vec![];
        for (i, c) in calls.into_iter().enumerate() {
            let mut was_cancelled = cancelled;
            let outcome = match (c.immediate, c.task) {
                (Some(e), _) => Err(e),
                (None, Some(t)) => match t.await {
                    Ok(Ok(o)) => Ok(o),
                    Ok(Err(genie_tools::ToolError::Cancelled)) | Err(_) => {
                        was_cancelled = true;
                        Err(ToolError::Failed {
                            message: "the call was cancelled".into(),
                            may_have_run: true,
                        })
                    }
                    Ok(Err(e)) => Err(ToolError::from(e)),
                },
                (None, None) => Err(ToolError::Failed {
                    message: "not run".into(),
                    may_have_run: false,
                }),
            };
            let stopped_here = c.started.as_ref().is_some_and(|s| s.stop_requested());
            user_stopped |= stopped_here;
            if let Some(s) = &c.started
                && !s.is_set()
                && outcome.is_ok()
            {
                s.mark(None);
            }
            let mut error_info = None;
            let (content, is_error, oc, spill_ref) = match outcome {
                Ok(o) => {
                    if let Some(s) = &c.started
                        && let Some(src) = self.rt.taint_source(&s.name, s.kind)
                    {
                        let mut t = self.taint.lock().unwrap_or_else(|e| e.into_inner());
                        if t.is_none() {
                            *t = Some(src);
                        }
                    }
                    let lim = apply_limits(
                        o.to_text(),
                        self.env.output_limits,
                        self.env.services.spill.as_deref(),
                        &self.sid,
                    );
                    (lim.text, false, ToolOutcome::Ok, lim.spill_ref)
                }
                Err(e) => {
                    let oc = match &e {
                        ToolError::Declined { .. } => ToolOutcome::Declined,
                        ToolError::Blocked { .. } => ToolOutcome::Blocked,
                        _ if was_cancelled => ToolOutcome::Cancelled,
                        _ => ToolOutcome::Error,
                    };
                    let mut text = e.model_text();
                    if stopped_here {
                        text = "The user declined this tool call. Stop what you are doing and \
                                wait for the user to tell you how to proceed."
                            .into();
                    }
                    if let ToolError::Blocked { origin, .. } = &e {
                        let info =
                            c.started
                                .as_ref()
                                .and_then(|s| s.blocked())
                                .unwrap_or_else(|| genie_protocol::event::ErrorInfo {
                                    code: match origin {
                                        crate::error::BlockSource::Policy => {
                                            "policy_blocked".into()
                                        }
                                        crate::error::BlockSource::Rule => e.code().into(),
                                    },
                                    message: text.clone(),
                                    link: None,
                                });
                        text = format!("{}.", info.message.trim_end_matches('.'));
                        error_info = Some(info);
                    }
                    (text, true, oc, None)
                }
            };
            let pid = part_id(&tool_msg, i);
            let p = Part::ToolResult(ToolResult {
                call_id: c.call.id.clone(),
                content: ToolOutput::Text(content),
                is_error,
                cache: None,
                opaque: None,
            });
            self.publish(SessionEvent::PartStarted(PartStarted {
                message_id: tool_msg.clone(),
                part_id: pid.clone(),
                kind: PartKind::ToolResult,
            }))?;
            self.publish(SessionEvent::PartEnded(PartEnded {
                part_id: pid.clone(),
                part: wire::wire_part(pid.clone(), &p, spill_ref.clone()),
            }))?;
            if oc == ToolOutcome::Ok {
                self.verify.saw(&c.call.name);
            }
            ended.push(ToolEnded {
                call_id: c.call.id.0.clone(),
                outcome: oc,
                result_part_id: pid,
                spill_ref,
                error: error_info,
            });
            results.push(p);
        }
        for e in ended {
            self.publish(SessionEvent::ToolEnded(e))?;
        }
        if let Some(cp) = self.step_cp.take()
            && let Some(ev) = cp.finish(&msg_id).await
        {
            self.publish(SessionEvent::CheckpointCreated(ev))?;
        }

        let client_calls = !results.is_empty();
        let done_empty = done.is_empty();
        if !done.is_empty() {
            let mut m = Message::new(
                msg_id.clone(),
                Role::Assistant,
                done.into_values().collect(),
            );
            m.origin = Some(self.origin());
            self.append(m, MsgKind::Normal)?;
        }
        if client_calls {
            self.append(
                Message {
                    id: MessageId::new(tool_msg),
                    role: Role::Tool,
                    parts: results,
                    origin: None,
                },
                MsgKind::Normal,
            )?;
        }

        let step_finish = if cancelled {
            StepFinish::Cancelled
        } else if failure.is_some() {
            StepFinish::Error
        } else {
            wire::step_finish(finish)
        };
        let usage_msg = (!done_empty).then(|| msg_id.clone());
        self.account(&usage, "chat", step_finish, usage_msg)?;
        if failure.is_none() {
            let path_len = self.rt.conversation.path(&self.sid)?.len();
            let measured = usage
                .context_tokens
                .unwrap_or(usage.input_total + usage.output_total);
            if measured > 0 {
                self.meta.measured = Some((self.model.key(), measured, path_len));
            }
        }
        match failure {
            None => Ok(StepResult::Done {
                finish,
                client_calls,
                user_stopped,
            }),
            Some(_) if cancelled => Err(TurnError::Cancelled),
            Some(_) if overflow => Ok(StepResult::Overflow),
            Some(e) => Err(provider_err(&e)),
        }
    }

    /// `step.ended` + usage line + `usage.updated` (06 §1, D34).
    fn account(
        &mut self,
        u: &Usage,
        kind: &'static str,
        finish: StepFinish,
        message_id: Option<String>,
    ) -> Result<(), TurnError> {
        let usd = cost(self.model.pricing.as_ref(), u);
        if kind == "chat" {
            self.publish(SessionEvent::StepEnded(StepEnded {
                finish,
                usage: wire::usage(u),
                cost: Cost { usd },
            }))?;
        }
        if *u != Usage::default() {
            self.rt.conversation.record_usage(
                &self.sid,
                &UsageLine {
                    kind,
                    provider: self.model.route.provider.0.clone(),
                    model: self.settings.model.clone(),
                    project_id: self.settings.project_id.clone(),
                    usage: *u,
                    cost_usd: usd,
                    message_id,
                },
            )?;
        }
        let t = &mut self.meta.totals;
        t.input += u.input_total;
        t.output += u.output_total;
        t.cache_read += u.cache_read;
        t.cache_write += u.cache_write_5m + u.cache_write_1h;
        t.reasoning += u.reasoning.unwrap_or(0);
        t.cost_usd += usd;
        let totals = genie_protocol::common::Usage {
            input_tokens: t.input,
            output_tokens: t.output,
            cache_read_tokens: t.cache_read,
            cache_write_tokens: t.cache_write,
            reasoning_tokens: t.reasoning,
        };
        let context = u
            .context_tokens
            .or_else(|| self.meta.measured.as_ref().map(|m| m.1))
            .unwrap_or(0);
        self.turn
            .publish_ephemeral(SessionEvent::UsageUpdated(UsageUpdated {
                session: totals,
                cost: Cost { usd: t.cost_usd },
                context_tokens: context,
                context_window: self.model.context_window(),
            }));
        Ok(())
    }

    /// A one-shot call without tools; returns the text and usage.
    /// Model logs: who is making a call.
    fn call_tag(&self, purpose: &str) -> genie_providers::CallTag {
        genie_providers::CallTag {
            session_id: Some(self.sid.clone()),
            turn_id: Some(self.turn.turn_id.clone()),
            step: None,
            purpose: purpose.into(),
            sections: vec![],
        }
    }

    async fn one_shot(
        &self,
        model: &ResolvedModel,
        req: LlmRequest,
    ) -> Result<(String, Usage), ProviderError> {
        let scope = self.turn.scope().child("step");
        let mut s = model
            .client
            .stream(&model.route, req, scope.token().clone());
        let mut text = String::new();
        let mut usage = Usage::default();
        loop {
            let next = tokio::select! {
                n = s.next() => n,
                () = self.turn.token().cancelled() => return Err(ProviderError::cancelled()),
            };
            match next {
                None => break,
                Some(Err(e)) => return Err(e),
                Some(Ok(StreamEvent::TextDelta { delta, .. })) => text.push_str(&delta),
                Some(Ok(StreamEvent::StepFinish { usage: u, .. })) => usage = u,
                Some(Ok(StreamEvent::Finish { usage: u, .. })) if usage == Usage::default() => {
                    usage = u;
                }
                Some(Ok(_)) => {}
            }
        }
        Ok((text, usage))
    }

    /// Compaction (06 §3): our summary with the same model and cached prefix.
    async fn compact(
        &mut self,
        trigger: &str,
        focus: Option<&str>,
        tail_scale: f64,
    ) -> Result<(), TurnError> {
        if let Some(h) = self.hooks.clone() {
            h.compact(true, trigger).await;
        }
        self.turn.set_compacting(true);
        let r = self.compact_inner(trigger, focus, tail_scale).await;
        self.turn.set_compacting(false);
        if r.is_ok()
            && let Some(h) = self.hooks.clone()
        {
            h.compact(false, trigger).await;
        }
        r
    }

    async fn compact_inner(
        &mut self,
        trigger: &str,
        focus: Option<&str>,
        tail_scale: f64,
    ) -> Result<(), TurnError> {
        let path = self.rt.conversation.path(&self.sid)?;
        let history = effective_history(&path, &self.meta);
        if history.len() < 2 {
            return Ok(());
        }
        let tokens_before = history
            .iter()
            .map(|m| estimate_message(&m.message))
            .sum::<u64>();
        // Kept tail: whole messages, never starting at a tool result (06 §3).
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let budget = (self.rt.cfg.compaction_tail_tokens as f64 * tail_scale) as u64;
        let mut cut = history.len();
        let mut tail = 0u64;
        let mut fallback = None;
        for k in (1..history.len()).rev() {
            tail += estimate_message(&history[k].message);
            let valid = history[k].message.role != Role::Tool;
            if valid && fallback.is_none() {
                fallback = Some(k);
            }
            if tail > budget {
                break;
            }
            if valid {
                cut = k;
            }
        }
        if cut == history.len()
            && let Some(f) = fallback
            && trigger != "manual"
        {
            // Even the newest message is bigger than the budget: keep it anyway so the
            // turn can continue (the summary covers the rest).
            cut = f;
        }
        // The user's newest message must survive (ticket 42): mid-turn, the tool calls and
        // results after it can outgrow the tail budget, and summarising the request made
        // the model go back to the previous goal. Keep it verbatim when the tail from it
        // fits in half the threshold; otherwise quote it in the summary instruction.
        let last_user = history
            .iter()
            .rposition(|m| m.kind == MsgKind::Normal && m.message.role == Role::User);
        let mut request = None;
        if trigger != "manual"
            && let Some(u) = last_user
            && u < cut
        {
            let from_user: u64 = history[u..]
                .iter()
                .map(|m| estimate_message(&m.message))
                .sum();
            let room =
                compaction_threshold(self.model.context_window(), self.rt.cfg.compaction_buffer)
                    / 2;
            if u > 0 && from_user <= room {
                cut = u;
            } else {
                request = Some(clip_chars(&message_text(&history[u].message), 4_000));
            }
        }
        let kept_from = history.get(cut).map(|m| m.id().to_string());
        let to_summarise: Vec<StoredMessage> = history[..cut].to_vec();
        let protocol = self.model.route.protocol.kind();
        let mut messages = lower_updates(to_summarise, protocol, &self.model.route.compat);
        messages.push(Message::new(
            new_id("msg"),
            Role::User,
            vec![Part::text(prompts::compaction_prompt_with(
                focus,
                request.as_deref(),
            ))],
        ));
        let (mut req, _) = self.assemble(false)?;
        req.messages = messages;
        req.tool_choice = ToolChoice::None;
        req.wire_records = self.rt.conversation.wire_records(&self.sid);
        req.max_output_tokens = None;
        if let Some(tag) = req.log.as_mut() {
            tag.purpose = "compact".into();
        }

        let mut summary = None;
        let mut used = Usage::default();
        for _attempt in 0..2 {
            match self.one_shot(&self.model, req.clone()).await {
                Ok((text, u)) => {
                    used.non_cached_input += u.non_cached_input;
                    used.cache_read += u.cache_read;
                    used.cache_write_5m += u.cache_write_5m;
                    used.cache_write_1h += u.cache_write_1h;
                    used.output_total += u.output_total;
                    let ok = prompts::summary_follows_template(&text);
                    if !text.trim().is_empty() {
                        summary = Some(text);
                    }
                    if ok {
                        break;
                    }
                }
                Err(e) if e.kind == ErrorKind::Cancelled => return Err(TurnError::Cancelled),
                Err(e) => {
                    tracing::warn!(error = %e, "compaction call failed");
                    return Err(TurnError::CompactionFailed);
                }
            }
        }
        let used = used.finalize();
        let Some(summary) = summary else {
            return Err(TurnError::CompactionFailed);
        };
        let comp_id = new_id("msg");
        let part = Part::Compaction(CompactionPart {
            summary: Some(summary.trim().to_string()),
            opaque: None,
        });
        self.start_part(&comp_id, 0, PartKind::Compaction)?;
        self.end_part(&comp_id, 0, &part)?;
        self.append(
            Message::new(comp_id.clone(), Role::User, vec![part]),
            MsgKind::Compaction,
        )?;
        self.meta.compactions.insert(comp_id.clone(), kept_from);
        // Rebuilt baseline from current sources (§2.2).
        let version = self.meta.baseline.as_ref().map_or(1, |b| b.version + 1);
        let mut sources = self.rt.instructions.sources(&self.sid, &self.settings);
        sources.extend(
            self.rt
                .instructions
                .after_compaction(&self.sid, &self.settings),
        );
        self.meta.baseline = Some(FrozenBaseline::freeze(sources, version));
        self.meta.measured = None;
        let path = self.rt.conversation.path(&self.sid)?;
        let tokens_after = effective_history(&path, &self.meta)
            .iter()
            .map(|m| estimate_message(&m.message))
            .sum::<u64>();
        self.publish(SessionEvent::SessionCompacted(SessionCompacted {
            compaction_message_id: comp_id,
            trigger: trigger.to_string(),
            tokens_before,
            tokens_after,
            native: false,
        }))?;
        self.account(&used, "compaction", StepFinish::Stop, None)?;
        self.save_meta()?;
        Ok(())
    }
}

/// The first-reply title (D27), generated after the turn has settled.
struct TitleJob {
    rt: Arc<AgentRuntime>,
    turn: Arc<TurnCtx>,
    sid: String,
    settings: SessionSettings,
}

impl TitleJob {
    /// A 3–6 word title from the small model after the first reply (D27).
    async fn run(self, token: tokio_util::sync::CancellationToken) {
        let Ok(model) = self.rt.models.small_model(&self.settings.model) else {
            return;
        };
        let Ok(path) = self.rt.conversation.path(&self.sid) else {
            return;
        };
        let text_of = |role: Role| {
            path.iter()
                .find(|m| m.message.role == role && m.kind == MsgKind::Normal)
                .map(|m| {
                    m.message
                        .parts
                        .iter()
                        .filter_map(|p| match p {
                            Part::Text(t) => Some(t.text.as_str()),
                            _ => None,
                        })
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default()
        };
        let clip = |s: String| s.chars().take(2_000).collect::<String>();
        let prompt = format!(
            "{}\n\n<conversation>\nUser: {}\nAssistant: {}\n</conversation>",
            fragments::TITLE.trim_end(),
            clip(text_of(Role::User)),
            clip(text_of(Role::Assistant))
        );
        let mut req = LlmRequest::new(
            model.route.model.clone(),
            vec![Message::user_text(new_id("msg"), prompt)],
        );
        req.max_output_tokens = Some(64);
        req.tool_choice = ToolChoice::None;
        req.log = Some(genie_providers::CallTag {
            session_id: Some(self.sid.clone()),
            turn_id: Some(self.turn.turn_id.clone()),
            step: None,
            purpose: "title".into(),
            sections: vec![],
        });
        let (text, usage) = match title_one_shot(&model, req, token).await {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(error = %e, session = %self.sid, "title generation failed");
                return;
            }
        };
        let title: String = text
            .lines()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("")
            .trim()
            .trim_matches(|c| c == '"' || c == '\'' || c == '`')
            .trim_end_matches(['.', '!', '?', ':', ';'])
            .chars()
            .take(80)
            .collect();
        if title.is_empty() {
            return;
        }
        let usd = cost(model.pricing.as_ref(), &usage);
        if let Err(e) = self.rt.conversation.record_usage(
            &self.sid,
            &UsageLine {
                kind: "title",
                provider: model.route.provider.0.clone(),
                model: model.route.model.catalog_id.clone(),
                project_id: self.settings.project_id.clone(),
                usage,
                cost_usd: usd,
                message_id: None,
            },
        ) {
            tracing::error!(incident_id = %e.incident_id, "title usage not recorded");
        }
        self.rt.settings.set_title(&self.sid, &title);
        if let Err(e) = self
            .turn
            .publish(SessionEvent::SessionUpdated(SessionUpdated {
                title: Some(title),
                ..SessionUpdated::default()
            }))
        {
            tracing::error!(error = %e, "publish title failed");
        }
    }
}

/// One non-streaming-to-the-UI model call for the title, cancelled by `token`.
async fn title_one_shot(
    model: &ResolvedModel,
    req: LlmRequest,
    token: tokio_util::sync::CancellationToken,
) -> Result<(String, Usage), ProviderError> {
    let mut s = model.client.stream(&model.route, req, token.clone());
    let mut text = String::new();
    let mut usage = Usage::default();
    loop {
        let next = tokio::select! {
            n = s.next() => n,
            () = token.cancelled() => return Err(ProviderError::cancelled()),
        };
        match next {
            None => break,
            Some(Err(e)) => return Err(e),
            Some(Ok(StreamEvent::TextDelta { delta, .. })) => text.push_str(&delta),
            Some(Ok(StreamEvent::StepFinish { usage: u, .. })) => usage = u,
            Some(Ok(StreamEvent::Finish { usage: u, .. })) if usage == Usage::default() => {
                usage = u;
            }
            Some(Ok(_)) => {}
        }
    }
    Ok((text, usage))
}
