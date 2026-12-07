// Agent pane: one subagent's live transcript (read-only), opened from the "● N agents" list
// or a report card. The child is its own session, so this is that session's transcript.
import { EmptyState, IconButton } from "@genie/ui";
import { t } from "../../i18n";
import { useApp, useSession } from "../context";
import { Transcript } from "../chat/Transcript";
import { agentLabel } from "../chat/agents";
import { backgroundAgent, stopAgent } from "../chat/AgentsChip";

export function AgentPanel({ parentId, childId }: { parentId: string; childId: string | null }) {
  const app = useApp();
  const parent = useSession(parentId);
  // Stores stay open once used, like every chat's (the child is a session of its own).
  const store = useSession(childId);

  if (!childId || !store) return <EmptyState icon="sparkle" title={t("agents.paneEmpty")} hint={t("agents.paneHint")} />;
  const s = parent?.model.subagents.get(childId) ?? null;
  const running = s?.status === "running";
  return (
    <div className="agent-pane">
      {s && (
        <div className="agent-pane__head">
          <span className={`agent-card__dot is-${running ? s.phase : s.status}`} aria-hidden />
          <span className="agent-pane__title">
            <strong>{s.agent}</strong> <span className="muted">{s.description}</span>
          </span>
          <span className="grow" />
          <span className="muted agent-pane__now">{agentLabel(s)}</span>
          {running && !s.background && s.callId && <IconButton icon="arrowDown" size="sm" label={t("agents.background")} shortcut="Ctrl+B" onClick={() => void backgroundAgent(app, parentId, s)} />}
          {running && <IconButton icon="stop" size="sm" label={t("agents.stop")} onClick={() => void stopAgent(app, s)} />}
        </div>
      )}
      <div className="agent-pane__body">{store.model.messages.length ? <Transcript store={store} compact /> : <EmptyState icon="sparkle" title={store.loading ? t("common.loading") : t("agents.paneStarting")} />}</div>
    </div>
  );
}
