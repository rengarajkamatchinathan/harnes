import { describe, expect, it } from "vitest";
import { t } from "../src/i18n";
import { BOARD_PAINT, buildOutfit, disposePiece } from "../src/ui/code/accessories3d";
import { isPet, NO_MASCOT, petById, PETS, toggledMascot } from "../src/ui/code/mascots";
import { BOARDS, cleanName, DEFAULT_LOOK, EARS, GLASSES, HATS, itemLabel, lookFor, NAME_MAX, NECKS, normalizeLook, randomLook, sameLook, WARDROBE, type PetLook } from "../src/ui/code/wardrobe";

/** A seeded generator, so random looks are repeatable. */
function seeded(seed: number) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
}

describe("wardrobe", () => {
  it("has a label for every slot and item", () => {
    for (const w of WARDROBE) {
      expect(t(w.label)).not.toBe(w.label);
      for (const id of w.items) expect(t(itemLabel(w.slot, id))).not.toBe(itemLabel(w.slot, id));
    }
  });

  it("offers the whole wardrobe, with a bare option for every slot", () => {
    expect(HATS).toEqual(["none", "beanie", "cap", "party", "wizard", "crown", "santa"]);
    expect(GLASSES).toEqual(["none", "nerd", "sunglasses", "pixel", "monocle"]);
    expect(NECKS).toEqual(["none", "scarf", "bowtie", "hoodie"]);
    expect(EARS).toEqual(["none", "headphones"]);
    expect(BOARDS).toEqual(["none", "orange", "teal", "midnight", "holo"]);
    for (const w of WARDROBE) expect(w.items[0]).toBe("none");
  });

  it("starts bare: no headphones and no board until picked from the wardrobe", () => {
    expect(DEFAULT_LOOK).toEqual({ hat: "none", glasses: "none", neck: "none", ears: "none", board: "none" });
  });

  it("normalizes saved looks: unknown items and junk fall back to the default", () => {
    expect(normalizeLook(undefined)).toEqual(DEFAULT_LOOK);
    expect(normalizeLook("crown")).toEqual(DEFAULT_LOOK);
    expect(normalizeLook({ hat: "crown", glasses: "x-ray", neck: 3, ears: "earbuds", board: "holo", extra: true })).toEqual({ hat: "crown", glasses: "none", neck: "none", ears: "none", board: "holo" });
    // Looks saved before headphones were a wardrobe item keep their board and go without.
    expect(normalizeLook({ hat: "cap", glasses: "none", neck: "none", board: "teal" })).toEqual({ ...DEFAULT_LOOK, hat: "cap", board: "teal" });
  });

  it("keeps looks per pet", () => {
    const looks = { penguin: { hat: "wizard", glasses: "monocle", neck: "scarf", ears: "headphones", board: "teal" } };
    expect(lookFor(looks, "penguin")).toEqual(looks.penguin);
    expect(lookFor(looks, "otter")).toEqual(DEFAULT_LOOK);
    expect(lookFor(undefined, "penguin")).toEqual(DEFAULT_LOOK);
  });

  it("randomizes to a valid look that differs from the current one", () => {
    const rand = seeded(7);
    let look: PetLook = DEFAULT_LOOK;
    const hats = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const next = randomLook(look, rand);
      expect(normalizeLook(next)).toEqual(next);
      expect(sameLook(next, look)).toBe(false);
      hats.add(next.hat);
      look = next;
    }
    // Over many rolls every hat turns up.
    expect(hats.size).toBe(HATS.length);
  });

  it("still changes something when the dice keep landing on the same look", () => {
    const look: PetLook = { hat: "none", glasses: "none", neck: "none", ears: "none", board: "none" };
    // Always 0: bare everywhere, i.e. the current look.
    const next = randomLook(look, () => 0);
    expect(sameLook(next, look)).toBe(false);
  });

  it("tidies nicknames", () => {
    expect(cleanName("  Sir   Waddles ")).toBe("Sir Waddles");
    expect(cleanName("x".repeat(40))).toHaveLength(NAME_MAX);
    expect(cleanName("   ")).toBe("");
  });
});

describe("pets", () => {
  it("every pet has a label, a default name and a fit for each slot", () => {
    for (const p of PETS) {
      expect(isPet(p.id)).toBe(true);
      expect(t(p.label)).not.toBe(p.label);
      expect(t(p.name)).not.toBe(p.name);
      for (const f of [p.fit.hat, p.fit.glasses, p.fit.neck]) {
        expect(f.scale).toBeGreaterThan(0);
        expect(f.at).toHaveLength(3);
      }
    }
    expect(petById("nope")).toBe(PETS[0]);
  });

  it("F8 hides the pet and brings back the last one", () => {
    expect(toggledMascot("penguin", "penguin")).toBe(NO_MASCOT);
    expect(toggledMascot(NO_MASCOT, "penguin")).toBe("penguin");
    expect(toggledMascot(NO_MASCOT, "gone")).toBe("penguin");
  });

  it("builds every accessory in 3D for every pet, and nothing for the bare options", () => {
    const looks = [
      ...HATS.map((hat) => ({ ...DEFAULT_LOOK, hat })),
      ...GLASSES.map((glasses) => ({ ...DEFAULT_LOOK, glasses })),
      ...NECKS.map((neck) => ({ ...DEFAULT_LOOK, neck })),
      { ...DEFAULT_LOOK, hat: "wizard", glasses: "pixel", neck: "hoodie" } as PetLook,
    ];
    for (const p of PETS)
      for (const look of looks) {
        const o = buildOutfit(look, p.fit);
        expect(!!o.hat).toBe(look.hat !== "none");
        expect(!!o.glasses).toBe(look.glasses !== "none");
        expect(!!o.neck).toBe(look.neck !== "none");
        for (const piece of [o.hat, o.glasses, o.neck]) {
          if (!piece) continue;
          let meshes = 0;
          piece.traverse((x) => void ((x as { isMesh?: boolean }).isMesh && meshes++));
          expect(meshes).toBeGreaterThan(0);
          disposePiece(piece);
        }
      }
  });

  it("paints every board", () => {
    for (const b of BOARDS) if (b !== "none") expect(BOARD_PAINT[b].shell).toMatch(/^#[0-9A-F]{6}$/i);
  });
});

