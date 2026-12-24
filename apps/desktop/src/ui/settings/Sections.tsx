// Hand-built Settings sections (05 §4 table), laid out as titled cards of rows. Methods the
// engine doesn't serve show "Not available from this engine yet" instead of failing.
import { useState, type ReactNode } from "react";
import type { MemoryItem } from "@genie/protocol";
import { applyAppearance, Badge, Button, Dialog, IconButton, Input, Segmented, Select, SettingRow, SettingsGroup, Stepper, Switch, Textarea, type ChatFont, type Density, type ThemePref } from "@genie/ui";
import { formatCost, formatTokens, t, type MsgKey } from "../../i18n";
import { PetStudio } from "../code/PetStudio";
import { errorKind, type CliInstall } from "../../platform";
import { useApp, useAsync } from "../context";
import { BG_KINDS, BG_SCREENS } from "../ChatBackground";
import type { BgKind } from "../../state/app";
import { DeleteAllData } from "./ManageSections";
export { DeveloperSection } from "./Developer";
import { OverallBudget } from "../BudgetGuard";
import { stepZoom, ZOOM_STEPS } from "./schema";
import { CardDisclosure, CardNote, SectionDisclosure } from "./parts";
import { Loading } from "../Loading";

export function Unavailable({ error }: { error: unknown }) {
  const app = useApp();
  if (!error) return null;
  return <CardNote>{errorKind(error) === "method_not_found" ? t("settings.notServed") : app.describeError(error)}</CardNote>;
}

/** Loading / error / empty for a card fed by one request. Renders nothing once there is data to show. */
function LoadState({ loading, error, empty, emptyText }: { loading: boolean; error: unknown; empty: boolean; emptyText: string }) {
  if (error) return <Unavailable error={error} />;
  if (loading) return <CardNote><Loading /></CardNote>;
  if (empty) return <CardNote>{emptyText}</CardNote>;
  return null;
}

type ImportItem = { id?: string; name?: string; source?: string; kind?: string; status?: string };

/** Settings → Code: the engine's Code settings, then the pet (it only appears in Code sessions). */
export function CodeSection({ fields }: { fields: ReactNode }) {
  return (
    <>
      {fields}
      {/* The studio draws its own card. */}
      <SettingsGroup title={t("code.pet.label")} className="g-sgroup--bare">
        <PetStudio />
      </SettingsGroup>
    </>
  );
}

export function GeneralSection({ updates }: { /** The schema-generated Updates card. */ updates: ReactNode }) {
  const app = useApp();
  const [report, setReport] = useState<{ items?: ImportItem[] } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const items = report?.items ?? [];
  const pending = items.filter((i) => i.status === "import" || i.status === "conflict");
  return (
    <>
      {updates}
      <SettingsGroup title={t("settings.group.notifications")}>
        <SettingRow label={t("settings.osNotifications")} description={t("settings.osNotificationsHint")}>
          <Switch checked={app.ui.osNotifications} onChange={(v) => app.setUi({ osNotifications: v })} aria-label={t("settings.osNotifications")} />
        </SettingRow>
        <SettingRow label={t("settings.completionSound")} description={t("settings.completionSoundHint")}>
          <Switch checked={app.ui.completionSound} onChange={(v) => (app.setUi({ completionSound: v }), v && app.chime())} aria-label={t("settings.completionSound")} />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title={t("settings.group.tools")}>
        <SettingRow
          label={t("settings.import")}
          description={report ? (items.length ? t("settings.importFound", { n: items.length }) : t("settings.importNothing")) : t("settings.importHint")}
        >
          <Button size="sm" onClick={() => void app.client.import.scan({}).then((r) => (setErr(null), setReport(r.report as typeof report)), setErr)}>
            {t("settings.importScan")}
          </Button>
          {pending.length > 0 && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => void app.client.import.apply({}).then((r) => (setReport(r.report as typeof report), app.toast({ title: t("settings.imported"), tone: "success" })), setErr)}
            >
              {t("settings.importApply")}
            </Button>
          )}
        </SettingRow>
        {items.length > 0 && (
          <CardDisclosure label={t("settings.importDetails")}>
            {items.map((i, n) => (
              <SettingRow key={i.id ?? n} label={i.name || i.id || "—"} description={[i.source, i.kind].filter(Boolean).join(" · ") || undefined}>
                {i.status && <Badge tone={i.status === "conflict" ? "warning" : i.status === "import" ? "info" : "neutral"}>{i.status}</Badge>}
              </SettingRow>
            ))}
          </CardDisclosure>
        )}
        {err != null && <Unavailable error={err} />}
        <InstallCli />
      </SettingsGroup>
      <SettingsGroup title={t("settings.group.advanced")}>
        <SettingRow label={t("settings.showDeveloper")} description={t("settings.showDeveloperHint")}>
          <Switch checked={app.ui.showDeveloper} onChange={(v) => app.setUi({ showDeveloper: v })} aria-label={t("settings.showDeveloper")} />
        </SettingRow>
      </SettingsGroup>
    </>
  );
}

