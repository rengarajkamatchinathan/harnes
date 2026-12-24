// Agent map (Claude Code's): the session on the left, joined by tree lines to every agent
// it started (nested agents under the agent that started them), each with its status, time
// and tokens; below, the session's background tasks. A card opens that agent's transcript
// in the right panel. Finished agents stay listed: their transcripts can be read, and the
// model can continue one with `task` + its `session_id`.
import { useEffect, useState, type KeyboardEvent } from "react";
import { Dialog, IconButton } from "@genie/ui";
import { plural, t } from "../../i18n";
import { setSubagents, type SubagentView } from "../../state/sessionModel";
import type { SessionStore } from "../../state/session";
import { useEmitter } from "../../state/emitter";
import { useApp } from "../context";
import { openAgentPane, togglePanelTab, paneShown } from "../panel/RightPanel";
import { agentLabel, agentMeta, agentTree, formatTokens, type AgentNode } from "./agents";
import { backgroundAgent, stopAgent } from "./AgentsChip";

/** How often the open map re-reads the snapshot while agents run. */
const REFRESH_MS = 2000;

/** Ticks every second while `on`, for running agents' timers. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, [on]);
  return now;
}

interface TaskCard {
  key: string;
  title: string;
  meta: string;
  live: boolean;
  open: () => void;
}

export function AgentMap({ store, onClose }: { store: SessionStore; onClose: () => void }) {
  const app = useApp();
  useEmitter(app.devServers);
  useEmitter(app.terminals);
  const m = store.model;
  const sid = m.sessionId;
  const all = [...m.subagents.values()];
  const now = useNow(all.some((s) => s.status === "running"));

  // The snapshot has nested agents and history the live events don't carry. Nested agents
  // report progress to their own parent, not to this session, so re-read it while any
  // agent runs to keep their numbers live; the merge keeps live entries' timers.
  const anyRunning = all.some((s) => s.status === "running");
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      app.client.session.get({ session_id: sid, leaf_id: null }).then(
        (snap) => {
          if (!live) return;
          if (snap.subagents) {
            setSubagents(store.model, snap.subagents, Date.now(), true);
            store.model.rev++;
            store.changed();
          }
          if (snap.subagents?.some((s) => !s.status)) timer = setTimeout(load, REFRESH_MS);
        },
        () => undefined,
      );
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [app, sid, anyRunning]); // eslint-disable-line react-hooks/exhaustive-deps

  const view = (s: SubagentView) => {
    openAgentPane(app, s.childSessionId);
    onClose();
  };
  const tasks: TaskCard[] = [
    ...app.devServers.get(sid).servers.map((s) => ({
      key: `srv:${s.name}`,
      title: s.name,
      meta: `dev server · ${s.error ?? s.url ?? s.state}`,
      live: s.state === "running" || s.state === "starting",
      open: () => {
        if (!paneShown(app.ui, "browser")) togglePanelTab(app, "browser");
        onClose();
      },
    })),
    ...app.terminals.list(sid).map((term) => ({
      key: `term:${term.id}`,
      title: term.title,
      meta: term.exited ? t("tasks.exited", { code: term.code ?? "—" }) : "terminal · running",
      live: !term.exited,
      open: () => {
        if (!paneShown(app.ui, "terminal")) togglePanelTab(app, "terminal");
        onClose();
      },
    })),
  ];

  const tree = agentTree(all, sid);
  const ctx = m.usage?.context_tokens ?? 0;
  const rootMeta = [m.info?.model, ctx > 0 ? t("agents.inContext", { n: formatTokens(ctx) }) : null].filter(Boolean).join(" · ");

  // ↑/↓ between cards, Enter opens (a focused card is a button), x stops it.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const cards = [...e.currentTarget.querySelectorAll<HTMLElement>(".agent-card__main")];
    const i = cards.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = cards[Math.max(0, Math.min(cards.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
      next?.focus();
    } else if (e.key.toLowerCase() === "x" && i >= 0) {
      const s = m.subagents.get(cards[i].dataset.agent ?? "");
      if (s?.status === "running") void stopAgent(app, s);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      width={760}
      title={
        <span className="agent-map__title">
          {t("agents.map")}
          <IconButton icon="x" size="sm" label={t("common.close")} onClick={onClose} />
        </span>
      }
    >
      <div className="agent-map" onKeyDown={onKey}>
        <p className="agent-map__hint">{plural(all.length, { one: t("agents.mapHintOne"), other: t("agents.mapHint") })}</p>
        <div className="agent-map__tree">
          <div className="agent-map__root">
            <div className="agent-card is-root">
              <span className={`agent-card__dot ${store.busy ? "is-running" : "is-idle"}`} aria-hidden />
              <span className="agent-card__text">
                <span className="agent-card__title">{m.info?.title || t("agents.thisSession")}</span>
                {rootMeta && <span className="agent-card__meta">{rootMeta}</span>}
              </span>
            </div>
          </div>
          {tree.length > 0 && (
            <ul className="agent-map__branch">
              {tree.map((n) => (
                <AgentBranch key={n.agent.childSessionId} node={n} now={now} parentId={sid} onView={view} />
              ))}
            </ul>
          )}
        </div>
        {tasks.length > 0 && (
          <>
            <p className="agent-map__hint">{plural(tasks.length, { one: t("agents.tasksHintOne"), other: t("agents.tasksHint") })}</p>
            <div className="agent-map__tasks">
              {tasks.map((x) => (
                <button key={x.key} className="agent-card agent-card__main" onClick={x.open}>
                  <span className={`agent-card__dot ${x.live ? "is-live" : "is-idle"}`} aria-hidden />
                  <span className="agent-card__text">
                    <span className="agent-card__title">{x.title}</span>
                    <span className="agent-card__meta">{x.meta}</span>
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

function AgentBranch({ node, now, parentId, onView }: { node: AgentNode; now: number; parentId: string; onView: (s: SubagentView) => void }) {
  return (
    <li className="agent-map__leaf">
      <AgentCard s={node.agent} now={now} parentId={parentId} onView={onView} />
      {node.children.length > 0 && (
        <ul className="agent-map__branch">
          {node.children.map((c) => (
            <AgentBranch key={c.agent.childSessionId} node={c} now={now} parentId={node.agent.childSessionId} onView={onView} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function AgentCard({ s, now, parentId, onView }: { s: SubagentView; now: number; parentId: string; onView: (s: SubagentView) => void }) {
  const app = useApp();
  const running = s.status === "running";
  return (
    <div className={`agent-card is-${s.status}`}>
      <button className="agent-card__main" data-agent={s.childSessionId} onClick={() => onView(s)} title={t("agents.viewTranscript")}>
        <span className={`agent-card__dot is-${running ? s.phase : s.status}`} aria-hidden />
        <span className="agent-card__text">
          <span className="agent-card__title">{s.description || s.agent}</span>
          <span className="agent-card__meta">
            {agentMeta(s, now)}
            {running && <span className="agent-card__now"> · {agentLabel(s)}</span>}
            {!running && s.status !== "completed" && <span className="agent-card__now"> · {agentLabel(s)}</span>}
          </span>
        </span>
      </button>
      {running && (
        <span className="agent-card__actions">
          {!s.background && s.callId && <IconButton icon="arrowDown" size="sm" label={t("agents.background")} shortcut="Ctrl+B" onClick={() => void backgroundAgent(app, parentId, s)} />}
          <IconButton icon="stop" size="sm" label={t("agents.stop")} onClick={() => void stopAgent(app, s)} />
        </span>
      )}
    </div>
  );
}
