// Provider marks for the model picker, drawn on Lucide's 24×24 grid so they sit in the same `Icon` slot.
// Simplified marks in each provider's colour (not the official artwork); `modelDefault` is Genie's own glyph.

import { createLucideIcon, type IconNode } from "lucide-react";

// A starburst of twelve rounded rays, alternating long and short.
const claudeRays: IconNode = Array.from({ length: 12 }, (_, k) => {
  const a = (k * Math.PI) / 6;
  const r = k % 2 ? 8 : 9.5;
  const p = (n: number) => +n.toFixed(2);
  return [
    "line",
    {
      key: `r${k}`,
      x1: p(12 + 2.4 * Math.cos(a)),
      y1: p(12 + 2.4 * Math.sin(a)),
      x2: p(12 + r * Math.cos(a)),
      y2: p(12 + r * Math.sin(a)),
      stroke: "#d97757",
      strokeWidth: 2.4,
    },
  ];
});

export const ClaudeMark = createLucideIcon("claude-mark", claudeRays);

// A four-pointed sparkle with curved sides.
export const GeminiMark = createLucideIcon("gemini-mark", [
  ["path", { key: "s", d: "M12 2c0 5.5 4.5 10 10 10-5.5 0-10 4.5-10 10 0-5.5-4.5-10-10-10 5.5 0 10-4.5 10-10z", fill: "#5b8def", stroke: "none" }],
]);

// Two leaning legs forming an "A".
export const AzureMark = createLucideIcon("azure-mark", [
  ["path", { key: "l", d: "M8.6 3h5.6L7.2 21H2z", fill: "#0a5fb4", stroke: "none" }],
  ["path", { key: "r", d: "M14.2 3 22 21H10l5.2-3.4-3.8-6.4z", fill: "#3ba1f5", stroke: "none" }],
]);

// Genie's own mark for every other model: a hexagon holding a small sparkle.
export const ModelDefaultMark = createLucideIcon("model-default-mark", [
  ["path", { key: "h", d: "M12 2.5 20.2 7.25v9.5L12 21.5l-8.2-4.75v-9.5z" }],
  ["path", { key: "s", d: "M12 7.5c0 2.5 2 4.5 4.5 4.5-2.5 0-4.5 2-4.5 4.5 0-2.5-2-4.5-4.5-4.5 2.5 0 4.5-2 4.5-4.5z", fill: "currentColor", stroke: "none" }],
]);
