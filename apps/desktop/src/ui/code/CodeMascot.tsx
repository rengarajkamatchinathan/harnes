// The coder penguin: a charcoal penguin (studio headphones and hoverboard from its wardrobe), drawn as
// one shaded SVG. `PenguinSprite` draws it with eye states, pixel props and an `action` (a
// fidget, reaction or pose animated in app.css); `CodeMascot` is the one on the empty Code page,
// which rests on its board, blinks and dozes, and hands its screen position to the session's mascot so it can
// jump down to the prompt input (ComposerMascot.tsx). Motion lives in app.css (.pg, .cm).
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { GenieMark } from "../GenieMark";
import { useApp } from "../context";
import { ANCHORS, isPet, NO_MASCOT, PALETTE, PENGUIN, PENGUIN_BOX, placeProp, PROPS, type PropId } from "./mascots";
import { BOX, canUseWebGL, CANVAS_OFFSET, CANVAS_SCALE, loadPenguin3d } from "./pet3dCommon";
import type { Penguin3D } from "./penguin3d";
import type { RestPose } from "./restPoses";
import { DEFAULT_LOOK, lookFor, type PetLook } from "./wardrobe";

interface Layer {
  d: string;
  fill: string;
}

/** One path per colour for a prop's pixel grid. */
function layersOf(grid: string[]): Layer[] {
  const paths = new Map<string, string>();
  grid.forEach((row, y) =>
    [...row].forEach((c, x) => {
      if (!PALETTE[c]) return;
      paths.set(c, `${paths.get(c) ?? ""}M${x} ${y}h1.02v1.02h-1.02z`);
    }),
  );
  return [...paths].map(([c, d]) => ({ d, fill: PALETTE[c] }));
}

const propLayers = new Map<PropId, Layer[]>();
function propOf(id: PropId): Layer[] {
  let l = propLayers.get(id);
  if (!l) propLayers.set(id, (l = layersOf(PROPS[id].grid)));
  return l;
}

/** The thruster glow, sparks and board edge light. */
const GLOW = "#FFC36B";
/** The penguin's silhouette, also its clip path. */
const BODY = "M200 92 C262 92 292 150 292 222 C292 286 254 324 200 324 C146 324 108 286 108 222 C108 150 138 92 200 92 Z";
const BELLY = "M200 150 C236 130 262 152 258 190 C268 230 258 300 200 312 C142 300 132 230 142 190 C138 152 164 130 200 150 Z";
const EYE_X = [176, 224];
const EYE_Y = 182;

export type EyeState = "open" | "droopy" | "x" | "swirl";

export interface SpriteProps {
  /** Width and height of the sprite box in screen px. */
  size?: number;
  /** Eyes shut, flames low, "z z". */
  asleep?: boolean;
  /** Eyes look left (-1) … right (1). */
  eyeShift?: number;
  eyes?: EyeState;
  props?: PropId[];
  /** Nod to the music: head bob, tapping flipper, notes from the headphones. */
  vibe?: boolean;
  /** Hold still (Still activity, reduced motion): no hover, no ambient motion. */
  still?: boolean;
  /** What it is doing right now (a fidget, a reaction, a pose): penguin3d.ts poses it in 3D;
   *  in the flat fallback app.css `.pg--a-<action>` animates it. */
  action?: string;
  /** Which pet, and what it wears (the flat one shows only the headphones and the board, and drops
   *  seasonal hats under a hat). */
  pet?: string;
  look?: PetLook;
  /** Its resting pose (the 3D pet only; the flat one always rests plainly). */
  rest?: RestPose;
}

/** The pet shown in Code (or the last one, while hidden) and the look saved for it. */
export function usePetLook(): { pet: string; look: PetLook } {
  const app = useApp();
  const id = app.ui.codeMascot;
  const pet = isPet(id) ? id : isPet(app.ui.codeMascotLast) ? app.ui.codeMascotLast : PENGUIN;
  return { pet, look: lookFor(app.ui.codePetLooks, pet) };
}

