// Chat background: a faint field of characters with thin lines raining down. Move the pointer
// over it and the characters behind it light up in the brand colour, scramble, then fade.
// One canvas behind a whole chat screen (Home, a chat, Code home, a Code session), with
// pointer-events: none; the pointer is read from the parent element so everything above it
// stays fully interactive. The parent must not scroll (the transcript scrolls inside it).

import { useEffect, useRef } from "react";

const GLYPHS = "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワン0123456789ABCDEFZ:=+*<>";
const CELL_W = 16;
const CELL_H = 20;
/** Cells within this many px of the pointer light up. */
const RADIUS = 46;
/** Lit cells fade out over this long (ms). */
const FADE_MS = 1100;
/** How many rain lines fall at once, per 100 columns. */
const RAIN_PER_100 = 7;
const FPS = 40;

type Rain = { col: number; y: number; len: number; speed: number };

const pick = () => GLYPHS[(Math.random() * GLYPHS.length) | 0];

/** A CSS colour (oklch included) as "r,g,b", via a 1×1 canvas; falls back when unsupported. */
export function cssRgb(css: string, fallback: string): string {
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  const x = c.getContext("2d");
  if (!x || !css) return fallback;
  x.fillStyle = "#010203";
  x.fillStyle = css;
  if (x.fillStyle === "#010203") return fallback;
  x.fillRect(0, 0, 1, 1);
  const [r, g, b] = x.getImageData(0, 0, 1, 1).data;
  return `${r},${g},${b}`;
}

/** `quiet` dims the field behind a transcript so the text stays easy to read. */
export function MatrixTrail({ quiet = false }: { quiet?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const host = canvas?.parentElement;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !host || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let cols = 0;
    let rows = 0;
    let glyph: string[] = [];
    let lit = new Float64Array(0); // time each cell was last lit (ms), 0 = never
    let rain: Rain[] = [];
    let w = 0;
    let h = 0;
    let colors = { text: "120,120,140", accent: "140,92,246", accent2: "6,182,212" };

    const readColors = () => {
      const cs = getComputedStyle(host);
      colors = {
        text: cssRgb(cs.getPropertyValue("--text-faint").trim(), colors.text),
        accent: cssRgb(cs.getPropertyValue("--brand-from").trim(), colors.accent),
        accent2: cssRgb(cs.getPropertyValue("--brand-to").trim(), colors.accent2),
      };
    };

    const spawn = (anywhere: boolean): Rain => ({
      col: (Math.random() * cols) | 0,
      y: anywhere ? Math.random() * h : -Math.random() * h * 0.5,
      len: 50 + Math.random() * 130,
      speed: 60 + Math.random() * 120, // px/s
    });

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = host.clientWidth;
      h = host.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(w / CELL_W);
      rows = Math.ceil(h / CELL_H);
      glyph = Array.from({ length: cols * rows }, pick);
      lit = new Float64Array(cols * rows);
      rain = Array.from({ length: Math.max(2, Math.round((cols / 100) * RAIN_PER_100)) }, () => spawn(true));
      readColors();
      draw(performance.now());
    };

    const draw = (now: number) => {
      ctx.clearRect(0, 0, w, h);
      ctx.font = `500 11px ${getComputedStyle(host).getPropertyValue("--font-mono") || "monospace"}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      // Rain: thin vertical lines with a fading tail, on the column grid.
      ctx.lineWidth = 1;
      for (const r of rain) {
        const x = r.col * CELL_W + CELL_W / 2 + 0.5;
        const g = ctx.createLinearGradient(0, r.y - r.len, 0, r.y);
        g.addColorStop(0, `rgba(${colors.accent},0)`);
        g.addColorStop(1, `rgba(${colors.accent},0.35)`);
        ctx.strokeStyle = g;
        ctx.beginPath();
        ctx.moveTo(x, r.y - r.len);
        ctx.lineTo(x, r.y);
        ctx.stroke();
      }
      // Characters: a faint field; lit ones glow and fade.
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const i = row * cols + col;
          const x = col * CELL_W + CELL_W / 2;
          const y = row * CELL_H + CELL_H / 2;
          const age = lit[i] ? now - lit[i] : Infinity;
          if (age < FADE_MS) {
            const k = 1 - age / FADE_MS;
            if (Math.random() < 0.12 * k) glyph[i] = pick();
            const tint = k > 0.55 ? colors.accent2 : colors.accent;
            ctx.fillStyle = `rgba(${tint},${(0.15 + 0.85 * k * k).toFixed(3)})`;
          } else {
            ctx.fillStyle = `rgba(${colors.text},0.09)`;
          }
          ctx.fillText(glyph[i], x, y);
        }
      }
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
      for (let k = 0; k < rain.length; k++) {
        const r = rain[k];
        r.y += r.speed * dt;
        if (r.y - r.len > h) rain[k] = spawn(false);
      }
      draw(now);
    };

    const onMove = (e: PointerEvent) => {
      const box = host.getBoundingClientRect();
      const px = e.clientX - box.left + host.scrollLeft;
      const py = e.clientY - box.top + host.scrollTop;
      const now = performance.now();
      const c0 = Math.max(0, Math.floor((px - RADIUS) / CELL_W));
      const c1 = Math.min(cols - 1, Math.floor((px + RADIUS) / CELL_W));
      const r0 = Math.max(0, Math.floor((py - RADIUS) / CELL_H));
      const r1 = Math.min(rows - 1, Math.floor((py + RADIUS) / CELL_H));
      for (let row = r0; row <= r1; row++) {
        for (let col = c0; col <= c1; col++) {
          const dx = col * CELL_W + CELL_W / 2 - px;
          const dy = row * CELL_H + CELL_H / 2 - py;
          const d = Math.hypot(dx, dy);
          if (d > RADIUS) continue;
          const i = row * cols + col;
          // Nearer cells light "later", so the centre of the trail stays brightest longest.
          const t = now - (d / RADIUS) * FADE_MS * 0.45;
          if (t > lit[i]) lit[i] = t;
        }
      }
    };

    const ro = new ResizeObserver(resize);
    ro.observe(host);
    // The theme flips data-theme on <html>: re-read the colours.
    const mo = new MutationObserver(() => {
      readColors();
      if (still) draw(performance.now());
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    const onVisible = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden && !still) raf = requestAnimationFrame(tick);
    };
    document.addEventListener("visibilitychange", onVisible);
    if (!still) {
      host.addEventListener("pointermove", onMove);
      raf = requestAnimationFrame(tick);
    }
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      document.removeEventListener("visibilitychange", onVisible);
      host.removeEventListener("pointermove", onMove);
    };
  }, []);

  return <canvas ref={ref} className={`chat-bg${quiet ? " chat-bg--quiet" : ""}`} aria-hidden />;
}
