// Wardrobe and pet-card thumbnails: one shared, offscreen Penguin3D draws each look in turn and
// keeps the picture as a data URL, so a grid of tiles costs one WebGL context, not one per tile.
// Pictures are drawn one per frame so opening the studio never stalls.
import { useEffect, useState } from "react";
import { canUseWebGL, loadPenguin3d, type Framing } from "./pet3dCommon";
import type { Penguin3D } from "./penguin3d";
import type { PetLook } from "./wardrobe";

/** Thumbnail size in device pixels. */
const PX = 160;

const cache = new Map<string, string>();
const waiting = new Map<string, { look: PetLook; pet: string; framing: Framing; solo: boolean; done: Set<(url: string) => void> }>();
let engine: Penguin3D | null = null;
/** The engine class, once three.js has loaded (petThumbs never pulls it into the startup bundle). */
let Engine: typeof Penguin3D | null = null;
let failed = false;
let scheduled = false;

const keyOf = (pet: string, framing: Framing, look: PetLook, solo: boolean) => `${pet}|${framing}|${solo ? "solo" : "worn"}|${look.hat}|${look.glasses}|${look.neck}|${look.ears}|${look.board}`;

function drawNext() {
  scheduled = false;
  const next = waiting.entries().next();
  if (next.done) return;
  const [key, job] = next.value;
  waiting.delete(key);
  let url = "";
  try {
    if (!engine) {
      const canvas = document.createElement("canvas");
      engine = new Engine!(canvas);
    }
    engine.setFraming(job.framing);
    engine.setSolo(job.solo);
    engine.setSize(PX);
    engine.setLook(job.look, job.pet);
    url = engine.snapshot();
  } catch {
    failed = true;
  }
  if (url) cache.set(key, url);
  job.done.forEach((f) => f(url));
  schedule();
}

function schedule() {
  if (scheduled || waiting.size === 0) return;
  scheduled = true;
  if (Engine) {
    requestAnimationFrame(drawNext);
    return;
  }
  loadPenguin3d().then(
    (m) => {
      Engine = m.Penguin3D;
      requestAnimationFrame(drawNext);
    },
    () => {
      failed = true;
      scheduled = false;
      waiting.forEach((job) => job.done.forEach((f) => f("")));
      waiting.clear();
    },
  );
}

/** A picture of `pet` wearing `look`, framed on one slot (or "full"); "" until it is drawn or if it can't be.
 *  With `solo`, only the accessories are drawn, without the pet (wardrobe item tiles). */
export function usePetThumb(pet: string, look: PetLook, framing: Framing, solo = false): string {
  const key = keyOf(pet, framing, look, solo);
  const [url, setUrl] = useState(() => cache.get(key) ?? "");
  useEffect(() => {
    const have = cache.get(key);
    if (have !== undefined) return setUrl(have);
    setUrl("");
    if (failed || !canUseWebGL()) return;
    let live = true;
    const done = (u: string) => live && setUrl(u);
    const job = waiting.get(key) ?? { look, pet, framing, solo, done: new Set() };
    job.done.add(done);
    waiting.set(key, job);
    schedule();
    return () => {
      live = false;
      job.done.delete(done);
      if (job.done.size === 0) waiting.delete(key);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return url;
}
