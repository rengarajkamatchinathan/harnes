// More chat backgrounds (Settings → Appearance → Background): Sparkles, Background beams,
// Threads and Retro grid. Each is a small effect (init + draw) run by one shared canvas
// component, drawn behind a chat screen with pointer-events: none. The pointer is read from
// the parent element; the canvas pauses while the window is hidden, and under reduced motion
// draws one still frame.
// Our own takes on Aceternity's Sparkles and Background Beams, React Bits' Threads and Magic
// UI's Retro Grid, in Genie's colours.

import { useEffect, useRef } from "react";
import { cssRgb } from "./MatrixTrail";

type Colors = { dark: boolean; bg: string; ink: string; v: string; c: string };
type Pointer = { on: boolean; x: number; y: number };
type State = Record<string, unknown>;
export type Effect = {
  init: (s: State, w: number, h: number) => void;
  draw: (x: CanvasRenderingContext2D, s: State, w: number, h: number, t: number, dt: number, p: Pointer, k: Colors) => void;
};

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const rgba = (c: string, a: number) => `rgba(${c},${a.toFixed(3)})`;
const FPS = 45;

type Spark = { x: number; y: number; vy: number; r: number; ph: number; dx: number };
/** Specks drifting upward and twinkling; the pointer nudges them aside. */
const sparkles: Effect = {
  init(s, w, h) {
    s.p = Array.from({ length: Math.round((w * h) / 2600) }, (): Spark => ({ x: rnd(0, w), y: rnd(0, h), vy: rnd(6, 22), r: rnd(0.4, 1.4), ph: rnd(0, 6), dx: 0 }));
  },
  draw(x, s, w, h, t, dt, p, k) {
    x.clearRect(0, 0, w, h);
    for (const q of s.p as Spark[]) {
      q.y -= q.vy * dt;
      if (q.y < -4) {
        q.y = h + 4;
        q.x = rnd(0, w);
      }
      if (p.on) {
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d < 90) q.dx += ((q.x - p.x) / (d || 1)) * (1 - d / 90) * 90 * dt;
      }
      q.x += q.dx * dt;
      q.dx *= 0.95;
      x.fillStyle = rgba(q.r > 1.1 ? k.v : k.ink, (0.25 + 0.6 * (0.5 + 0.5 * Math.sin(t * 2 + q.ph))) * (k.dark ? 0.85 : 0.6));
      x.beginPath();
      x.arc(q.x, q.y, q.r, 0, Math.PI * 2);
      x.fill();
    }
  },
};

type Pt = [number, number];
type Beam = { P: [Pt, Pt, Pt, Pt]; u: number; sp: number };
const bez = (P: Beam["P"], u: number): Pt => {
  const m = 1 - u;
  const at = (j: 0 | 1) => m * m * m * P[0][j] + 3 * m * m * u * P[1][j] + 3 * m * u * u * P[2][j] + u * u * u * P[3][j];
  return [at(0), at(1)];
};
/** Faint curved paths across the screen with pulses of light travelling along them. */
const beams: Effect = {
  init(s, w, h) {
    s.b = Array.from({ length: 11 }, (_, n): Beam => {
      const o = n / 10;
      return {
        P: [
          [-0.1 * w, h * (1.05 - o * 0.25)],
          [w * (0.25 + o * 0.2), h * (0.95 - o * 0.5)],
          [w * (0.45 + o * 0.15), h * (0.2 + o * 0.1)],
          [w * 1.1, -0.05 * h + o * h * 0.4],
        ],
        u: rnd(-0.3, 1),
        sp: rnd(0.06, 0.14),
      };
    });
  },
  draw(x, s, w, h, _t, dt, _p, k) {
    x.clearRect(0, 0, w, h);
    for (const b of s.b as Beam[]) {
      x.lineWidth = 1;
      x.strokeStyle = rgba(k.ink, k.dark ? 0.05 : 0.07);
      x.beginPath();
      x.moveTo(...b.P[0]);
      x.bezierCurveTo(...b.P[1], ...b.P[2], ...b.P[3]);
      x.stroke();
      b.u += b.sp * dt;
      if (b.u > 1.3) {
        b.u = -0.3;
        b.sp = rnd(0.06, 0.14);
      }
      const u0 = Math.max(0, b.u - 0.18);
      const u1 = Math.min(1, Math.max(0, b.u));
      if (u1 <= u0) continue;
      const a = bez(b.P, u0);
      const e = bez(b.P, u1);
      const g = x.createLinearGradient(a[0], a[1], e[0], e[1]);
      g.addColorStop(0, rgba(k.v, 0));
      g.addColorStop(0.7, rgba(k.v, 0.6));
      g.addColorStop(1, rgba(k.c, 0.9));
      x.strokeStyle = g;
      x.lineWidth = 1.6;
      x.beginPath();
      x.moveTo(...a);
      for (let u = u0 + 0.01; u <= u1; u += 0.01) x.lineTo(...bez(b.P, u));
      x.stroke();
    }
  },
};

