// What the pet UI needs from the 3D penguin without loading three.js: sprite-box geometry,
// the WebGL probe and a lazy loader for the engine. `penguin3d.ts` (three.js, ~600 kB) is
// fetched only when a 3D pet is first shown, so it stays out of the app's startup bundle.

/** The sprite box is BOX world units wide; the canvas shows CANVAS_SCALE times that. */
export const BOX = 3;
export const CANVAS_SCALE = 1.5;
/** Where the canvas sits over the sprite box, as fractions of the box size. */
export const CANVAS_OFFSET = { left: -0.25, top: -0.3 };

/** What the camera frames: the whole pet in its sprite box, or a close-up for wardrobe thumbnails. */
export type Framing = "full" | "hat" | "glasses" | "neck" | "ears" | "board";

let glOk: boolean | null = null;
/** Whether this page can draw WebGL (false under jsdom and on blocked GPUs). */
export function canUseWebGL(): boolean {
  if (glOk != null) return glOk;
  try {
    if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return (glOk = false);
    const c = document.createElement("canvas");
    const ctx = c.getContext("webgl2") ?? c.getContext("webgl");
    glOk = !!ctx;
    (ctx as WebGLRenderingContext | null)?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    glOk = false;
  }
  return glOk;
}

let engineP: Promise<typeof import("./penguin3d")> | null = null;
/** The three.js penguin engine, loaded once on first use. */
export function loadPenguin3d(): Promise<typeof import("./penguin3d")> {
  engineP ??= import("./penguin3d").catch((err) => {
    engineP = null; // let a later mount try again
    throw err;
  });
  return engineP;
}
