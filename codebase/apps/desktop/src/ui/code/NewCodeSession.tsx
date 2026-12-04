// New Code session (05 §3.1): folder (recent workspaces), agent, worktree option; the trust
// dialog on first open of a folder (D43) and pending definition-hash approvals.
//
// The trust part is its own `TrustFlow`, so a session started from the composer with a
// folder already picked asks only about trust, never for the folder again.
import { useState } from "react";
import type { PendingDefinition } from "@genie/protocol";
import { Button, Dialog, Input, Select, Switch } from "@genie/ui";
import { t } from "../../i18n";
import type { App } from "../../state/app";
import { useApp } from "../context";

/** What has to be settled before a Code session opens `path`: nothing, the trust question
 * (first open, D43), or project definitions waiting for approval. */
export type TrustStep = { step: "none" } | { step: "trust" } | { step: "definitions"; items: PendingDefinition[] };

/** The engine says `path` is not an existing folder (moved, deleted, mistyped). Engines
 * without `workspace.check` answer "there": session.create still refuses a missing folder. */
export async function workspaceMissing(app: App, path: string, envId: string = app.ui.codeEnvironment): Promise<boolean> {
  if (!path.trim()) return false;
  try {
    return !(await app.clientFor(envId).workspace.check({ path })).exists;
  } catch {
    return false;
  }
}

export async function trustStep(app: App, path: string, envId: string = app.ui.codeEnvironment): Promise<TrustStep> {
  const client = app.clientFor(envId);
  try {
    const trust = await client.trust.get({ path });
    if (trust.state === "unknown") return { step: "trust" };
    if (trust.state === "trusted") {
      const pending = await client.trust.pending_definitions({ path }).catch(() => ({ items: [] }));
      if (pending.items.length) return { step: "definitions", items: pending.items };
    }
  } catch {
    /* engines without trust.* still start sessions */
  }
  return { step: "none" };
}

/** The trust question and/or definition approvals for `path`. `onDone(true)`: go ahead and
 * start; `onDone(false)`: the user closed it, start nothing. */
export function TrustFlow({ path, initial, onDone, envId }: { path: string; initial: Exclude<TrustStep, { step: "none" }>; onDone: (go: boolean) => void; envId?: string }) {
  const app = useApp();
  // The engine that will run the session decides trust for its own folders.
  const client = app.clientFor(envId ?? app.ui.codeEnvironment);
  const [defs, setDefs] = useState<PendingDefinition[] | null>(initial.step === "definitions" ? initial.items : null);
  const [err, setErr] = useState<string | null>(null);

  const decide = async (decision: "trust" | "once" | "deny") => {
    try {
      await client.trust.set({ path, decision });
      if (decision === "trust") {
        const pending = await client.trust.pending_definitions({ path }).catch(() => ({ items: [] }));
        if (pending.items.length) return setDefs(pending.items);
      }
      onDone(true);
    } catch (e) {
      setErr(app.describeError(e));
    }
  };

  if (defs)
    return (
      <Dialog open title="Project definitions" onClose={() => onDone(false)} width={720} footer={<Button variant="primary" onClick={() => onDone(true)}>{t("code.start")}</Button>}>
        {defs.map((d) => (
          <div key={`${d.kind}:${d.name}`} className="stack" style={{ marginBottom: 12 }}>
            <strong>
              {d.kind} · {d.name}
            </strong>
            <pre className="code diff">{d.diff}</pre>
            <div className="row">
              <Button size="sm" variant="primary" onClick={() => void client.trust.approve_definition({ path, kind: d.kind, name: d.name, hash: d.hash, decision: "approve" }).then(() => setDefs((x) => (x ?? []).filter((y) => y !== d)))}>
                {t("ask.approve")}
              </Button>
              <Button size="sm" onClick={() => void client.trust.approve_definition({ path, kind: d.kind, name: d.name, hash: d.hash, decision: "skip" }).then(() => setDefs((x) => (x ?? []).filter((y) => y !== d)))}>
                {t("ask.skip")}
              </Button>
            </div>
          </div>
        ))}
      </Dialog>
    );

  return (
    <Dialog
      open
      title={t("trust.title")}
      onClose={() => onDone(false)}
      footer={
        <>
          <Button onClick={() => void decide("deny")}>{t("trust.deny")}</Button>
          <Button onClick={() => void decide("once")}>{t("trust.once")}</Button>
          <Button variant="primary" onClick={() => void decide("trust")}>
            {t("trust.trust")}
          </Button>
        </>
      }
    >
      <p>
        <code>{path}</code>
      </p>
      <p className="muted">{t("trust.body")}</p>
      {err && <div className="error-text">{err}</div>}
    </Dialog>
  );
}

export function NewCodeSession({ onClose, initialPath }: { onClose: () => void; initialPath?: string }) {
  const app = useApp();
  const [path, setPath] = useState(initialPath ?? app.recentIn(app.ui.codeEnvironment)[0] ?? "");
  const [worktree, setWorktree] = useState(false);
  const [agent, setAgent] = useState("");
  const [flow, setFlow] = useState<Exclude<TrustStep, { step: "none" }> | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const start = async () => {
    try {
      await app.createSession({ kind: "code", workspacePath: path, worktree, agent: agent || null });
      onClose();
    } catch (e) {
      setFlow(null);
      setErr(e instanceof Error && e.message === "no_provider_configured" ? t("chat.emptyNoProvider") : app.describeError(e));
    }
  };

  const next = async () => {
    setErr(null);
    if (await workspaceMissing(app, path)) return setErr(t("code.folderMissingSend", { path }));
    const s = await trustStep(app, path);
    if (s.step === "none") return start();
    setFlow(s);
  };

  if (flow) return <TrustFlow path={path} initial={flow} onDone={(go) => (go ? void start() : onClose())} />;

  return (
    <Dialog
      open
      title={t("code.newSession")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="primary" disabled={!path.trim()} onClick={() => void next()}>
            {t("code.start")}
          </Button>
        </>
      }
    >
      <div className="stack">
        <label className="stack-tight">
          <span>{t("code.folder")}</span>
          <div className="row">
            <Input value={path} onChange={(e) => setPath(e.target.value)} placeholder={t("code.folderHint")} list="recent-workspaces" autoFocus />
            <Button icon="folder" onClick={() => void app.pickFolderIn(app.ui.codeEnvironment, t("code.folder")).then((p) => p && setPath(p), () => {})}>
              {t("code.chooseFolder")}
            </Button>
          </div>
          <datalist id="recent-workspaces">
            {app.recentIn(app.ui.codeEnvironment).map((w) => (
              <option key={w} value={w} />
            ))}
          </datalist>
        </label>
        <label className="stack-tight">
          <span>{t("code.agent")}</span>
          <Select value={agent} onChange={setAgent} options={[{ value: "", label: "default" }, { value: "plan", label: "plan" }, { value: "explore", label: "explore" }]} />
        </label>
        <Switch checked={worktree} onChange={setWorktree} label={t("code.worktree")} />
        {err && <div className="error-text">{err}</div>}
      </div>
    </Dialog>
  );
}
