// One connector's page: header (tile, name, developer · tagline, Add / Remove), about text, the
// connector card (status, Connect, URL or command, tools with "Show all", sign-in) and a facts
// column (developer, from, safety and access, authorization, category, more info).
import { useMemo, useState, type CSSProperties } from "react";
import type { McpServerInfo } from "@genie/protocol";
import { Button, Dialog, Icon, IconButton, Switch } from "@genie/ui";
import { t, type MsgKey } from "../../i18n";
import { useApp, useAsync } from "../context";
import type { CatalogEntry } from "./catalog";
import { signIn } from "./CustomConnectorDialog";

/** Tools shown inline before "Show all". */
const PREVIEW_TOOLS = 12;

export interface DetailTarget {
  /** Installed server (absent: a directory entry not added yet). */
  server?: McpServerInfo;
  entry?: CatalogEntry;
}

function BigTile({
  entry,
  server,
  size = 56,
}: {
  entry?: CatalogEntry;
  server?: McpServerInfo;
  size?: number;
}) {
  const style = {
    "--tile": entry?.color,
    width: size,
    height: size,
    fontSize: size * 0.45,
  } as CSSProperties;
  return entry ? (
    <span className="connector-tile" style={style} aria-hidden>
      {entry.name.slice(0, 1)}
    </span>
  ) : (
    <span
      className="connector-tile connector-tile--plain"
      style={style}
      aria-hidden
    >
      <Icon
        name={server?.transport === "stdio" ? "server" : "globe"}
        size={size * 0.45}
      />
    </span>
  );
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export function ConnectorDetail({
  target,
  onBack,
  onAdd,
  onRemove,
  onChanged,
}: {
  target: DetailTarget;
  onBack: () => void;
  onAdd: (e: CatalogEntry) => void;
  onRemove: (s: McpServerInfo) => void;
  onChanged: () => void;
}) {
  const app = useApp();
  const { server, entry } = target;
  const [open, setOpen] = useState(true);
  const [allTools, setAllTools] = useState(false);
  const fail = (e: unknown) =>
    app.toast({ title: app.describeError(e), tone: "danger" });

  const name = entry?.name ?? server?.name ?? "";
  const remote = server ? server.transport !== "stdio" : entry?.kind === "http";
  const location =
    server?.target ??
    (entry?.kind === "http"
      ? entry.url
      : [entry?.command, ...(entry?.args ?? [])].join(" ")) ??
    "";
  const connected = server?.status === "connected";
  const tools = useAsync(
    () =>
      server && connected
        ? app.client.mcp.tools({ name: server.name })
        : Promise.resolve({ items: [] }),
    [server?.name, connected, app.mcpVersion],
  );
  const toolList = useMemo(
    () =>
      (
        (tools.data?.items ?? []) as { name?: string; description?: string }[]
      ).filter((x) => x.name),
    [tools.data],
  );

  const statusText = !server
    ? t("connectors.notAdded")
    : server.status === "needs_auth"
      ? t("connectors.notConnected")
      : t(`connectors.status.${server.status}` as MsgKey);
  const auth = entry?.auth ?? (remote ? "oauth" : "none");
  const signInText = server?.authed
    ? t("connectors.signedIn")
    : auth === "oauth"
      ? t("connectors.required")
      : auth === "token"
        ? t("connectors.auth.token")
        : t("connectors.notRequired");

  const copy = () =>
    void navigator.clipboard
      ?.writeText(location)
      .then(() => app.toast({ title: t("connectors.copied"), tone: "info" }));

  const connectButton = !server ? (
    <Button size="sm" onClick={() => entry && onAdd(entry)}>
      {t("connectors.connect")}
    </Button>
  ) : server.status === "needs_auth" ? (
    <Button size="sm" onClick={() => void signIn(app, server.name).catch(fail)}>
      {t("connectors.connect")}
    </Button>
  ) : (
    <Switch
      checked={server.status !== "disabled"}
      aria-label={t("connectors.enabled")}
      onChange={(v) =>
        void app.client.mcp
          .set_enabled({ name: server.name, enabled: v })
          .then(onChanged, fail)
      }
    />
  );

  return (
    <div className="connector-detail">
      <button className="connector-detail__back" onClick={onBack}>
        <Icon name="arrowLeft" /> {t("sidebar.connectors")}
      </button>

      <header className="connector-detail__head">
        <BigTile entry={entry} server={server} />
        <div className="connector-detail__title">
          <h1>{name}</h1>
          <p className="muted">
            {entry
              ? t("connectors.by", { developer: entry.developer })
              : t("connectors.custom.short")}
            {" · "}
            {entry?.description ??
              (remote ? t("connectors.remote") : t("connectors.local"))}
          </p>
        </div>
        <div className="connector-detail__head-actions">
          {entry && (
            <IconButton
              icon="share"
              label={t("connectors.copyLink")}
              onClick={() =>
                void navigator.clipboard
                  ?.writeText(entry.homepage)
                  .then(() =>
                    app.toast({ title: t("connectors.copied"), tone: "info" }),
                  )
              }
            />
          )}
          {server
            ? server.scope !== "managed" && (
                <Button variant="secondary" onClick={() => onRemove(server)}>
                  {t("connectors.remove")}
                </Button>
              )
            : entry && (
                <Button variant="primary" onClick={() => onAdd(entry)}>
                  {t("connectors.addButton")}
                </Button>
              )}
        </div>
      </header>

      <div className="connector-detail__body">
        <div className="connector-detail__main">
          <p className="connector-detail__about">
            {entry?.about ?? entry?.description ?? t("connectors.customAbout")}
          </p>

          <h2 className="connectors__h2">{t("sidebar.connectors")}</h2>
          <div className="connector-card">
            <div className="connector-card__head">
              <BigTile entry={entry} server={server} size={24} />
              <span className="connector-card__name">
                {server?.name ?? name}
              </span>
              <span className="connector-card__status muted">{statusText}</span>
              {connectButton}
              <IconButton
                icon={open ? "chevronDown" : "chevronRight"}
                size="sm"
                label={open ? t("connectors.collapse") : t("connectors.expand")}
                aria-expanded={open}
                onClick={() => setOpen((o) => !o)}
              />
            </div>
            {open && (
              <dl className="connector-card__facts">
                <dt>
                  {remote
                    ? t("connectors.connectorUrl")
                    : t("connectors.custom.command")}
                </dt>
                <dd className="connector-card__url">
                  <span>{location}</span>
                  <IconButton
                    icon="copy"
                    size="sm"
                    label={t("connectors.copy")}
                    onClick={copy}
                  />
                </dd>
                <dt>{t("connectors.tools")}</dt>
                <dd>
                  {!server ? (
                    <span className="muted">
                      {t("connectors.toolsAfterAdd")}
                    </span>
                  ) : !connected ? (
                    <span className="muted">
                      {t("connectors.toolsWhenConnected")}
                    </span>
                  ) : tools.loading && !tools.data ? (
                    <span className="muted">{t("common.loading")}</span>
                  ) : toolList.length === 0 ? (
                    <span className="muted">{t("connectors.noTools")}</span>
                  ) : (
                    <>
                      <span className="connector-card__tools">
                        {toolList
                          .slice(0, PREVIEW_TOOLS)
                          .map((x) => x.name)
                          .join(", ")}
                        {toolList.length > PREVIEW_TOOLS && ",…"}
                      </span>
                      <button
                        className="connector-card__link"
                        onClick={() => setAllTools(true)}
                      >
                        {t("connectors.showAll", { n: toolList.length })}
                      </button>
                    </>
                  )}
                </dd>
                <dt>{t("connectors.signInLabel")}</dt>
                <dd>{signInText}</dd>
                {server?.error && server.status !== "needs_auth" && (
                  <>
                    <dt>{t("connectors.errorLabel")}</dt>
                    <dd className="error-text">{server.error}</dd>
                  </>
                )}
              </dl>
            )}
          </div>
        </div>

        <aside className="connector-detail__side">
          <Fact label={t("connectors.developer")}>
            {entry?.developer ?? t("connectors.custom.short")}
          </Fact>
          <Fact label={t("connectors.from")}>
            {server
              ? t(`connectors.scope.${server.scope}` as MsgKey)
              : t("connectors.fromDirectory")}
          </Fact>
          <Fact label={t("connectors.safety")}>
            {remote
              ? t("connectors.sendsTo", { host: hostOf(location) })
              : t("connectors.runsLocally")}
          </Fact>
          <Fact label={t("connectors.authorization")}>
            {auth === "oauth"
              ? t("connectors.signInRequired")
              : auth === "token"
                ? t("connectors.auth.token")
                : t("connectors.auth.none")}
          </Fact>
          {entry && (
            <Fact label={t("connectors.category")}>
              <span className="connector-chip">{entry.category}</span>
            </Fact>
          )}
          {entry && (
            <Fact label={t("connectors.moreInfo")}>
              <span className="connector-detail__links">
                <button
                  className="connector-card__link"
                  onClick={() => void app.platform.openExternal(entry.homepage)}
                >
                  {t("connectors.developerSite")}{" "}
                  <Icon name="arrowUpRight" size={14} />
                </button>
                <button
                  className="connector-card__link"
                  onClick={() => void app.platform.openExternal(entry.docs)}
                >
                  {t("connectors.docs")} <Icon name="arrowUpRight" size={14} />
                </button>
              </span>
            </Fact>
          )}
        </aside>
      </div>

      <ToolsDialog
        open={allTools}
        name={name}
        tools={toolList}
        onClose={() => setAllTools(false)}
      />
    </div>
  );
}

function Fact({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="connector-fact">
      <div className="connector-fact__label muted">{label}</div>
      <div className="connector-fact__value">{children}</div>
    </div>
  );
}

function ToolsDialog({
  open,
  name,
  tools,
  onClose,
}: {
  open: boolean;
  name: string;
  tools: { name?: string; description?: string }[];
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const shown = tools.filter(
    (x) =>
      !query ||
      x.name?.toLowerCase().includes(query) ||
      x.description?.toLowerCase().includes(query),
  );
  return (
    <Dialog
      open={open}
      title={t("connectors.toolsFor", { name })}
      width={640}
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          {t("connectors.done")}
        </Button>
      }
    >
      <label className="artifacts__search connector-tools__search">
        <Icon name="search" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("connectors.searchTools")}
          aria-label={t("connectors.searchTools")}
          autoFocus
        />
      </label>
      {shown.length === 0 ? (
        <p className="muted">{t("connectors.noMatch")}</p>
      ) : (
        <ul className="connector-tools">
          {shown.map((x) => (
            <li key={x.name} title={x.description}>
              {x.name}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
