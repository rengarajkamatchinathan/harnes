// Genie brand mark ("Chevron Trine"): three code chevrons, stroked with the violet -> cyan
// brand gradient (--brand-from / --brand-to), pinwheeling around one
// centre. Its three-fold symmetry means a 120° turn reads as a full turn. `idle` pulses softly,
// `thinking` tick-rotates in 8 steps like a terminal spinner, `still` holds. Strokes thicken below
// 28 px so the chevrons stay legible.
// Source SVGs and the app-icon masters live in apps/desktop/brand/.

import { useId } from "react";

export type GenieMarkState = "idle" | "thinking" | "still";

/** One chevron pointing right, in a 120 viewBox, centred on 60,60. */
const CHEVRON = "M56.4 39.6 L76.8 60 L56.4 80.4";
const ANGLES = [0, 120, 240];
const SMALL_PX = 28;
/** The chevrons reach 27.2 from the centre (stroke included, at any rotation), so crop the
 *  120 box to the mark itself; otherwise it fills only ~45% of its size. */
const VIEWBOX = "32 32 56 56";

export function GenieMark({ size = 20, state = "idle", label }: { size?: number; state?: GenieMarkState; label?: string }) {
  const stroke = size < SMALL_PX ? 13 : 10;
  const grad = `genie-mark-${useId().replace(/:/g, "")}`;
  return (
    <svg
      className={`genie-mark genie-mark--${state}`}
      width={size}
      height={size}
      viewBox={VIEWBOX}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <defs>
        <linearGradient id={grad} gradientUnits="userSpaceOnUse" x1="32" y1="32" x2="88" y2="88">
          <stop offset="0" style={{ stopColor: "var(--brand-from)" }} />
          <stop offset="1" style={{ stopColor: "var(--brand-to)" }} />
        </linearGradient>
      </defs>
      <g className="genie-mark__trine">
        {ANGLES.map((a) => (
          <path
            key={a}
            className="genie-mark__chev"
            d={CHEVRON}
            transform={`rotate(${a} 60 60)`}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ stroke: `url(#${grad})` }}
          />
        ))}
      </g>
    </svg>
  );
}
