// The Code-session mascot: perched on the top edge of the stack above the prompt input
// (Settings → Code). It arrives from the empty-page card (hop, slide, poof, drop or walk),
// then lives there: patrols, peeks, stretches, hangs off the corner, loafs and sleeps when you
// step away; follows your text cursor with its eyes, bops as you type, hops when you send,
// gets out of the way of buttons, hides while the `/` menu is open, can be petted (five quick
// clicks make it dizzy) and dragged to a new spot. It reacts to the agent: thinking bubble,
// a prop per tool, running or typing while it writes, waving at approvals, a backflip when a
// turn finishes, ✕ eyes on errors, juggling on long tasks. Hats and coffee follow the clock
// and calendar; now and then another critter walks by. Activity: Lively, Calm or Still.
// Rules live in mascotBrain.ts, drawing in CodeMascot.tsx, motion in app.css (.cm).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { SessionStore } from "../../state/session";
import { isBusy } from "../../state/sessionModel";
import { useApp } from "../context";
import { MascotSprite, takeHandoff, type EyeState } from "./CodeMascot";
import { agentMood, ambient } from "./mascotBrain";
import { anchorsOf, DEFAULT_MASCOT, MASCOTS, mascotById, type Mascot, type PropId } from "./mascots";

/** Screen px per sprite pixel. */
const CELL = 3;
/** Gap kept from the stack's left and right corners. */
const INSET = 12;
const ENTRANCES = ["hop", "slide", "poof", "drop", "walk"] as const;
type Entrance = (typeof ENTRANCES)[number] | "pop";

type Pose = "sit" | "stretch" | "loaf" | "sleep" | "peek" | "hang" | "wave" | "flip" | "error" | "dizzy" | "hop" | "pet" | "held" | "duck" | "juggle" | "think" | "tool" | "type";
type Fx = "hearts" | "sparkles" | "dust";
interface Reaction {
  pose: Pose;
  fx?: Fx;
  n: number;
}
type Gait = "walk" | "run";

/** When another critter last walked by (rare: at most every ten minutes). */
let lastVisitor = 0;
const VISITOR_GAP_MS = 10 * 60_000;

const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = window.setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        window.clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/** A short-lived puff of pixels at a screen point (poof entrance, landings). */
function puffAt(x: number, y: number, kind: "poof" | "dust") {
  const el = document.createElement("span");
  el.className = `cm-puff cm-puff--${kind}`;
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 6; i++) el.appendChild(document.createElement("i"));
  document.body.appendChild(el);
  window.setTimeout(() => el.remove(), 800);
}

