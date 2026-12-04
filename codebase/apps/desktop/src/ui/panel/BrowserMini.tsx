// The Browser pane minimized (⋯ head's picture-in-picture button): a live thumbnail of the
// session's active tab floating above the composer. Hover shows the page's icon and title
// with Show in panel, Maximize and Close; a click on the page brings the pane back.
//
// It runs its own small screencast while it shows (the pane, and its stream, are closed).
import { useEffect, useRef, useState } from "react";
import type { TabInfo } from "@genie/protocol";
import { IconButton } from "@genie/ui";
import { t } from "../../i18n";
import { useApp, useSession } from "../context";
import { STANDALONE_BROWSER, TabIcon, addressText } from "./BrowserPanel";
import { paneShown, restoreBrowser } from "./RightPanel";

/** Where a view shows the thumbnail: for its session, or the session-less browser. */
export function BrowserMiniSlot({ sessionId }: { sessionId: string | null }) {
  const app = useApp();
  if (!app.ui.browserMini || paneShown(app.ui, "browser")) return null;
  const id = sessionId ?? STANDALONE_BROWSER;
  return <BrowserMini key={id} sessionId={id} />;
}

export function BrowserMini({ sessionId }: { sessionId: string }) {
  const app = useApp();
  const store = useSession(sessionId);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [stream, setStream] = useState<string | null>(null);
  const [drawn, setDrawn] = useState(false);
  const [tabs, setTabs] = useState<TabInfo[]>([]);

  useEffect(() => {
    let id: string | null = null;
    let live = true;
    app.client.browser.screencast
      .start({ session_id: sessionId, quality: 60, max_width: 640, max_height: 400 })
      .then((r) => {
        id = r.stream_id;
        if (live) setStream(r.stream_id);
        else void app.client.browser.screencast.stop({ stream_id: r.stream_id }).catch(() => {});
      })
      .catch(() => {});
    return () => {
      live = false;
      if (id) void app.client.browser.screencast.stop({ stream_id: id }).catch(() => {});
    };
  }, [app, sessionId]);

  // Title and icon: polled like the pane's tab strip.
  useEffect(() => {
    const load = () =>
      void app.client.browser
        .tabs({ session_id: sessionId })
        .then((r) => setTabs(r.tabs))
        .catch(() => {});
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [app, sessionId]);

  // Draw this stream's frames, then ack (one in flight).
  const frame = store?.model.browser.frame ?? null;
  useEffect(() => {
    if (!frame || frame.stream_id !== stream) return;
    let live = true;
    const img = new Image();
    img.onload = img.onerror = () => {
      const c = canvas.current;
      if (live && c && img.naturalWidth) {
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext("2d")?.drawImage(img, 0, 0);
        setDrawn(true);
      }
      void app.client.browser.screencast.ack({ stream_id: frame.stream_id, frame_seq: frame.frame_seq }).catch(() => {});
    };
    img.src = `data:image/jpeg;base64,${frame.jpeg_b64}`;
    return () => {
      live = false;
    };
  }, [app, frame, stream]);

  const active = tabs.find((x) => x.active) ?? tabs[0];
  const title = active?.title || addressText(active?.url) || t("browser.newTab");
  // Until the first frame: the last one the pane drew.
  const last = app.browserFrames.get(sessionId);

  return (
    <div className="browser-mini" role="group" aria-label={t("browser.mini")}>
      <div className="browser-mini__head">
        <TabIcon tab={active} />
        <span className="browser-mini__title" title={active?.url}>
          {title}
        </span>
        <span className="grow" />
        <IconButton icon="pip" size="sm" label={t("browser.miniRestore")} onClick={() => restoreBrowser(app)} />
        <IconButton icon="expand" size="sm" label={t("panel.maximize")} onClick={() => restoreBrowser(app, true)} />
        <IconButton icon="x" size="sm" label={t("browser.miniClose")} onClick={() => app.setUi({ browserMini: false })} />
      </div>
      <button type="button" className="browser-mini__view" aria-label={t("browser.miniRestore")} onClick={() => restoreBrowser(app)}>
        <canvas ref={canvas} className="browser-mini__canvas" hidden={!drawn} />
        {!drawn && (last ? <img className="browser-mini__canvas" src={`data:image/jpeg;base64,${last.jpeg}`} alt="" /> : <span className="browser-mini__blank">{title}</span>)}
        {/* The last picture the pane drew, until this thumbnail's own stream sends one. */}
        {!drawn && last && <span className="browser-mini__badge">{t("browser.notLive")}</span>}
      </button>
    </div>
  );
}
