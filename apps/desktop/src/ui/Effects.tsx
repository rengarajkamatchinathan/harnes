// Small motion effects (our own takes on Aceternity's Placeholders and Vanish Input, Flip
// Words, Encrypted Text and Text Generate). All hold still under reduced motion.

import { useEffect, useState } from "react";

export const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Cycles through `items` every `ms`, giving the visible one and its transition phase. */
export function useRotating(items: string[], ms: number, enabled = true): { value: string; phase: "" | "out" | "in" } {
  const [i, setI] = useState(0);
  const [phase, setPhase] = useState<"" | "out" | "in">("");
  const key = items.join("\u0000");
  useEffect(() => setI(0), [key]);
  useEffect(() => {
    if (!enabled || items.length < 2 || reducedMotion()) return;
    let t1 = 0;
    let t2 = 0;
    const h = window.setInterval(() => {
      setPhase("out");
      t1 = window.setTimeout(() => {
        setI((n) => (n + 1) % items.length);
        setPhase("in");
        t2 = window.setTimeout(() => setPhase(""), 40);
      }, 280);
    }, ms);
    return () => {
      window.clearInterval(h);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      setPhase("");
    };
  }, [key, ms, enabled, items.length]);
  return { value: items[i % items.length] ?? "", phase };
}

/** "Ask Genie to <word>", the word blurring out and in as it changes. */
export function FlipWords({ prefix, words, ms = 2600 }: { prefix: string; words: string[]; ms?: number }) {
  const { value, phase } = useRotating(words, ms);
  return (
    <span className="flip-words">
      {prefix} <span className={`flip-words__word ${phase ? `is-${phase}` : ""}`}>{value}</span>
    </span>
  );
}

const GLYPHS = "!<>-_\\/[]{}=+*^?#ABCDEFGHJKLMNPRSTUVXYZ0123456789";

/**
 * Text that arrives scrambled and resolves left to right whenever it changes (a status line
 * settling on its words). Screen readers get the real text through the parent's label.
 */
export function ScrambleText({ text, ms = 420 }: { text: string; ms?: number }) {
  const [shown, setShown] = useState(text);
  useEffect(() => {
    if (reducedMotion()) return setShown(text);
    const start = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / ms);
      const fixed = Math.floor(k * text.length);
      setShown(text.slice(0, fixed) + [...text.slice(fixed)].map((c) => (c === " " ? " " : GLYPHS[(Math.random() * GLYPHS.length) | 0])).join(""));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [text, ms]);
  return <span aria-hidden>{shown}</span>;
}

/**
 * Dissolves the text of an input into particles drifting right (sent!). Drawn on a fixed
 * canvas over the field so it plays on even when sending swaps the view underneath it.
 */
export function vanishText(el: HTMLTextAreaElement | HTMLInputElement, text: string) {
  if (!text.trim() || reducedMotion()) return;
  const box = el.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const cs = getComputedStyle(el);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const canvas = document.createElement("canvas");
  canvas.className = "vanish-canvas";
  canvas.width = Math.round(box.width * dpr);
  canvas.height = Math.round(box.height * dpr);
  Object.assign(canvas.style, { position: "fixed", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, pointerEvents: "none", zIndex: "1000" });
  const x = canvas.getContext("2d");
  if (!x) return;
  x.scale(dpr, dpr);
  x.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  x.fillStyle = cs.color;
  x.textBaseline = "top";
  const padL = parseFloat(cs.paddingLeft) || 0;
  const padT = parseFloat(cs.paddingTop) || 0;
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5;
  const maxW = box.width - padL - (parseFloat(cs.paddingRight) || 0);
  // Wrap like the textarea does, roughly: by words, then cut what doesn't fit.
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const w of para.split(" ")) {
      const next = line ? `${line} ${w}` : w;
      if (x.measureText(next).width > maxW && line) {
        lines.push(line);
        line = w;
      } else line = next;
    }
    lines.push(line);
  }
  const top = padT + (lh - parseFloat(cs.fontSize)) / 2 - el.scrollTop;
  lines.forEach((l, k) => x.fillText(l, padL, top + k * lh));
  const img = x.getImageData(0, 0, canvas.width, canvas.height).data;
  const pts: { x: number; y: number; vx: number; vy: number; a: number }[] = [];
  const step = Math.max(1, Math.round(dpr));
  for (let py = 0; py < canvas.height; py += step * 2)
    for (let px = 0; px < canvas.width; px += step * 2)
      if (img[(py * canvas.width + px) * 4 + 3] > 120) pts.push({ x: px / dpr, y: py / dpr, vx: Math.random() * 2.2 + 0.4, vy: (Math.random() - 0.5) * 1.3, a: 1 });
  if (!pts.length) return;
  document.body.append(canvas);
  const color = cs.color;
  const frame = () => {
    x.clearRect(0, 0, box.width, box.height);
    x.fillStyle = color;
    let live = 0;
    for (const p of pts) {
      if (p.a <= 0) continue;
      live++;
      p.x += p.vx;
      p.y += p.vy;
      p.a -= 0.02 + Math.random() * 0.012;
      x.globalAlpha = Math.max(0, p.a);
      x.fillRect(p.x, p.y, 1.4, 1.4);
    }
    x.globalAlpha = 1;
    if (live) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}

/** Wraps the words of `root` past the first `seen` in fade-in spans; returns the new word count. */
export function revealNewWords(root: HTMLElement, seen: number): number {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    // Code, maths and diagrams appear as they are.
    acceptNode: (n) => (n.parentElement?.closest("pre, code, .katex, svg, .mermaid") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  let count = 0;
  let fresh = 0;
  for (const node of nodes) {
    const parts = (node.nodeValue ?? "").split(/(\s+)/);
    const words = parts.filter((p) => p && !/^\s+$/.test(p)).length;
    if (count + words <= seen) {
      count += words;
      continue;
    }
    const frag = document.createDocumentFragment();
    for (const p of parts) {
      if (!p) continue;
      if (/^\s+$/.test(p)) {
        frag.append(p);
        continue;
      }
      count++;
      if (count <= seen) frag.append(p);
      else {
        const s = document.createElement("span");
        s.className = "gen-word";
        s.style.animationDelay = `${Math.min(fresh++, 12) * 28}ms`;
        s.textContent = p;
        frag.append(s);
      }
    }
    node.replaceWith(frag);
  }
  return count;
}
