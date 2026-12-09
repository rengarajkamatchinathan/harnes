// Tauri implementation of the Platform adapter. This folder is the ONLY place that may
// import `@tauri-apps/*` (01 §1.3; enforced by test/architecture.test.ts).
import { Channel, invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import type { CliInstall, HostInfo, HostMessage, Platform, SshConfigHost, WireError } from "../types";

export function createTauriPlatform(): Platform {
  let os = "";
  return {
    kind: "tauri",
    async connect(onMessage) {
      const ch = new Channel<HostMessage>();
      ch.onmessage = onMessage;
      const info = await invoke<HostInfo>("host_connect", { onMessage: ch });
      os = info.os;
      return info;
    },
    request: (method, params) => invoke("host_request", { method, params: params ?? {} }),
    environments: {
      async connect(envId, spec, onMessage) {
        const ch = new Channel<HostMessage>();
        ch.onmessage = onMessage;
        return invoke<HostInfo>("host_env_connect", { envId, spec, onMessage: ch });
      },
      disconnect: (envId) => invoke("host_env_disconnect", { envId }),
      request: (envId, method, params) => invoke("host_env_request", { envId, method, params: params ?? {} }),
      async respond(envId, reqId, result) {
        const args = "ok" in result ? { envId, reqId, result: result.ok ?? null, error: null } : { envId, reqId, result: null, error: result.error as WireError };
        await invoke("host_env_respond", args);
      },
      retry: (envId) => invoke("host_env_retry", { envId }),
      wslDistros: () => invoke<string[]>("host_wsl_distros").catch(() => []),
      sshHosts: () => invoke<SshConfigHost[]>("host_ssh_hosts").catch(() => []),
    },
    async respond(reqId, result) {
      const args = "ok" in result ? { reqId, result: result.ok ?? null, error: null } : { reqId, result: null, error: result.error as WireError };
      await invoke("host_respond", args);
    },
    retry: () => invoke("host_retry"),
    openExternal: (url) => invoke("host_open_external", { url }),
    openPath: (path) => invoke("host_open_path", { path }),
    gitGraph: (path, limit, branch) => invoke<{ log: string; status: string; branch: string; branches: string[]; remotes: string[] }>("host_git_graph", { path, limit: limit ?? null, branch: branch ?? null }),
    loadState: () => invoke<Record<string, unknown>>("host_state_load"),
    saveState: (state) => invoke("host_state_save", { state }),
    saveFile: (name, content) => invoke<string>("host_save_file", { name, text: "text" in content ? content.text : null, base64: "base64" in content ? content.base64 : null }),
    async pickFolder(title) {
      const r = await open({ directory: true, multiple: false, title });
      return typeof r === "string" ? r : null;
    },
    async pickFiles({ multiple, title }) {
      const r = await open({ directory: false, multiple, title });
      if (r === null) return null;
      return Array.isArray(r) ? r : [r];
    },
    async pickSavePath(defaultName, filters) {
      return (await save({ defaultPath: defaultName, filters })) ?? null;
    },
    async notify(title, body) {
      let ok = await isPermissionGranted();
      if (!ok) ok = (await requestPermission()) === "granted";
      if (ok) sendNotification({ title, body });
    },
    setWindowTheme: (theme) => getCurrentWindow().setTheme(theme),
    // The Windows window is frameless (tauri.windows.conf.json); elsewhere the OS draws the buttons.
    windowControls: /Windows/i.test(navigator.userAgent)
      ? {
          minimize: () => getCurrentWindow().minimize(),
          toggleMaximize: () => getCurrentWindow().toggleMaximize(),
          close: () => getCurrentWindow().close(),
          isMaximized: () => getCurrentWindow().isMaximized(),
          onResized: (cb) => getCurrentWindow().onResized(() => cb()),
        }
      : undefined,
    setZoom: (scale) => getCurrentWebview().setZoom(scale),
    installCli: () => invoke<CliInstall>("host_install_cli"),
    notices: () => invoke<string | null>("host_notices"),
    artifactUrl(artifactId, n) {
      const path = `${encodeURIComponent(artifactId)}/${n}/`;
      // WebView2 serves custom schemes as http://<scheme>.localhost (05 §8).
      return os === "windows" ? `http://genie-artifact.localhost/${path}` : `genie-artifact://localhost/${path}`;
    },
    log(level, message) {
      void invoke("host_log", { level, message }).catch(() => {});
    },
  };
}
