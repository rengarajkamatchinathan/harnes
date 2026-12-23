// The Code-session mascot (the coder penguin): perched on the top edge of the stack above the
// prompt input (Settings → Code). It flies in (on its hoverboard, if it wears one) (or hops, slides, poofs, drops
// or walks down from the empty-page card) and then mostly just rests. The longer you leave it
// alone the more it does: small fidgets after 30 s (look around, glance at you, fix its
// headphones, scratch, peer over the board, polish it, a short vibe; the headphone and board
// ones only when it wears them), bigger ones after 2 min
// (yawn, stretch, sit down, wander; Lively only), and after 4 min it lies down and dozes; when
// you come back it startles awake and stretches. It reacts to the agent (ponders while
// thinking, sniffs out reads and searches, types on a laptop while editing, raises a flipper
// for approvals, celebrates when a turn finishes, ✕ eyes on errors, juggles and checks its watch
// on long tasks), hops when you send, gets out of the way of buttons and hides while the `/`
// menu is open. Click it for a speech-balloon menu (a trick, a nap, or hide it, when it waves
// and flies off); double-click pets it, five quick clicks make it dizzy; drag it to a new spot.
// Hats and coffee follow the clock and calendar. Activity: Lively, Calm or Still.
// Rules live in mascotBrain.ts, drawing in CodeMascot.tsx, the balloon in MascotBalloon.tsx,
// motion in app.css (.pg, .cm).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { t } from "../../i18n";
import type { SessionStore } from "../../state/session";
import { isBusy } from "../../state/sessionModel";
import { useApp } from "../context";
import { PenguinSprite, takeHandoff, usePetLook, type EyeState } from "./CodeMascot";
import { MascotBalloon, type BalloonAction } from "./MascotBalloon";
import { restPoseFor } from "./restPoses";
import { ACTION_MS, agentMood, ambient, idleGap, idleStage, pickIdleAction, type IdleAction, type IdleStage } from "./mascotBrain";
import { ANCHORS, MASCOT_KEY, NO_MASCOT, type PropId } from "./mascots";

/** Screen px per sprite cell. */
const CELL = 2;
/** Gap kept from the stack's left and right corners. */
const INSET = 12;
const ENTRANCES = ["fly", "hop", "slide", "poof", "drop", "walk"] as const;
type Entrance = (typeof ENTRANCES)[number];
/** A nap from the menu lasts at least this long, whatever you do meanwhile. */
const NAP_MS = 30_000;

type Pose =
  | "sit"
  | IdleAction
  | "sleep"
  | "startle"
  | "peek"
  | "wave"
  | "fly"
  | "flip"
  | "spin"
  | "celebrate"
  | "error"
  | "dizzy"
  | "hop"
  | "pet"
  | "held"
  | "duck"
  | "juggle"
  | "watch"
  | "ponder"
  | "sniff"
  | "tool"
  | "type"
  | "raise";
type Fx = "hearts" | "sparkles" | "dust";
interface Reaction {
  pose: Pose;
  fx?: Fx;
  n: number;
}
type Gait = "walk" | "run";
type BalloonKind = "greet" | "menu" | "done" | "bye";

