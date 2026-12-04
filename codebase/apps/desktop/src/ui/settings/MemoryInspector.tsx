// Settings → Developer → Memory: the memory index exactly as the engine puts it in a
// chat's prompt (`memory.preview`, the MEMORY.md-like view), and every row of the memory
// table (`memory.list`). Read-only; editing stays in Settings → Memory.
import { useState } from "react";
import { Badge, Banner, Button, Select, SettingsGroup } from "@genie/ui";
import { t } from "../../i18n";
import { errorKind } from "../../platform";
import { useApp, useAsync } from "../context";

const kib = (n: number) => `${(n / 1024).toFixed(1)} KiB`;
const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString() : t("developer.memory.never"));

export function MemoryInspector() {
  const app = useApp();
  const [project, setProject] = useState("");
  const projects = useAsync(() => app.client.project.list({}), []);
  const preview = useAsync(() => app.client.memory.preview(project ? { project_id: project } : {}), [project]);
  const list = useAsync(() => app.client.memory.list({}), []);
  const reload = () => (preview.reload(), list.reload());
  const describe = (e: unknown) => (errorKind(e) === "method_not_found" ? t("settings.notServed") : app.describeError(e));

  const p = preview.data;
  const inIndex = new Set(p?.scopes.flatMap((s) => s.included) ?? []);
  const indexText = p?.scopes.map((s) => s.text).filter(Boolean).join("\n\n") ?? "";
  const items = list.data?.items ?? [];
  const projectName = new Map((projects.data?.projects ?? []).map((x) => [x.project_id, x.name]));

  return (
    <>
      <SettingsGroup
        title={t("developer.memory.index")}
        action={
          <div className="row">
            <Button size="sm" icon="copy" disabled={!indexText} onClick={() => void navigator.clipboard?.writeText(indexText).then(() => app.toast({ title: t("chat.copied"), tone: "success" }))}>
              {t("developer.memory.copy")}
            </Button>
            <Button size="sm" icon="refresh" onClick={reload}>
              {t("developer.memory.refresh")}
            </Button>
          </div>
        }
      >
        <p className="muted">{t("developer.memory.indexHint", { cap: kib(p?.cap_bytes ?? 8192) })}</p>
        <div className="row">
          <span className="muted">{t("developer.memory.project")}</span>
          <Select
            aria-label={t("developer.memory.project")}
            value={project}
            onChange={setProject}
            options={[{ value: "", label: t("developer.memory.noProject") }, ...(projects.data?.projects ?? []).map((x) => ({ value: x.project_id, label: x.name }))]}
          />
        </div>
        {preview.error ? <p className="muted">{describe(preview.error)}</p> : null}
        {p && !p.allowed && <Banner tone="warning">{t("developer.memory.blocked")}</Banner>}
        {p && p.allowed && p.state === "paused" && <Banner tone="warning">{t("developer.memory.paused")}</Banner>}
        {p?.scopes.map((s) => (
          <div key={s.scope} className="stack">
            <span className="muted">
              {t("developer.memory.scopeStats", { label: s.label === "project" ? projectName.get(s.scope) ?? s.scope : s.label, included: s.included.length, total: s.total, bytes: kib(s.bytes), cap: kib(p.cap_bytes) })}
            </span>
            {s.text ? <pre className="code">{s.text}</pre> : <p className="muted">{t("developer.memory.emptyScope")}</p>}
          </div>
        ))}
        {!p && !preview.error && <p className="muted">{t("common.loading")}</p>}
      </SettingsGroup>

      <SettingsGroup title={t("developer.memory.all")} action={list.data && <Badge>{t("developer.memory.count", { n: items.length })}</Badge>}>
        {list.error ? <p className="muted">{describe(list.error)}</p> : null}
        {list.data && !items.length && <p className="muted">{t("memory.empty")}</p>}
        {items.length > 0 && (
          <table className="table">
            <thead>
              <tr>
                <th>{t("developer.memory.colId")}</th>
                <th>{t("developer.memory.colScope")}</th>
                <th>{t("developer.memory.colText")}</th>
                <th>{t("developer.memory.colCreated")}</th>
                <th>{t("developer.memory.colUpdated")}</th>
                <th>{t("developer.memory.colUsed")}</th>
                <th>{t("developer.memory.colIndex")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((m) => (
                <tr key={m.memory_id}>
                  <td>
                    <code>{m.memory_id}</code>
                  </td>
                  <td>
                    <Badge>{m.scope === "global" ? "global" : projectName.get(m.scope) ?? m.scope}</Badge>
                  </td>
                  <td>{m.text}</td>
                  <td>{when(m.created_at)}</td>
                  <td>{when(m.updated_at)}</td>
                  <td>{when(m.last_used_at)}</td>
                  <td>{inIndex.has(m.memory_id) ? <Badge tone="success">✓</Badge> : <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!list.data && !list.error && <p className="muted">{t("common.loading")}</p>}
      </SettingsGroup>
    </>
  );
}
