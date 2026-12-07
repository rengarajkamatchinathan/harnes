//! Subagents (06 §11, D47) end to end against cassettes: the real engine, session actors,
//! bus, executor and Anthropic adapter; the parent and the child talk to different
//! cassettes (one per model id).

#![allow(clippy::unwrap_used, clippy::expect_used)] // test code

mod support;

use std::sync::Arc;
use std::time::Duration;

use genie_core::bus::Subscription;
use genie_core::runtime::agents::AgentCatalog;
use genie_core::runtime::subagents::{SubagentConfig, SubagentHub};
use genie_core::runtime::{DefaultAuthorizer, MemoryConversation, RuntimeBuilder, RuntimeConfig};
use genie_core::{Engine, EngineBuilder, SessionHandle, TaskScope};
use genie_protocol::ask::{AskAnswer, Decision};
use genie_protocol::common::SessionKind;
use genie_protocol::event::{Activity, MessageSource, SessionEvent, SubagentPhase, TurnStatus};
use genie_protocol::message::InputPart;
use serde_json::json;
use support::*;

const PARENT: &str = "anthropic/claude-test";
const CHILD: &str = "anthropic/claude-child";

struct H {
    _root: TaskScope,
    _dir: tempfile::TempDir,
    engine: Engine,
    models: Arc<Models>,
    hub: Arc<SubagentHub>,
    s: SessionHandle,
    sub: Subscription,
    gate: Arc<Gate>,
}

fn harness(
    parent: Vec<genie_providers::cassette::RecordedResponse>,
    child: Vec<genie_providers::cassette::RecordedResponse>,
) -> H {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home/.genie");
    std::fs::create_dir_all(home.join("agents")).unwrap();
    std::fs::write(
        home.join("agents/worker.md"),
        "---\nname: worker\ndescription: Does delegated work.\nmodel: anthropic/claude-child\n---\nYou are the TEST WORKER agent.\n",
    )
    .unwrap();
    let ws = dir.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let models = Models::new(vec![("claude-test", parent), ("claude-child", child)]);
    let gate = Gate::new();
    let mut reg = genie_tools::chat::registry();
    reg.register(Echo::new());
    reg.register(gate.clone());
    let root = TaskScope::root();
    let runner = RuntimeBuilder::new(
        Arc::new(Settings {
            kind: SessionKind::Code,
            workspace: ws,
        }),
        models.clone(),
    )
    .config(RuntimeConfig {
        titles: false,
        ..RuntimeConfig::default()
    })
    .conversation(Arc::new(MemoryConversation::new()))
    .authorizer(Arc::new(DefaultAuthorizer))
    .chat_tools(reg.clone())
    .code_tools(reg)
    .agents(Arc::new(AgentCatalog::new(Some(home), None)))
    .subagents(SubagentConfig::default(), root.child("subagents"))
    .build();
    let hub = runner.runtime().subagents.clone().unwrap();
    let engine = EngineBuilder::new()
        .turn_runner(Arc::new(runner))
        .build(&root);
    hub.bind(engine.clone(), None);
    let s = engine.create_session();
    let sub = engine.bus().subscribe(s.id(), 0).unwrap();
    H {
        _root: root,
        _dir: dir,
        engine,
        models,
        hub,
        s,
        sub,
        gate,
    }
}

fn task_call() -> genie_providers::cassette::RecordedResponse {
    tool_call(
        "toolu_task",
        "task",
        json!({"agent": "worker", "description": "Do the work", "prompt": "Please do the work."}),
    )
}

fn waiting(e: &SessionEvent) -> bool {
    matches!(e, SessionEvent::Status(s) if s.activity == Some(Activity::WaitingForChildren))
}

fn child_of(events: &[SessionEvent]) -> String {
    events
        .iter()
        .find_map(|e| match e {
            SessionEvent::SubagentStarted(s) => Some(s.child_session_id.clone()),
            _ => None,
        })
        .expect("subagent.started")
}

fn body_text(v: &serde_json::Value) -> String {
    v.to_string()
}

fn task_call_fg() -> genie_providers::cassette::RecordedResponse {
    tool_call(
        "toolu_task",
        "task",
        json!({"agent": "worker", "description": "Do the work", "prompt": "Please do the work.", "background": false}),
    )
}

