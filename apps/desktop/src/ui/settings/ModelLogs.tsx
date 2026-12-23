// Settings → Models → Model logs. The card at the foot of Models (recording switch + the
// latest calls), the full list (`settingsItem: "logs"`) and one call (`"logs/<id>"`):
// exactly what was sent to the model — system prompt, memory, tools, history — and what
// came back. Records live on this device (`model_logs.*`, `modelLogs.*` settings).
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ModelLogSummary, ModelLogsListResult } from "@genie/protocol";
import { Badge, Button, Icon, Segmented, Select, SettingRow, SettingsGroup, Switch, type Tone } from "@genie/ui";
import { plural, t, type MsgKey } from "../../i18n";
import { formatBytes } from "../../state/attachments";
import {
  approxTokens,
  assembleResponse,
  curl,
  frameKind,
  groupBySession,
  parseRequest,
  rawRequest,
  rawResponse,
  sectionKind,
  type CallRecord,
} from "../../state/modelLogs";
import { errorKind, isWireError } from "../../platform/types";
import { useApp, useAppStatic, useAsync } from "../context";
import { copyText } from "../copy";

const RETENTION = [1, 7, 30, 90];

const fmtMs = (ms?: number | null) => (ms == null ? "—" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`);
const fmtTok = (n?: number) => (!n ? "—" : n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`);
const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const fmtDate = (ms: number) => new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });

function status(s: Pick<ModelLogSummary, "error" | "cancelled" | "retries" | "status">): { tone: Tone; label: string } | null {
  if (s.cancelled) return { tone: "warning", label: t("modelLogs.cancelled") };
  if (s.error) return { tone: "danger", label: s.status && s.status >= 400 ? `${t("modelLogs.error")} ${s.status}` : t("modelLogs.error") };
  if (s.retries) return { tone: "warning", label: plural(s.retries, { one: t("modelLogs.retry"), other: t("modelLogs.retries") }) };
  return null;
}

