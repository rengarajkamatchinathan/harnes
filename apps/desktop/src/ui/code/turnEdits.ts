// Files a reply changed (Code sessions): read from the turn's edit-tool calls, so every reply
// can show "2 files changed +42 −38" with a link to each file's diff and a Restore. Pure
// helpers; the card is TurnChanges.tsx.
import type { SessionModel } from "../../state/sessionModel";
import { resultText } from "../chat/toolInfo";

export interface FileEdit {
  path: string;
  added: number;
  removed: number;
  /** The turn created the file (it didn't exist before). */
  created: boolean;
  deleted: boolean;
}

export interface TurnEdits {
  /** The user message the turn answered: the checkpoint a Restore rewinds to. */
  userMessageId: string;
  files: FileEdit[];
  added: number;
  removed: number;
}

const EDIT_TOOLS = new Set(["edit", "write", "apply_patch", "multi_edit"]);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const lines = (s: string) => (s ? s.replace(/\n$/, "").split("\n").length : 0);
const num = (s: string | undefined) => (s ? Number(s) : 0);

/**
 * The files one edit-tool call changed, from its result ("Edited a.ts (+3 −1).", "Created b.md
 * (12 lines).", "Overwrote c.ts (8 lines, +2 −2).", apply_patch's "  M a.ts (+1 −1)" list).
 * Falls back to the input when the result has no counts.
 */
export function editsOf(name: string, input: unknown, result: string): FileEdit[] {
  if (!EDIT_TOOLS.has(name)) return [];
  const inp = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const file = (path: string, added: number, removed: number, created = false, deleted = false): FileEdit => ({ path: path.trim(), added, removed, created, deleted });
  let m: RegExpExecArray | null;
  if ((m = /^Edited (.+?) \(\+(\d+) [−-](\d+)\)/m.exec(result))) return [file(m[1], num(m[2]), num(m[3]))];
  if ((m = /^Overwrote (.+?) \(\d+ lines?, \+(\d+) [−-](\d+)\)/m.exec(result))) return [file(m[1], num(m[2]), num(m[3]))];
  if ((m = /^Created (.+?) \((\d+) lines?\)/m.exec(result))) return [file(m[1], num(m[2]), 0, true)];
  const patch = [...result.matchAll(/^\s+([AMD]) (.+?)(?: \(\+(\d+) [−-](\d+)\))?\s*$/gm)];
  if (patch.length) return patch.map((p) => file(p[2], num(p[3]), num(p[4]), p[1] === "A", p[1] === "D"));
  const path = str(inp.path) || str(inp.file_path);
  if (!path) return [];
  if ((m = /^Created (.+?)\./m.exec(result))) return [file(m[1], lines(str(inp.new_string) || str(inp.content)), 0, true)];
  if (Array.isArray(inp.edits)) {
    const es = inp.edits as Record<string, unknown>[];
    return [file(path, es.reduce((a, e) => a + lines(str(e.new_string)), 0), es.reduce((a, e) => a + lines(str(e.old_string)), 0))];
  }
  return [file(path, lines(str(inp.new_string) || str(inp.content)), lines(str(inp.old_string)))];
}

/** Several edits of one file in a turn add up; a file created then edited stays "created". */
export function mergeEdits(edits: FileEdit[]): FileEdit[] {
  const by = new Map<string, FileEdit>();
  for (const e of edits) {
    const prev = by.get(e.path);
    by.set(e.path, prev ? { ...prev, added: prev.added + e.added, removed: prev.removed + e.removed, deleted: e.deleted, created: prev.created && !e.deleted } : { ...e });
  }
  return [...by.values()];
}

/**
 * Each turn that changed files, keyed by the turn's last assistant message (where the card
 * shows). Only successful edit calls count.
 */
export function editsByTurn(model: Pick<SessionModel, "messages" | "tools">): Map<string, TurnEdits> {
  const out = new Map<string, TurnEdits>();
  const msgs = model.messages;
  let i = 0;
  while (i < msgs.length) {
    if (!(msgs[i].role === "user" && !msgs[i].synthetic)) {
      i++;
      continue;
    }
    const user = msgs[i];
    let j = i + 1;
    while (j < msgs.length && !(msgs[j].role === "user" && !msgs[j].synthetic)) j++;
    const turn = msgs.slice(i + 1, j);
    const results = new Map<string, unknown>();
    for (const m of turn) for (const p of m.parts) if (p.final?.type === "tool_result") results.set(p.id, p.final.content);
    const edits: FileEdit[] = [];
    for (const m of turn)
      for (const p of m.parts) {
        if (p.final?.type !== "tool_call") continue;
        const tool = model.tools.get(p.final.call_id);
        if (tool?.outcome !== "ok") continue;
        const content = tool.resultPartId ? results.get(tool.resultPartId) : undefined;
        edits.push(...editsOf(p.final.name, p.final.input, resultText(content)));
      }
    const last = [...turn].reverse().find((m) => m.role === "assistant");
    if (edits.length && last) {
      const files = mergeEdits(edits);
      out.set(last.id, { userMessageId: user.id, files, added: files.reduce((a, f) => a + f.added, 0), removed: files.reduce((a, f) => a + f.removed, 0) });
    }
    i = j;
  }
  return out;
}
