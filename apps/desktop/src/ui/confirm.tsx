// The app's one confirmation dialog for destructive actions. Call sites `await app.confirm({
// title, body, action })`; this host (rendered once by the shell) shows it. Cancel has the
// initial focus, so Enter never destroys anything by accident.
import { Button, Dialog } from "@genie/ui";
import { t } from "../i18n";
import { useApp } from "./context";

export function ConfirmHost() {
  const app = useApp();
  const ask = app.confirmAsk;
  return (
    <Dialog
      open={!!ask}
      title={ask?.title ?? ""}
      onClose={() => app.answerConfirm(false)}
      footer={
        <>
          <Button onClick={() => app.answerConfirm(false)}>{t("common.cancel")}</Button>
          <Button variant={ask?.danger === false ? "primary" : "danger"} onClick={() => app.answerConfirm(true)}>
            {ask?.action}
          </Button>
        </>
      }
    >
      {ask?.body && <p className="confirm__body">{ask.body}</p>}
    </Dialog>
  );
}