/** Live `model_logs.list` + the `modelLogs.*` settings, reloaded on config changes. */
function useLogs(params: { limit: number; issues_only?: boolean; query?: string }) {
  const app = useApp();
  const [data, setData] = useState<ModelLogsListResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [n, setN] = useState(0);
  const key = JSON.stringify(params);
  useEffect(() => {
    let live = true;
    const load = () =>
      app.client.model_logs.list(params).then(
        (r) => live && (setData(r), setError(null)),
        (e) => live && setError(e),
      );
    void load();
    const off = app.onConfigChanged(() => void load());
    return () => {
      live = false;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app, key, n]);
  return { data, error, reload: () => setN((x) => x + 1) };
}

/** The engine answered `method not found`: it predates Model logs. */
const engineTooOld = (e: unknown) => errorKind(e) === "method_not_found" || (isWireError(e) && e.code === -32601);

function RecordSwitch({ data, error, onChanged }: { data: ModelLogsListResult | null; error?: unknown; onChanged: () => void }) {
  const app = useApp();
  if (!data && error) {
    const old = engineTooOld(error);
    return (
      <SettingRow label={t("modelLogs.record")} description={old ? t("modelLogs.engineOld") : app.describeError(error)}>
        {old && (
          <Button size="sm" icon="refresh" onClick={() => void app.client.daemon.restart({ stop_running: false }).catch((e: unknown) => app.toast({ title: app.describeError(e), tone: "danger" }))}>
            {t("modelLogs.restartEngine")}
          </Button>
        )}
      </SettingRow>
    );
  }
  const set = (on: boolean) =>
    void app.client.config
      .set({ key: "modelLogs.enabled", value: on, scope: "user", cwd: null })
      .then(onChanged)
      .catch((e: unknown) => app.toast({ title: app.describeError(e), tone: "danger" }));
  return (
    <SettingRow label={t("modelLogs.record")} description={t("modelLogs.recordHint")} locked={data?.locked ? t("permissions.managed") : null}>
      <Switch checked={!!data?.recording} disabled={!data || data.locked} aria-label={t("modelLogs.record")} onChange={set} />
    </SettingRow>
  );
}

function CallRow({ c, title, onOpen }: { c: ModelLogSummary; title: ReactNode; onOpen: () => void }) {
  const st = status(c);
  const dot = c.error ? "is-err" : c.cancelled || c.retries ? "is-warn" : "";
  return (
    <button type="button" className="mlog-row g-sgroup__flush" onClick={onOpen}>
      <span className={`mlog-dot ${dot}`} />
      <span className="mlog-row__main">
        <span className="mlog-row__title">
          {title}
          {c.purpose && c.purpose !== "turn" && <Badge>{c.purpose}</Badge>}
          {st && <Badge tone={st.tone}>{st.label}</Badge>}
        </span>
        <span className="mlog-row__sub">
          {c.model} · {c.error ? c.error : (c.finish ?? "—")} · {fmtTime(c.started_ms)}
        </span>
      </span>
      <span className="mlog-row__meta">
        <span title={t("modelLogs.inputTokens")}>{t("modelLogs.in", { n: fmtTok(c.input_tokens) })}</span>
        <span title={t("modelLogs.outputTokens")}>{t("modelLogs.out", { n: fmtTok(c.output_tokens) })}</span>
        <span>{fmtMs(c.total_ms)}</span>
      </span>
      <Icon name="chevronRight" size={14} />
    </button>
  );
}

/** Settings → Models: the Model logs card. */
export function ModelLogsCard() {
  const app = useApp();
  const { data, error, reload } = useLogs({ limit: 3 });
  const open = (item: string) => app.setUi({ settingsItem: item });
  const sessionTitle = (id?: string | null) => (id ? (app.sessions.get(id)?.title ?? t("modelLogs.untitled")) : t("modelLogs.noSession"));
  return (
    <SettingsGroup title={t("modelLogs.title")} action={data?.recording ? <Badge tone="success">{t("modelLogs.recording")}</Badge> : undefined}>
      <RecordSwitch data={data} error={error} onChanged={reload} />
      {data?.items.map((c) => <CallRow key={c.id} c={c} title={sessionTitle(c.session_id)} onOpen={() => open(`logs/${c.id}`)} />)}
      {!!data && (data.total_count > 0 || data.recording) && (
        <SettingRow label={<span className="muted mlog-small">{data.total_count ? t("modelLogs.stored", { n: data.total_count, size: formatBytes(data.total_bytes), days: data.retention_days }) : t("modelLogs.empty")}</span>}>
          <Button size="sm" icon="chevronRight" onClick={() => open("logs")}>
            {t("modelLogs.viewAll")}
          </Button>
        </SettingRow>
      )}
    </SettingsGroup>
  );
}

/** `settingsItem` `logs` or `logs/<id>` under Models. */
export function ModelLogsPage({ item }: { item: string }) {
  const id = item.startsWith("logs/") ? item.slice(5) : null;
  return id ? <CallDetail id={id} /> : <LogList />;
}

function Crumbs({ trail }: { trail: { label: string; item?: string | null }[] }) {
  const app = useApp();
  return (
    <nav className="mlog-crumbs" aria-label={t("modelLogs.title")}>
      {trail.map((c, i) => (
        <span key={i} className="mlog-crumbs__seg">
          {i > 0 && <Icon name="chevronRight" size={12} />}
          {c.item !== undefined ? (
            <button type="button" onClick={() => app.setUi({ settingsSection: "models", settingsItem: c.item })}>
              {c.label}
            </button>
          ) : (
            <span aria-current="page">{c.label}</span>
          )}
        </span>
      ))}
    </nav>
  );
}

function LogList() {
  const app = useApp();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [issues, setIssues] = useState<"all" | "issues">("all");
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => {
    const h = setTimeout(() => setQuery(q), 250);
    return () => clearTimeout(h);
  }, [q]);
  const { data, error, reload } = useLogs({ limit: 300, issues_only: issues === "issues", query: query || undefined });
  const groups = useMemo(() => groupBySession(data?.items ?? []), [data]);
  const fail = (e: unknown) => app.toast({ title: app.describeError(e), tone: "danger" });
  const setRetention = (v: string) => void app.client.config.set({ key: "modelLogs.retentionDays", value: Number(v), scope: "user", cwd: null }).then(reload, fail);
  const clear = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      setTimeout(() => setConfirmClear(false), 4000);
      return;
    }
    setConfirmClear(false);
    void app.client.model_logs.clear({}).then(reload, fail);
  };
  const sessionTitle = (id: string | null) => (id ? (app.sessions.get(id)?.title ?? t("modelLogs.untitled")) : t("modelLogs.noSession"));

  return (
    <>
      <Crumbs trail={[{ label: t("settings.section.models"), item: null }, { label: t("modelLogs.title") }]} />
      <header className="settings__header">
        <h1 className="settings__title">{t("modelLogs.title")}</h1>
        <p className="settings__lede">{t("modelLogs.lede")}</p>
      </header>
      <div className="settings__content">
        <SettingsGroup title={t("modelLogs.recordingGroup")}>
          <RecordSwitch data={data} error={error} onChanged={reload} />
          <SettingRow label={t("modelLogs.keep")} description={t("modelLogs.keepHint")}>
            <Select
              aria-label={t("modelLogs.keep")}
              value={String(data?.retention_days ?? 7)}
              onChange={setRetention}
              options={RETENTION.map((d) => ({ value: String(d), label: t(d === 1 ? "modelLogs.day" : "modelLogs.days", { n: d }) }))}
            />
          </SettingRow>
          <SettingRow label={t("modelLogs.storage")} description={data ? t("modelLogs.storageValue", { n: data.total_count, size: formatBytes(data.total_bytes) }) : "…"}>
            {data?.dir && (
              <Button size="sm" icon="folder" onClick={() => void app.platform.openPath(data.dir).catch(fail)}>
                {t("modelLogs.openFolder")}
              </Button>
            )}
            <Button size="sm" icon="trash" variant={confirmClear ? "danger" : "secondary"} disabled={!data?.total_count} onClick={clear}>
              {confirmClear ? t("modelLogs.clearConfirm") : t("modelLogs.clear")}
            </Button>
          </SettingRow>
        </SettingsGroup>

        <section>
          <div className="mlog-toolbar">
            <label className="search">
              <Icon name="search" size={14} />
              <span className="g-sr-only">{t("modelLogs.search")}</span>
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("modelLogs.search")} />
            </label>
            <Segmented
              label={t("modelLogs.filter")}
              value={issues}
              onChange={setIssues}
              options={[
                { value: "all", label: t("modelLogs.all") },
                { value: "issues", label: t("modelLogs.issues") },
              ]}
            />
          </div>
          {error ? <p className="muted">{app.describeError(error)}</p> : null}
          {data && !data.items.length && <p className="muted settings-empty">{query || issues === "issues" ? t("modelLogs.noMatch") : data.recording ? t("modelLogs.empty") : t("modelLogs.off")}</p>}
          {groups.map((g) => (
            <SettingsGroup key={g.sessionId ?? "-"} title={sessionTitle(g.sessionId)}>
              {g.calls.map((c) => (
                <CallRow
                  key={c.id}
                  c={c}
                  title={
                    c.turnNo ? (
                      <>
                        {t("modelLogs.turn", { n: c.turnNo })}
                        {c.callsInTurn > 1 && c.step ? <span className="muted"> · {t("modelLogs.callOf", { n: c.step, of: c.callsInTurn })}</span> : null}
                      </>
                    ) : (
                      c.model
                    )
                  }
                  onOpen={() => app.setUi({ settingsItem: `logs/${c.id}` })}
                />
              ))}
            </SettingsGroup>
          ))}
        </section>
      </div>
    </>
  );
}

