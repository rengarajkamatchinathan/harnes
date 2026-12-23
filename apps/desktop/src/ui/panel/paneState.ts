// Pane state that outlives the pane: closing the panel (or switching chats and back) unmounts
// it, and the user should find the commit message they were typing, the file they had open and
// the folders they had expanded still there. Kept in memory for the app's lifetime, per key
// (callers include the session id in it).
import { useCallback, useState, type SetStateAction } from "react";

const mem = new Map<string, unknown>();

/** `useState`, remembered under `key` across unmounts. Changing `key` switches to its value. */
export function usePaneState<T>(key: string, init: T | (() => T)): [T, (next: SetStateAction<T>) => void] {
  const read = (): T => (mem.has(key) ? (mem.get(key) as T) : typeof init === "function" ? (init as () => T)() : init);
  const [state, setState] = useState<{ key: string; v: T }>(() => ({ key, v: read() }));
  const current = state.key === key ? state.v : read();
  if (state.key !== key) setState({ key, v: current });
  const set = useCallback(
    (next: SetStateAction<T>) =>
      setState((prev) => {
        const base = prev.key === key ? prev.v : (mem.get(key) as T);
        const v = typeof next === "function" ? (next as (p: T) => T)(base) : next;
        mem.set(key, v);
        return { key, v };
      }),
    [key],
  );
  return [current, set];
}
