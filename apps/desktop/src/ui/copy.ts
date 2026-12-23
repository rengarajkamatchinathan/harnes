// Copy to the clipboard with feedback: a short "Copied" toast, or the error if the clipboard
// refused. Every copy button in the app goes through this so none of them is silent.
import { t } from "../i18n";
import type { App } from "../state/app";

export async function copyText(app: App, text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) throw new Error(t("chat.copyFailed"));
    await navigator.clipboard.writeText(text);
    app.toast({ title: t("chat.copied"), tone: "success", duration: 1800 });
    return true;
  } catch (e) {
    app.toast({ title: app.describeError(e), tone: "danger" });
    return false;
  }
}