function useReducedMotion(): boolean {
  const q = "(prefers-reduced-motion: reduce)";
  const [r, setR] = useState(() => window.matchMedia?.(q).matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(q);
    if (!mq) return;
    const on = () => setR(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return r;
}

export function ComposerMascot({ store }: { store: SessionStore }) {
  const app = useApp();
  const m = store.model;
  const mascot = mascotById(app.ui.codeMascot) ?? mascotById(DEFAULT_MASCOT)!;
  const reduced = useReducedMotion();
  const level = reduced ? "still" : app.ui.codeMascotActivity;
  const lively = level === "lively";
  const still = level === "still";
  const spriteW = anchorsOf(mascot).size * CELL;

  const trackRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLSpanElement>(null);
  const [trackW, setTrackW] = useState(0);
  useLayoutEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    setTrackW(el.clientWidth);
    const ro = new ResizeObserver(() => setTrackW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const span = Math.max(0, trackW - spriteW - 2 * INSET);
  const home = INSET + Math.min(1, Math.max(0, app.ui.codeMascotPerch)) * span;
  const clampX = (x: number) => Math.max(INSET, Math.min(INSET + span, x));

  // ── Position along the edge: `x` null = at home. Moves are CSS transitions on `left`. ──
  const [pos, setPos] = useState<{ x: number | null; ms: number; gait: Gait | null }>({ x: null, ms: 0, gait: null });
  const shownX = pos.x == null ? home : Math.min(pos.x, INSET + span);
  const xRef = useRef(shownX);
  xRef.current = shownX;
  const [facing, setFacing] = useState<1 | -1>(1);
  const [local, setLocal] = useState<Pose>("sit");

  /** Walk or run to `target`; resolves on arrival, rejects if the action is cancelled. */
  const moveTo = async (target: number, speed: number, gait: Gait, signal: AbortSignal) => {
    const from = xRef.current;
    const dist = Math.abs(target - from);
    if (dist < 1) return;
    const ms = still ? 0 : (dist / speed) * 1000;
    setFacing(target < from ? -1 : 1);
    setPos({ x: target, ms, gait });
    await wait(ms, signal);
    setPos((p) => ({ ...p, ms: 0, gait: null }));
  };

  // One scripted action at a time (patrol, hang, run…); starting another cancels it.
  const act = useRef<AbortController | null>(null);
  const startAct = (fn: (s: AbortSignal) => Promise<void>) => {
    act.current?.abort();
    const c = new AbortController();
    act.current = c;
    fn(c.signal)
      .catch(() => {
        // Cancelled with nothing taking over: freeze where it is and sit.
        if (act.current !== c && act.current !== null) return;
        const left = hostRef.current?.offsetLeft;
        setPos((p) => ({ x: left ?? p.x, ms: 0, gait: null }));
        setLocal("sit");
        if (left != null && left < INSET) setPos({ x: null, ms: 0, gait: null });
      })
      .finally(() => {
        if (act.current === c) act.current = null;
      });
  };
  const stopAct = () => {
    const c = act.current;
    act.current = null;
    c?.abort();
  };
  const goHome = () =>
    startAct(async (s) => {
      setLocal("sit");
      await moveTo(home, 70, "walk", s);
      setPos({ x: null, ms: 0, gait: null });
    });
  useEffect(() => () => act.current?.abort(), []);

  // ── Short reactions that override everything else for a moment. ──
  const [reaction, setReaction] = useState<Reaction | null>(null);
  const reactTimer = useRef(0);
  const reactN = useRef(0);
  const react = (pose: Pose, ms: number, fx?: Fx) => {
    window.clearTimeout(reactTimer.current);
    setReaction({ pose, fx, n: ++reactN.current });
    reactTimer.current = window.setTimeout(() => setReaction(null), ms);
  };
  useEffect(() => () => window.clearTimeout(reactTimer.current), []);

  // ── The agent. ──
  const busy = isBusy(m);
  const busySince = useRef<number | null>(busy ? Date.now() : null);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!busy) return;
    const h = window.setInterval(() => setTick((n) => n + 1), 10_000);
    return () => window.clearInterval(h);
  }, [busy]);
  const prevBusy = useRef(busy);
  useEffect(() => {
    if (busy && !prevBusy.current) busySince.current = Date.now();
    if (!busy && prevBusy.current) {
      busySince.current = null;
      if (m.error) react("error", 1800);
      else if (!m.interrupted) react("flip", 1500, "sparkles");
    }
    prevBusy.current = busy;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);
  const prevError = useRef(m.error);
  useEffect(() => {
    if (m.error && !prevError.current) react("error", 1800);
    prevError.current = m.error;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.error]);
  const mood = agentMood(m, busySince.current, Date.now());

  // You sent something: a startled hop (not for the message that opened the session).
  const mountedAt = useRef(Date.now());
  const userCount = m.messages.reduce((n, x) => n + (x.role === "user" && !x.synthetic ? 1 : 0), 0);
  const prevUsers = useRef(userCount);
  useEffect(() => {
    if (userCount > prevUsers.current && Date.now() - mountedAt.current > 2500) react("hop", 600, "dust");
    prevUsers.current = userCount;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userCount]);

  // ── You: away (loaf, then sleep), the `/` menu (duck), dragging. ──
  const [drowsy, setDrowsy] = useState<"awake" | "loaf" | "sleep">("awake");
  useEffect(() => {
    let lastActive = Date.now();
    const poke = () => {
      lastActive = Date.now();
      setDrowsy("awake");
    };
    const events = ["pointermove", "keydown", "pointerdown", "wheel"] as const;
    for (const e of events) window.addEventListener(e, poke, { passive: true });
    const h = window.setInterval(() => {
      const idle = Date.now() - lastActive;
      setDrowsy(idle > 120_000 ? "sleep" : idle > 60_000 ? "loaf" : "awake");
    }, 5000);
    return () => {
      for (const e of events) window.removeEventListener(e, poke);
      window.clearInterval(h);
    };
  }, []);
  const prevDrowsy = useRef(drowsy);
  useEffect(() => {
    if (drowsy === "awake" && prevDrowsy.current !== "awake" && mood.kind === "idle") react("stretch", 2000);
    prevDrowsy.current = drowsy;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drowsy]);

  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const root = trackRef.current?.closest(".chat__bottom");
    if (!root) return;
    const check = () => setHidden(!!root.querySelector(".slash-menu"));
    const mo = new MutationObserver(check);
    mo.observe(root, { childList: true, subtree: true });
    check();
    return () => mo.disconnect();
  }, []);

  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);

  // ── Idle life: patrol, peek, stretch, hang, and the occasional visitor. ──
  const [visitor, setVisitor] = useState<Mascot | null>(null);
  const canWander = mood.kind === "idle" && !still && drowsy === "awake" && !dragging && !hidden && trackW > 0;
  useEffect(() => {
    if (!canWander) return;
    let t = 0;
    const behaviours: [number, () => void][] = [
      [
        0.35,
        () =>
          startAct(async (s) => {
            const far = xRef.current > INSET + span / 2 ? INSET : INSET + span;
            await moveTo(far, 45, "walk", s);
            await wait(rand(3000, 6000), s);
            await moveTo(home, 45, "walk", s);
            setPos({ x: null, ms: 0, gait: null });
          }),
      ],
      [
        0.15,
        () =>
          startAct(async (s) => {
            setLocal("peek");
            await wait(2400, s);
            setLocal("sit");
          }),
      ],
      [
        0.2,
        () =>
          startAct(async (s) => {
            setLocal("stretch");
            await wait(2000, s);
            setLocal("sit");
          }),
      ],
      [
        0.15,
        () =>
          startAct(async (s) => {
            await moveTo(-spriteW * 0.35, 55, "walk", s);
            setLocal("hang");
            await wait(3600, s);
            setLocal("hop");
            await wait(500, s);
            setLocal("sit");
            await moveTo(home, 55, "walk", s);
            setPos({ x: null, ms: 0, gait: null });
          }),
      ],
      [
        lively ? 0.15 : 0,
        () => {
          if (Date.now() - lastVisitor < VISITOR_GAP_MS) return behaviours[0][1]();
          lastVisitor = Date.now();
          const pool = MASCOTS.filter((v) => v.id !== mascot.id);
          setVisitor(pool[Math.floor(Math.random() * pool.length)]);
        },
      ],
    ];
    const run = () => {
      const total = behaviours.reduce((s, [w]) => s + w, 0);
      let r = Math.random() * total;
      for (const [w, go] of behaviours) if ((r -= w) <= 0) return go();
    };
    const schedule = () => {
      t = window.setTimeout(
        () => {
          run();
          schedule();
        },
        rand(lively ? 20 : 60, lively ? 40 : 120) * 1000,
      );
    };
    schedule();
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canWander, lively, span, mascot.id]);

  // The visitor walks across the whole edge; the two wave as it passes.
  const visitorRef = useRef<HTMLSpanElement>(null);
  const visitorDir = useRef<1 | -1>(1);
  useLayoutEffect(() => {
    const el = visitorRef.current;
    if (!visitor || !el) return;
    const fromLeft = xRef.current > trackW / 2;
    visitorDir.current = fromLeft ? 1 : -1;
    const [a, b] = fromLeft ? [-70, trackW + 20] : [trackW + 20, -70];
    el.querySelector<HTMLElement>(".cm__flip")!.style.transform = fromLeft ? "" : "scaleX(-1)";
    const anim = el.animate([{ left: `${a}px` }, { left: `${b}px` }], { duration: 9000, easing: "linear" });
    const wave = window.setTimeout(() => react("wave", 1800), 3600);
    anim.onfinish = () => setVisitor(null);
    return () => {
      anim.cancel();
      window.clearTimeout(wave);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visitor]);

  // ── Agent moods that move: home on every change; run back and forth while it writes. ──
  const running = mood.kind === "write" && lively && !dragging && !hidden && trackW > 0;
  useEffect(() => {
    if (draggingRef.current || !trackW) return;
    if (mood.kind !== "idle" || pos.x != null) goHome();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mood.kind]);
  useEffect(() => {
    if (!running) return;
    startAct(async (s) => {
      for (;;) {
        await moveTo(INSET, 120, "run", s);
        await wait(rand(400, 1400), s);
        await moveTo(INSET + span, 120, "run", s);
        await wait(rand(400, 1400), s);
      }
    });
    return () => stopAct();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, span]);

  // ── Out of the way: a hop aside when the pointer reaches for a button under it. ──
  useEffect(() => {
    if (still) return;
    let raf = 0;
    let cool = 0;
    const onMove = (e: PointerEvent) => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const el = hostRef.current;
        if (!el || draggingRef.current || Date.now() < cool || el.contains(e.target as Node)) return;
        const r = el.getBoundingClientRect();
        if (e.clientX < r.left - 16 || e.clientX > r.right + 16 || e.clientY < r.top - 16 || e.clientY > r.bottom + 8) return;
        const under = document.elementsFromPoint(e.clientX, e.clientY).find((n) => !el.contains(n));
        if (!under?.closest("button, a, input, textarea, select, [role=button], [role=menuitem], [role=link]")) return;
        cool = Date.now() + 1500;
        const dir = e.clientX < r.left + r.width / 2 ? 1 : -1;
        let target = xRef.current + dir * (spriteW + 28);
        if (clampX(target) !== target) target = xRef.current - dir * (spriteW + 28);
        react("hop", 450);
        startAct((s) => moveTo(clampX(target), 280, "run", s));
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [still, span, spriteW]);

  // ── Eyes follow the text cursor; a little bop on each keystroke (Lively). ──
  const [eyeShift, setEyeShift] = useState(0);
  useEffect(() => {
    const root = trackRef.current?.closest(".chat__bottom");
    if (!root) return;
    let ctx: CanvasRenderingContext2D | null = null;
    let last = 0;
    const update = () => {
      const ta = root.querySelector<HTMLTextAreaElement>("textarea.composer__input");
      const host = hostRef.current;
      if (!ta || !host || document.activeElement !== ta) return setEyeShift(0);
      ctx ??= document.createElement("canvas").getContext("2d");
      if (!ctx) return;
      const cs = getComputedStyle(ta);
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const before = ta.value.slice(0, ta.selectionStart ?? 0);
      const line = before.slice(before.lastIndexOf("\n") + 1);
      const inner = ta.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const w = inner > 0 ? ctx.measureText(line).width % inner : 0;
      const caretX = ta.getBoundingClientRect().left + parseFloat(cs.paddingLeft) + w;
      const r = host.getBoundingClientRect();
      setEyeShift(Math.round(Math.max(-1, Math.min(1, (caretX - (r.left + r.width / 2)) / 140)) * 4) / 4);
    };
    const onInput = (e: Event) => {
      update();
      if (!lively || !(e.target instanceof HTMLTextAreaElement)) return;
      const t = performance.now();
      if (t - last < 90) return;
      last = t;
      bodyRef.current?.animate([{ transform: "translateY(0)" }, { transform: "translateY(-3px)" }, { transform: "translateY(0)" }], { duration: 140, composite: "add" });
    };
    document.addEventListener("selectionchange", update);
    root.addEventListener("input", onInput);
    root.addEventListener("focusin", update);
    root.addEventListener("focusout", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      root.removeEventListener("input", onInput);
      root.removeEventListener("focusin", update);
      root.removeEventListener("focusout", update);
    };
  }, [lively]);

  // ── Pet (click), dizzy (five quick clicks), drag to a new home. ──
  const grab = useRef<{ startX: number; offset: number; moved: boolean } | null>(null);
  const clicks = useRef<number[]>([]);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !trackRef.current) return;
    const tr = trackRef.current.getBoundingClientRect();
    grab.current = { startX: e.clientX, offset: e.clientX - tr.left - xRef.current, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = grab.current;
    if (!g || !trackRef.current) return;
    if (!g.moved && Math.abs(e.clientX - g.startX) < 5) return;
    if (!g.moved) {
      g.moved = true;
      draggingRef.current = true;
      setDragging(true);
      stopAct();
    }
    const tr = trackRef.current.getBoundingClientRect();
    const nx = clampX(e.clientX - tr.left - g.offset);
    if (nx !== xRef.current) setFacing(nx < xRef.current ? -1 : 1);
    setPos({ x: nx, ms: 0, gait: null });
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const g = grab.current;
    grab.current = null;
    if (!g) return;
    if (g.moved) {
      draggingRef.current = false;
      setDragging(false);
      const perch = span ? (xRef.current - INSET) / span : 1;
      app.setUi({ codeMascotPerch: Math.round(Math.max(0, Math.min(1, perch)) * 1000) / 1000 });
      setPos({ x: null, ms: 0, gait: null });
      react("hop", 450, "dust");
      return;
    }
    if (cancelled || e.button !== 0) return;
    const now = Date.now();
    clicks.current = [...clicks.current.filter((c) => now - c < 2000), now];
    if (clicks.current.length >= 5) {
      clicks.current = [];
      react("dizzy", 2200);
    } else react("pet", 1200, "hearts");
  };

  // ── Entrance from the empty-page card (once, when the session opens). ──
  const [entering, setEntering] = useState<Entrance | null>(null);
  const entered = useRef(false);
  useLayoutEffect(() => {
    const el = hostRef.current;
    if (entered.current || !trackW || !el) return;
    entered.current = true;
    if (!app.ui.codeMascotSince) app.setUi({ codeMascotSince: new Date().toISOString().slice(0, 10) });
    const from = takeHandoff();
    if (still) return;
    const to = el.getBoundingClientRect();
    const pick = app.ui.codeMascotEntrance;
    const style: Entrance = !from ? "pop" : pick === "random" ? ENTRANCES[Math.floor(Math.random() * ENTRANCES.length)] : pick;
    const dx = from ? from.left - to.left : 0;
    const dy = from ? from.bottom - to.bottom : 0;
    const t = (x: number, y: number, extra = "") => `translate(${x}px, ${y}px) ${extra}`.trim();
    let frames: Keyframe[];
    let opts: KeyframeAnimationOptions;
    switch (style) {
      case "hop":
        frames = [{ transform: t(dx, dy) }, { transform: t(dx * 0.5, Math.min(dy, 0) * 0.5 - 90), offset: 0.45 }, { transform: t(0, 0, "scale(1.15, 0.85)"), offset: 0.85 }, { transform: "none" }];
        opts = { duration: 800, easing: "ease-in-out" };
        break;
      case "slide":
        frames = [{ transform: t(dx, dy) }, { transform: t(dx * 0.6, dy * 0.6 - 40, "rotate(-12deg)"), offset: 0.35 }, { transform: t(dx * 0.12, -6, "rotate(10deg)"), offset: 0.8 }, { transform: "none" }];
        opts = { duration: 1100, easing: "ease-in-out" };
        break;
      case "poof":
        frames = [
          { opacity: 0, transform: "scale(0.2)" },
          { opacity: 0, transform: "scale(0.2)", offset: 0.35 },
          { opacity: 1, transform: "scale(1.15)", offset: 0.7 },
          { opacity: 1, transform: "none" },
        ];
        opts = { duration: 750, easing: "ease-out" };
        if (from) puffAt(from.left + spriteW / 2, from.bottom - spriteW / 2, "poof");
        window.setTimeout(() => puffAt(to.left + to.width / 2, to.bottom - to.height / 2, "poof"), 230);
        break;
      case "drop":
        frames = [{ transform: t(0, -(to.bottom + 20)) }, { transform: t(0, 0, "scale(1.2, 0.8)"), offset: 0.7 }, { transform: t(0, -12), offset: 0.85 }, { transform: "none" }];
        opts = { duration: 900, easing: "ease-in" };
        break;
      case "walk": {
        const n = 5;
        frames = [{ transform: t(dx, dy) }];
        for (let i = 1; i <= n; i++) {
          frames.push({ transform: t(dx * (1 - i / n), dy * (1 - (i - 1) / n)) });
          frames.push({ transform: t(dx * (1 - i / n), dy * (1 - i / n)) });
        }
        opts = { duration: 1800, easing: "linear" };
        break;
      }
      default:
        frames = [{ opacity: 0, transform: "translateY(10px) scale(0.4)" }, { opacity: 1, transform: "none" }];
        opts = { duration: 380, easing: "ease-out" };
    }
    if (style !== "pop" && style !== "poof" && style !== "drop") setFacing(dx > 0 ? -1 : 1);
    setEntering(style);
    const anim = el.animate(frames, opts);
    anim.onfinish = () => {
      setEntering(null);
      setFacing(1);
      if (style === "hop" || style === "drop" || style === "walk") puffAt(to.left + to.width / 2, to.bottom, "dust");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackW]);

  // ── Clock and calendar. ──
  const [clock, setClock] = useState(() => new Date());
  useEffect(() => {
    const h = window.setInterval(() => setClock(new Date()), 60_000);
    return () => window.clearInterval(h);
  }, []);
  const amb = useMemo(() => ambient(clock, app.ui.codeMascotSince || null), [clock, app.ui.codeMascotSince]);

  // ── Resolve what to draw. ──
  let pose: Pose;
  const props: PropId[] = [];
  if (dragging) pose = "held";
  else if (reaction) pose = reaction.pose;
  else if (hidden) pose = "duck";
  else if (mood.kind === "ask") pose = "wave";
  else if (mood.kind === "long") pose = "juggle";
  else if (mood.kind === "think") pose = "think";
  else if (mood.kind === "tool") pose = "tool";
  else if (mood.kind === "write") pose = lively ? "sit" : "type";
  else if (drowsy === "sleep") pose = "sleep";
  else if (drowsy === "loaf") pose = "loaf";
  else pose = local;
  if (!dragging && !reaction) {
    if (mood.kind === "ask") props.push("bang");
    if (mood.kind === "think") props.push("thought");
    if (mood.kind === "tool") props.push(mood.prop);
  }
  if (pose === "type") props.push("laptop");
  if (amb.hat) props.push(amb.hat);
  if (amb.coffee && mood.kind === "idle" && (pose === "sit" || pose === "loaf")) props.push("coffee");
  if (amb.diya && pose !== "hang") props.push("diya");
  const eyes: EyeState = pose === "error" ? "x" : pose === "dizzy" ? "swirl" : amb.droopy && mood.kind === "idle" ? "droopy" : "open";
  const asleep = pose === "sleep";
  const fx = reaction?.fx;

  const cls = [
    "cm",
    `cm--${pose}`,
    pos.gait && pose !== "held" ? `cm--${pos.gait}` : "",
    entering ? `cm--enter-${entering}` : "",
    facing < 0 ? "cm--left" : "",
    still ? "cm--still" : "",
    dragging ? "is-held" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div ref={trackRef} className="cm-track" aria-hidden>
      <div
        ref={hostRef}
        className={cls}
        style={{ left: shownX, transition: pos.ms ? `left ${Math.round(pos.ms)}ms linear` : undefined }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => onPointerUp(e)}
        onPointerCancel={(e) => onPointerUp(e, true)}
      >
        <span className="cm__clip">
          <span className="cm__flip">
            <span ref={bodyRef} className="cm__body">
              <MascotSprite mascot={mascot} cell={CELL} asleep={asleep} eyes={eyes} eyeShift={eyeShift * facing} props={props} />
            </span>
          </span>
        </span>
        {asleep && <span className="cm-z">z z</span>}
        {fx && (
          <span key={reaction!.n} className={`cm-fx cm-fx--${fx}`}>
            <i />
            <i />
            <i />
          </span>
        )}
        {pose === "juggle" && (
          <span className="cm-fx cm-fx--juggle">
            <i />
            <i />
            <i />
          </span>
        )}
      </div>
      {visitor && (
        <span ref={visitorRef} className="cm-visitor cm--walk">
          <span className="cm__flip">
            <span className="cm__body">
              <MascotSprite mascot={visitor} cell={CELL} />
            </span>
          </span>
        </span>
      )}
    </div>
  );
}
