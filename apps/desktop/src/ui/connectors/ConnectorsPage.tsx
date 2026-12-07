// Connectors (MCP servers): the ones you have, a directory of well-known ones, and "Add ▾" with
// "Add custom connector". Status follows `mcp.status` live (App.mcpVersion).
import { useState, type CSSProperties } from "react";
import type { McpServerInfo } from "@genie/protocol";
import { Button, Dialog, Icon, IconButton, Menu, Switch } from "@genie/ui";
import { t, type MsgKey } from "../../i18n";
import { useApp, useAsync } from "../context";
import { TitlebarControls } from "../Sidebar";
import { useShell } from "../shell";
import { CATALOG, type CatalogEntry } from "./catalog";
import { catalogMatch, entryConfig, uniqueName } from "./connectorConfig";
import { CustomConnectorDialog, connectAfterAdd, signIn } from "./CustomConnectorDialog";
import { ConnectorDetail } from "./ConnectorDetail";
import { ConnectorIcon, StatusDot } from "./ConnectorIcon";

type Tab = "all" | "installed" | "directory";
const TABS: Tab[] = ["all", "installed", "directory"];

/** Index-based delay for the entrance animation (capped so long lists don't lag). */
const stagger = (i: number) => ({ "--i": Math.min(i, 12) }) as CSSProperties;

export const statusLabel = (s: McpServerInfo["status"]) => t(`connectors.status.${s}` as MsgKey);