export function InstallCli() {
  const app = useApp();
  const [done, setDone] = useState<CliInstall | null>(null);
  const [busy, setBusy] = useState(false);
  const install = async () => {
    setBusy(true);
    try {
      setDone(await app.platform.installCli());
    } catch (e) {
      app.toast({ title: app.describeError(e), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingRow
      label={t("settings.installCli")}
      description={
        done ? (
          <>
            {t("settings.installed", { path: done.path })} {!done.on_path && t("settings.addToPath", { dir: done.dir })}
          </>
        ) : (
          t("settings.installCliHint")
        )
      }
    >
      <Button size="sm" disabled={busy} onClick={() => void install()}>
        {done ? t("settings.reinstall") : t("settings.install")}
      </Button>
    </SettingRow>
  );
}

export function AppearanceSection() {
  const app = useApp();
  const a = app.ui.appearance;
  const set = (patch: Partial<typeof a>) => {
    const next = { ...a, ...patch };
    app.setUi({ appearance: next });
    applyAppearance(next);
    if (patch.theme) void app.client.config.set({ key: "theme", value: patch.theme, scope: "user" }).catch(() => {});
  };
  return (
    <>
      <SettingsGroup title={t("appearance.group.display")}>
        <SettingRow label={t("appearance.theme")} description={t("appearance.themeHint")} htmlFor="set-theme">
          <Select id="set-theme" value={a.theme} onChange={(v) => set({ theme: v as ThemePref })} options={(["system", "light", "dark"] as const).map((v) => ({ value: v, label: t(`appearance.${v}`) }))} />
        </SettingRow>
        <SettingRow label={t("appearance.density")} description={t("appearance.densityHint")} htmlFor="set-density">
          <Select id="set-density" value={a.density} onChange={(v) => set({ density: v as Density })} options={(["comfortable", "compact"] as const).map((v) => ({ value: v, label: t(`appearance.${v}`) }))} />
        </SettingRow>
        <SettingRow label={t("appearance.wrap")} description={t("appearance.wrapHint")}>
          <Switch checked={app.ui.codeWrap} onChange={(v) => app.setUi({ codeWrap: v })} aria-label={t("appearance.wrap")} />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title={t("appearance.group.background")}>
        {BG_SCREENS.map((screen) => (
          <SettingRow key={screen} label={t(`appearance.bg.${screen}`)} description={t(`appearance.bg.${screen}Hint`)} htmlFor={`set-bg-${screen}`}>
            <Select
              id={`set-bg-${screen}`}
              value={app.ui.backgrounds[screen]}
              onChange={(v) => app.setUi({ backgrounds: { ...app.ui.backgrounds, [screen]: v as BgKind } })}
              options={BG_KINDS.map((k) => ({ value: k, label: t(`appearance.bg.kind.${k}`) }))}
            />
          </SettingRow>
        ))}
      </SettingsGroup>
      <SettingsGroup title={t("appearance.group.typography")}>
        <SettingRow label={t("appearance.zoom")} description={t("appearance.zoomHint")}>
          <Stepper label={t("appearance.zoom")} value={app.ui.zoom} min={ZOOM_STEPS[0]} max={ZOOM_STEPS[ZOOM_STEPS.length - 1]} next={stepZoom} format={(v) => `${Math.round(v * 100)}%`} onChange={(zoom) => app.setUi({ zoom })} />
        </SettingRow>
        <SettingRow label={t("appearance.fontSize")} description={t("appearance.fontSizeHint")}>
          <Stepper label={t("appearance.fontSize")} value={a.fontSize} min={12} max={30} onChange={(fontSize) => set({ fontSize })} />
        </SettingRow>
        <SettingRow label={t("appearance.chatFont")} description={t("appearance.chatFontHint")} htmlFor="set-chat-font">
          <Select id="set-chat-font" value={a.chatFont} onChange={(v) => set({ chatFont: v as ChatFont })} options={(["default", "poppins", "dyslexia"] as const).map((f) => ({ value: f, label: t(`appearance.font.${f}`) }))} />
        </SettingRow>
      </SettingsGroup>
    </>
  );
}

export function GenieSection() {
  const app = useApp();
  const mem = useAsync(() => app.client.memory.list({}), []);
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState<MemoryItem | null>(null);
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const fail = (e: unknown) => app.toast({ title: app.describeError(e), tone: "danger" });
  const items = mem.data?.items ?? [];
  return (
    <>
      <SettingsGroup
        title={t("memory.saved")}
        action={
          items.length > 0 && (
            <Button size="sm" variant="ghost" className="g-btn--danger-text" onClick={() => setConfirm(true)}>
              {t("memory.reset")}
            </Button>
          )
        }
      >
        <LoadState loading={!mem.data} error={mem.error} empty={!items.length} emptyText={t("memory.empty")} />
        {items.map((m) => (
          <SettingRow
            key={m.memory_id}
            label={m.title || m.text}
            description={m.title && m.title.trim() !== m.text.trim() ? m.text : undefined}
            extra={
              <>
                <Badge>{m.scope === "global" ? t("memory.scopeGlobal") : (app.projects.find((p) => p.project_id === m.scope)?.name ?? m.scope)}</Badge>
                {m.pinned && <Badge tone="info">{t("memory.pinned")}</Badge>}
                {m.stale && <Badge tone="warning" title={t("memory.staleHint")}>{t("memory.stale")}</Badge>}
                {!!m.uses && <Badge title={t("memory.usesHint")}>{t("memory.uses", { n: m.uses })}</Badge>}
              </>
            }
          >
            <IconButton
              icon="pin"
              size="sm"
              label={m.pinned ? t("memory.unpin") : t("memory.pin")}
              aria-pressed={!!m.pinned}
              onClick={() => void app.client.memory.set_pinned({ memory_id: m.memory_id, pinned: !m.pinned }).then(mem.reload, fail)}
            />
            <IconButton icon="edit" size="sm" label={t("chat.edit")} onClick={() => (setEditing(m), setText(m.text), setTitle(m.title ?? ""))} />
            <IconButton icon="trash" size="sm" label={t("common.delete")} onClick={() => void app.confirm({ title: t("memory.deleteTitle"), body: m.title || m.text.slice(0, 120), action: t("common.delete") }).then((ok) => {
 if (ok) void app.client.memory.delete({ memory_id: m.memory_id }).then(mem.reload, fail);
 })} />
          </SettingRow>
        ))}
      </SettingsGroup>
      <Dialog
        open={!!editing}
        title={t("chat.edit")}
        onClose={() => setEditing(null)}
        footer={
          <Button
            variant="primary"
            onClick={() =>
              void app.client.memory
                // An unchanged title is left out, so one derived from the text follows it.
                .update({ memory_id: editing!.memory_id, text, ...(title !== (editing!.title ?? "") ? { title } : {}) })
                .then(() => (setEditing(null), mem.reload()), fail)
            }
          >
            {t("common.save")}
          </Button>
        }
      >
        <div className="stack">
          <label className="muted">{t("memory.titleLabel")}</label>
          <Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder={t("memory.titlePlaceholder")} />
          <label className="muted">{t("memory.textLabel")}</label>
          <Textarea value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      </Dialog>
      <Dialog
        open={confirm}
        title={t("memory.reset")}
        onClose={() => setConfirm(false)}
        footer={
          <>
            <Button onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
            <Button variant="danger" onClick={() => void app.client.memory.reset({}).then(() => (setConfirm(false), mem.reload()), fail)}>
              {t("memory.reset")}
            </Button>
          </>
        }
      >
        {t("memory.resetConfirm")}
      </Dialog>
    </>
  );
}

/** Capabilities → Browser: what's installed and "Clear data". Sits under the browser.* switches. */
export function BrowserDataRow() {
  const app = useApp();
  const browser = useAsync(() => app.client.browser.status({}), []);
  const fail = (e: unknown) => app.toast({ title: app.describeError(e), tone: "danger" });
  const found = browser.data?.installed ?? [];
  if (!browser.data) return <LoadState loading={!browser.error} error={browser.error} empty={false} emptyText="" />;
  return (
    <SettingRow label={t("capabilities.browserLabel")} description={found.length ? found.map((b) => t("capabilities.browserFound", { kind: b.kind, version: b.version })).join(", ") : t("browser.none")}>
      {/* Nothing to clear until a browser is installed. */}
      {found.length > 0 && <Button size="sm" onClick={() => void app.confirm({ title: t("browser.clearDataConfirmTitle"), body: t("browser.clearDataConfirm"), action: t("browser.clearDataAction") }).then((ok) => {
 if (ok) void app.client.browser.data.clear({ what: "all" }).then(() => void app.toast({ title: t("capabilities.cleared"), tone: "success" }), fail);
 })}>
        {t("capabilities.clearData")}
      </Button>}
    </SettingRow>
  );
}

/** Where a skill came from, as the engine reports it (genie-skills SkillSource). */
const SKILL_SOURCE: Record<string, MsgKey> = {
  builtin: "skills.source.builtin",
  user: "skills.source.user",
  project: "skills.source.project",
  upload: "skills.source.upload",
  directory: "skills.source.directory",
};

/** Capabilities: site permissions (only when some are saved) and skills. */
export function CapabilitiesSection() {
  const app = useApp();
  const skills = useAsync(() => app.client.skill.list({}), []);
  const sites = useAsync(() => app.client.browser.sites.list({}), []);
  const fail = (e: unknown) => app.toast({ title: app.describeError(e), tone: "danger" });
  return (
    <>
      {sites.data && sites.data.sites.length > 0 && (
        <SettingsGroup title={t("capabilities.sites")}>
          {sites.data.sites.map((s) => (
            <SettingRow key={s.origin} label={<code>{s.origin}</code>}>
              <Select value={s.state} onChange={(v) => void app.client.browser.sites.set({ origin: s.origin, state: v as typeof s.state }).then(sites.reload, fail)} options={["blocked", "ask", "read", "act"].map((x) => ({ value: x, label: x[0].toUpperCase() + x.slice(1) }))} />
            </SettingRow>
          ))}
        </SettingsGroup>
      )}
      <SettingsGroup title={t("capabilities.skills")}>
        <LoadState loading={!skills.data} error={skills.error} empty={!skills.data?.skills.length} emptyText={t("capabilities.noSkills")} />
        {skills.data?.skills.map((s) => (
          <SettingRow key={s.id} label={s.name} description={[s.description, SKILL_SOURCE[s.source] ? t(SKILL_SOURCE[s.source]!) : s.source].filter(Boolean).join(" · ")}>
            <Switch checked={s.enabled} aria-label={s.name} onChange={(v) => void app.client.skill.set_enabled({ id: s.id, enabled: v }).then(skills.reload, fail)} />
          </SettingRow>
        ))}
      </SettingsGroup>
    </>
  );
}

const MCP_TONE = { connected: "success", failed: "danger", needs_auth: "warning" } as const;

export function ConnectorsSection({ advanced }: { /** The raw `mcpServers` editor, under a disclosure. */ advanced?: ReactNode }) {
  const app = useApp();
  const list = useAsync(() => app.client.mcp.list({}), [app.mcpVersion]);
  const [logs, setLogs] = useState<{ name: string; lines: string[] } | null>(null);
  const fail = (e: unknown) => app.toast({ title: app.describeError(e), tone: "danger" });
  return (
    <>
      <SettingsGroup title={t("connectors.title")}>
        <LoadState loading={!list.data} error={list.error} empty={!list.data?.servers.length} emptyText={t("connectors.none")} />
        {list.data?.servers.map((s) => (
          <SettingRow
            key={s.name}
            label={s.name}
            extra={<Badge tone={MCP_TONE[s.status as keyof typeof MCP_TONE] ?? "neutral"}>{s.status}</Badge>}
            description={
              <>
                {s.tools} tools · {s.scope}
                {s.error && <span className="error-text settings-row-error">{s.error}</span>}
              </>
            }
          >
            {s.status === "needs_auth" && (
              <Button size="sm" onClick={() => void app.client.mcp.auth.start({ name: s.name }).then((r) => app.platform.openExternal(r.auth_url), fail)}>
                {t("connectors.signIn")}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void app.client.mcp.logs({ name: s.name, tail: 200 }).then((r) => setLogs({ name: s.name, lines: r.lines }), fail)}>
              {t("connectors.logs")}
            </Button>
            <IconButton icon="trash" size="sm" label={t("common.delete")} onClick={() => void app.confirm({ title: t("connectors.removeTitle", { name: s.name }), body: t("connectors.removeBody"), action: t("common.delete") }).then((ok) => {
 if (ok) void app.client.mcp.remove({ name: s.name, scope: s.scope }).then(list.reload, fail);
 })} />
            <Switch checked={s.status !== "disabled"} aria-label={t("connectors.enabled")} onChange={(v) => void app.client.mcp.set_enabled({ name: s.name, enabled: v }).then(list.reload, fail)} />
          </SettingRow>
        ))}
        <SettingRow label={t("connectors.add")} description={t("connectors.addHint")}>
          <Button icon="plug" onClick={() => app.openDeepLink("genie://connectors")}>
            {t("connectors.openPage")}
          </Button>
        </SettingRow>
      </SettingsGroup>
      {advanced && (
        <SectionDisclosure label={t("connectors.json")} hint={t("connectors.jsonHint")}>
          {advanced}
        </SectionDisclosure>
      )}
      <Dialog open={!!logs} title={`${logs?.name ?? ""} · ${t("connectors.logs")}`} width={760} onClose={() => setLogs(null)} footer={<Button onClick={() => setLogs(null)}>{t("common.close")}</Button>}>
        <pre className="code">{logs?.lines.join("\n")}</pre>
      </Dialog>
    </>
  );
}

/** All usage at a glance: today, last 7 days, last 30 days and all time (tokens in/out, cost). */
function UsageOverview() {
  const app = useApp();
  const rows = useAsync(() => app.client.usage.query({ from: "2000-01-01T00:00:00Z", to: new Date().toISOString(), group_by: ["day"] }), []);
  if (!rows.data?.rows.length) return null;
  const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
  const sum = (sinceDay: string | null) => {
    const s = { input: 0, output: 0, usd: 0, days: 0 };
    for (const r of rows.data!.rows) {
      const d = r.keys[0] ?? "";
      if (sinceDay && d < sinceDay) continue;
      s.input += r.usage.input_tokens ?? 0;
      s.output += r.usage.output_tokens ?? 0;
      s.usd += r.cost.usd;
      s.days += 1;
    }
    return s;
  };
  const cards = [
    { k: t("usage.today"), s: sum(day(0)) },
    { k: t("usage.last7"), s: sum(day(6)) },
    { k: t("usage.last30short"), s: sum(day(29)) },
    { k: t("usage.allTime"), s: sum(null) },
  ];
  return (
    <SettingsGroup title={t("usage.overview")} className="g-sgroup--bare">
      <div className="usage-cards">
        {cards.map(({ k, s }) => (
          <div key={k} className="usage-card">
            <span className="usage-card__label">{k}</span>
            <strong className="usage-card__value">{formatTokens(s.input + s.output)} <span className="usage-card__unit">{t("usage.tokensUnit")}</span></strong>
            <span className="usage-card__meta">{t("usage.inOut", { input: formatTokens(s.input), output: formatTokens(s.output) })}</span>
            {s.usd > 0 && <span className="usage-card__meta">{formatCost(s.usd)}</span>}
          </div>
        ))}
      </div>
    </SettingsGroup>
  );
}

export function UsageSection() {
  const app = useApp();
  const to = new Date();
  const from = new Date(to.getTime() - 30 * 86_400_000);
  const [group, setGroup] = useState<"day" | "provider" | "model" | "project">("provider");
  const rows = useAsync(() => app.client.usage.query({ from: from.toISOString(), to: to.toISOString(), group_by: [group] }), [group]);
  // Bars follow cost, or tokens when every model is free (e.g. a company deployment).
  const tokensOf = (r: { usage: { input_tokens?: number; output_tokens?: number } }) => (r.usage.input_tokens ?? 0) + (r.usage.output_tokens ?? 0);
  const byCost = (rows.data?.rows ?? []).some((r) => r.cost.usd > 0);
  const barOf = (r: NonNullable<typeof rows.data>["rows"][number]) => (byCost ? r.cost.usd : tokensOf(r));
  const max = Math.max(1e-9, ...(rows.data?.rows ?? []).map(barOf));
  return (
    <>
      <UsageOverview />
      <OverallBudget />
      <SettingsGroup title={t("usage.last30")} action={<Segmented label={t("usage.groupBy")} value={group} onChange={setGroup} options={(["day", "provider", "model", "project"] as const).map((g) => ({ value: g, label: t(`usage.by.${g}`) }))} />}>
        <LoadState loading={!rows.data} error={rows.error} empty={!rows.data?.rows.length} emptyText={t("usage.none")} />
        {!!rows.data?.rows.length && (
          <table key={group} className="table table--usage m-tabview">
            <thead>
              <tr>
                <th>{t(`usage.by.${group}`)}</th>
                <th className="num">{t("usage.tokens")}</th>
                <th className="num">{t("usage.cost")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.data.rows.map((r) => (
                <tr key={r.keys.join("/")}>
                  <td>{r.keys.join(" · ") || t("usage.unassigned")}</td>
                  <td className="num">{formatTokens((r.usage.input_tokens ?? 0) + (r.usage.output_tokens ?? 0))}</td>
                  <td className="num">{formatCost(r.cost.usd)}</td>
                  <td style={{ width: "40%" }}>
                    <div className="bar" style={{ width: `${(barOf(r) / max) * 100}%` }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </SettingsGroup>
    </>
  );
}

export function PrivacySection() {
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const exportAll = async () => {
    const path = await app.platform.pickSavePath("genie-export.zip", [{ name: "Zip", extensions: ["zip"] }]).catch(() => null);
    if (!path) return;
    setBusy(true);
    try {
      await app.client.export.all({ path });
      app.toast({ title: t("row.exported", { path }), tone: "success" });
    } catch (e) {
      app.toast({ title: app.describeError(e), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsGroup title={t("settings.group.data")}>
      <SettingRow label={t("privacy.exportAll")} description={t("privacy.exportHint")}>
        <Button size="sm" disabled={busy} onClick={() => void exportAll()}>
          {t("privacy.export")}
        </Button>
      </SettingRow>
      <DeleteAllData />
    </SettingsGroup>
  );
}

export function AccountSection() {
  const app = useApp();
  const notices = useAsync(() => app.platform.notices(), []);
  const [name, setName] = useState(app.ui.displayName);
  return (
    <>
      <SettingsGroup title={t("account.profile")}>
        <SettingRow label={t("account.callYou")} description={t("account.callYouHint")} htmlFor="display-name">
          <Input id="display-name" value={name} placeholder={app.info?.user_name || t("sidebar.you")} onChange={(e) => setName(e.target.value)} onBlur={() => app.setUi({ displayName: name.trim() })} />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title={t("account.about")}>
        <SettingRow label={t("account.appVersion")}>
          <span className="muted">{app.info?.app_version ?? "—"}</span>
        </SettingRow>
        <SettingRow label={t("account.engineVersion")}>
          <span className="muted">{app.status.engine_version ?? "—"}</span>
        </SettingRow>
        <SettingRow label={t("account.licenceLabel")}>
          <span className="muted">{t("account.licence")}</span>
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title={t("account.notices")}>
        {notices.loading ? (
          <CardNote><Loading /></CardNote>
        ) : notices.data ? (
          <CardDisclosure label={t("account.showNotices")}>
            <pre className="code notices__text">{notices.data}</pre>
          </CardDisclosure>
        ) : (
          <CardNote>{t("account.noNotices")}</CardNote>
        )}
      </SettingsGroup>
    </>
  );
}
