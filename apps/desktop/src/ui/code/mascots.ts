// The Code mascot: the coder penguin on its hoverboard (drawn by CodeMascot.tsx), plus the
// small pixel props it wears, holds or shows in a bubble. A prop is a pixel grid: one
// character per cell, `.` empty, others looked up in PALETTE, placed on the penguin's square
// sprite box in cell units.
import type { MsgKey } from "../../i18n";

/** Settings value for "no mascot": the empty state shows the Genie mark instead. */
export const NO_MASCOT = "none";
/** Settings value for the penguin. Any value but NO_MASCOT shows a pet, so older picks carry over. */
export const PENGUIN = "penguin";

/** Where a slot's accessories sit on a pet, relative to where they were modelled (on the penguin):
 *  an offset in the attach point's own units, a uniform scale, and a tilt (radians about z). */
export interface Fit {
  at: [number, number, number];
  scale: number;
  tilt: number;
}

export interface Pet {
  id: string;
  /** The species, e.g. "Penguin". */
  label: MsgKey;
  /** Its name until you rename it. */
  name: MsgKey;
  /** How hats, glasses and neckwear fit it (penguin3d.ts applies these). */
  fit: { hat: Fit; glasses: Fit; neck: Fit };
}

/** The pets offered in Settings → Code, in order. A new pet: add it here (with its fit) and draw
 *  it in CodeMascot.tsx (PenguinSprite picks the drawing). */
export const PETS: readonly Pet[] = [
  {
    id: PENGUIN,
    label: "code.pet.penguin",
    name: "code.pet.penguin.name",
    // The wardrobe is modelled for a rounder, larger head; this penguin's is sleeker and sits on
    // a neck, so hats come down and in, glasses sit wider (its eyes are on the sides of its head),
    // and neckwear rides higher and tighter.
    fit: {
      hat: { at: [0, -0.15, 0], scale: 0.74, tilt: 0 },
      glasses: { at: [0, -0.055, -0.125], scale: 1.08, tilt: 0 },
      neck: { at: [0, 0.07, 0.04], scale: 0.74, tilt: 0 },
    },
  },
];
export const isPet = (id: string) => PETS.some((p) => p.id === id);
export const petById = (id: string): Pet => PETS.find((p) => p.id === id) ?? PETS[0];
/** The key that shows or hides the penguin from anywhere (handled in Root.tsx). */
export const MASCOT_KEY = "F8";
/** The setting after pressing MASCOT_KEY: off, or back to the last pet picked. */
export const toggledMascot = (current: string, last: string) => (current !== NO_MASCOT ? NO_MASCOT : isPet(last) ? last : PENGUIN);

/** `o`/`d`/`l`/`p` follow --genie-accent so the brand colour carries over. */
export const PALETTE: Record<string, string> = {
  o: "var(--genie-accent)",
  d: "color-mix(in srgb, var(--genie-accent) 72%, #000)",
  l: "color-mix(in srgb, var(--genie-accent) 45%, #fff)",
  p: "color-mix(in srgb, var(--genie-accent) 55%, #f6a3a3)",
  q: "var(--genie-accent)",
  k: "#1c1a19",
  x: "#3a1d12",
  w: "#f4f1ec",
  u: "#c9bdb1",
  s: "#efe6dd",
  g: "#f2be4a",
  h: "#c68a2a",
  y: "#ffe08a",
  m: "#8e6fd8",
  n: "#474c59",
  z: "#15202b",
  Y: "#f2d14e",
  e: "#ffffff",
  c: "#7fd4ff",
  G: "#6cc46a",
  D: "#3f8f45",
  L: "#cdefb0",
  A: "#f4a6c0",
  B: "#d9658f",
  r: "#d9443a",
  b: "#5b7bd5",
};
/** Small pixel props drawn with a mascot: hats, held items, things beside it, bubbles. */
export type PropId = "santa" | "party" | "nightcap" | "coffee" | "diya" | "magnifier" | "hammer" | "pencil" | "globe" | "laptop" | "thought" | "bang";
export type PropSlot = "hat" | "hand" | "ground" | "front" | "bubble";

export const PROPS: Record<PropId, { slot: PropSlot; grid: string[] }> = {
  santa: { slot: "hat", grid: [".....w", "...rr.", "..rrr.", ".rrrrr", "wwwwww"] },
  party: { slot: "hat", grid: ["..y..", "..m..", ".mym.", ".ymy.", "mymym"] },
  nightcap: { slot: "hat", grid: ["......w", "....bb.", "..bbb..", ".bbbb..", "wwwwww."] },
  coffee: { slot: "hand", grid: ["..w..", ".w...", "uuuu.", "uxxuu", "uxxu.", "uuuu."] },
  magnifier: { slot: "hand", grid: [".nnn..", "nc..n.", "n...n.", ".nnn..", "....h.", ".....h"] },
  hammer: { slot: "hand", grid: ["nnnn", "nnnn", ".h..", ".h..", ".h.."] },
  pencil: { slot: "hand", grid: ["mm", "yy", "yy", "yy", "ww", ".x"] },
  globe: { slot: "hand", grid: [".ccc.", "cGcGc", "ccGcc", "cGccc", ".ccc."] },
  diya: { slot: "ground", grid: ["..y..", "..o..", "hgggh", ".hhh."] },
  laptop: { slot: "front", grid: [".nnnnnnnn.", ".nzcczczn.", ".nzczcczn.", ".nnnnnnnn.", "uuuuuuuuuu"] },
  thought: { slot: "bubble", grid: [".wwwwwww.", "wwkwkwkww", ".wwwwwww.", "..ww.....", ".w......."] },
  bang: { slot: "bubble", grid: [".wwwww.", "wwwrwww", "wwwrwww", "wwwwwww", "wwwrwww", ".wwwww.", ".w....."] },
};

/** Where props attach to the penguin, in cells of its square sprite box (board on the bottom edge). */
export interface Anchors {
  /** Box width and height in cells. */
  size: number;
  /** Top of the head (hats sit here). */
  top: number;
  /** Midpoint between the eyes. */
  eyeX: number;
  /** The raised flipper (held props). */
  handX: number;
  handY: number;
}

/** The sprite box in the penguin's drawing units: its top-left corner and one cell's size. */
export const PENGUIN_BOX = { x: 32, y: 48, cell: 14 } as const;

export const ANCHORS: Anchors = { size: 24, top: 2, eyeX: 12, handX: 19, handY: 11 };

/** Top-left of a prop placed on a mascot, in sprite-box units. */
export function placeProp(a: Anchors, id: PropId): { x: number; y: number } {
  const { slot, grid } = PROPS[id];
  const w = Math.max(...grid.map((r) => r.length));
  const h = grid.length;
  switch (slot) {
    case "hat":
      return { x: Math.round(a.eyeX - w / 2), y: a.top - h + 1 };
    case "hand":
      return { x: a.handX - 1, y: a.handY - Math.floor(h / 2) };
    case "ground":
      return { x: a.handX + 1, y: a.size - h };
    case "front":
      return { x: Math.round(a.eyeX - w / 2), y: a.size - h };
    case "bubble":
      return { x: Math.round(a.eyeX + 2), y: a.top - h - 1 };
  }
}
