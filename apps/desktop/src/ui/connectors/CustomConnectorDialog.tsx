// "Add custom connector" (and the inputs a directory entry needs): name, remote URL or local
// command, headers / env, an optional pre-registered OAuth client. Saving calls `mcp.add`; a remote
// server that answers 401 is signed in right away in the browser.
import { useEffect, useState } from "react";
import {
  Button,
  Dialog,
  Field,
  IconButton,
  Input,
  Segmented,
  Textarea,
} from "@genie/ui";
import { t } from "../../i18n";
import type { App } from "../../state/app";
import { useApp } from "../context";
import type { CatalogEntry } from "./catalog";
import {
  buildConfig,
  emptyForm,
  entryConfig,
  missingInputs,
  nameError,
  uniqueName,
  validateForm,
  type ConnectorForm,
  type KeyValue,
} from "./connectorConfig";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Open the browser sign-in for a remote connector. */
export async function signIn(app: App, name: string) {
  const r = await app.client.mcp.auth.start({ name });
  await app.platform.openExternal(r.auth_url);
  app.toast({ title: t("connectors.signInOpened", { name }), tone: "info" });
}

/** After `mcp.add`: wait for the first connection attempt; sign in if the server asks for it. */
export async function connectAfterAdd(app: App, name: string) {
  for (let i = 0; i < 25; i++) {
    const s = (await app.client.mcp.list({})).servers.find(
      (x) => x.name === name,
    );
    if (s && s.status !== "pending") {
      if (s.status === "needs_auth") await signIn(app, name);
      else if (s.status === "connected")
        app.toast({
          title: t("connectors.connected", { name }),
          tone: "success",
        });
      return;
    }
    await sleep(300);
  }
}

function KeyValueRows({
  rows,
  onChange,
  keyLabel,
  valueLabel,
  secret,
  addLabel,
}: {
  rows: KeyValue[];
  onChange: (rows: KeyValue[]) => void;
  keyLabel: string;
  valueLabel: string;
  secret?: boolean;
  addLabel: string;
}) {
  const set = (i: number, patch: Partial<KeyValue>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="connector-kv">
      {rows.map((r, i) => (
        <div key={i} className="connector-kv__row">
          <Input
            value={r.key}
            onChange={(e) => set(i, { key: e.target.value })}
            placeholder={keyLabel}
            aria-label={keyLabel}
            spellCheck={false}
          />
          <Input
            value={r.value}
            type={secret ? "password" : "text"}
            onChange={(e) => set(i, { value: e.target.value })}
            placeholder={valueLabel}
            aria-label={valueLabel}
            spellCheck={false}
          />
          <IconButton
            icon="x"
            size="sm"
            label={t("common.delete")}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
          />
        </div>
      ))}
      <Button
        size="sm"
        variant="ghost"
        icon="plus"
        onClick={() => onChange([...rows, { key: "", value: "" }])}
      >
        {addLabel}
      </Button>
    </div>
  );
}

