// The pet wardrobe: what a pet can wear (Settings → Code → pet studio). Pure data, so tests and
// both renderers (penguin3d.ts builds the 3D pieces) share one list. Every item is free.
import type { MsgKey } from "../../i18n";

export const HATS = ["none", "beanie", "cap", "party", "wizard", "crown", "santa"] as const;
export const GLASSES = ["none", "nerd", "sunglasses", "pixel", "monocle"] as const;
export const NECKS = ["none", "scarf", "bowtie", "hoodie"] as const;
export const EARS = ["none", "headphones"] as const;
export const BOARDS = ["none", "orange", "teal", "midnight", "holo"] as const;

export type HatId = (typeof HATS)[number];
export type GlassesId = (typeof GLASSES)[number];
export type NeckId = (typeof NECKS)[number];
export type EarsId = (typeof EARS)[number];
export type BoardId = (typeof BOARDS)[number];

export interface PetLook {
  hat: HatId;
  glasses: GlassesId;
  neck: NeckId;
  ears: EarsId;
  board: BoardId;
}
export type Slot = keyof PetLook;

/** A fresh pet wears nothing: headphones and the hoverboard are wardrobe items like the rest. */
export const DEFAULT_LOOK: PetLook = { hat: "none", glasses: "none", neck: "none", ears: "none", board: "none" };

/** The wardrobe tabs, in order, with their items. */
export const WARDROBE: readonly { slot: Slot; label: MsgKey; items: readonly string[] }[] = [
  { slot: "hat", label: "code.pet.slot.hat", items: HATS },
  { slot: "glasses", label: "code.pet.slot.glasses", items: GLASSES },
  { slot: "neck", label: "code.pet.slot.neck", items: NECKS },
  { slot: "ears", label: "code.pet.slot.ears", items: EARS },
  { slot: "board", label: "code.pet.slot.board", items: BOARDS },
];

/** The label key of one item, e.g. code.pet.item.hat.beanie. */
export const itemLabel = (slot: Slot, id: string) => `code.pet.item.${slot}.${id}` as MsgKey;

const pick = <T extends string>(list: readonly T[], v: unknown, fallback: T): T => (list.includes(v as T) ? (v as T) : fallback);

/** A saved look, with anything unknown (an item that no longer exists, junk) back to its default. */
export function normalizeLook(x: unknown): PetLook {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  return {
    hat: pick(HATS, o.hat, DEFAULT_LOOK.hat),
    glasses: pick(GLASSES, o.glasses, DEFAULT_LOOK.glasses),
    neck: pick(NECKS, o.neck, DEFAULT_LOOK.neck),
    ears: pick(EARS, o.ears, DEFAULT_LOOK.ears),
    board: pick(BOARDS, o.board, DEFAULT_LOOK.board),
  };
}

/** A random outfit that differs from `current`. Slots are left bare now and then, so it stays tasteful. */
export function randomLook(current: PetLook = DEFAULT_LOOK, rand: () => number = Math.random): PetLook {
  const one = <T extends string>(list: readonly T[], bareChance: number): T => {
    if (list[0] === "none" && rand() < bareChance) return list[0];
    const from = list[0] === "none" ? list.slice(1) : list;
    return from[Math.floor(rand() * from.length) % from.length];
  };
  for (let i = 0; i < 8; i++) {
    const look: PetLook = { hat: one(HATS, 0.15), glasses: one(GLASSES, 0.4), neck: one(NECKS, 0.4), ears: one(EARS, 0.5), board: one(BOARDS, 0.2) };
    if (!sameLook(look, current)) return look;
  }
  return { ...current, board: BOARDS[(BOARDS.indexOf(current.board) + 1) % BOARDS.length] };
}

export const sameLook = (a: PetLook, b: PetLook) => a.hat === b.hat && a.glasses === b.glasses && a.neck === b.neck && a.ears === b.ears && a.board === b.board;

/** The look saved for `pet` in the UI settings. */
export const lookFor = (looks: Record<string, unknown> | undefined, pet: string) => normalizeLook(looks?.[pet]);

/** Longest nickname kept. */
export const NAME_MAX = 20;
/** A nickname as typed, tidied: trimmed, inner runs of spaces collapsed, capped at NAME_MAX. */
export const cleanName = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
