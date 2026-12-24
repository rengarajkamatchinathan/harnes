import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// UI text uses the system face (tokens.css); Poppins is the optional chat font in Appearance.
import "@fontsource/poppins/400.css";
import "@fontsource/poppins/400-italic.css";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "@fontsource/poppins/700.css";
import "@fontsource-variable/inter";
import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/jetbrains-mono";
import "katex/dist/katex.min.css";
import "@genie/ui/tokens.css";
import "@genie/ui/ui.css";
import "./app.css";
import "./ui/sidebar.css";
import "./ui/chat.css";
import { UiProvider } from "@genie/ui";
import { detectPlatform, inDesktopWindow } from "./platform";
import { App } from "./state/app";
import { AppContext } from "./ui/context";
import { Root } from "./ui/Root";

// Host OS from the webview itself (the engine's `os` is "mock" in the browser preview), so
// CSS can size type for Windows' thinner font rendering from the first paint.
if (/Windows/i.test(navigator.userAgent)) document.documentElement.dataset.platform = "windows";
// The desktop window on macOS draws its traffic lights over the title strip (Overlay title bar).
// Mark it at boot, so the strip leaves room for them before the engine reports its OS, and also
// when the window runs on the mock engine (whose `os` is "mock").
if (inDesktopWindow() && /Mac/i.test(navigator.platform)) document.documentElement.dataset.os = "macos";

async function boot() {
  const platform = await detectPlatform();
  // Frameless window (Windows): the app draws its own window buttons (WindowControls.tsx) and
  // keeps the top-right of the title strip free for them.
  if (platform.windowControls) document.documentElement.dataset.chrome = "custom";
  const app = new App(platform);
  window.addEventListener("error", (e) => platform.log("error", String(e.message)));
  window.addEventListener("unhandledrejection", (e) => platform.log("error", String((e.reason as Error)?.message ?? e.reason)));
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <AppContext.Provider value={app}>
        <UiProvider>
          <Root />
        </UiProvider>
      </AppContext.Provider>
    </StrictMode>,
  );
  await app.start();
}

void boot();
