// Window buttons for the frameless Windows window (Claude Desktop layout): minimize, maximize /
// restore and close sit in the app's own top strip at the right edge, instead of the native
// title bar. macOS keeps its traffic lights; the browser preview has no window to control.
// The window calls go through the platform adapter (Platform.windowControls).
import { useEffect, useState } from "react";
import { useApp } from "./context";

export function WindowControls() {
  const win = useApp().platform.windowControls;
  const [maxed, setMaxed] = useState(false);
  useEffect(() => {
    if (!win) return;
    let off: (() => void) | undefined;
    let live = true;
    const sync = () => void win.isMaximized().then((m) => live && setMaxed(m)).catch(() => {});
    sync();
    void win.onResized(sync).then((un) => (live ? (off = un) : un())).catch(() => {});
    return () => {
      live = false;
      off?.();
    };
  }, [win]);
  if (!win) return null;
  return (
    <div className="wincontrols" role="group" aria-label="Window">
      <button type="button" className="wincontrols__btn" aria-label="Minimize" tabIndex={-1} onClick={() => void win.minimize()}>
        <svg viewBox="0 0 10 10" aria-hidden>
          <path d="M0 5.5h10" />
        </svg>
      </button>
      <button type="button" className="wincontrols__btn" aria-label={maxed ? "Restore" : "Maximize"} tabIndex={-1} onClick={() => void win.toggleMaximize()}>
        {maxed ? (
          <svg viewBox="0 0 10 10" aria-hidden>
            <path d="M2.5 2.5V1.2c0-.4.3-.7.7-.7h5.6c.4 0 .7.3.7.7v5.6c0 .4-.3.7-.7.7H7.5" />
            <rect x="0.5" y="2.5" width="7" height="7" rx="0.8" />
          </svg>
        ) : (
          <svg viewBox="0 0 10 10" aria-hidden>
            <rect x="0.5" y="0.5" width="9" height="9" rx="1" />
          </svg>
        )}
      </button>
      <button type="button" className="wincontrols__btn wincontrols__btn--close" aria-label="Close" tabIndex={-1} onClick={() => void win.close()}>
        <svg viewBox="0 0 10 10" aria-hidden>
          <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />
        </svg>
      </button>
    </div>
  );
}