type Tab = "request" | "response" | "raw";

function Section({ title, right, open, children }: { title: ReactNode; right?: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <details className="g-sgroup__flush mlog-sec" open={open}>
      <summary>
        <Icon name="chevronRight" size={14} />
        <span className="mlog-sec__title">{title}</span>
        <span className="mlog-sec__right">{right}</span>
      </summary>
      <div className="mlog-sec__body">{children}</div>
    </details>
  );
}

const tokLabel = (chars: number) => t("modelLogs.approxTok", { n: approxTokens(chars).toLocaleString() });

function CopyButton({ label, text }: { label: MsgKey; text: () => string }) {
  const app = useAppStatic();
  return (
    <Button size="sm" variant="ghost" icon="copy" onClick={() => void copyText(app, text())}>
      {t(label)}
    </Button>
  );
}

function CallDetail({ id }: { id: string }) {
  const app = useApp();
  const [tab, setTab] = useState<Tab>("request");
  const res = useAsync(() => app.client.model_logs.get({ id }), [id]);
  const rec = (res.data?.record ?? null) as CallRecord | null;
  const req = useMemo(() => (rec ? parseRequest(rec) : null), [rec]);
  const out = useMemo(() => (rec ? assembleResponse(rec) : null), [rec]);
  const sid = rec?.tag?.session_id ?? null;
  const sessionTitle = sid ? (app.sessions.get(sid)?.title ?? t("modelLogs.untitled")) : t("modelLogs.noSession");
  const trail = [{ label: t("settings.section.models"), item: null }, { label: t("modelLogs.title"), item: "logs" }, { label: sessionTitle }];

  if (res.error) {
    return (
      <>
        <Crumbs trail={trail} />
        <p className="muted">{app.describeError(res.error)}</p>
      </>
    );
  }
  if (!rec || !req || !out) return <Crumbs trail={trail} />;

  const u = rec.usage;
  const cacheHit = u && u.input_total ? Math.round((u.cache_read / u.input_total) * 100) : null;
  const st = status({ error: rec.error, cancelled: rec.cancelled, retries: rec.attempts.length - 1, status: rec.response_status });
  const kinds = { system: 0, memory: 0, context: 0 };
  for (const s of req.system) kinds[sectionKind(s.key)] += s.text.length;
  const toolChars = req.tools.reduce((a, x) => a + x.chars, 0);
  const msgChars = req.messages.reduce((a, x) => a + x.chars, 0);
  const bar: [string, number, string][] = [
    [t("modelLogs.sec.system"), kinds.system, "mlog-c-sys"],
    [t("modelLogs.sec.memory"), kinds.memory, "mlog-c-mem"],
    [t("modelLogs.sec.context"), kinds.context, "mlog-c-ctx"],
    [t("modelLogs.sec.tools"), toolChars, "mlog-c-tool"],
    [t("modelLogs.sec.messages"), msgChars, "mlog-c-msg"],
  ];
  const memory = req.system.filter((s) => sectionKind(s.key) === "memory");
  const context = req.system.filter((s) => sectionKind(s.key) === "context");
  const system = req.system.filter((s) => sectionKind(s.key) === "system");

  return (
    <>
      <Crumbs trail={trail} />
      <header className="settings__header mlog-head">
        <div>
          <h1 className="settings__title">{rec.tag?.purpose && rec.tag.purpose !== "turn" ? `${rec.tag.purpose} · ${rec.model}` : rec.tag?.step ? t("modelLogs.callN", { n: rec.tag.step }) : rec.model}</h1>
          <div className="mlog-badges">
            {st ? <Badge tone={st.tone}>{st.label}</Badge> : <Badge tone="success">{rec.response_status ?? 200} OK</Badge>}
            <Badge>{rec.model}</Badge>
            <Badge>{rec.provider}</Badge>
            <Badge>{rec.protocol}</Badge>
            <Badge>{fmtDate(rec.started_ms)}</Badge>
          </div>
        </div>
        <div className="mlog-actions">
          {sid && app.sessions.has(sid) && (
            <Button size="sm" icon="chat" onClick={() => app.selectSession(sid)}>
              {t("modelLogs.openChat")}
            </Button>
          )}
          <CopyButton label="modelLogs.copyJson" text={() => JSON.stringify(rec, null, 2)} />
        </div>
      </header>
      <div className="settings__content">
        <SettingsGroup title={t("modelLogs.summary")}>
          <div className="mlog-stats g-sgroup__flush">
            <div>
              <b>{u ? u.input_total.toLocaleString() : "—"}</b>
              <small>{t("modelLogs.inputTokens")}</small>
            </div>
            <div>
              <b>{cacheHit == null ? "—" : `${cacheHit}%`}</b>
              <small>{t("modelLogs.cacheHit")}</small>
            </div>
            <div>
              <b>{u ? u.output_total.toLocaleString() : "—"}</b>
              <small>{t("modelLogs.outputTokens")}</small>
            </div>
            <div>
              <b>{fmtMs(rec.ttft_ms)}</b>
              <small>{t("modelLogs.ttft")}</small>
            </div>
            <div>
              <b>{fmtMs(rec.total_ms)}</b>
              <small>{t("modelLogs.total")}</small>
            </div>
            <div>
              <b>{rec.attempts.length}</b>
              <small>{t("modelLogs.attempts")}</small>
            </div>
          </div>
          <div className="mlog-bar">
            <div className="mlog-bar__track">
              {bar.filter(([, n]) => n > 0).map(([label, n, cls]) => (
                <span key={label} className={cls} style={{ flexGrow: n }} title={`${label} · ${tokLabel(n)}`} />
              ))}
            </div>
            <div className="mlog-bar__legend">
              {bar.filter(([, n]) => n > 0).map(([label, n, cls]) => (
                <span key={label}>
                  <i className={cls} />
                  {label} {tokLabel(n)}
                </span>
              ))}
            </div>
          </div>
        </SettingsGroup>

        {(rec.attempts.length > 1 || rec.error) && (
          <SettingsGroup title={t("modelLogs.attempts")}>
            {rec.attempts.map((a, i) => (
              <SettingRow key={i} label={`#${i + 1} · ${a.status ?? "—"}`} description={a.error ?? (a.status && a.status < 300 ? t("modelLogs.ok") : undefined)}>
                <span className="muted mlog-small">
                  +{fmtMs(a.at_ms)} · {fmtMs(a.ms)}
                </span>
              </SettingRow>
            ))}
          </SettingsGroup>
        )}

        <Segmented
          label={t("modelLogs.view")}
          value={tab}
          onChange={setTab}
          options={[
            { value: "request", label: t("modelLogs.tab.request") },
            { value: "response", label: t("modelLogs.tab.response") },
            { value: "raw", label: t("modelLogs.tab.raw") },
          ]}
        />

        {tab === "request" && (
          <SettingsGroup title={t("modelLogs.sentToModel")} action={<CopyButton label="modelLogs.copy" text={() => req.system.map((s) => s.text).join("\n\n")} />}>
            <Section open title={t("modelLogs.sec.system")} right={tokLabel(kinds.system)}>
              {system.map((s, i) => (
                <pre key={i} className="mlog-pre">
                  {s.text}
                </pre>
              ))}
            </Section>
            <Section open={memory.length > 0} title={`${t("modelLogs.sec.memory")} · ${memory.length}`} right={tokLabel(kinds.memory)}>
              {memory.length ? memory.map((s) => <Labeled key={s.key} k={s.key} text={s.text} />) : <p className="muted mlog-pad">{t("modelLogs.none")}</p>}
            </Section>
            <Section title={`${t("modelLogs.sec.context")} · ${context.length}`} right={tokLabel(kinds.context)}>
              {context.length ? context.map((s) => <Labeled key={s.key} k={s.key} text={s.text} />) : <p className="muted mlog-pad">{t("modelLogs.none")}</p>}
            </Section>
            <Section title={`${t("modelLogs.sec.tools")} · ${req.tools.length}`} right={tokLabel(toolChars)}>
              {req.tools.map((x, i) => (
                <div key={i} className="mlog-line">
                  <span className="mono">{x.name}</span>
                  <span className="mlog-line__text muted">{x.description}</span>
                  <span className="muted">{approxTokens(x.chars)}</span>
                </div>
              ))}
            </Section>
            <Section open title={`${t("modelLogs.sec.messages")} · ${req.messages.length}`} right={tokLabel(msgChars)}>
              {req.messages.map((m, i) => (
                <details key={i} className={`mlog-msg ${i === req.messages.length - 1 ? "is-last" : ""}`}>
                  <summary>
                    <span className="mlog-msg__n">#{i + 1}</span>
                    <Badge tone={m.role === "assistant" || m.role === "model" ? "accent" : "neutral"}>{m.role}</Badge>
                    <span className="mlog-line__text">
                      <span className="muted">{m.kinds} · </span>
                      {m.text.slice(0, 200)}
                    </span>
                    <span className="muted">{approxTokens(m.chars)}</span>
                  </summary>
                  <pre className="mlog-pre">{m.text}</pre>
                </details>
              ))}
            </Section>
            <Section title={t("modelLogs.sec.params")}>
              {req.params.map(([k, v]) => (
                <div key={k} className="mlog-line">
                  <span>{k}</span>
                  <span className="mlog-line__text" />
                  <span className="mono muted">{v}</span>
                </div>
              ))}
            </Section>
          </SettingsGroup>
        )}

        {tab === "response" && (
          <>
            <SettingsGroup title={t("modelLogs.finalMessage")} action={<CopyButton label="modelLogs.copy" text={() => out.text} />}>
              {out.thinking && <Labeled k={t("modelLogs.thinking")} text={out.thinking} />}
              {out.text && <Labeled k={t("modelLogs.text")} text={out.text} />}
              {out.toolCalls.map((c, i) => (
                <Labeled key={i} k={`tool_use · ${c.name}`} text={c.input} />
              ))}
              {!out.thinking && !out.text && !out.toolCalls.length && <p className="muted">{rec.error ?? t("modelLogs.noOutput")}</p>}
              <SettingRow label={t("modelLogs.finish")}>
                <span className="mono muted">{rec.finish ?? (rec.cancelled ? t("modelLogs.cancelled") : "—")}</span>
              </SettingRow>
            </SettingsGroup>
            <SettingsGroup title={t("modelLogs.stream", { n: rec.frames.length })}>
              <div className="mlog-events g-sgroup__flush">
                {rec.frames.map((f, i) => (
                  <div key={i} className="mlog-ev">
                    <span className="mlog-ev__t">+{f.t_ms}ms</span>
                    <span className="mlog-ev__k">{frameKind(f)}</span>
                    <span className="mlog-ev__d">{f.data}</span>
                  </div>
                ))}
                {rec.frames_truncated && <p className="muted mlog-pad">{t("modelLogs.truncated")}</p>}
              </div>
            </SettingsGroup>
          </>
        )}

        {tab === "raw" && (
          <>
            <SettingsGroup
              title={t("modelLogs.rawRequest")}
              action={
                <>
                  <CopyButton label="modelLogs.copyJson" text={() => rec.request_body} />
                  <CopyButton label="modelLogs.copyCurl" text={() => curl(rec)} />
                </>
              }
            >
              <pre className="mlog-pre mlog-pre--tall g-sgroup__flush">{rawRequest(rec)}</pre>
            </SettingsGroup>
            <SettingsGroup title={t("modelLogs.rawResponse")} action={<CopyButton label="modelLogs.copy" text={() => rawResponse(rec)} />}>
              <pre className="mlog-pre mlog-pre--tall g-sgroup__flush">{rawResponse(rec)}</pre>
            </SettingsGroup>
          </>
        )}
      </div>
    </>
  );
}

function Labeled({ k, text }: { k: string; text: string }) {
  return (
    <div className="mlog-labeled">
      <Badge tone="accent">{k}</Badge>
      <pre className="mlog-pre">{text}</pre>
    </div>
  );
}
