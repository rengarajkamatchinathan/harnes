import type { Platform } from "./types";

export * from "./types";

/** Tauri inside the app window; the in-memory mock engine in a plain browser (dev/tests). */
/** Running inside the desktop (Tauri) window, whichever engine it uses. */
export const inDesktopWindow = () => !!(globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;

export async function detectPlatform(): Promise<Platform> {
  const w = globalThis as { __TAURI_INTERNALS__?: unknown; location?: Location };
  // `VITE_GENIE_ENGINE=mock` (the `desktop:mock` script) runs the window on the in-browser
  // engine, so the desktop app opens without building the Rust daemon.
  if (w.__TAURI_INTERNALS__ && import.meta.env.VITE_GENIE_ENGINE !== "mock") {
    const { createTauriPlatform } = await import("./tauri");
    return createTauriPlatform();
  }
  const { createMockPlatform } = await import("./mock");
  const { createMockEnvironments } = await import("./mock/envs");
  const platform = createMockPlatform({ firstRun: w.location?.search.includes("firstrun") ?? false });
  return Object.assign(platform, {
    environments: createMockEnvironments({
      engine: () => createMockPlatform({}),
      distros: ["Ubuntu-24.04", "Debian"],
      sshHosts: [{ alias: "devbox", host: "devbox.internal", user: "dev", port: 22 }],
    }),
  });
}