export function ConnectorsPage() {
  const shell = useShell();
  const app = useApp();
  const list = useAsync(() => app.client.mcp.list({}), [app.mcpVersion]);
  const servers = list.data?.servers ?? [];
  const names = servers.map((s) => s.name);
  const [tab, setTab] = useState<Tab>("all");
  const [q, setQ] = useState("");
  const [dialog, setDialog] = useState<{ entry: CatalogEntry | null } | null>(null);
  /** The connector page open: an installed server (by name) or a directory entry (by id). */
  const [detail, setDetailRaw] = useState<{ name?: string; entryId?: string } | null>(null);
  /** Which way the view transition goes: into a connector, or back to the list. */
  const [dir, setDir] = useState<"in" | "out">("in");
  const setDetail: typeof setDetailRaw = (v) => {
    setDir(typeof v === "function" || v ? "in" : "out");
    setDetailRaw(v);
  };
  const [logs, setLogs] = useState<{ name: string; lines: string[] } | null>(null);
  const [removing, setRemoving] = useState<McpServerInfo | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  const fail = (e: unknown) => app.toast({ title: app.describeError(e), tone: "danger" });
  const query = q.trim().toLowerCase();
  const matches = (...s: (string | undefined | null)[]) => !query || s.some((x) => x?.toLowerCase().includes(query));
  const installed = servers.filter((s) => matches(s.name, s.target, catalogMatch(s, CATALOG)?.name));
  const installedIds = new Set(servers.map((s) => catalogMatch(s, CATALOG)?.id).filter(Boolean));
  const directory = CATALOG.filter((e) => matches(e.name, e.description));

  const addEntry = async (entry: CatalogEntry) => {
    if (entry.inputs?.length) return setDialog({ entry });
    const name = uniqueName(entry.id, names);
    setAdding(entry.id);
    try {
      await app.client.mcp.add({
        name,
        config: entryConfig(entry, {}),
        scope: "user",
      });
      list.reload();
      await connectAfterAdd(app, name);
      list.reload();
    } catch (e) {
      fail(e);
    } finally {
      setAdding(null);
    }
  };

  const reconnect = async (s: McpServerInfo) => {
    await app.client.mcp.set_enabled({ name: s.name, enabled: false });
    await app.client.mcp.set_enabled({ name: s.name, enabled: true });
    list.reload();
  };

  const remove = (s: McpServerInfo) =>
    void app.client.mcp.remove({ name: s.name, scope: s.scope }).then(() => {
      setRemoving(null);
      setDetail((d) => (d?.name === s.name ? (d.entryId ? { entryId: d.entryId } : null) : d));
      list.reload();
      app.toast({
        title: t("connectors.removed", { name: s.name }),
        tone: "info",
      });
    }, fail);

  // Resolved on every render, so status changes show up live.
  const detailServer = detail?.name ? servers.find((s) => s.name === detail.name) : detail?.entryId ? servers.find((s) => catalogMatch(s, CATALOG)?.id === detail.entryId) : undefined;
  const detailEntry = detail?.entryId ? CATALOG.find((e) => e.id === detail.entryId) : detailServer ? catalogMatch(detailServer, CATALOG) : undefined;
  const showDetail = !!detail && (!!detailServer || !!detailEntry);
  const openServer = (s: McpServerInfo) => setDetail({ name: s.name, entryId: catalogMatch(s, CATALOG)?.id });

  return (
    <div className="chat">
      <header className={`chat__header ${shell.sidebarHidden ? "chat__header--collapsed" : ""}`} data-tauri-drag-region>
        {shell.sidebarHidden && <TitlebarControls />}
      </header>
      <div className="page">
        <div className="page__inner connectors">
          {showDetail ? (
            <div key={`detail:${detail?.entryId ?? detail?.name}`} className="connectors__view connectors__view--in">
              <ConnectorDetail target={{ server: detailServer, entry: detailEntry }} onBack={() => setDetail(null)} onAdd={(e) => void addEntry(e)} onRemove={setRemoving} onChanged={list.reload} />
            </div>
          ) : (
            <div key="list" className={`connectors__view connectors__view--${dir === "out" ? "back" : "fade"}`}>
              <div className="projects__head">
                <h1 className="projects__title">{t("sidebar.connectors")}</h1>
                <Menu
                  label={t("connectors.addMenu")}
                  align="right"
                  items={[
                    {
                      id: "custom",
                      label: t("connectors.custom.title"),
                      icon: "plus",
                      hint: t("connectors.custom.menuHint"),
                      keepFocus: true,
                      onSelect: () => setDialog({ entry: null }),
                    },
                    {
                      id: "browse",
                      label: t("connectors.browse"),
                      icon: "grid",
                      onSelect: () => setTab("directory"),
                    },
                    {
                      id: "json",
                      label: t("connectors.json"),
                      icon: "code",
                      separatorBefore: true,
                      onSelect: () => app.openDeepLink("genie://settings/connectors"),
                    },
                  ]}
                  trigger={(p) => (
                    <Button variant="primary" className="connectors__add" {...p}>
                      <Icon name="plus" size={15} /> {t("connectors.addMenu")}
                    </Button>
                  )}
                />
              </div>
              <p className="muted connectors__lede">{t("connectors.lede")}</p>

              <div className="artifacts__bar">
                <div className="artifacts__tabs" role="tablist" aria-label={t("connectors.tabs")}>
                  {TABS.map((k) => (
                    <button key={k} role="tab" aria-selected={tab === k} className="artifacts__tab" onClick={() => setTab(k)}>
                      {t(`connectors.tab.${k}` as MsgKey)}
                    </button>
                  ))}
                </div>
                <label className="artifacts__search">
                  <Icon name="search" />
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("connectors.search")} aria-label={t("connectors.search")} />
                  {q && <IconButton icon="x" size="sm" label={t("artifacts.clearSearch")} onClick={() => setQ("")} />}
                </label>
              </div>

              <div key={tab} className="connectors__tabview">
                {tab !== "directory" && (
                  <section className="connectors__section" aria-label={t("connectors.yours")}>
                    <h2 className="connectors__h2">{t("connectors.yours")}</h2>
                    {list.error ? (
                      <p className="error-text">{app.describeError(list.error)}</p>
                    ) : !list.data ? (
                      <div className="connectors__list" aria-busy>
                        {[0, 1, 2].map((i) => (
                          <div key={i} className="connectors__row is-skeleton" style={stagger(i)} />
                        ))}
                      </div>
                    ) : servers.length === 0 ? (
                      <div className="projects__empty">
                        <span className="project__icon" aria-hidden>
                          <Icon name="plug" size={18} />
                        </span>
                        <strong>{t("connectors.emptyTitle")}</strong>
                        <p className="muted">{t("connectors.emptyHint")}</p>
                        <Button icon="plus" onClick={() => setDialog({ entry: null })}>
                          {t("connectors.custom.title")}
                        </Button>
                      </div>
                    ) : installed.length === 0 ? (
                      <p className="muted projects__none">{t("connectors.noMatch")}</p>
                    ) : (
                      <div className="connectors__list">
                        {installed.map((s, idx) => {
                          const entry = catalogMatch(s, CATALOG);
                          const managed = s.scope === "managed";
                          return (
                            <div key={s.name} className={`connectors__row is-${s.status}`} style={stagger(idx)}>
                              <button className="connectors__row-main" onClick={() => openServer(s)} title={t("connectors.details")}>
                                <ConnectorIcon entry={entry} />
                                <span className="connectors__text">
                                  <span className="connectors__name">{s.name}</span>
                                  <span className="connectors__meta muted">
                                    <StatusDot status={s.status} />
                                    <span className={`connectors__status connectors__status--${s.status}`}>{statusLabel(s.status)}</span>
                                    {" · "}
                                    {s.transport === "stdio" ? t("connectors.local") : t("connectors.remote")}
                                    {s.status === "connected" && ` · ${t("connectors.toolCount", { n: s.tools })}`}
                                    {` · ${t(`connectors.scope.${s.scope}` as MsgKey)}`}
                                    {s.authed && ` · ${t("connectors.signedIn")}`}
                                  </span>
                                  {s.error && s.status !== "needs_auth" && <span className="connectors__error error-text">{s.error}</span>}
                                </span>
                              </button>
                              <span className="connectors__actions">
                                {s.status === "needs_auth" && (
                                  <Button size="sm" variant="primary" onClick={() => void signIn(app, s.name).catch(fail)}>
                                    {t("connectors.connect")}
                                  </Button>
                                )}
                                <Switch
                                  checked={s.status !== "disabled"}
                                  aria-label={t("connectors.enabled")}
                                  onChange={(v) => void app.client.mcp.set_enabled({ name: s.name, enabled: v }).then(list.reload, fail)}
                                />
                                <Menu
                                  label={t("connectors.more", { name: s.name })}
                                  align="right"
                                  items={[
                                    {
                                      id: "details",
                                      label: t("connectors.viewTools"),
                                      icon: "tool",
                                      keepFocus: true,
                                      onSelect: () => openServer(s),
                                    },
                                    {
                                      id: "reconnect",
                                      label: t("connectors.reconnect"),
                                      icon: "refresh",
                                      disabled: s.status === "disabled",
                                      onSelect: () => void reconnect(s).catch(fail),
                                    },
                                    ...(s.transport === "http"
                                      ? [
                                          {
                                            id: "signin",
                                            label: s.authed ? t("connectors.signInAgain") : t("connectors.signIn"),
                                            icon: "key" as const,
                                            onSelect: () => void signIn(app, s.name).catch(fail),
                                          },
                                        ]
                                      : []),
                                    ...(s.authed
                                      ? [
                                          {
                                            id: "signout",
                                            label: t("connectors.signOut"),
                                            icon: "lock" as const,
                                            onSelect: () => void app.client.mcp.auth.clear({ name: s.name }).then(list.reload, fail),
                                          },
                                        ]
                                      : []),
                                    {
                                      id: "logs",
                                      label: t("connectors.logs"),
                                      icon: "terminal",
                                      keepFocus: true,
                                      onSelect: () =>
                                        void app.client.mcp.logs({ name: s.name, tail: 200 }).then(
                                          (r) =>
                                            setLogs({
                                              name: s.name,
                                              lines: r.lines,
                                            }),
                                          fail,
                                        ),
                                    },
                                    ...(entry
                                      ? [
                                          {
                                            id: "docs",
                                            label: t("connectors.docs"),
                                            icon: "book" as const,
                                            external: true,
                                            onSelect: () => void app.platform.openExternal(entry.docs),
                                          },
                                        ]
                                      : []),
                                    ...(!managed
                                      ? [
                                          {
                                            id: "remove",
                                            label: t("connectors.remove"),
                                            icon: "trash" as const,
                                            danger: true,
                                            separatorBefore: true,
                                            keepFocus: true,
                                            onSelect: () => setRemoving(s),
                                          },
                                        ]
                                      : []),
                                  ]}
                                  trigger={(p) => (
                                    <IconButton
                                      icon="more"
                                      size="sm"
                                      label={t("connectors.more", {
                                        name: s.name,
                                      })}
                                      {...p}
                                    />
                                  )}
                                />
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                )}

                {tab !== "installed" && (
                  <section className="connectors__section" aria-label={t("connectors.directory")}>
                    <h2 className="connectors__h2">{t("connectors.directory")}</h2>
                    {directory.length === 0 ? (
                      <p className="muted projects__none">{t("connectors.noMatch")}</p>
                    ) : (
                      <div className="connectors__grid">
                        {directory.map((e, idx) => {
                          const has = installedIds.has(e.id);
                          return (
                            <div
                              key={e.id}
                              className={`connectors__card is-clickable${has ? " is-installed" : ""}`}
                              style={stagger(idx)}
                              role="button"
                              tabIndex={0}
                              aria-label={e.name}
                              onClick={() => setDetail({ entryId: e.id })}
                              onKeyDown={(ev) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), setDetail({ entryId: e.id }))}
                            >
                              <ConnectorIcon entry={e} />
                              <span className="connectors__text">
                                <span className="connectors__name">{e.name}</span>
                                <span className="connectors__desc muted">{e.description}</span>
                                <span className="connectors__meta muted">
                                  {e.kind === "http" ? t("connectors.remote") : t("connectors.local")} · {t(`connectors.auth.${e.auth}` as MsgKey)}
                                </span>
                              </span>
                              <span className="connectors__card-actions" onClick={(ev) => ev.stopPropagation()} onKeyDown={(ev) => ev.stopPropagation()}>
                                {has ? (
                                  <span className="connectors__installed">
                                    <Icon name="check" size={14} /> {t("connectors.installed")}
                                  </span>
                                ) : (
                                  <IconButton
                                    icon="plus"
                                    variant="ghost"
                                    className="connectors__plus"
                                    label={t("connectors.addNamed", {
                                      name: e.name,
                                    })}
                                    disabled={adding === e.id}
                                    onClick={() => void addEntry(e)}
                                  />
                                )}
                                <IconButton icon="external" size="sm" className="connectors__docs" label={t("connectors.docs")} onClick={() => void app.platform.openExternal(e.docs)} />
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <CustomConnectorDialog open={!!dialog} entry={dialog?.entry} existing={names} onClose={() => setDialog(null)} onSaved={list.reload} />
      <Dialog
        open={!!logs}
        title={`${logs?.name ?? ""} · ${t("connectors.logs")}`}
        width={760}
        onClose={() => setLogs(null)}
        footer={<Button onClick={() => setLogs(null)}>{t("common.close")}</Button>}
      >
        <pre className="code connectors__logs">{logs?.lines.length ? logs.lines.join("\n") : t("connectors.noLogs")}</pre>
      </Dialog>
      <Dialog
        open={!!removing}
        title={t("connectors.removeTitle", { name: removing?.name ?? "" })}
        onClose={() => setRemoving(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" onClick={() => removing && remove(removing)}>
              {t("connectors.remove")}
            </Button>
          </>
        }
      >
        <p>{t("connectors.removeBody")}</p>
      </Dialog>
    </div>
  );
}
