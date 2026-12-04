// Settings → Developer: engine status and checks, configuration problems, effective policy,
// and the memory inspector. Built from the same parts as the other sections (stat tiles,
// setting rows, badges) so it reads like the rest of Settings.
import { useState } from "react";
import { Badge, Button, IconButton, SettingRow, SettingsGroup } from "@genie/ui";
import { t } from "../../i18n";
import { errorKind } from "../../platform";
import { useApp, useAsync } from "../context";
import { MemoryInspector } from "./MemoryInspector";

function uptime(s: number): string {
  const m = Math.floor(s / 60);
  if (m < 60) return t("developer.minutes", { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t("developer.hours", { h, m: m % 60 });
  return t("developer.days", { d: Math.floor(h / 24), h: h % 24 });
}

/** Badge text: "OK", "Warning", "Error"… whatever the engine reports, capitalised. */
const statusLabel = (s: string) => (s === "ok" ? t("developer.ok") : s.charAt(0).toUpperCase() + s.slice(1));
const tone = (s: string) => (s === "ok" ? "success" : s === "warn" || s === "warning" ? "warning" : s === "info" ? "info" : "danger");

export function DeveloperSection() {
  const app = useApp();
  const status = useAsync(() => app.client.daemon.status({}), []);
  const problems = useAsync(() => app.client.config.diagnostics({}), []);
  const policy = useAsync(() => app.client.policy.effective({}), []);
  const [doctor, setDoctor] = useState<{ id: string; status: string; detail: string }[] | null>(null);
  const [running, setRunning] = useState(false);
  const fail = (e: unknown) => app.toast({ title: app.describeError(e), tone: "danger" });
  const describe = (e: unknown) => (errorKind(e) === "method_not_found" ? t("settings.notServed") : app.describeError(e));
  const runDoctor = () => {
    setRunning(true);
    void app.client.doctor
      .run({})
      .then((r) => setDoctor(r.checks), fail)
      .finally(() => setRunning(false));
  };
  const s = status.data;
  const policyValues = policy.data?.values ?? {};

  return (
    <>
      <SettingsGroup
        title={t("developer.daemon")}
        className="g-sgroup--bare"
        action={
          <div className="row">
            <Button size="sm" variant="ghost" icon="refresh" onClick={() => void app.client.daemon.restart({ stop_running: false }).then(status.reload, fail)}>
              {t("developer.restart")}
            </Button>
            <Button size="sm" variant="ghost" icon="copy" onClick={() => void app.client.diagnostics.collect({ include_logs: true }).then((r) => navigator.clipboard?.writeText(r.text)).then(() => app.toast({ title: t("chat.copied"), tone: "success" }), fail)}>
              {t("developer.copyDiagnostics")}
            </Button>
          </div>
        }
      >
        {status.error ? <p className="muted">{describe(status.error)}</p> : null}
        {!s && !status.error && <p className="muted">{t("common.loading")}</p>}
        {s && (
          <div className="usage-cards dev-tiles">
            <div className="usage-card">
              <span className="usage-card__label">{t("developer.version")}</span>
              <strong className="usage-card__value">{s.version.startsWith("v") ? s.version : `v${s.version}`}</strong>
              <span className="usage-card__meta">{t("developer.channel", { channel: s.channel })}</span>
            </div>
            <div className="usage-card">
              <span className="usage-card__label">{t("developer.uptime")}</span>
              <strong className="usage-card__value">{uptime(s.uptime_s)}</strong>
              <span className="usage-card__meta">{t("developer.pid", { pid: s.pid })}</span>
            </div>
            <div className="usage-card">
              <span className="usage-card__label">{t("developer.running")}</span>
              <strong className="usage-card__value">{s.sessions_running}</strong>
              <span className="usage-card__meta">{t("developer.runningMeta")}</span>
            </div>
            <div className="usage-card">
              <span className="usage-card__label">{t("developer.clients")}</span>
              <strong className="usage-card__value">{s.clients.length}</strong>
              <span className="usage-card__meta">{s.clients.map((c) => c.client_kind).join(", ") || "—"}</span>
            </div>
          </div>
        )}
      </SettingsGroup>

      {s && (
        <SettingsGroup title={t("developer.connection")}>
          <SettingRow label={t("developer.socket")} description={<code className="dev-mono">{s.socket}</code>}>
            <IconButton icon="copy" size="sm" label={t("developer.copySocket")} onClick={() => void navigator.clipboard?.writeText(s.socket).then(() => app.toast({ title: t("chat.copied"), tone: "success" }))} />
          </SettingRow>
          {s.clients.map((c, i) => (
            <SettingRow key={i} label={c.client_kind} description={t("developer.clientVersion", { v: c.client_version })} />
          ))}
        </SettingsGroup>
      )}

      <SettingsGroup
        title={t("developer.checks")}
        action={
          <Button size="sm" variant="ghost" icon="play" disabled={running} onClick={runDoctor}>
            {running ? t("developer.doctorRunning") : t("developer.doctor")}
          </Button>
        }
      >
        {!doctor && <SettingRow label={t("developer.doctorIdle")} description={t("developer.doctorIdleHint")} />}
        {doctor?.map((c) => (
          <SettingRow key={c.id} label={c.id} description={c.detail}>
            <Badge tone={tone(c.status)}>{statusLabel(c.status)}</Badge>
          </SettingRow>
        ))}
      </SettingsGroup>

      <SettingsGroup title={t("developer.problems")}>
        {problems.error ? <p className="muted">{describe(problems.error)}</p> : null}
        {!problems.data && !problems.error && <p className="muted">{t("common.loading")}</p>}
        {problems.data?.problems.length === 0 && (
          <SettingRow label={t("developer.noProblems")}>
            <Badge tone="success">{t("developer.ok")}</Badge>
          </SettingRow>
        )}
        {problems.data?.problems.map((p, i) => (
          <SettingRow key={i} label={p.message} description={[p.key, p.source].filter(Boolean).join(" · ") || undefined}>
            <Badge tone={tone(p.severity)}>{statusLabel(p.severity)}</Badge>
          </SettingRow>
        ))}
      </SettingsGroup>

      <SettingsGroup title={t("developer.policy")}>
        {Object.keys(policyValues).length > 0 ? (
          <div>
            <pre className="code dev-code">{JSON.stringify(policyValues, null, 2)}</pre>
          </div>
        ) : (
          <SettingRow label={t("developer.noPolicy")} />
        )}
      </SettingsGroup>

      <MemoryInspector />
    </>
  );
}