/// Events until the `n`th `turn.settled` (counting from the subscription's position).
async fn until_settled_n(sub: &mut Subscription, n: usize) -> Vec<SessionEvent> {
    let mut all = Vec::new();
    for _ in 0..n {
        all.extend(until(sub, settled).await);
    }
    all
}

/// Wait until the child made `n` model calls (it reached its blocking tool).
async fn child_calls(h: &H, n: usize) {
    for _ in 0..300 {
        if h.models.bodies(CHILD).len() >= n {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the child never made {n} model call(s)");
}

fn synthetic_reports(ev: &[SessionEvent]) -> Vec<String> {
    ev.iter()
        .filter_map(|e| match e {
            SessionEvent::MessageAdmitted(m) if m.source == MessageSource::Synthetic => {
                Some(genie_core::session::parts_text(&m.parts))
            }
            _ => None,
        })
        .collect()
}

/// Background (default): the parent's turn ends right after spawning; the report wakes
/// the idle parent as a second turn (Claude Code's "spawn, stop, wake").
#[tokio::test]
async fn background_subagent_releases_the_turn_and_its_report_wakes_the_parent() {
    let mut h = harness(
        vec![
            task_call(),
            text("Started the worker."),
            text("All done: the worker finished."),
        ],
        vec![
            tool_call("toolu_echo", "echo", json!({"text": "from the child"})),
            text("child done"),
        ],
    );
    let store = test_store(&h);
    h.s.prompt_parts(
        vec![InputPart::text("Delegate the work.")],
        genie_protocol::session::Delivery::Queue,
    )
    .unwrap();

    // The child's permission ask is raised in the parent, labelled with the subagent.
    let ev = until(&mut h.sub, |e| {
        matches!(e, SessionEvent::PermissionAsked(_))
    })
    .await;
    let child = child_of(&ev);
    let started = ev
        .iter()
        .find_map(|e| match e {
            SessionEvent::SubagentStarted(s) => Some(s.clone()),
            _ => None,
        })
        .unwrap();
    assert!(started.background, "background is the default");
    let ask = match ev.last().unwrap() {
        SessionEvent::PermissionAsked(a) => a.ask.clone(),
        _ => unreachable!(),
    };
    let label = ask
        .subagent
        .clone()
        .expect("ask labelled with the subagent");
    assert_eq!(label.session_id, child);
    assert_eq!(label.agent, "worker");
    assert_eq!(ask.session_id, h.s.id());
    assert_eq!(ask.tool.as_deref(), Some("echo"));
    assert_eq!(h.s.pending_ask_list().len(), 1);
    // While it runs, `session.get` lists it.
    let snap = h.hub.snapshot(h.s.id());
    assert_eq!(snap.len(), 1);
    assert_eq!(snap[0].agent, "worker");
    assert_eq!(snap[0].description, "Do the work");
    assert_eq!(snap[0].status, None, "running");
    h.s.answer_ask(
        &ask.id,
        serde_json::to_value(AskAnswer::decision(Decision::Once)).unwrap(),
    )
    .unwrap();

    // Two turns: the spawning turn (released, possibly already settled before the child
    // asked) and the wake-up turn.
    let seen = ev.iter().filter(|e| settled(e)).count();
    let rest = until_settled_n(&mut h.sub, 2 - seen).await;
    let all: Vec<SessionEvent> = ev.into_iter().chain(rest).collect();
    assert!(
        !all.iter().any(waiting),
        "a main session doesn't wait for its children"
    );
    assert_eq!(
        all.iter()
            .filter(|e| matches!(e, SessionEvent::TurnStarted(_)))
            .count(),
        2
    );
    let reports = synthetic_reports(&all);
    assert_eq!(reports.len(), 1, "{reports:?}");
    assert!(
        reports[0].contains("<subagent name=\"worker\" description=\"Do the work\""),
        "{}",
        reports[0]
    );
    assert!(reports[0].contains("not a new message from the user"));
    let ended = all
        .iter()
        .find_map(|e| match e {
            SessionEvent::SubagentEnded(x) => Some(x.clone()),
            _ => None,
        })
        .expect("subagent.ended");
    assert_eq!(ended.child_session_id, child);
    assert_eq!(ended.status, TurnStatus::Completed);
    assert_eq!(ended.summary.as_deref(), Some("child done"));
    assert!(ended.cost.usd > 0.0, "child cost reported");
    assert_eq!(ended.tool_uses, Some(1));
    assert!(ended.duration_ms.is_some());
    // Live progress reached the parent: the child's echo call.
    assert!(all.iter().any(|e| matches!(e,
        SessionEvent::SubagentProgress(p) if p.child_session_id == child
            && p.phase == SubagentPhase::Tool
            && p.tool.as_deref() == Some("echo")
            && p.tool_uses == 1)));
    match all.last().unwrap() {
        SessionEvent::TurnSettled(s) => assert_eq!(s.status, TurnStatus::Completed),
        other => panic!("{other:?}"),
    }

    let parent = h.models.bodies(PARENT);
    assert_eq!(parent.len(), 3);
    let tools: Vec<String> = parent[0]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap().to_string())
        .collect();
    assert!(tools.contains(&"task".to_string()) && tools.contains(&"task_wait".to_string()));
    assert!(body_text(&parent[1]).contains("running"));
    let last = body_text(&parent[2]);
    assert!(last.contains("<subagent name=\\\"worker\\\""), "{last}");
    assert!(last.contains("child done"));

    let child_bodies = h.models.bodies(CHILD);
    assert_eq!(child_bodies.len(), 2);
    let sys = body_text(&child_bodies[0]["system"]);
    assert!(
        sys.contains("TEST WORKER"),
        "agent body replaces the base prompt"
    );
    let child_tools: Vec<String> = child_bodies[0]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap().to_string())
        .collect();
    assert!(
        !child_tools.contains(&"task".to_string()),
        "depth 1: no task for children"
    );
    assert!(body_text(&child_bodies[0]["messages"]).contains("Please do the work."));
    assert!(!h.hub.has_running(h.s.id()));
    // Ended agents stay in the snapshot (the agent map), with how they ended and their numbers.
    let snap = h.hub.snapshot(h.s.id());
    assert_eq!(snap.len(), 1);
    assert_eq!(snap[0].child_session_id, child);
    assert_eq!(snap[0].parent_session_id, h.s.id());
    assert_eq!(snap[0].status, Some(TurnStatus::Completed));
    let p = snap[0].progress.as_ref().expect("final progress kept");
    assert_eq!(p.tool_uses, 1);
    assert_eq!(h.hub.parent_of(&child).as_deref(), Some(h.s.id()));
    assert_eq!(h.hub.parent_of(h.s.id()), None);
    // The report went through the durable outbox and was marked delivered.
    let pending = store
        .read(|c| genie_store::events::inbox_pending_from(c, "subagent:"))
        .unwrap();
    assert!(pending.is_empty(), "{pending:?}");
    let rows: i64 = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT count(*) FROM inbox WHERE state = 'admitted' AND source = ?1",
                [format!("subagent:{child}")],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(rows, 1);

    // The child session records its parent.
    let mut csub = h.engine.bus().subscribe(&child, 0).unwrap();
    let cev = until(&mut csub, |e| matches!(e, SessionEvent::SessionCreated(_))).await;
    match cev.last().unwrap() {
        SessionEvent::SessionCreated(c) => {
            assert_eq!(c.parent_session_id.as_deref(), Some(h.s.id()));
            assert_eq!(c.agent.as_deref(), Some("worker"));
            assert_eq!(c.model, CHILD);
        }
        _ => unreachable!(),
    }
}

