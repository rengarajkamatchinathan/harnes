// Keyboard helpers shared by the app's global shortcuts.

export const isMac = () => typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

/** "⌘" on macOS, "Ctrl " elsewhere (for hints like `${modKey()}K`). */
export const modKey = () => (isMac() ? "⌘" : "Ctrl ");

/**
 * Whether a key event belongs to something the user is typing into: a text field, an editable
 * element, the terminal, or the browser pane's key catcher. Global shortcuts that would clash
 * with ordinary editing or shell keys (Ctrl+K, Ctrl+N, Ctrl+B …) leave these alone.
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== "function") return false;
  const el = target as HTMLElement;
  if (el.closest(".xterm, .terminal-host, .browser__keys")) return true;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (el as HTMLInputElement).type;
    return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(type);
  }
  return false;
}

/** Whether the terminal (where shells own Ctrl+letter keys) has focus. */
export const inTerminal = (target: EventTarget | null) => !!(target as Element | null)?.closest?.(".xterm, .terminal-host");

export const prefersReducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
