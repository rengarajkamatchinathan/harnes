// Code environments (Claude Desktop's environment picker): the composer's "This computer ▾"
// menu, the folder card's "Choose environment ›" submenu, the connection banner, "Add SSH
// connection", "New environment" and the folder browser for engines on other machines.
import { useEffect, useState } from "react";
import type { FsListResult } from "@genie/protocol";
import { Banner, Button, Dialog, Field, Icon, Input, SearchMenu, Select, Spinner, Textarea, type IconName, type MenuItem } from "@genie/ui";
import { t } from "../../i18n";
import type { App } from "../../state/app";
import { LOCAL_ENV, formatEnvVars, newEnvId, parseEnvVars, sshTarget, type CustomEnvironment, type Environment, type SshConnection } from "../../state/environments";
import { useApp } from "../context";

export function envIcon(env: Environment): IconName {
  if (env.kind === "local") return "computer";
  if (env.kind === "wsl") return "terminal";
  if (env.kind === "ssh") return "server";
  return "layers";
}

function envHint(app: App, env: Environment): string | undefined {
  if (env.kind === "wsl") return t("env.wslHint");
  if (env.kind === "ssh") return sshTarget(env);
  if (env.kind === "custom") return app.environment(env.base)?.name;
  return undefined;
}

/** The environment rows, grouped as in Claude Desktop: Local, Cloud, SSH, saved ones. */
export function environmentItems(app: App): MenuItem[] {
  const current = app.ui.codeEnvironment;
  const row = (env: Environment, group: string): MenuItem => ({ id: `env:${env.id}`, label: env.name, title: envHint(app, env), hint: envHint(app, env), icon: envIcon(env), group, checked: env.id === current, onSelect: () => app.setCodeEnvironment(env.id) });
  const envs = app.environments;
  const remote = !!app.platform.environments;
  return [
    ...envs.filter((e) => e.kind === "local" || e.kind === "wsl").map((e) => row(e, t("env.group.local"))),
    { id: "cloud", label: t("env.cloudUnavailable"), hint: t("env.cloudUnavailableHint"), icon: "globe", group: t("env.group.cloud"), disabled: true },
    ...(remote ? envs.filter((e) => e.kind === "ssh").map((e) => row(e, t("env.group.ssh"))) : []),
    ...envs.filter((e) => e.kind === "custom").map((e) => row(e, t("env.group.saved"))),
  ];
}

export function environmentActions(app: App): MenuItem[] {
  return [
    ...(app.platform.environments ? [{ id: "add-ssh", label: t("env.addSsh"), icon: "plus" as const, keepFocus: true, onSelect: () => app.openEnvDialog({ kind: "ssh" }) }] : []),
    { id: "new-env", label: t("env.new"), icon: "plus", keepFocus: true, onSelect: () => app.openEnvDialog({ kind: "custom" }) },
  ];
}

/** The composer foot's environment chip ("This computer ▾"). */
export function EnvironmentMenu({ app }: { app: App }) {
  const env = app.codeEnv;
  const conn = app.envs.get(app.connectionId(env.id));
  const busy = conn && (conn.status.state === "connecting" || conn.status.state === "starting" || conn.status.state === "reconnecting");
  const items = environmentItems(app);
  return (
    <SearchMenu
      label={t("code.environment")}
      placeholder={t("env.search")}
      items={items.filter((i) => !i.disabled)}
      recent={items}
      actions={environmentActions(app)}
      empty={t("env.noMatch")}
      noMatch={t("env.noMatch")}
      placement="up"
      trigger={(p) => (
        <button className="textbtn composer-foot__item" title={envHint(app, env) ?? env.name} {...p}>
          <Icon name={envIcon(env)} size={14} />
          <span className="composer-foot__label">{env.name}</span>
          {busy && <Spinner label={t("env.status.connecting")} />}
          {conn?.status.state === "failed" && <Icon name="warning" size={12} />}
          <Icon name="chevronDown" size={12} />
        </button>
      )}
    />
  );
}

/** Connecting / failed card for the picker's environment (empty Code page). */
export function EnvironmentStatus({ app }: { app: App }) {
  const env = app.codeEnv;
  const id = app.connectionId(env.id);
  if (id === LOCAL_ENV) return null;
  const conn = app.envs.get(id);
  const name = app.environment(id)?.name ?? env.name;
  if (!conn || conn.status.state === "ready" || conn.status.state === "degraded") return null;
  if (conn.status.state === "failed")
    return (
      <Banner
        tone="danger"
        icon="warning"
        actions={
          <>
            <Button size="sm" onClick={() => app.retryEnv(id)}>
              {t("env.retry")}
            </Button>
            {app.environment(id)?.kind === "ssh" && (
              <Button size="sm" variant="ghost" onClick={() => app.openEnvDialog({ kind: "ssh", edit: app.environment(id) as SshConnection })}>
                {t("env.edit")}
              </Button>
            )}
          </>
        }
      >
        <strong>{t("env.failed", { name })}</strong>
        {conn.status.detail && <div className="env-status__detail">{conn.status.detail}</div>}
      </Banner>
    );
  return (
    <Banner tone="neutral" icon="server">
      {t("env.connecting", { name })}
    </Banner>
  );
}