const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        window.clearTimeout(timer);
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
  const { pet, look } = usePetLook();
  // Each conversation stands its own way (arms crossed, hands on hips, …), kept for the whole of it.
  const rest = restPoseFor(store.id);
  const lookRef = useRef(look);
  lookRef.current = look;
  const m = store.model;
  const reduced = useReducedMotion();
  const level = reduced ? "still" : app.ui.codeMascotActivity;
  const still = level === "still";
  const balloonsOn = app.ui.codeMascotBalloons;
  const spriteW = ANCHORS.size * CELL;

  const trackRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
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

  // One scripted action at a time (a fidget, a wander, a hang…); starting another cancels it.
  const act = useRef<AbortController | null>(null);
  const startAct = (fn: (s: AbortSignal) => Promise<void>) => {
    act.current?.abort();
    const c = new AbortController();
    act.current = c;
    fn(c.signal)
      .catch(() => {
        // Cancelled with nothing taking over: freeze where it is and rest.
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
  /** Hold a pose for a while, then rest. */
  const holdPose = (pose: Pose, ms: number) =>
    startAct(async (s) => {
      setLocal(pose);
      await wait(ms, s);
      setLocal("sit");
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

  // ── Speech balloon: a greeting the first time, a menu on click, "All done!" from the background. ──
  const [balloon, setBalloon] = useState<{ kind: BalloonKind; focus: boolean; n: number } | null>(null);
  const balloonN = useRef(0);
  const say = (kind: BalloonKind, focus = false) => setBalloon({ kind, focus, n: ++balloonN.current });
  const closeBalloon = useCallback(() => setBalloon(null), []);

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
      else if (!m.interrupted) {
        react("celebrate", 1600, "sparkles");
        if (balloonsOn && (document.hidden || !document.hasFocus())) say("done");
      }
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

  // Long tasks: juggle, and every so often check the watch.
  const [longPhase, setLongPhase] = useState<"juggle" | "watch">("juggle");
  useEffect(() => {
    if (mood.kind !== "long") return;
    let timer = 0;
    const cycle = () => {
      setLongPhase("juggle");
      timer = window.setTimeout(() => {
        setLongPhase("watch");
        timer = window.setTimeout(cycle, 2600);
      }, 9000);
    };
    cycle();
    return () => window.clearTimeout(timer);
  }, [mood.kind]);

  // You sent something: a startled hop (not for the message that opened the session).
  const mountedAt = useRef(Date.now());
  const userCount = m.messages.reduce((n, x) => n + (x.role === "user" && !x.synthetic ? 1 : 0), 0);
  const prevUsers = useRef(userCount);
  useEffect(() => {
    if (userCount > prevUsers.current && Date.now() - mountedAt.current > 2500) react("hop", 600, "dust");
    prevUsers.current = userCount;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userCount]);

  // ── You: the idle ladder (rest → fidget → restless → doze), naps, where the pointer is. ──
  const lastActive = useRef(Date.now());
  const lastPointerX = useRef<number | null>(null);
  const napUntil = useRef(0);
  const [stage, setStage] = useState<IdleStage>("rest");
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const computeStage = (): IdleStage => {
    const now = Date.now();
    return now < napUntil.current ? "doze" : idleStage(now - lastActive.current, now - mountedAt.current);
  };
  useEffect(() => {
    const poke = (e: Event) => {
      lastActive.current = Date.now();
      if (e instanceof PointerEvent) lastPointerX.current = e.clientX;
      if (stageRef.current !== "rest") setStage(computeStage());
    };
    const events = ["pointermove", "keydown", "pointerdown", "wheel"] as const;
    for (const e of events) window.addEventListener(e, poke, { passive: true });
    const h = window.setInterval(() => setStage(computeStage()), 1000);
    return () => {
      for (const e of events) window.removeEventListener(e, poke);
      window.clearInterval(h);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const prevStage = useRef(stage);
  useEffect(() => {
    const was = prevStage.current;
    prevStage.current = stage;
    if (stage === "doze" && was !== "doze") {
      stopAct();
      setLocal("sit");
      setPos({ x: null, ms: 0, gait: null });
    }
    // Back after a couple of minutes away (not a doze): a chin-up nod, the cool "sup".
    if (was === "restless" && stage === "rest" && mood.kind === "idle" && !still) react("nod", 1600);
    // Back from a doze: a start, a stretch, then rest.
    if (was === "doze" && stage !== "doze" && mood.kind === "idle" && !still)
      startAct(async (s) => {
        setLocal("startle");
        await wait(700, s);
        setLocal("stretch");
        await wait(2000, s);
        setLocal("sit");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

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

  // ── Idle life: one action every 20–45 s once it has rested, chosen by mascotBrain. ──
  const lastIdle = useRef<IdleAction | null>(null);
  const menuOpen = balloon?.kind === "menu";
  const canIdle = mood.kind === "idle" && !still && !dragging && !hidden && !menuOpen && trackW > 0 && (stage === "fidget" || stage === "restless");
  const runIdle = (a: IdleAction) => {
    switch (a) {
      case "wander":
        return startAct(async (s) => {
          setLocal("sit");
          await moveTo(clampX(xRef.current + (Math.random() < 0.5 ? -1 : 1) * rand(50, 120)), 35, "walk", s);
          await wait(rand(2000, 4000), s);
          await moveTo(home, 35, "walk", s);
          setPos({ x: null, ms: 0, gait: null });
        });
      case "patrol":
        return startAct(async (s) => {
          setLocal("sit");
          const far = xRef.current > INSET + span / 2 ? INSET : INSET + span;
          await moveTo(far, 45, "walk", s);
          await wait(rand(3000, 6000), s);
          await moveTo(home, 45, "walk", s);
          setPos({ x: null, ms: 0, gait: null });
        });
      case "hang":
        return startAct(async (s) => {
          setLocal("sit");
          await moveTo(-spriteW * 0.35, 55, "walk", s);
          setLocal("hang");
          await wait(3600, s);
          setLocal("hop");
          await wait(500, s);
          setLocal("sit");
          await moveTo(home, 55, "walk", s);
          setPos({ x: null, ms: 0, gait: null });
        });
      default:
        return holdPose(a, ACTION_MS[a]);
    }
  };
  useEffect(() => {
    if (!canIdle) return;
    // The first one comes a little sooner, then every 20–45 s.
    let timer = window.setTimeout(function run() {
      const a = pickIdleAction(stageRef.current, level, lastIdle.current, Math.random, lookRef.current);
      if (a) {
        lastIdle.current = a;
        runIdle(a);
      }
      timer = window.setTimeout(run, idleGap());
    }, rand(5000, 15_000));
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canIdle, level, span]);

  // ── Agent moods: back home and resting pose on every change. ──
  useEffect(() => {
    if (draggingRef.current || !trackW) return;
    if (mood.kind !== "idle" || pos.x != null || local !== "sit") goHome();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mood.kind]);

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

  // ── Eyes follow the text cursor while you type. ──
  const [eyeShift, setEyeShift] = useState(0);
  useEffect(() => {
    const root = trackRef.current?.closest(".chat__bottom");
    if (!root) return;
    let ctx: CanvasRenderingContext2D | null = null;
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
    document.addEventListener("selectionchange", update);
    root.addEventListener("input", update);
    root.addEventListener("focusin", update);
    root.addEventListener("focusout", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      root.removeEventListener("input", update);
      root.removeEventListener("focusin", update);
      root.removeEventListener("focusout", update);
    };
  }, []);
  /** Where the pointer is, as an eye shift (for the "glance at you" fidget). */
  const pointerShift = () => {
    const r = hostRef.current?.getBoundingClientRect();
    if (!r || lastPointerX.current == null) return 0;
    return Math.max(-1, Math.min(1, (lastPointerX.current - (r.left + r.width / 2)) / 140));
  };

  // ── Leaving: wave (saying how to call it back), then fly off and switch the mascot off. ──
  const leave = () => {
    if (still) {
      setBalloon(null);
      return app.setUi({ codeMascot: NO_MASCOT });
    }
    if (balloonsOn) say("bye");
    else setBalloon(null);
    startAct(async (s) => {
      setLocal("wave");
      await wait(balloonsOn ? 2200 : 900, s);
      setBalloon(null);
      setLocal("fly");
      setFacing(1);
      const el = hostRef.current;
      if (el) {
        const r = el.getBoundingClientRect();
        const dx = window.innerWidth - r.left + 60;
        const anim = el.animate(
          [{ transform: "none" }, { transform: `translate(${dx * 0.85}px, -120px) rotate(10deg)`, opacity: 1, offset: 0.85 }, { transform: `translate(${dx}px, -150px) rotate(14deg)`, opacity: 0 }],
          { duration: 1200, easing: "cubic-bezier(.5, 0, .8, .4)", fill: "forwards" },
        );
        await Promise.race([anim.finished, wait(1300, s)]);
      }
      app.setUi({ codeMascot: NO_MASCOT });
    });
  };

  const menuActions: BalloonAction[] = [
    {
      label: t("code.mascot.balloon.trick"),
      primary: true,
      onClick: () => {
        setBalloon(null);
        const trick = (["flip", "spin", "celebrate"] as const)[Math.floor(Math.random() * 3)];
        react(trick, 1500, "sparkles");
      },
    },
    {
      label: t("code.mascot.balloon.nap"),
      onClick: () => {
        setBalloon(null);
        napUntil.current = Date.now() + NAP_MS;
        setStage("doze");
      },
    },
    {
      label: t("code.mascot.balloon.dress"),
      onClick: () => {
        setBalloon(null);
        app.setUi({ view: "settings", settingsSection: "code", settingsItem: null });
      },
    },
    { label: t("code.mascot.balloon.hide"), onClick: leave },
  ];
  const toggleMenu = (focus: boolean) => setBalloon((b) => (b?.kind === "menu" ? null : { kind: "menu", focus, n: ++balloonN.current }));

  // ── Click: the menu (or a pet without balloons); double-click pets; five quick clicks: dizzy. ──
  const grab = useRef<{ startX: number; offset: number; moved: boolean } | null>(null);
  const clicks = useRef<number[]>([]);
  const clickTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(clickTimer.current), []);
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
      setBalloon(null);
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
    window.clearTimeout(clickTimer.current);
    if (clicks.current.length >= 5) {
      clicks.current = [];
      setBalloon(null);
      react("dizzy", 2200);
      return;
    }
    if (!balloonsOn || clicks.current.filter((c) => now - c < 350).length >= 2) {
      if (balloon?.kind === "menu") setBalloon(null);
      react("pet", 1200, "hearts");
      return;
    }
    // Wait a moment in case this is the first half of a double-click.
    clickTimer.current = window.setTimeout(() => toggleMenu(false), 300);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    if (balloonsOn) toggleMenu(true);
    else react("pet", 1200, "hearts");
  };

  // ── Arrival (once, when the session opens): fly in, or come down from the empty-page card. ──
  const [entering, setEntering] = useState<Entrance | null>(null);
  const entered = useRef(false);
  const greet = () => {
    if (!balloonsOn || app.ui.codeMascotGreeted) return;
    app.setUi({ codeMascotGreeted: true });
    window.setTimeout(() => say("greet"), 600);
  };
  useLayoutEffect(() => {
    const el = hostRef.current;
    if (entered.current || !trackW || !el) return;
    entered.current = true;
    if (!app.ui.codeMascotSince) app.setUi({ codeMascotSince: new Date().toISOString().slice(0, 10) });
    const from = takeHandoff();
    if (still) return greet();
    const to = el.getBoundingClientRect();
    const pick = app.ui.codeMascotEntrance;
    const want: Entrance = pick === "random" ? ENTRANCES[Math.floor(Math.random() * ENTRANCES.length)] : pick;
    // Hop, slide and walk start from the card; without it, fly in.
    const style: Entrance = !from && (want === "hop" || want === "slide" || want === "walk") ? "fly" : want;
    const dx = from ? from.left - to.left : 0;
    const dy = from ? from.bottom - to.bottom : 0;
    const tr = (x: number, y: number, extra = "") => `translate(${x}px, ${y}px) ${extra}`.trim();
    let frames: Keyframe[];
    let opts: KeyframeAnimationOptions;
    switch (style) {
      case "fly": {
        const fx = window.innerWidth - to.left + 40;
        frames = [
          { transform: tr(fx, -90, "rotate(-10deg)") },
          { transform: tr(fx * 0.25, -14, "rotate(-6deg)"), offset: 0.65 },
          { transform: tr(0, -8, "rotate(3deg)"), offset: 0.88 },
          { transform: "none" },
        ];
        opts = { duration: 1500, easing: "cubic-bezier(.2, .7, .3, 1)" };
        break;
      }
      case "hop":
        frames = [{ transform: tr(dx, dy) }, { transform: tr(dx * 0.5, Math.min(dy, 0) * 0.5 - 90), offset: 0.45 }, { transform: tr(0, 0, "scale(1.15, 0.85)"), offset: 0.85 }, { transform: "none" }];
        opts = { duration: 800, easing: "ease-in-out" };
        break;
      case "slide":
        frames = [{ transform: tr(dx, dy) }, { transform: tr(dx * 0.6, dy * 0.6 - 40, "rotate(-12deg)"), offset: 0.35 }, { transform: tr(dx * 0.12, -6, "rotate(10deg)"), offset: 0.8 }, { transform: "none" }];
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
        frames = [{ transform: tr(0, -(to.bottom + 20)) }, { transform: tr(0, 0, "scale(1.2, 0.8)"), offset: 0.7 }, { transform: tr(0, -12), offset: 0.85 }, { transform: "none" }];
        opts = { duration: 900, easing: "ease-in" };
        break;
      case "walk": {
        const n = 5;
        frames = [{ transform: tr(dx, dy) }];
        for (let i = 1; i <= n; i++) {
          frames.push({ transform: tr(dx * (1 - i / n), dy * (1 - (i - 1) / n)) });
          frames.push({ transform: tr(dx * (1 - i / n), dy * (1 - i / n)) });
        }
        opts = { duration: 1800, easing: "linear" };
        break;
      }
    }
    if (style === "fly") setFacing(-1);
    else if (style !== "poof" && style !== "drop") setFacing(dx > 0 ? -1 : 1);
    setEntering(style);
    const anim = el.animate(frames, opts);
    anim.onfinish = () => {
      setEntering(null);
      setFacing(1);
      if (style === "hop" || style === "drop" || style === "walk") puffAt(to.left + to.width / 2, to.bottom, "dust");
      greet();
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
  else if (entering === "fly") pose = "fly";
  else if (hidden) pose = "duck";
  else if (mood.kind === "ask") pose = "raise";
  else if (mood.kind === "long") pose = longPhase;
  else if (mood.kind === "think") pose = "ponder";
  else if (mood.kind === "tool") pose = mood.prop === "magnifier" ? "sniff" : mood.prop === "pencil" ? "type" : "tool";
  else if (mood.kind === "write") pose = "type";
  else if (stage === "doze") pose = "sleep";
  else pose = local;
  if (!dragging && !reaction) {
    if (mood.kind === "ask") props.push("bang");
    if (mood.kind === "think") props.push("thought");
    if (mood.kind === "tool" && mood.prop !== "pencil") props.push(mood.prop);
  }
  if (pose === "type") props.push("laptop");
  if (amb.hat) props.push(amb.hat);
  if (amb.coffee && mood.kind === "idle" && (pose === "sit" || pose === "loaf")) props.push("coffee");
  if (amb.diya && pose !== "hang") props.push("diya");
  const eyes: EyeState = pose === "error" ? "x" : pose === "dizzy" ? "swirl" : amb.droopy && mood.kind === "idle" ? "droopy" : "open";
  const asleep = pose === "sleep";
  const fx = reaction?.fx;
  const shownEyeShift = pose === "glance" ? pointerShift() : eyeShift;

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

  const center = shownX + spriteW / 2;
  const showBalloon = balloon && balloonsOn && !hidden && !dragging;
  const balloonBody =
    balloon?.kind === "greet"
      ? { text: t("code.mascot.balloon.greet"), actions: [{ label: t("code.mascot.balloon.gotIt"), primary: true, onClick: closeBalloon }], autoMs: 15_000 }
      : balloon?.kind === "menu"
        ? { text: t("code.mascot.balloon.menu"), actions: menuActions, autoMs: 10_000 }
        : balloon?.kind === "bye"
          ? { text: t("code.mascot.balloon.bye", { key: MASCOT_KEY }), actions: [], autoMs: 0 }
          : { text: t("code.mascot.balloon.done"), actions: [], autoMs: 5000 };

  return (
    <div ref={trackRef} className="cm-track">
      <div
        ref={hostRef}
        className={cls}
        style={{ left: shownX, transition: pos.ms ? `left ${Math.round(pos.ms)}ms linear` : undefined }}
        role="button"
        tabIndex={0}
        aria-label={t("code.mascot.label")}
        aria-haspopup={balloonsOn ? "dialog" : undefined}
        aria-expanded={balloonsOn ? menuOpen : undefined}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => {
          if (!balloonsOn) return;
          e.preventDefault();
          toggleMenu(false);
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => onPointerUp(e)}
        onPointerCancel={(e) => onPointerUp(e, true)}
      >
        <span className="cm__clip" aria-hidden>
          <span className="cm__flip">
            <span className="cm__body">
              <PenguinSprite size={spriteW} asleep={asleep} eyes={eyes} eyeShift={shownEyeShift * facing} props={props} action={pos.gait && pose === "sit" ? pos.gait : pose} still={still} pet={pet} look={look} rest={rest} />
            </span>
          </span>
        </span>
        {asleep && (
          <span className="cm-z" aria-hidden>
            z z
          </span>
        )}
        {fx && (
          <span key={reaction!.n} className={`cm-fx cm-fx--${fx}`} aria-hidden>
            <i />
            <i />
            <i />
          </span>
        )}
        {pose === "juggle" && (
          <span className="cm-fx cm-fx--juggle" aria-hidden>
            <i />
            <i />
            <i />
          </span>
        )}
      </div>
      {showBalloon && (
        <div className="cm-balloon-anchor" style={{ left: center, bottom: spriteW + 14 }}>
          <MascotBalloon key={balloon.n} side={center > trackW / 2 ? "left" : "right"} focus={balloon.focus} onClose={closeBalloon} {...balloonBody} />
        </div>
      )}
    </div>
  );
}