/// Foreground (`background: false`): the call waits, the report is the tool result and
/// the same turn continues. No synthetic message, no second turn.
#[tokio::test]
async fn foreground_subagent_returns_its_report_as_the_tool_result() {
    let mut h = harness(
        vec![task_call_fg(), text("Used the report.")],
        vec![text("foreground result")],
    );
    h.s.prompt_parts(
        vec![InputPart::text("Find it, then continue.")],
        genie_protocol::session::Delivery::Queue,
    )
    .unwrap();
    let ev = until(&mut h.sub, settled).await;
    let started = ev
        .iter()
        .find_map(|e| match e {
            SessionEvent::SubagentStarted(s) => Some(s.clone()),
            _ => None,
        })
        .unwrap();
    assert!(!started.background);
    match ev.last().unwrap() {
        SessionEvent::TurnSettled(s) => assert_eq!(s.status, TurnStatus::Completed),
        _ => unreachable!(),
    }
    assert!(synthetic_reports(&ev).is_empty(), "no inbox report");
    let parent = h.models.bodies(PARENT);
    assert_eq!(parent.len(), 2);
    let second = body_text(&parent[1]);
    assert!(second.contains("foreground result"), "{second}");
    assert!(second.contains("<subagent name=\\\"worker\\\""), "{second}");
    // Nothing else arrives: the parent stays idle.
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(h.s.pending_inbox().is_empty());
    assert_eq!(h.models.bodies(PARENT).len(), 2);
}

