// Settings → Developer → Memory: the memory index exactly as the engine puts it in a
// chat's prompt (`memory.preview`, the MEMORY.md-like view), and every stored memory
// (`memory.list`). Read-only; editing stays in Settings → Your Genie.
import { useState } from "react";
import type { MemoryItem } from "@genie/protocol";
import { Badge, Banner, IconButton, Progress, Segmented, Select, SettingRow, SettingsGroup } from "@genie/ui";
import { t } from "../../i18n";
import { errorKind } from "../../platform";
import { useApp, useAsync } from "../context";
import { CardNote } from "./parts";
import { Loading } from "../Loading";

type Filter = "all" | "prompt" | "pinned" | "stale";

const kib = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1).replace(/\.0$/, "")} KiB`);
const day = (iso?: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
};

export function MemoryInspector() {
  const app = useApp();
  const [project, setProject] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const projects = useAsync(() => app.client.project.list({}), []);
  const preview = useAsync(() => app.client.memory.preview(project ? { project_id: project } : {}), [project]);
  const list = useAsync(() => app.client.memory.list({}), []);
  const reload = () => (preview.reload(), list.reload());
  const describe = (e: unknown) => (errorKind(e) === "method_not_found" ? t("settings.notServed") : app.describeError(e));
  const copy = (text: string) => void navigator.clipboard?.writeText(text).then(() => app.toast({ title: t("chat.copied"), tone: "success" }));

  const p = preview.data;
  const inIndex = new Set(p?.scopes.flatMap((s) => s.included) ?? []);
  const indexText = p?.scopes.map((s) => s.text).filter(Boolean).join("\n\n") ?? "";
  const projectName = new Map((projects.data?.projects ?? []).map((x) => [x.project_id, x.name]));
  const scopeName = (scope: string) => (scope === "global" ? t("developer.memory.global") : projectName.get(scope) ?? scope);
  const all = list.data?.items ?? [];
  const shown = all.filter((m) => (filter === "prompt" ? inIndex.has(m.memory_id) : filter === "pinned" ? m.pinned : filter === "stale" ? m.stale : true));

  return (
    <>
      <SettingsGroup
        title={t("developer.memory.index")}
        action={
          <div className="row">
            <IconButton icon="copy" size="sm" label={t("developer.memory.copy")} disabled={!indexText} onClick={() => copy(indexText)} />
            <IconButton icon="refresh" size="sm" label={t("developer.memory.refresh")} onClick={reload} />
          </div>
        }
      >
        <SettingRow label={t("developer.memory.previewAs")} description={t("developer.memory.previewAsHint")}>
          <Select
            aria-label={t("developer.memory.previewAs")}
            value={project}
            onChange={setProject}
            options={[{ value: "", label: t("developer.memory.noProject") }, ...(projects.data?.projects ?? []).map((x) => ({ value: x.project_id, label: x.name }))]}
          />
        </SettingRow>
        {p && !p.allowed && <Banner tone="warning">{t("developer.memory.blocked")}</Banner>}
        {p && p.allowed && p.state === "paused" && <Banner tone="warning">{t("developer.memory.paused")}</Banner>}
        {preview.error ? <CardNote>{describe(preview.error)}</CardNote> : null}
        {!p && !preview.error && <CardNote><Loading /></CardNote>}
        {p?.scopes.flatMap((s) => [
          <SettingRow key={`${s.scope}-row`} label={scopeName(s.scope)} description={t("developer.memory.scopeStats", { included: s.included.length, total: s.total, stale: s.stale })}>
            <div className="dev-meter">
              <span>{t("developer.memory.size", { bytes: kib(s.bytes), cap: kib(p.cap_bytes) })}</span>
              <Progress value={s.bytes / p.cap_bytes} warn={s.bytes / p.cap_bytes > 0.9} label={t("developer.memory.sizeLabel")} />
            </div>
          </SettingRow>,
          <div key={`${s.scope}-text`}>{s.text ? <pre className="code dev-code">{s.text}</pre> : <span className="muted">{t("developer.memory.emptyScope")}</span>}</div>,
        ])}
        <p className="dev-note">{t("developer.memory.indexHint")}</p>
      </SettingsGroup>

      <SettingsGroup
        title={t("developer.memory.all", { n: all.length })}
        action={
          <Segmented<Filter>
            label={t("developer.memory.filter")}
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: t("developer.memory.filterAll") },
              { value: "prompt", label: t("developer.memory.filterPrompt") },
              { value: "pinned", label: t("developer.memory.filterPinned") },
              { value: "stale", label: t("developer.memory.filterStale") },
            ]}
          />
        }
      >
        {list.error ? <CardNote>{describe(list.error)}</CardNote> : null}
        {!list.data && !list.error && <CardNote><Loading /></CardNote>}
        {list.data && !shown.length && <CardNote>{all.length ? t("developer.memory.noneMatch") : t("memory.empty")}</CardNote>}
        {shown.length > 0 && <MemoryTable items={shown} scopeName={scopeName} inIndex={inIndex} onCopy={copy} />}
      </SettingsGroup>
    </>
  );
}

type SortKey = "uses" | "last_used" | "updated";

/** Stored memories as a table: one flexible "Memory" column, the rest compact. */
function MemoryTable({ items, scopeName, inIndex, onCopy }: { items: MemoryItem[]; scopeName: (s: string) => string; inIndex: Set<string>; onCopy: (s: string) => void }) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "updated", desc: true });
  const value = (m: MemoryItem, k: SortKey) => (k === "uses" ? (m.uses ?? 0) : k === "last_used" ? (m.last_used_at ? Date.parse(m.last_used_at) : 0) : Date.parse(m.updated_at));
  const rows = [...items].sort((a, b) => (value(a, sort.key) - value(b, sort.key)) * (sort.desc ? -1 : 1));
  const header = (k: SortKey, label: string, className = "") => (
    <th className={className} aria-sort={sort.key === k ? (sort.desc ? "descending" : "ascending") : "none"}>
      <button type="button" className={`dev-table__sort ${sort.key === k ? "is-active" : ""}`} onClick={() => setSort((s) => ({ key: k, desc: s.key === k ? !s.desc : true }))}>
        {label}
        <span aria-hidden>{sort.key === k ? (sort.desc ? "↓" : "↑") : ""}</span>
      </button>
    </th>
  );
  return (
    <div className="g-sgroup__flush dev-table-wrap">
      <table className="dev-table">
        <thead>
          <tr>
            <th>{t("developer.memory.colMemory")}</th>
            <th>{t("developer.memory.colScope")}</th>
            <th>{t("developer.memory.colStatus")}</th>
            {header("uses", t("developer.memory.colUses"), "num")}
            {header("last_used", t("developer.memory.colUsed"), "dev-col-used")}
            {header("updated", t("developer.memory.colUpdated"), "dev-col-updated")}
            <th aria-label={t("developer.memory.copyId")} />
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => {
            const detail = m.title && m.title.trim() !== m.text.trim() ? m.text : null;
            const inPrompt = inIndex.has(m.memory_id);
            return (
              <tr key={m.memory_id}>
                <td className="dev-table__memory">
                  <div className="dev-table__title">{m.title || m.text}</div>
                  {detail && <div className="dev-table__detail">{detail}</div>}
                  <div className="dev-mono">{m.memory_id}</div>
                </td>
                <td>
                  <Badge>{scopeName(m.scope)}</Badge>
                </td>
                <td>
                  <div className="dev-table__badges">
                    {inPrompt && <Badge tone="success">{t("developer.memory.inPrompt")}</Badge>}
                    {m.pinned && <Badge tone="info">{t("memory.pinned")}</Badge>}
                    {m.stale && <Badge tone="warning">{t("memory.stale")}</Badge>}
                    {!inPrompt && !m.pinned && !m.stale && <span className="muted">—</span>}
                  </div>
                </td>
                <td className="num">{m.uses ?? 0}</td>
                <td className={`dev-col-used ${m.last_used_at ? "" : "muted"}`}>{m.last_used_at ? day(m.last_used_at) : t("developer.memory.never")}</td>
                <td className="dev-col-updated">{day(m.updated_at)}</td>
                <td className="dev-table__actions">
                  <IconButton icon="copy" size="sm" label={t("developer.memory.copyId")} onClick={() => onCopy(m.memory_id)} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