/** "Add SSH connection" and its edit form. */
function SshDialog({ edit, onClose }: { edit?: SshConnection; onClose: () => void }) {
  const app = useApp();
  const [hosts, setHosts] = useState<{ alias: string; host?: string | null; user?: string | null; port?: number | null; identity_file?: string | null }[]>([]);
  const [name, setName] = useState(edit?.name ?? "");
  const [host, setHost] = useState(edit?.host ?? "");
  const [user, setUser] = useState(edit?.user ?? "");
  const [port, setPort] = useState(edit?.port ? String(edit.port) : "");
  const [identity, setIdentity] = useState(edit?.identityFile ?? "");
  const [geniePath, setGeniePath] = useState(edit?.geniePath ?? "");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    void app.platform.environments?.sshHosts().then(setHosts, () => {});
  }, [app]);
  const fromConfig = (alias: string) => {
    const h = hosts.find((x) => x.alias === alias);
    if (!h) return;
    // An alias from ~/.ssh/config: ssh resolves the rest itself, so connect to the alias.
    setHost(h.alias);
    setUser(h.user ?? "");
    setPort(h.port ? String(h.port) : "");
    setIdentity(h.identity_file ?? "");
    if (!name.trim()) setName(h.alias);
  };
  const save = () => {
    const p = port.trim() ? Number(port) : undefined;
    if (!host.trim() || /\s/.test(host.trim())) return setErr(t("env.ssh.host"));
    if (p !== undefined && !(Number.isInteger(p) && p > 0 && p < 65536)) return setErr(t("env.ssh.port"));
    const id = edit?.id ?? newEnvId("ssh");
    app.saveEnvironment({
      id,
      kind: "ssh",
      name: name.trim() || host.trim(),
      host: host.trim(),
      user: user.trim() || undefined,
      port: p,
      identityFile: identity.trim() || undefined,
      geniePath: geniePath.trim() || undefined,
    });
    if (!edit) app.setCodeEnvironment(id);
    onClose();
  };
  return (
    <Dialog
      open
      title={edit ? t("env.ssh.editTitle") : t("env.ssh.title")}
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="primary" disabled={!host.trim()} onClick={save}>
            {t("env.save")}
          </Button>
        </>
      }
    >
      <div className="stack">
        {hosts.length > 0 && (
          <Field label={t("env.ssh.fromConfig")}>
            <Select value="" onChange={fromConfig} placeholder={t("env.ssh.fromConfigNone")} options={hosts.map((h) => ({ value: h.alias, label: h.host && h.host !== h.alias ? `${h.alias} (${h.host})` : h.alias }))} aria-label={t("env.ssh.fromConfig")} />
          </Field>
        )}
        <Field label={t("env.ssh.host")}>
          <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="devbox.example.com" autoFocus aria-label={t("env.ssh.host")} />
        </Field>
        <div className="row">
          <Field label={t("env.ssh.user")}>
            <Input value={user} onChange={(e) => setUser(e.target.value)} placeholder="ubuntu" aria-label={t("env.ssh.user")} />
          </Field>
          <Field label={t("env.ssh.port")}>
            <Input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} placeholder="22" inputMode="numeric" aria-label={t("env.ssh.port")} />
          </Field>
        </div>
        <Field label={t("env.ssh.name")}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={host || "devbox"} aria-label={t("env.ssh.name")} />
        </Field>
        <Field label={t("env.ssh.identity")} description={t("env.ssh.identityHint")}>
          <Input value={identity} onChange={(e) => setIdentity(e.target.value)} placeholder="~/.ssh/id_ed25519" aria-label={t("env.ssh.identity")} />
        </Field>
        <Field label={t("env.ssh.geniePath")} description={t("env.ssh.geniePathHint")}>
          <Input value={geniePath} onChange={(e) => setGeniePath(e.target.value)} placeholder="genie" aria-label={t("env.ssh.geniePath")} />
        </Field>
        <p className="muted">{t("env.ssh.note")}</p>
        {err && <div className="error-text">{err}</div>}
      </div>
    </Dialog>
  );
}

