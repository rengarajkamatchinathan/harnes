// Shared page motion (the system the Connectors page introduced): views slide or fade in,
// lists rise in with a short stagger. The CSS lives under "Page motion" in app.css.
import { useRef, type CSSProperties } from "react";

/** Index-based delay for the entrance animation (capped so long lists don't lag). */
export const stagger = (i: number) => ({ "--i": Math.min(i, 12) }) as CSSProperties;

export type ViewDirection = "in" | "back" | "fade";

/**
 * Which way the transition to view `key` goes, from how deep it is (0 = list, 1 = detail…):
 * deeper slides in from the right, shallower slides back from the left; the first view and
 * a same-depth change (one project to another) fade. Key the animated element by `key`.
 */
export function useViewDirection(key: string, depth: number): ViewDirection {
  const prev = useRef<{ key: string; depth: number; dir: ViewDirection } | null>(null);
  if (!prev.current) prev.current = { key, depth, dir: "fade" };
  else if (prev.current.key !== key) prev.current = { key, depth, dir: depth > prev.current.depth ? "in" : depth < prev.current.depth ? "back" : "fade" };
  return prev.current.dir;
}