/// Ctrl+B on a waiting foreground call: it returns "backgrounded", the turn goes on and
/// ends, and the report wakes the parent later.
#[tokio::test]
async fn backgrounding_a_foreground_subagent_releases_the_call() {
    let mut h = harness(
        vec![
            task_call_fg(),
            text("Moved on."),
            text("Got the late result."),
        ],
        vec![
            tool_call("toolu_gate", "gate", json!({})),
            text("late result"),
        ],
    );
    h.s.prompt_parts(
        vec![InputPart::text("Delegate.")],
        genie_protocol::session::Delivery::Queue,
    )
    .unwrap();
    child_calls(&h, 1).await;
    assert!(
        h.s.background_tool("toolu_task"),
        "the task call is running"
    );
    let ev = until(&mut h.sub, settled).await;
    match ev.last().unwrap() {
        SessionEvent::TurnSettled(s) => assert_eq!(s.status, TurnStatus::Completed),
        _ => unreachable!(),
    }
    assert!(body_text(&h.models.bodies(PARENT)[1]).contains("backgrounded"));
    assert!(h.hub.has_running(h.s.id()));
    assert!(h.hub.snapshot(h.s.id())[0].background);

    h.gate.open.notify_one();
    let ev = until(&mut h.sub, settled).await;
    let reports = synthetic_reports(&ev);
    assert_eq!(reports.len(), 1);
    assert!(reports[0].contains("late result"));
    assert_eq!(h.models.bodies(PARENT).len(), 3);
}

/// `task` with the session_id of an agent that's still running (Claude Code's
/// `SendMessage`): the follow-up goes into its current run instead of failing, and its one
/// report covers it.
#[tokio::test]
async fn a_follow_up_to_a_running_subagent_is_steered_into_its_run() {
    use genie_core::runtime::subagents::Steered;
    let mut h = harness(
        vec![task_call(), text("Started."), text("Got the report.")],
        vec![
            tool_call("toolu_gate", "gate", json!({})),
            text("done, follow-up covered"),
        ],
    );
    h.s.prompt_parts(
        vec![InputPart::text("Delegate.")],
        genie_protocol::session::Delivery::Queue,
    )
    .unwrap();
    let ev = until(&mut h.sub, settled).await;
    let child = child_of(&ev);
    child_calls(&h, 1).await;

    assert_eq!(
        h.hub
            .steer(h.s.id(), &child, "Also check the env loader.")
            .unwrap(),
        Some(Steered::Sent)
    );
    // Not a running agent of this session: the caller falls back to resuming it.
    assert_eq!(h.hub.steer("ses_other", &child, "x").unwrap(), None);

    h.gate.open.notify_one();
    let ev = until(&mut h.sub, settled).await;
    let reports = synthetic_reports(&ev);
    assert_eq!(reports.len(), 1, "one report for the run and its follow-up");
    assert!(reports[0].contains("done, follow-up covered"));
    let bodies = h.models.bodies(CHILD);
    assert_eq!(bodies.len(), 2);
    assert!(
        body_text(&bodies[1]["messages"]).contains("Also check the env loader."),
        "the child read the follow-up at its next step"
    );
    assert!(!h.hub.has_running(h.s.id()));
}

