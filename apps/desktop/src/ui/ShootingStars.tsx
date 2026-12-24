// Chat background: a field of softly twinkling stars with a shooting star now and then,
// streaking in the brand gradient (violet -> cyan). One canvas behind a chat screen,
// pointer-events: none. Under reduced motion only the still star field is drawn.

import { useEffect, useRef } from "react";
import { cssRgb } from "./MatrixTrail";

/** About one star per this many px². */
const STAR_AREA = 2600;
/** Share of stars that twinkle. */
const TWINKLE = 0.7;
/** A new shooting star every MIN..MAX ms. */
const GAP_MIN = 1200;
const GAP_MAX = 4200;
const FPS = 50;

type Star = { x: number; y: number; r: number; a: number; tw: boolean; phase: number; speed: number };
type Shot = { x: number; y: number; angle: number; speed: number; len: number; life: number };

export function ShootingStars({ quiet = false }: { quiet?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const host = canvas?.parentElement;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !host || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let w = 0;
    let h = 0;
    let stars: Star[] = [];
    let shots: Shot[] = [];
    let nextShot = performance.now() + 600;
    let colors = { star: "220,220,235", from: "140,92,246", to: "6,182,212" };

    const readColors = () => {
      const cs = getComputedStyle(host);
      colors = {
        star: cssRgb(cs.getPropertyValue("--text").trim(), colors.star),
        from: cssRgb(cs.getPropertyValue("--brand-from").trim(), colors.from),
        to: cssRgb(cs.getPropertyValue("--brand-to").trim(), colors.to),
      };
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = host.clientWidth;
      h = host.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      stars = Array.from({ length: Math.round((w * h) / STAR_AREA) }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        r: Math.random() < 0.12 ? 1.1 : 0.6,
        a: 0.25 + Math.random() * 0.45,
        tw: Math.random() < TWINKLE,
        phase: Math.random() * Math.PI * 2,
        speed: 0.6 + Math.random() * 1.4, // radians/s
      }));
      shots = [];
      readColors();
      draw(performance.now());
    };

    /** A shooting star from the top or left edge, heading down-right (Aceternity's default direction). */
    const spawn = (): Shot => {
      const fromTop = Math.random() < 0.5;
      return {
        x: fromTop ? Math.random() * w * 0.8 : -20,
        y: fromTop ? -20 : Math.random() * h * 0.6,
        angle: (25 + Math.random() * 25) * (Math.PI / 180),
        speed: 520 + Math.random() * 380, // px/s
        len: 90 + Math.random() * 70,
        life: 0,
      };
    };

    const draw = (now: number) => {
      ctx.clearRect(0, 0, w, h);
      const t = now / 1000;
      for (const s of stars) {
        const a = s.tw && !still ? s.a * (0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * s.speed + s.phase))) : s.a;
        ctx.fillStyle = `rgba(${colors.star},${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.lineCap = "round";
      for (const s of shots) {
        const tx = s.x - Math.cos(s.angle) * s.len;
        const ty = s.y - Math.sin(s.angle) * s.len;
        const g = ctx.createLinearGradient(tx, ty, s.x, s.y);
        g.addColorStop(0, `rgba(${colors.from},0)`);
        g.addColorStop(0.6, `rgba(${colors.from},0.7)`);
        g.addColorStop(1, `rgba(${colors.to},1)`);
        ctx.strokeStyle = g;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(s.x, s.y);
        ctx.stroke();
        ctx.fillStyle = `rgba(${colors.to},0.9)`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, 1.6, 0, Math.PI * 2);
        ctx.fill();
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
      if (now >= nextShot) {
        shots.push(spawn());
        nextShot = now + GAP_MIN + Math.random() * (GAP_MAX - GAP_MIN);
      }
      for (const s of shots) {
        s.x += Math.cos(s.angle) * s.speed * dt;
        s.y += Math.sin(s.angle) * s.speed * dt;
        s.life += dt;
      }
      shots = shots.filter((s) => s.x - s.len < w + 40 && s.y - s.len < h + 40);
      draw(now);
    };

    const ro = new ResizeObserver(resize);
    ro.observe(host);
    const mo = new MutationObserver(() => {
      readColors();
      if (still) draw(performance.now());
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
    if (!still) raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return <canvas ref={ref} className={`chat-bg${quiet ? " chat-bg--quiet" : ""}`} aria-hidden />;
}