/** "New environment": a base plus variables and a setup script. */
function CustomDialog({ edit, onClose }: { edit?: CustomEnvironment; onClose: () => void }) {
  const app = useApp();
  const bases = app.environments.filter((e) => e.kind !== "custom");
  const [name, setName] = useState(edit?.name ?? "");
  const [base, setBase] = useState(edit?.base ?? (app.codeEnv.kind === "custom" ? LOCAL_ENV : app.codeEnv.id));
  const [vars, setVars] = useState(edit ? formatEnvVars(edit.vars) : "");
  const [setup, setSetup] = useState(edit?.setupScript ?? "");
  const parsed = parseEnvVars(vars);
  const save = () => {
    if (parsed.errors.length || !name.trim()) return;
    const env: CustomEnvironment = { id: edit?.id ?? newEnvId("custom"), kind: "custom", name: name.trim(), base, vars: parsed.vars, setupScript: setup };
    app.saveEnvironment(env);
    if (!edit) app.setCodeEnvironment(env.id);
    onClose();
  };
  return (
    <Dialog
      open
      title={edit ? t("env.custom.editTitle") : t("env.custom.title")}
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="primary" disabled={!name.trim() || parsed.errors.length > 0} onClick={save}>
            {t("env.save")}
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label={t("env.custom.name")}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Node 22 + Postgres" autoFocus aria-label={t("env.custom.name")} />
        </Field>
        <Field label={t("env.custom.base")}>
          <Select value={base} onChange={setBase} options={bases.map((b) => ({ value: b.id, label: b.kind === "ssh" ? `${b.name} (${sshTarget(b)})` : b.name, group: b.kind === "ssh" ? t("env.group.ssh") : t("env.group.local") }))} aria-label={t("env.custom.base")} />
        </Field>
        <Field label={t("env.custom.vars")} description={t("env.custom.varsHint")} error={parsed.errors[0] ?? null}>
          <Textarea className="code" rows={5} value={vars} onChange={(e) => setVars(e.target.value)} placeholder={"NODE_ENV=development\nDATABASE_URL=postgres://localhost/dev"} spellCheck={false} aria-label={t("env.custom.vars")} />
        </Field>
        <Field label={t("env.custom.setup")} description={t("env.custom.setupHint")}>
          <Textarea className="code" rows={5} value={setup} onChange={(e) => setSetup(e.target.value)} placeholder={"npm ci"} spellCheck={false} aria-label={t("env.custom.setup")} />
        </Field>
      </div>
    </Dialog>
  );
}

/** Browse folders on another machine's engine (`fs.list`). */
function FolderBrowser({ envId, title, done }: { envId: string; title: string; done: (p: string | null) => void }) {
  const app = useApp();
  const name = app.environment(app.connectionId(envId))?.name ?? "";
  const [dir, setDir] = useState<FsListResult | null>(null);
  const [typed, setTyped] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const go = (path: string | null) => {
    setLoading(true);
    setErr(null);
    app
      .clientFor(envId)
      .fs.list({ path })
      .then(
        (r) => {
          setDir(r);
          setTyped(r.path);
        },
        (e) => setErr(app.describeError(e)),
      )
      .finally(() => setLoading(false));
  };
  useEffect(() => go(app.recentIn(envId)[0] ?? null), []); // eslint-disable-line react-hooks/exhaustive-deps
  const folders = dir?.entries.filter((e) => e.dir) ?? [];
  const join = (base: string, child: string) => `${base.replace(/[\\/]+$/, "")}${base.includes("\\") && !base.includes("/") ? "\\" : "/"}${child}`;
  return (
    <Dialog
      open
      title={title || t("env.browse.title", { name })}
      onClose={() => done(null)}
      width={560}
      footer={
        <>
          <Button onClick={() => done(null)}>{t("common.cancel")}</Button>
          <Button variant="primary" disabled={!dir} onClick={() => dir && done(dir.path)}>
            {t("env.browse.select")}
          </Button>
        </>
      }
    >
      <div className="stack">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) go(typed.trim());
          }}
        >
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={t("env.browse.path")} spellCheck={false} />
          <Button type="submit">{t("env.browse.go")}</Button>
          <Button icon="arrowUp" disabled={!dir?.parent} onClick={() => dir?.parent && go(dir.parent)} aria-label={t("env.browse.up")} />
          <Button icon="user" onClick={() => go(dir?.home ?? null)} aria-label={t("env.browse.home")} />
        </form>
        {err && <div className="error-text">{err}</div>}
        <div className="env-browser" role="listbox" aria-label={dir?.path ?? ""}>
          {loading && !dir && <Spinner />}
          {dir && !folders.length && <div className="muted env-browser__empty">{t("env.browse.empty")}</div>}
          {folders.map((f) => (
            <button key={f.name} className="env-browser__row" role="option" aria-selected={false} onClick={() => go(join(dir!.path, f.name))}>
              <Icon name="folder" size={14} />
              <span>{f.name}</span>
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

/** Root-level dialogs for environments (opened from menus anywhere). */
export function EnvironmentDialogs() {
  const app = useApp();
  const d = app.envDialog;
  const b = app.folderBrowse;
  return (
    <>
      {d?.kind === "ssh" && <SshDialog edit={d.edit?.kind === "ssh" ? d.edit : undefined} onClose={() => app.openEnvDialog(null)} />}
      {d?.kind === "custom" && <CustomDialog edit={d.edit?.kind === "custom" ? d.edit : undefined} onClose={() => app.openEnvDialog(null)} />}
      {b && <FolderBrowser key={b.envId} envId={b.envId} title={b.title} done={b.done} />}
    </>
  );
}
