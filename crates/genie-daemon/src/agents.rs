//! Daemon glue for agents, subagents and hooks (06 §11–12): child sessions in the
//! session registry, `session.interrupt {stop_subagents}`, `session.end` hooks.

use std::sync::Arc;

use genie_core::TaskScope;
use genie_core::runtime::subagents::ChildRegistrar;
use genie_core::runtime::{AgentRuntime, SessionSettings, SettingsSource};
use genie_protocol::api::session::CreateParams;

use crate::registry::{Extra, Registry};

/// Subagent sessions live in the registry (with `parent_session_id`) so permissions, the
/// shell and MCP see their settings, but they are not listed: the parent's agent map shows
/// them (`session.get` `subagents`).
impl ChildRegistrar for Registry {
    fn register(&self, child_id: &str, parent_id: &str, s: &SessionSettings) {
        let p = CreateParams {
            kind: s.kind,
            project_id: s.project_id.clone(),
            model: s.model.clone(),
            effort: s.effort.clone(),
            agent: s.agent.clone(),
            mode: Some(s.mode),
            incognito: s.incognito,
            ..Default::default()
        };
        let extra = Extra {
            workspace: s.workspace.clone(),
            overlay: s.overlay.clone(),
            worktree_name: None,
            headless: s.headless,
            // A subagent's commands run with the same variables as its parent's.
            env: s.env.clone(),
            setup_ran: false,
        };
        self.create_with(child_id, &p, Some(parent_id.to_string()), extra);
        if let Some(t) = &s.title {
            self.set_title(child_id, t);
        }
    }

    fn unregister(&self, child_id: &str) {
        self.remove(child_id);
    }
}

/// `session.interrupt {stop_subagents: true}`: stop the session's running children too.
pub fn stop_subagents(rt: Option<&Arc<AgentRuntime>>, session_id: &str) -> usize {
    // Stop also ends the session's background shell jobs (06 §13.1).
    if let Some(sh) = rt.and_then(|r| r.shell.as_ref()) {
        let n = sh.kill_session_jobs(session_id);
        if n > 0 {
            tracing::info!(session_id, jobs = n, "background jobs killed on stop");
        }
    }
    rt.and_then(|r| r.subagents.as_ref())
        .map_or(0, |h| h.stop_children(session_id))
}

/// `session.interrupt` on a subagent session: stop that child for good (the agent panel's
/// ■; no report reaches the parent). `None` when the session isn't a subagent.
pub fn stop_subagent(rt: Option<&Arc<AgentRuntime>>, child_id: &str) -> Option<bool> {
    rt.and_then(|r| r.subagents.as_ref())
        .and_then(|h| h.stop_child(child_id))
}

/// Running subagents of `session_id` for `session.get`.
pub fn subagents_of(
    rt: Option<&Arc<AgentRuntime>>,
    session_id: &str,
) -> Vec<genie_protocol::api::session::SubagentSummary> {
    rt.and_then(|r| r.subagents.as_ref())
        .map(|h| h.snapshot(session_id))
        .unwrap_or_default()
}

/// `session.delete`: run `session.end` hooks (read-only; recorded in the audit log) with
/// the settings captured before the session was removed.
pub fn session_end(
    rt: Option<&Arc<AgentRuntime>>,
    session_id: &str,
    settings: Option<SessionSettings>,
    scope: &TaskScope,
) {
    let (Some(rt), Some(s)) = (rt, settings) else {
        return;
    };
    if let Some(h) = &rt.hooks {
        h.session_end(session_id, &s, scope);
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;
    use genie_protocol::api::session::ListParams;
    use std::sync::Mutex;

    #[test]
    fn child_sessions_are_registered_but_not_listed() {
        let reg = Registry::default();
        let seen: Arc<Mutex<Vec<String>>> = Arc::default();
        let s2 = seen.clone();
        reg.set_listener(Arc::new(move |_, s| {
            s2.lock().unwrap().push(s.session_id.clone());
        }));
        let settings = SessionSettings {
            model: "m".into(),
            title: Some("Do the work".into()),
            ..SessionSettings::default()
        };
        reg.register("ses_child", "ses_parent", &settings);
        assert_eq!(
            reg.get("ses_child").unwrap().parent_session_id.as_deref(),
            Some("ses_parent")
        );
        assert!(reg.is_child("ses_child"));
        // Off the session list, but still found when looking for an ask's owner.
        assert!(reg.list(&ListParams::default()).is_empty());
        assert_eq!(reg.all_summaries().len(), 1);
        reg.unregister("ses_child");
        assert!(reg.get("ses_child").is_none());
        assert!(seen.lock().unwrap().is_empty());
    }
}
