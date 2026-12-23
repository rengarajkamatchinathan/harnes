// "● N agents" (Claude Code's agent indicator): a chip in the composer footer once the
// session has started any subagent — green and pulsing while some run, grey "0 agents"
// after. It opens the Agent map (every agent this session started, and background tasks).
// Ctrl+B moves foreground agents (the parent's `task` call is waiting) to the background.
import { useEffect, useState } from "react";
import { plural, t } from "../../i18n";
import type { App } from "../../state/app";
import type { SubagentView } from "../../state/sessionModel";
import type { SessionStore } from "../../state/session";
import { useApp } from "../context";
import { isTypingTarget } from "../keys";
import { activeAgents } from "./agents";
import { AgentMap } from "./AgentMap";

/** Stop one subagent: `session.interrupt` on the child's id stops it without a report. */
export function stopAgent(app: App, s: SubagentView) {
  return app.client.session.interrupt({ session_id: s.childSessionId }).catch((e) => app.toast({ title: app.describeError(e), tone: "danger" }));
}

/** Release the parent's waiting `task` call; the report arrives later as a new turn. */
export function backgroundAgent(app: App, parentId: string, s: SubagentView) {
  if (s.background || !s.callId) return Promise.resolve();
  return app.client.session.background_tool({ session_id: parentId, call_id: s.callId }).then(
    () => undefined,
    (e) => app.toast({ title: app.describeError(e), tone: "danger" }),
  );
}

export function AgentsChip({ store }: { store: SessionStore }) {
  const app = useApp();
  const parentId = store.model.sessionId;
  const all = [...store.model.subagents.values()];
  const active = activeAgents(all);
  const [open, setOpen] = useState(false);
  const foreground = active.filter((s) => !s.background && s.callId);

  // Ctrl+B anywhere in the chat: move every foreground agent to the background.
  useEffect(() => {
    if (!foreground.length) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.key.toLowerCase() !== "b") return;
      // Leave Ctrl+B to the terminal (tmux prefix), the browser pane and editors (bold); the
      // chat composer is the one text field where it means "background the agents".
      const el = e.target as HTMLElement | null;
      if (e.defaultPrevented || (isTypingTarget(el) && !el?.closest?.(".composer"))) return;
      e.preventDefault();
      for (const s of foreground) void backgroundAgent(app, parentId, s);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [app, parentId, foreground.map((s) => s.childSessionId).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!all.length) return null;
  return (
    <>
      <button className={`agents-chip ${active.length ? "is-live" : ""}`} aria-haspopup="dialog" onClick={() => setOpen(true)} title={foreground.length ? t("agents.backgroundHint") : t("agents.mapOpen")}>
        <span className="agents-chip__dot" aria-hidden />
        {plural(active.length, { one: t("agents.one"), other: t("agents.other") })}
      </button>
      {open && <AgentMap store={store} onClose={() => setOpen(false)} />}
    </>
  );
}
