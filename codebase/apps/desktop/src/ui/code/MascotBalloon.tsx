// The penguin's speech balloon: a short line and optional buttons above the penguin, with a
// pointer down to it. It extends toward the middle of the input (so it never runs off an edge),
// closes on Esc or a click elsewhere, and closes by itself after `autoMs` unless the pointer or
// focus is on it. Placed by ComposerMascot.tsx; styles in app.css (.cm-balloon).
import { useEffect, useRef } from "react";
import { Button } from "@genie/ui";
import { t } from "../../i18n";

export interface BalloonAction {
  label: string;
  onClick: () => void;
  primary?: boolean;
}

export interface BalloonProps {
  text: string;
  actions?: BalloonAction[];
  /** Which way the balloon extends from the penguin. */
  side: "left" | "right";
  /** Close on its own after this long (paused while hovered or focused). */
  autoMs?: number;
  /** Move focus to the first button (when the user opened it). */
  focus?: boolean;
  onClose: () => void;
}

export function MascotBalloon({ text, actions = [], side, autoMs, focus = false, onClose }: BalloonProps) {
  const ref = useRef<HTMLDivElement>(null);
  const hover = useRef(false);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (focus) ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [focus]);

  useEffect(() => {
    if (!autoMs) return;
    let timer = 0;
    const tick = (ms: number) => {
      timer = window.setTimeout(() => {
        const el = ref.current;
        if (hover.current || (el && el.contains(document.activeElement))) tick(1500);
        else close.current();
      }, ms);
    };
    tick(autoMs);
    return () => window.clearTimeout(timer);
  }, [autoMs]);

  useEffect(() => {
    // Esc from anywhere closes it; other Esc handlers (the composer's) still see the key.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (ref.current?.contains(target) || target?.closest?.(".cm")) return;
      close.current();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, []);

  const interactive = actions.length > 0;
  return (
    <div
      ref={ref}
      className={`cm-balloon cm-balloon--${side}`}
      role={interactive ? "dialog" : "status"}
      aria-live={interactive ? undefined : "polite"}
      aria-label={interactive ? text : undefined}
      onPointerEnter={() => (hover.current = true)}
      onPointerLeave={() => (hover.current = false)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <p className="cm-balloon__text">{text}</p>
      {interactive && (
        <div className="cm-balloon__actions">
          {actions.map((a) => (
            <Button key={a.label} size="sm" variant={a.primary ? "primary" : "secondary"} onClick={a.onClick}>
              {a.label}
            </Button>
          ))}
        </div>
      )}
      <button type="button" className="cm-balloon__close" aria-label={t("code.mascot.balloon.close")} onClick={onClose}>
        ×
      </button>
    </div>
  );
}
