// Settings → Environments: where Code sessions run. This computer, the WSL distributions the
// host found, saved SSH connections and saved environments (variables + setup script), each
// with its connection state.
import { Badge, Button, Icon, IconButton, SettingRow, SettingsGroup } from "@genie/ui";
import { t } from "../../i18n";
import { LOCAL_ENV, sshTarget, type Environment } from "../../state/environments";
import { envIcon } from "../code/Environments";
import { useApp } from "../context";
import { CardNote } from "./parts";

function Status({ id }: { id: string }) {
  const app = useApp();
  const c = app.envs.get(id);
  const s = c?.status.state;
  if (s === "ready" || s === "degraded") return <Badge tone="success">{t("env.status.ready")}</Badge>;
  if (s === "failed") return <Badge tone="danger" title={c?.status.detail}>{t("env.status.failed")}</Badge>;
  if (s) return <Badge>{t("env.status.connecting")}</Badge>;
  return <Badge>{t("env.status.idle")}</Badge>;
}

export function EnvironmentsSection() {
  const app = useApp();
  const remote = !!app.platform.environments;
  const wsl = app.environments.filter((e) => e.kind === "wsl");
  const saved = app.ui.environments;

  const connectButtons = (e: Environment) => {
    const c = app.envs.get(e.id);
    return c ? (
      <>
        {c.status.state === "failed" && (
          <Button size="sm" onClick={() => app.retryEnv(e.id)}>
            {t("env.retry")}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => void app.disconnectEnv(e.id)}>
          {t("env.disconnect")}
        </Button>
      </>
    ) : (
      <Button size="sm" onClick={() => void app.connectEnv(e.id)}>
        {t("env.connect")}
      </Button>
    );
  };

  return (
    <>
      <SettingsGroup title={t("env.settings.local")}>
        <SettingRow label={<EnvLabel env={app.environments[0]!} />} description={app.ui.codeEnvironment === LOCAL_ENV ? t("env.settings.isDefault") : undefined}>
          <Badge tone="success">{t("env.status.ready")}</Badge>
        </SettingRow>
      </SettingsGroup>

      {remote && (
        <SettingsGroup title={t("env.settings.wsl")}>
          {wsl.length ? (
            wsl.map((e) => (
              <SettingRow key={e.id} label={<EnvLabel env={e} />} description={app.envs.get(e.id)?.status.state === "failed" ? app.envs.get(e.id)?.status.detail : undefined}>
                <div className="row">
                  <Status id={e.id} />
                  {connectButtons(e)}
                </div>
              </SettingRow>
            ))
          ) : (
            <CardNote>{t("env.settings.wslNone")}</CardNote>
          )}
        </SettingsGroup>
      )}

      <SettingsGroup
        title={t("env.settings.saved")}
        action={
          <div className="row">
            {remote && (
              <Button size="sm" icon="plus" onClick={() => app.openEnvDialog({ kind: "ssh" })}>
                {t("env.addSsh")}
              </Button>
            )}
            <Button size="sm" icon="plus" onClick={() => app.openEnvDialog({ kind: "custom" })}>
              {t("env.new")}
            </Button>
          </div>
        }
      >
        {saved.length ? (
          saved.map((e) => (
            <SettingRow
              key={e.id}
              label={<EnvLabel env={e} />}
              description={
                e.kind === "ssh"
                  ? (app.envs.get(e.id)?.status.state === "failed" ? app.envs.get(e.id)?.status.detail : undefined) ?? sshTarget(e)
                  : [app.environment(e.base)?.name, Object.keys(e.vars).length ? `${Object.keys(e.vars).length} variables` : "", e.setupScript.trim() ? t("env.custom.setup") : ""].filter(Boolean).join(" · ")
              }
            >
              <div className="row">
                {e.kind === "ssh" && <Status id={e.id} />}
                {e.kind === "ssh" && connectButtons(e)}
                <IconButton icon="edit" size="sm" label={t("env.edit")} onClick={() => app.openEnvDialog({ kind: e.kind, edit: e })} />
                <IconButton icon="trash" size="sm" label={t("env.delete")} onClick={() => void app.confirm({ title: t("env.deleteTitle", { name: e.name }), body: t("env.deleteBody"), action: t("env.delete") }).then((ok) => {
 if (ok) void app.deleteEnvironment(e.id);
 })} />
              </div>
            </SettingRow>
          ))
        ) : (
          <CardNote>{t("env.settings.empty")}</CardNote>
        )}
      </SettingsGroup>
    </>
  );
}

function EnvLabel({ env }: { env: Environment }) {
  return (
    <span className="row env-label">
      <Icon name={envIcon(env)} size={15} />
      <span>{env.name}</span>
    </span>
  );
}