export function CustomConnectorDialog({
  open,
  entry,
  existing,
  onClose,
  onSaved,
}: {
  open: boolean;
  entry?: CatalogEntry | null;
  existing: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const app = useApp();
  const [f, setF] = useState<ConnectorForm>(emptyForm);
  const [values, setValues] = useState<Record<string, string>>({});
  const [advanced, setAdvanced] = useState(false);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);

  // Fresh form every time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setF({ ...emptyForm(), name: entry ? uniqueName(entry.id, existing) : "" });
    setValues({});
    setAdvanced(false);
    setTouched(false);
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entry?.id]);

  const set = (patch: Partial<ConnectorForm>) =>
    setF((x) => ({ ...x, ...patch }));
  const errors = entry
    ? nameError(f.name, existing)
      ? { name: nameError(f.name, existing) ?? undefined }
      : {}
    : validateForm(f, existing);
  const missing = entry ? missingInputs(entry, values) : [];
  const valid = !Object.keys(errors).length && !missing.length;
  const show = (k: keyof typeof errors) =>
    touched ? (errors[k] ?? null) : null;

  const save = async () => {
    setTouched(true);
    if (!valid || busy) return;
    setBusy(true);
    const name = f.name.trim();
    const config = entry ? entryConfig(entry, values) : buildConfig(f);
    try {
      await app.client.mcp.add({ name, config, scope: "user" });
      onSaved();
      onClose();
      await connectAfterAdd(app, name);
      onSaved();
    } catch (e) {
      app.toast({ title: app.describeError(e), tone: "danger" });
      setBusy(false);
    }
  };

  const title = entry
    ? t("connectors.connectTo", { name: entry.name })
    : t("connectors.custom.title");
  return (
    <Dialog
      open={open}
      title={title}
      width={560}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={busy || (touched && !valid)}
            onClick={() => void save()}
          >
            {busy ? t("connectors.adding") : t("connectors.addButton")}
          </Button>
        </>
      }
    >
      <form
        className="connector-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {entry ? (
          <p className="muted connector-form__lede">{entry.description}</p>
        ) : (
          <p className="muted connector-form__lede">
            {t("connectors.custom.lede")}
          </p>
        )}
        <Field
          label={t("connectors.name")}
          htmlFor="cc-name"
          error={show("name")}
          description={t("connectors.custom.nameHint")}
        >
          <Input
            id="cc-name"
            value={f.name}
            onChange={(e) => set({ name: e.target.value })}
            placeholder="my-server"
            spellCheck={false}
            autoFocus
          />
        </Field>

        {entry ? (
          (entry.inputs ?? []).map((i) => (
            <Field
              key={i.key}
              label={
                i.label + (i.optional ? ` (${t("connectors.optional")})` : "")
              }
              htmlFor={`cc-${i.key}`}
              error={
                touched && missing.includes(i) ? t("connectors.required") : null
              }
            >
              <Input
                id={`cc-${i.key}`}
                type={i.secret ? "password" : "text"}
                value={values[i.key] ?? ""}
                placeholder={i.placeholder}
                spellCheck={false}
                onChange={(e) =>
                  setValues((v) => ({ ...v, [i.key]: e.target.value }))
                }
              />
            </Field>
          ))
        ) : (
          <>
            <Segmented
              label={t("connectors.custom.type")}
              value={f.kind}
              onChange={(kind) => set({ kind })}
              options={[
                { value: "http", label: t("connectors.custom.remote") },
                { value: "stdio", label: t("connectors.custom.local") },
              ]}
            />
            {f.kind === "http" ? (
              <>
                <Field
                  label={t("connectors.custom.url")}
                  htmlFor="cc-url"
                  error={show("url")}
                  description={t("connectors.custom.urlHint")}
                >
                  <Input
                    id="cc-url"
                    value={f.url}
                    onChange={(e) => set({ url: e.target.value })}
                    placeholder="https://example.com/mcp"
                    spellCheck={false}
                  />
                </Field>
                <button
                  type="button"
                  className="connector-form__more"
                  aria-expanded={advanced}
                  onClick={() => setAdvanced((a) => !a)}
                >
                  {advanced ? "▾" : "▸"} {t("connectors.custom.advanced")}
                </button>
                {advanced && (
                  <>
                    <Field
                      label={t("connectors.custom.clientId")}
                      htmlFor="cc-cid"
                      description={t("connectors.custom.clientIdHint")}
                    >
                      <Input
                        id="cc-cid"
                        value={f.clientId}
                        onChange={(e) => set({ clientId: e.target.value })}
                        spellCheck={false}
                      />
                    </Field>
                    <Field
                      label={t("connectors.custom.clientSecret")}
                      htmlFor="cc-csec"
                    >
                      <Input
                        id="cc-csec"
                        type="password"
                        value={f.clientSecret}
                        onChange={(e) => set({ clientSecret: e.target.value })}
                        spellCheck={false}
                      />
                    </Field>
                    <Field
                      label={t("connectors.custom.headers")}
                      description={t("connectors.custom.headersHint")}
                    >
                      <KeyValueRows
                        rows={f.headers}
                        onChange={(headers) => set({ headers })}
                        keyLabel={t("connectors.custom.header")}
                        valueLabel={t("connectors.custom.value")}
                        secret
                        addLabel={t("connectors.custom.addHeader")}
                      />
                    </Field>
                  </>
                )}
              </>
            ) : (
              <>
                <Field
                  label={t("connectors.custom.command")}
                  htmlFor="cc-cmd"
                  error={show("command")}
                  description={t("connectors.custom.commandHint")}
                >
                  <Input
                    id="cc-cmd"
                    value={f.command}
                    onChange={(e) => set({ command: e.target.value })}
                    placeholder="npx"
                    spellCheck={false}
                  />
                </Field>
                <Field
                  label={t("connectors.custom.args")}
                  htmlFor="cc-args"
                  description={t("connectors.custom.argsHint")}
                >
                  <Textarea
                    id="cc-args"
                    rows={2}
                    value={f.args}
                    onChange={(e) => set({ args: e.target.value })}
                    placeholder="-y @modelcontextprotocol/server-memory"
                    spellCheck={false}
                  />
                </Field>
                <Field
                  label={t("connectors.custom.env")}
                  description={t("connectors.custom.envHint")}
                >
                  <KeyValueRows
                    rows={f.env}
                    onChange={(env) => set({ env })}
                    keyLabel={t("connectors.custom.variable")}
                    valueLabel={t("connectors.custom.value")}
                    secret
                    addLabel={t("connectors.custom.addVariable")}
                  />
                </Field>
                <Field label={t("connectors.custom.cwd")} htmlFor="cc-cwd">
                  <Input
                    id="cc-cwd"
                    value={f.cwd}
                    onChange={(e) => set({ cwd: e.target.value })}
                    placeholder={t("connectors.optional")}
                    spellCheck={false}
                  />
                </Field>
              </>
            )}
          </>
        )}
        <p className="muted connector-form__note">
          {t("connectors.custom.trust")}
        </p>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