function Eyes({ uid, eyes, asleep, shift }: { uid: string; eyes: EyeState; asleep: boolean; shift: number }) {
  if (eyes === "x")
    return (
      <g stroke="#17171B" strokeWidth={4.5} strokeLinecap="round">
        {EYE_X.map((x) => (
          <path key={x} d={`M${x - 8} ${EYE_Y - 8} L${x + 8} ${EYE_Y + 8} M${x + 8} ${EYE_Y - 8} L${x - 8} ${EYE_Y + 8}`} />
        ))}
      </g>
    );
  if (eyes === "swirl")
    return (
      <g fill="none" stroke="#17171B" strokeWidth={2.6} strokeLinecap="round">
        {EYE_X.map((x) => (
          <g key={x} className="pg__swirl">
            <path d={`M${x} ${EYE_Y} m-1 0 a1 1 0 1 1 2 0 a3 3 0 1 1 -6 0 a5 5 0 1 1 10 0 a7 7 0 1 1 -14 0`} />
          </g>
        ))}
      </g>
    );
  if (asleep)
    return (
      <g fill="none" stroke="#17171B" strokeWidth={3.5} strokeLinecap="round">
        {EYE_X.map((x) => (
          <path key={x} d={`M${x - 12} ${EYE_Y + 1} Q${x} ${EYE_Y + 10} ${x + 12} ${EYE_Y + 1}`} />
        ))}
      </g>
    );
  // Focused half-lids; droopy (late at night) pulls them lower.
  const lid = eyes === "droopy" ? 12 : 4;
  return (
    <g className="pg__blink">
      {EYE_X.map((x) => (
        <g key={x}>
          <ellipse cx={x} cy={EYE_Y} rx={13} ry={14} fill={`url(#${uid}-sclera)`} />
          <g transform={`translate(${shift} 0)`}>
            <g className="pg__iris">
              <circle cx={x + (x < 200 ? 2 : -2)} cy={EYE_Y + 3} r={8.5} fill={`url(#${uid}-iris)`} />
              <circle cx={x + (x < 200 ? 5 : 1)} cy={EYE_Y - 1} r={3} fill="#FFFFFF" />
              <circle cx={x + (x < 200 ? -1 : -5)} cy={EYE_Y + 7} r={1.3} fill="#FFFFFF" opacity={0.8} />
            </g>
          </g>
          <path d={`M${x - 15} ${EYE_Y - 2 + lid} Q${x} ${EYE_Y - 18} ${x + 15} ${EYE_Y - 2 + lid} Q${x} ${EYE_Y - 8 + lid} ${x - 15} ${EYE_Y - 2 + lid} Z`} fill="#26262E" />
        </g>
      ))}
    </g>
  );
}

/** The flat penguin, used where WebGL is not available. The <svg> overflows its box so flames,
 *  hats and bubbles can stick out. */