/// `session.interrupt {stop_subagents}` after the turn was released: the child stops and
/// no report arrives.
#[tokio::test]
async fn stop_children_stops_released_children_and_drops_their_reports() {
    let mut h = harness(
        vec![task_call(), text("Started.")],
        vec![tool_call("toolu_gate", "gate", json!({}))],
    );
    h.s.prompt_parts(
        vec![InputPart::text("Delegate.")],
        genie_protocol::session::Delivery::Queue,
    )
    .unwrap();
    until(&mut h.sub, settled).await;
    child_calls(&h, 1).await;
    assert_eq!(h.hub.stop_children(h.s.id()), 1);
    let ev = until(&mut h.sub, |e| matches!(e, SessionEvent::SubagentEnded(_))).await;
    match ev.last().unwrap() {
        SessionEvent::SubagentEnded(s) => assert_eq!(s.status, TurnStatus::Cancelled),
        _ => unreachable!(),
    }
    assert!(!h.hub.has_running(h.s.id()));
    // No report: the parent stays idle.
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(h.s.pending_inbox().is_empty());
    assert_eq!(h.models.bodies(PARENT).len(), 2);
}

/// The agent panel's ■ stops one child (by its session id); nothing is reported.
#[tokio::test]
async fn stop_child_stops_one_subagent_without_a_report() {
    let mut h = harness(
        vec![task_call(), text("Started.")],
        vec![tool_call("toolu_gate", "gate", json!({}))],
    );
    h.s.prompt_parts(
        vec![InputPart::text("Delegate.")],
        genie_protocol::session::Delivery::Queue,
    )
    .unwrap();
    let ev = until(&mut h.sub, settled).await;
    let child = child_of(&ev);
    child_calls(&h, 1).await;
    assert_eq!(h.hub.stop_child("ses_nobody"), None);
    assert_eq!(h.hub.stop_child(&child), Some(true));
    let ev = until(&mut h.sub, |e| matches!(e, SessionEvent::SubagentEnded(_))).await;
    match ev.last().unwrap() {
        SessionEvent::SubagentEnded(s) => assert_eq!(s.status, TurnStatus::Cancelled),
        _ => unreachable!(),
    }
    assert_eq!(h.hub.stop_child(&child), Some(false), "no longer running");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(h.s.pending_inbox().is_empty());
    assert_eq!(h.models.bodies(PARENT).len(), 2);
}

fn test_store(h: &H) -> Arc<genie_store::Store> {
    let store = Arc::new(
        genie_store::Store::open_with_keystore(
            &genie_store::StoreOptions::new(h._dir.path().join("data"), "genie.db"),
            &genie_store::MemoryKeyStore::new(),
        )
        .unwrap(),
    );
    h.hub.set_store(store.clone());
    store
}

#[tokio::test]
async fn persisted_reports_are_delivered_after_a_restart() {
    let mut h = harness(vec![text("Thanks for the report.")], vec![]);
    let store = test_store(&h);
    // A report saved before a crash, never delivered.
    store
        .write(|tx| {
            genie_store::sessions::ensure(tx, h.s.id())?;
            genie_store::events::inbox_add(
                tx,
                h.s.id(),
                genie_protocol::session::Delivery::Steer,
                &json!([{"type": "text", "text": "<subagent name=\"worker\">RECOVERED</subagent>"}]),
                Some("subagent:ses_gone"),
                None,
            )
        })
        .unwrap();
    assert_eq!(h.hub.recover_reports(), 1);
    let ev = until(&mut h.sub, settled).await;
    assert!(ev.iter().any(|e| matches!(e,
        SessionEvent::MessageAdmitted(m) if m.source == MessageSource::Synthetic
            && genie_core::session::parts_text(&m.parts).contains("RECOVERED"))));
    assert!(body_text(&h.models.bodies(PARENT)[0]).contains("RECOVERED"));
    // Delivered once only.
    assert_eq!(h.hub.recover_reports(), 0);
}

#[tokio::test]
async fn task_rejects_unknown_agents_and_lists_the_available_ones() {
    let mut h = harness(
        vec![
            tool_call(
                "toolu_bad",
                "task",
                json!({"agent": "nobody", "description": "x", "prompt": "y"}),
            ),
            text("That agent does not exist."),
        ],
        vec![],
    );
    h.s.prompt_parts(
        vec![InputPart::text("Go.")],
        genie_protocol::session::Delivery::Queue,
    )
    .unwrap();
    let ev = until(&mut h.sub, settled).await;
    assert!(
        !ev.iter()
            .any(|e| matches!(e, SessionEvent::SubagentStarted(_)))
    );
    let second = body_text(&h.models.bodies(PARENT)[1]);
    assert!(second.contains("unknown agent `nobody`"), "{second}");
    assert!(second.contains("worker"), "lists available agents");
}
