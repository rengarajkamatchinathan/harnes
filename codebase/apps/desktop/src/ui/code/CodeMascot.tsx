// The pixel mascots (picked in Settings → Code). Each colour is one <path> of unit squares
// (crisp edges), so a sprite is a handful of nodes. `MascotSprite` draws one with optional
// eye states and props; `CodeMascot` is the one on the empty Code page, which bobs, blinks and
// dozes, and hands its screen position to the session's mascot so it can jump down to the
// prompt input (ComposerMascot.tsx). Motion lives in app.css (.kit, .cm).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { GenieMark } from "../GenieMark";
import { anchorsOf, DEFAULT_MASCOT, EYES, mascotById, NO_MASCOT, PALETTE, placeProp, PROPS, type Mascot, type PropId } from "./mascots";

interface Layer {
  d: string;
  fill: string;
  cls?: string;
}

/** Per-colour paths for a grid drawn at (ox, oy). */
function layersOf(grid: string[], ox: number, oy: number, eyes: boolean): Layer[] {
  const paths = new Map<string, string>();
  grid.forEach((row, y) =>
    [...row].forEach((c, x) => {
      if (!PALETTE[c]) return;
      paths.set(c, `${paths.get(c) ?? ""}M${x + ox} ${y + oy}h1.02v1.02h-1.02z`);
    }),
  );
  return [...paths].map(([c, d]) => ({ d, fill: PALETTE[c], cls: eyes && EYES.has(c) ? "kit__eye" : c === "q" ? "kit__cur" : undefined }));
}

const bodies = new Map<string, { body: Layer[]; eyes: Layer[] }>();
function bodyOf(m: Mascot) {
  const hit = bodies.get(m.id);
  if (hit) return hit;
  const a = anchorsOf(m);
  const all = layersOf(m.grid, a.ox, a.oy, true);
  const b = { body: all.filter((l) => l.cls !== "kit__eye"), eyes: all.filter((l) => l.cls === "kit__eye") };
  bodies.set(m.id, b);
  return b;
}

const propLayers = new Map<PropId, Layer[]>();
function propOf(id: PropId): Layer[] {
  let l = propLayers.get(id);
  if (!l) propLayers.set(id, (l = layersOf(PROPS[id].grid, 0, 0, false)));
  return l;
}

const X_EYE = ["k.k", ".k.", "k.k"];

export type EyeState = "open" | "droopy" | "x" | "swirl";

export interface SpriteProps {
  mascot: Mascot;
  /** Screen px per pixel. */
  cell?: number;
  /** Eyes shut and "z z". */
  asleep?: boolean;
  /** Eyes look left (-1) … right (1). */
  eyeShift?: number;
  eyes?: EyeState;
  props?: PropId[];
}

/** One mascot. The <svg> overflows its box so hats and bubbles can stick out. */
export function MascotSprite({ mascot, cell = 3, asleep = false, eyeShift = 0, eyes = "open", props = [] }: SpriteProps) {
  const a = anchorsOf(mascot);
  const { body, eyes: eyeLayers } = bodyOf(mascot);
  const front = props.filter((p) => PROPS[p].slot === "front");
  const rest = props.filter((p) => PROPS[p].slot !== "front");
  const drawProp = (id: PropId) => {
    const at = placeProp(a, id);
    return (
      // Placement on the outer <g>; the inner one is free for CSS animation (a CSS transform
      // would replace the transform attribute).
      <g key={id} transform={`translate(${at.x} ${at.y})`}>
        <g className={`kit__prop kit__prop--${PROPS[id].slot}`}>
          {propOf(id).map((l) => (
            <path key={l.fill} d={l.d} style={{ fill: l.fill }} />
          ))}
        </g>
      </g>
    );
  };
  const marked = eyes === "x" || eyes === "swirl";
  return (
    <span className={`kit ${asleep ? "kit--asleep" : ""}`} aria-hidden>
      <svg width={a.size * cell} height={a.size * cell} viewBox={`0 0 ${a.size} ${a.size}`} shapeRendering="crispEdges">
        <g className="kit__sprite">
          {body.map((l) => (
            <path key={l.fill + (l.cls ?? "")} d={l.d} className={l.cls} style={{ fill: l.fill }} />
          ))}
          {!marked && (
            <g transform={`translate(${Math.max(-1, Math.min(1, eyeShift)) * 0.7} 0)`}>
              {eyeLayers.map((l) => (
                <path key={l.fill} d={l.d} className={`kit__eye ${eyes === "droopy" ? "kit__eye--droopy" : ""}`} style={{ fill: l.fill }} />
              ))}
            </g>
          )}
          {marked &&
            a.eyes.map((e, i) => (
              <g key={i} transform={`translate(${e.x - 1.5} ${e.y - 1.5})`}>
                <rect x={0} y={0} width={3} height={3} style={{ fill: e.bg }} />
                <g className={eyes === "swirl" ? "kit__swirl" : undefined}>
                  {layersOf(X_EYE, 0, 0, false).map((l) => (
                    <path key={l.fill} d={l.d} style={{ fill: e.color }} />
                  ))}
                </g>
              </g>
            ))}
          {rest.map(drawProp)}
          {front.map(drawProp)}
        </g>
      </svg>
      <span className="kit__z">z z</span>
    </span>
  );
}

/** Where the empty-state mascot was when it went away, for the session mascot's entrance. */
let handoff: { left: number; bottom: number; at: number } | null = null;
/** The empty-state mascot's last spot, if it left within `maxAgeMs`; consumed. */
export function takeHandoff(maxAgeMs = 8000): { left: number; bottom: number } | null {
  const h = handoff;
  handoff = null;
  return h && Date.now() - h.at <= maxAgeMs ? h : null;
}

/** How long without activity before the mascot falls asleep. */
const DOZE_MS = 2 * 60_000;

/** The empty-state mascot for the saved choice; "none" shows the Genie mark instead. */
export function CodeMascot({ id }: { id: string }) {
  const [asleep, setAsleep] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let timer = window.setTimeout(() => setAsleep(true), DOZE_MS);
    const wake = () => {
      setAsleep(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setAsleep(true), DOZE_MS);
    };
    const events = ["pointermove", "keydown", "pointerdown"] as const;
    for (const e of events) window.addEventListener(e, wake, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, wake);
    };
  }, []);
  // Layout-effect cleanup runs before React removes the DOM, so the rect is still real.
  useLayoutEffect(
    () => () => {
      const r = ref.current?.getBoundingClientRect();
      if (r && r.width) handoff = { left: r.left, bottom: r.bottom, at: Date.now() };
    },
    [],
  );
  if (id === NO_MASCOT) return <GenieMark size={30} />;
  const m = mascotById(id) ?? mascotById(DEFAULT_MASCOT)!;
  return (
    <span ref={ref} className="kit-host">
      <MascotSprite mascot={m} asleep={asleep} />
    </span>
  );
}