export function PenguinSvg({ size = 72, asleep = false, eyeShift = 0, eyes = "open", props = [], vibe = false, action, look = DEFAULT_LOOK }: SpriteProps) {
  const phones = look.ears === "headphones";
  const board = look.board !== "none";
  // Gradient and filter ids must be unique per sprite (several can be on screen at once).
  const uid = `pg${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const ref = (name: string) => `url(#${uid}-${name})`;
  const shift = Math.max(-1, Math.min(1, eyeShift)) * 4;
  const front = props.filter((p) => PROPS[p].slot === "front");
  const rest = props.filter((p) => PROPS[p].slot !== "front");
  const drawProp = (id: PropId) => {
    const at = placeProp(ANCHORS, id);
    return (
      // Placement on the outer <g>; the inner one is free for CSS animation (a CSS transform
      // would replace the transform attribute).
      <g key={id} transform={`translate(${at.x} ${at.y})`}>
        <g className={`pg__prop pg__prop--${PROPS[id].slot}`}>
          {propOf(id).map((l) => (
            <path key={l.fill} d={l.d} style={{ fill: l.fill }} />
          ))}
        </g>
      </g>
    );
  };
  const propGroup = (ids: PropId[]) =>
    ids.length > 0 && (
      <g transform={`translate(${PENGUIN_BOX.x} ${PENGUIN_BOX.y}) scale(${PENGUIN_BOX.cell})`} shapeRendering="crispEdges">
        {ids.map(drawProp)}
      </g>
    );
  const span = ANCHORS.size * PENGUIN_BOX.cell;
  return (
    <span className={["pg", "pg--svg", board ? "" : "pg--grounded", asleep ? "pg--asleep" : "", (vibe || action === "vibe") && !asleep ? "pg--vibe" : "", action ? `pg--a-${action}` : ""].filter(Boolean).join(" ")} aria-hidden>
      <svg width={size} height={size} viewBox={`${PENGUIN_BOX.x} ${PENGUIN_BOX.y} ${span} ${span}`}>
        <defs>
          <radialGradient id={`${uid}-body`} cx="32%" cy="24%" r="80%">
            <stop offset="0" stopColor="#5E6577" />
            <stop offset=".35" stopColor="#2A2F3B" />
            <stop offset=".75" stopColor="#181B23" />
            <stop offset="1" stopColor="#0B0C10" />
          </radialGradient>
          <radialGradient id={`${uid}-belly`} cx="42%" cy="28%" r="80%">
            <stop offset="0" stopColor="#FFFFFF" />
            <stop offset=".55" stopColor="#F2F1EC" />
            <stop offset=".85" stopColor="#D8D9DE" />
            <stop offset="1" stopColor="#AEB0B8" />
          </radialGradient>
          <radialGradient id={`${uid}-bounce`} cx="55%" cy="100%" r="60%">
            <stop offset="0" stopColor="#FF8A3C" stopOpacity=".75" />
            <stop offset="1" stopColor="#FF8A3C" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`${uid}-beak`} cx="35%" cy="25%" r="85%">
            <stop offset="0" stopColor="#55525B" />
            <stop offset=".6" stopColor="#1D1C20" />
            <stop offset="1" stopColor="#0C0B0E" />
          </radialGradient>
          <radialGradient id={`${uid}-feet`} cx="35%" cy="25%" r="85%">
            <stop offset="0" stopColor="#F4C4BC" />
            <stop offset=".6" stopColor="#D79A92" />
            <stop offset="1" stopColor="#A86F68" />
          </radialGradient>
          <radialGradient id={`${uid}-iris`} cx="40%" cy="35%" r="70%">
            <stop offset="0" stopColor="#5A3E2A" />
            <stop offset=".6" stopColor="#22160E" />
            <stop offset="1" stopColor="#0A0705" />
          </radialGradient>
          <radialGradient id={`${uid}-sclera`} cx="45%" cy="40%" r="70%">
            <stop offset="0" stopColor="#FFFFFF" />
            <stop offset="1" stopColor="#D9D4CE" />
          </radialGradient>
          <linearGradient id={`${uid}-band`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#8A8A96" />
            <stop offset=".45" stopColor="#2E2E36" />
            <stop offset="1" stopColor="#4C4C57" />
          </linearGradient>
          <radialGradient id={`${uid}-cup`} cx="32%" cy="25%" r="85%">
            <stop offset="0" stopColor="#FFB27A" />
            <stop offset=".5" stopColor="#F2762E" />
            <stop offset="1" stopColor="#A9440F" />
          </radialGradient>
          <linearGradient id={`${uid}-deck`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#FFB078" />
            <stop offset="1" stopColor="#E8641E" />
          </linearGradient>
          <linearGradient id={`${uid}-side`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#5E2406" />
            <stop offset=".5" stopColor="#B0480F" />
            <stop offset="1" stopColor="#5E2406" />
          </linearGradient>
          <linearGradient id={`${uid}-flame`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#FFFFFF" />
            <stop offset=".25" stopColor={GLOW} />
            <stop offset="1" stopColor={GLOW} stopOpacity="0" />
          </linearGradient>
          <clipPath id={`${uid}-clip`}>
            <path d={BODY} />
          </clipPath>
          <filter id={`${uid}-blur`} x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="6" />
          </filter>
          <filter id={`${uid}-soft`} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="2.5" />
          </filter>
          <filter id={`${uid}-grain`}>
            <feTurbulence type="fractalNoise" baseFrequency="1.3" numOctaves={2} result="n" />
            <feColorMatrix in="n" type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .5 -.1" result="w" />
            <feComposite in="w" in2="SourceGraphic" operator="in" />
          </filter>
        </defs>
        <g className="pg__rig">
          <g className="pg__bank">
            {board && (
              <>
            {/* Thrusters: flames and sparks under the pads. */}
            <g className="pg__flame">
              <path d="M114 366 L142 366 L128 414 Z" fill={ref("flame")} filter={ref("soft")} />
            </g>
            <g className="pg__flame" style={{ animationDelay: "-.06s" }}>
              <path d="M258 366 L286 366 L272 414 Z" fill={ref("flame")} filter={ref("soft")} />
            </g>
            <g fill={GLOW}>
              <circle className="pg__spark" cx={126} cy={372} r={3} style={{ ["--dx" as string]: "-10px" }} />
              <circle className="pg__spark" cx={131} cy={372} r={2.4} style={{ ["--dx" as string]: "6px", animationDelay: "-.3s" }} />
              <circle className="pg__spark" cx={270} cy={372} r={3} style={{ ["--dx" as string]: "10px", animationDelay: "-.15s" }} />
              <circle className="pg__spark" cx={275} cy={372} r={2.4} style={{ ["--dx" as string]: "-6px", animationDelay: "-.45s" }} />
            </g>
            {/* The board: side, pads, deck, glowing edge, grip tape. */}
            <ellipse cx={200} cy={348} rx={146} ry={28} fill={ref("side")} />
            <ellipse cx={128} cy={362} rx={24} ry={8} fill="#1E1E24" />
            <ellipse cx={272} cy={362} rx={24} ry={8} fill="#1E1E24" />
            <ellipse className="pg__led" cx={128} cy={364} rx={15} ry={4.5} fill={GLOW} filter={ref("soft")} />
            <ellipse className="pg__led" cx={272} cy={364} rx={15} ry={4.5} fill={GLOW} filter={ref("soft")} />
            <ellipse cx={200} cy={336} rx={146} ry={28} fill={ref("deck")} />
            <ellipse className="pg__led" cx={200} cy={337} rx={146} ry={28} fill="none" stroke={GLOW} strokeWidth={2.5} strokeOpacity={0.8} />
            <ellipse cx={200} cy={332} rx={126} ry={20} fill="#26262C" />
            <ellipse cx={200} cy={332} rx={126} ry={20} fill="#26262C" filter={ref("grain")} opacity={0.5} />
            <ellipse cx={200} cy={328} rx={74} ry={11} fill="#000000" opacity={0.45} filter={ref("soft")} />
              </>
            )}
            <g className="pg__peng">
              {/* Flippers behind the body: one taps along, one waves. */}
              <g className="pg__drum">
                <ellipse cx={118} cy={232} rx={22} ry={58} transform="rotate(18 118 232)" fill={ref("body")} />
              </g>
              <g className="pg__wave">
                <ellipse cx={286} cy={198} rx={22} ry={58} transform="rotate(-40 286 198)" fill={ref("body")} />
                <ellipse cx={296} cy={186} rx={8} ry={40} transform="rotate(-40 296 186)" fill="#FF8A3C" opacity={0.22} />
              </g>
              <path d={BODY} fill={ref("body")} />
              {/* Light: board glow from below and right, cool fill from the left, belly. */}
              <g clipPath={ref("clip")}>
                <rect x={100} y={88} width={200} height={240} fill="#FFFFFF" filter={ref("grain")} opacity={0.12} />
                {board && <ellipse cx={290} cy={250} rx={34} ry={110} fill="#FF8A3C" opacity={0.3} filter={ref("blur")} />}
                <ellipse cx={104} cy={210} rx={16} ry={90} fill="#8FA8FF" opacity={0.22} filter={ref("blur")} />
                <path d={BELLY} fill={ref("belly")} />
                {board && <path d={BELLY} fill={ref("bounce")} />}
                <ellipse cx={200} cy={148} rx={70} ry={16} fill="#000000" opacity={0.18} filter={ref("soft")} />
                {board && <ellipse cx={200} cy={330} rx={120} ry={22} fill="#FF8A3C" opacity={0.45} filter={ref("blur")} />}
              </g>
              <ellipse cx={158} cy={122} rx={24} ry={11} transform="rotate(-30 158 122)" fill="#FFFFFF" opacity={0.22} filter={ref("soft")} />
              {/* Front flippers, shown only for poses that need one across the body. */}
              <g className="pg__front pg__front--chin">
                <ellipse cx={241} cy={231} rx={12} ry={36} transform="rotate(-57 241 231)" fill={ref("body")} />
              </g>
              <g className="pg__front pg__front--watch">
                <ellipse cx={160} cy={250} rx={12} ry={34} transform="rotate(68 160 250)" fill={ref("body")} />
                <circle cx={184} cy={241} r={7} fill="#FFF3E6" stroke="#F2762E" strokeWidth={3} />
                <path d="M184 237 V241 L187 243" fill="none" stroke="#17171B" strokeWidth={1.4} strokeLinecap="round" />
              </g>
              <g className="pg__nod">
                <Eyes uid={uid} eyes={eyes} asleep={asleep} shift={shift} />
                <ellipse className="pg__mouth" cx={200} cy={214} rx={9} ry={7} fill="#3A1408" />
                <g className="pg__jaw">
                  <path d="M190 206 Q200 216 210 206 Q205 219 200 220 Q195 219 190 206 Z" fill="#A2482A" />
                </g>
                <path d="M184 198 Q200 186 216 198 Q208 211 200 213 Q192 211 184 198 Z" fill={ref("beak")} />
                <ellipse cx={194} cy={195} rx={6} ry={2.5} fill="#FFFFFF" opacity={0.3} />
                {/* Headphones: band, sliders, cushions, cups, LED. */}
                {phones && (
                  <>
                <path d="M117 168 C110 58 290 58 283 168" fill="none" stroke={ref("band")} strokeWidth={13} strokeLinecap="round" />
                <path d="M126 140 C128 80 272 80 274 140" fill="none" stroke="#FFFFFF" strokeOpacity={0.22} strokeWidth={2.5} />
                <rect x={112} y={128} width={12} height={24} rx={4} fill="#9A9AA6" />
                <rect x={276} y={128} width={12} height={24} rx={4} fill="#9A9AA6" />
                <rect x={124} y={150} width={14} height={54} rx={7} fill="#17171B" />
                <rect x={262} y={150} width={14} height={54} rx={7} fill="#17171B" />
                <rect x={96} y={146} width={36} height={62} rx={17} fill={ref("cup")} />
                <rect x={268} y={146} width={36} height={62} rx={17} fill={ref("cup")} />
                <ellipse cx={113} cy={177} rx={9} ry={16} fill="none" stroke="#7A2E08" strokeOpacity={0.5} strokeWidth={2} />
                <ellipse cx={287} cy={177} rx={9} ry={16} fill="none" stroke="#7A2E08" strokeOpacity={0.5} strokeWidth={2} />
                <ellipse cx={106} cy={160} rx={4} ry={8} fill="#FFFFFF" opacity={0.45} />
                <ellipse cx={278} cy={160} rx={4} ry={8} fill="#FFFFFF" opacity={0.45} />
                <circle className="pg__led" cx={296} cy={198} r={3} fill={GLOW} />
                  </>
                )}
              </g>
              <ellipse cx={174} cy={324} rx={23} ry={9} fill={ref("feet")} />
              <ellipse cx={226} cy={324} rx={23} ry={9} fill={ref("feet")} />
              <path d="M166 322 L164 330 M176 321 L176 331 M234 322 L236 330 M224 321 L224 331" stroke="#A86F68" strokeWidth={1.6} strokeLinecap="round" opacity={0.7} />
            </g>
            {propGroup(rest)}
            {propGroup(front)}
            {/* Music notes drift up while it vibes. */}
            <g className="pg__notes" fill="#E8641E" stroke="#E8641E" strokeWidth={3} strokeLinecap="round">
              <g transform="translate(312 140)">
                <g className="pg__note">
                  <ellipse cx={0} cy={0} rx={7} ry={5.5} transform="rotate(-20)" stroke="none" />
                  <path d="M6 -2 V-24 L16 -20" fill="none" />
                </g>
              </g>
              <g transform="translate(86 150)">
                <g className="pg__note" style={{ ["--dx" as string]: "-26px", animationDelay: "-1.4s" }}>
                  <ellipse cx={0} cy={0} rx={7} ry={5.5} transform="rotate(-20)" stroke="none" />
                  <ellipse cx={16} cy={-4} rx={7} ry={5.5} transform="rotate(-20 16 -4)" stroke="none" />
                  <path d="M6 -2 V-24 L22 -28 V-6" fill="none" />
                </g>
              </g>
            </g>
          </g>
        </g>
      </svg>
      <span className="pg__z">z z</span>
    </span>
  );
}

/** The penguin: in 3D (penguin3d.ts) where WebGL works, else the flat drawing. */
export function PenguinSprite(props: SpriteProps) {
  const [gl, setGl] = useState(canUseWebGL);
  // A hat you picked wins over the seasonal ones (Santa, party, nightcap).
  const own = props.look && props.look.hat !== "none";
  const shown = own && props.props ? { ...props, props: props.props.filter((p) => PROPS[p].slot !== "hat") } : props;
  return gl ? <Penguin3DView {...shown} onFail={() => setGl(false)} /> : <PenguinSvg {...shown} />;
}

/** Pixel props (hats, held items, bubbles) drawn over the 3D penguin, in sprite-box cells. */
function PropLayer({ ids }: { ids: PropId[] }) {
  return (
    <>
      {ids.map((id) => {
        const at = placeProp(ANCHORS, id);
        return (
          <g key={id} transform={`translate(${at.x} ${at.y})`}>
            <g className={`pg__prop pg__prop--${PROPS[id].slot}`}>
              {propOf(id).map((l) => (
                <path key={l.fill} d={l.d} style={{ fill: l.fill }} />
              ))}
            </g>
          </g>
        );
      })}
    </>
  );
}

function Penguin3DView({ size = 72, asleep = false, eyeShift = 0, eyes = "open", props = [], vibe = false, action, still = false, pet = PENGUIN, look = DEFAULT_LOOK, rest, onFail }: SpriteProps & { onFail: () => void }) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const overlayRef = useRef<SVGSVGElement>(null);
  const engine = useRef<Penguin3D | null>(null);
  const reduced = typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const pose = action && action !== "sit" ? action : vibe ? "vibe" : "";

  // The latest props, for the engine that mounts once three.js has loaded.
  const latest = useRef({ size, pose, asleep, eyes, eyeShift, still: still || reduced, look, pet, rest });
  latest.current = { size, pose, asleep, eyes, eyeShift, still: still || reduced, look, pet, rest };

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let e: Penguin3D | null = null;
    let gone = false;
    loadPenguin3d().then(
      (m) => {
        if (gone) return;
        try {
          e = m.mountPenguin(host);
        } catch {
          onFail();
          return;
        }
        // Overlays (props) ride the hover with the penguin.
        e.onFrame = (rigY) => {
          const el = overlayRef.current;
          if (el) el.style.transform = `translateY(${(-rigY * latest.current.size) / BOX}px)`;
        };
        const l = latest.current;
        e.setSize(l.size);
        e.setState({ action: l.pose, asleep: l.asleep, eyes: l.eyes, eyeShift: l.eyeShift, still: l.still, rest: l.rest });
        e.setLook(l.look, l.pet);
        engine.current = e;
      },
      () => !gone && onFail(),
    );
    return () => {
      gone = true;
      e?.dispose();
      engine.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => engine.current?.setSize(size), [size]);
  useEffect(() => {
    engine.current?.setState({ action: pose, asleep, eyes, eyeShift, still: still || reduced, rest });
  }, [pose, asleep, eyes, eyeShift, still, reduced, rest]);
  useEffect(() => engine.current?.setLook(look, pet), [look, pet]);

  const canvasPx = size * CANVAS_SCALE;
  return (
    <span className={["pg", "pg--3d", asleep ? "pg--asleep" : ""].filter(Boolean).join(" ")} style={{ width: size, height: size }} aria-hidden>
      <span ref={hostRef} className="pg__canvas" style={{ width: canvasPx, height: canvasPx, left: size * CANVAS_OFFSET.left, top: size * CANVAS_OFFSET.top }} />
      {props.length > 0 && (
        <svg ref={overlayRef} className="pg__overlay" width={size} height={size} viewBox={`0 0 ${ANCHORS.size} ${ANCHORS.size}`} shapeRendering="crispEdges">
          <PropLayer ids={props.filter((p) => PROPS[p].slot !== "front")} />
          <PropLayer ids={props.filter((p) => PROPS[p].slot === "front")} />
        </svg>
      )}
      <span className="pg__z">z z</span>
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

/** The empty-state mascot; "none" shows the Genie mark instead. */
export function CodeMascot({ id }: { id: string }) {
  const { pet, look } = usePetLook();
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
  return (
    <span ref={ref} className="kit-host">
      <PenguinSprite size={52} asleep={asleep} pet={pet} look={look} />
    </span>
  );
}