/** Bundles of thin lines rippling like silk, bending away from the pointer. */
const threads: Effect = {
  init() {},
  draw(x, _s, w, h, t, _dt, p, k) {
    x.clearRect(0, 0, w, h);
    x.lineWidth = 1;
    const n = 22;
    for (let l = 0; l < n; l++) {
      const f = l / (n - 1);
      x.strokeStyle = rgba(f < 0.5 ? k.v : k.c, (k.dark ? 0.1 : 0.14) + 0.2 * Math.sin(f * Math.PI));
      x.beginPath();
      for (let X = 0; X <= w; X += 8) {
        const e = Math.sin((X / w) * Math.PI);
        let y = h * 0.55 + (f - 0.5) * h * 0.22 * e + Math.sin(X * 0.006 + t * 0.6 + f * 2.2) * h * 0.08 * e + Math.sin(X * 0.013 - t * 0.9 + f * 4) * h * 0.03;
        if (p.on) {
          const d = Math.hypot(X - p.x, y - p.y);
          if (d < 120) y += (y - p.y) * (1 - d / 120) * 0.6;
        }
        if (X) x.lineTo(X, y);
        else x.moveTo(X, y);
      }
      x.stroke();
    }
  },
};

/** A synthwave floor grid scrolling toward the viewer below a horizon that fades out. */
const retro: Effect = {
  init(s) {
    s.o = 0;
  },
  draw(x, s, w, h, _t, dt, _p, k) {
    x.clearRect(0, 0, w, h);
    const hz = h * 0.48;
    const cx = w / 2;
    s.o = ((s.o as number) + dt * 0.35) % 1;
    x.lineWidth = 1;
    x.strokeStyle = rgba(k.v, k.dark ? 0.3 : 0.26);
    x.beginPath();
    for (let i = -24; i <= 24; i++) {
      x.moveTo(cx + i * 8, hz);
      x.lineTo(cx + i * w * 0.12, h);
    }
    for (let n = 0; n < 18; n++) {
      const z = (n + (s.o as number)) / 18;
      const y = hz + (h - hz) * z * z;
      x.moveTo(0, y);
      x.lineTo(w, y);
    }
    x.stroke();
    const fade = hz + (h - hz) * 0.35;
    const g = x.createLinearGradient(0, hz - 2, 0, fade);
    g.addColorStop(0, rgba(k.bg, 1));
    g.addColorStop(1, rgba(k.bg, 0));
    x.fillStyle = g;
    x.fillRect(0, 0, w, fade);
  },
};

export const EFFECTS = { sparkles, beams, threads, retro } satisfies Record<string, Effect>;
export type EffectId = keyof typeof EFFECTS;

/** Runs one effect on a canvas that fills its parent. `quiet` dims it behind a transcript. */
export function BackgroundFx({ effect, quiet = false }: { effect: EffectId; quiet?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const fx = EFFECTS[effect];
    const canvas = ref.current;
    const host = canvas?.parentElement;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !host || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0;
    let h = 0;
    let s: State = {};
    let p: Pointer = { on: false, x: 0, y: 0 };
    let k: Colors = { dark: true, bg: "17,15,23", ink: "236,235,242", v: "140,92,246", c: "6,182,212" };

    const readColors = () => {
      const cs = getComputedStyle(host);
      const bg = cssRgb(cs.getPropertyValue("--bg").trim(), k.bg);
      const [r, g, b] = bg.split(",").map(Number);
      k = {
        dark: 0.2126 * r + 0.7152 * g + 0.0722 * b < 128,
        bg,
        ink: cssRgb(cs.getPropertyValue("--text").trim(), k.ink),
        v: cssRgb(cs.getPropertyValue("--brand-from").trim(), k.v),
        c: cssRgb(cs.getPropertyValue("--brand-to").trim(), k.c),
      };
    };
    const frame = (now: number, dt: number) => fx.draw(ctx, s, w, h, now / 1000, dt, p, k);
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = host.clientWidth;
      h = host.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      readColors();
      s = {};
      fx.init(s, w, h);
      frame(performance.now(), 0.016);
    };

    let raf = 0;
    let last = performance.now();
    let lastDraw = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - lastDraw < 1000 / FPS) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      lastDraw = now;
      frame(now, dt);
    };
    const onMove = (e: PointerEvent) => {
      const box = host.getBoundingClientRect();
      p = { on: true, x: e.clientX - box.left, y: e.clientY - box.top };
    };
    const onLeave = () => {
      p = { on: false, x: 0, y: 0 };
    };

    const ro = new ResizeObserver(resize);
    ro.observe(host);
    const mo = new MutationObserver(() => {
      readColors();
      if (still) frame(performance.now(), 0);
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    const onVisible = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden && !still) {
        last = performance.now();
        raf = requestAnimationFrame(tick);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    if (!still) {
      host.addEventListener("pointermove", onMove);
      host.addEventListener("pointerleave", onLeave);
      raf = requestAnimationFrame(tick);
    }
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      document.removeEventListener("visibilitychange", onVisible);
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerleave", onLeave);
    };
  }, [effect]);

  return <canvas ref={ref} className={`chat-bg${quiet ? " chat-bg--quiet" : ""}`} aria-hidden />;
}
