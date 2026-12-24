// The animated background behind a chat screen, as chosen in Settings → Appearance → Background.

import type { BgKind, BgScreen } from "../state/app";
import { useApp } from "./context";
import { BackgroundFx } from "./BackgroundFx";
import { MatrixTrail } from "./MatrixTrail";
import { ShootingStars } from "./ShootingStars";

export const BG_KINDS: BgKind[] = ["matrix", "stars", "sparkles", "beams", "threads", "retro", "none"];
export const BG_SCREENS: BgScreen[] = ["chatHome", "chatSession", "codeHome", "codeSession"];

/** Sessions (a transcript to read) get a dimmer field than the home screens. */
export function ChatBackground({ screen }: { screen: BgScreen }) {
  const app = useApp();
  const kind = app.ui.backgrounds?.[screen] ?? "matrix";
  const quiet = screen === "chatSession" || screen === "codeSession";
  // Keyed by kind so switching effects starts a fresh canvas.
  if (kind === "matrix") return <MatrixTrail key="matrix" quiet={quiet} />;
  if (kind === "stars") return <ShootingStars key="stars" quiet={quiet} />;
  if (kind === "sparkles" || kind === "beams" || kind === "threads" || kind === "retro") return <BackgroundFx key={kind} effect={kind} quiet={quiet} />;
  return null;
}
