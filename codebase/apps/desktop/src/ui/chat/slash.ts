// Slash menu logic (05 §2.3, 06 §9.1, D58), kept pure for tests: what the user is typing,
// which rows show and in what order, and the recently used list.
import type { CommandInfo } from "@genie/protocol";

/** How many recently used command names are kept (per user, in UI state). */
export const RECENT_MAX = 8;

/** The command being typed: `/` at the very start, then the name, with no whitespace yet. */
export function slashQuery(text: string): string | null {
  const m = /^\/([^\s]*)$/.exec(text);
  return m ? m[1] : null;
}

/** A command at the start of the prompt: `/name` + the rest of the text as arguments. */
export function parseSlash(text: string): { name: string; args: string } | null {
  const m = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text.trimEnd());
  return m ? { name: m[1], args: (m[2] ?? "").trim() } : null;
}

/** The command `name` refers to (by name or alias). */
export function findCommand(commands: CommandInfo[], name: string): CommandInfo | undefined {
  return commands.find((c) => c.name === name) ?? commands.find((c) => c.aliases?.includes(name));
}

const SOURCE_ORDER: Record<string, number> = { builtin: 0, project: 1, user: 1, skill: 2, mcp_prompt: 3 };

/** Match quality of a query against a name: prefix 0, word-start 1, substring 2, none -1. */
function matchRank(name: string, q: string): number {
  if (!q) return 0;
  const n = name.toLowerCase();
  if (n.startsWith(q)) return 0;
  if (n.split(/[:\-_]/).some((w) => w.startsWith(q))) return 1;
  return n.includes(q) ? 2 : -1;
}

/** The menu section a row belongs to: skills are listed apart from commands. */
export type MenuGroup = "command" | "skill";
export const groupOf = (c: CommandInfo): MenuGroup => (c.source === "skill" ? "skill" : "command");

/**
 * The menu rows (D58), in two groups: commands (built-ins, your commands, connector
 * prompts), then skills. Within a group: recently used first, then source order (engine
 * order within each). Filtered: by match quality on name or alias, then the same order,
 * and the group holding the best match comes first.
 */
export function rankCommands(commands: CommandInfo[], query: string, recent: string[]): CommandInfo[] {
  const q = query.toLowerCase();
  type Scored = { c: CommandInfo; match: number; recent: number; source: number; i: number };
  const scored: Scored[] = [];
  commands.forEach((c, i) => {
    const ranks = [c.name, ...(c.aliases ?? [])].map((n) => matchRank(n, q)).filter((r) => r >= 0);
    if (!ranks.length) return;
    const r = recent.indexOf(c.name);
    scored.push({ c, match: Math.min(...ranks), recent: r < 0 ? Infinity : r, source: SOURCE_ORDER[c.source] ?? 4, i });
  });
  const cmp = (a: Scored, b: Scored) => a.match - b.match || a.recent - b.recent || a.source - b.source || a.i - b.i;
  scored.sort(cmp);
  const commandsFirst = !q || !scored.length || groupOf(scored[0].c) === "command";
  const rank = (s: Scored) => (groupOf(s.c) === "command") === commandsFirst ? 0 : 1;
  // Array.prototype.sort is stable: rows keep their order within a group.
  return scored.sort((a, b) => rank(a) - rank(b)).map((s) => s.c);
}

/** Move `name` to the front of the recently used list. */
export function pushRecent(recent: string[], name: string): string[] {
  return [name, ...recent.filter((n) => n !== name)].slice(0, RECENT_MAX);
}

/** A required argument is still missing (`<x>` hint, no text yet): the picked command waits. */
export function needsArgs(c: CommandInfo, args: string): boolean {
  return !args && !!c.args_hint?.trim().startsWith("<");
}

/** The grey hint after `/name `: the argument hint until the user types arguments. */
export function hintAfter(c: CommandInfo | undefined, args: string): string | null {
  return c?.args_hint && !args ? c.args_hint : null;
}

/**
 * What picking a menu row does. `client` built-ins open Genie UI; `immediate` ones run at
 * once. Everything else (skills, your commands, connector prompts) is put in the box as
 * `/name ` so the user can add context before sending, like Claude.
 */
export function pickAction(c: CommandInfo): "client" | "send" | "insert" {
  if (c.route === "client") return "client";
  return c.immediate ? "send" : "insert";
}

/** A skill the engine expanded into a user message (`<skill name="…">…</skill>`). */
export interface SkillBlock {
  name: string;
  body: string;
}

const SKILL_BLOCK = /<skill name="([^"]*)"[^>]*>([\s\S]*?)<\/skill>/g;

/**
 * Splits a stored user message into the skills it loaded and what the user typed. The
 * engine stores `/skill` messages with the skill's full text; the transcript shows a
 * `/name` token instead, like the message looked when it was sent.
 */
export function splitSkillBlocks(text: string): { skills: SkillBlock[]; rest: string } {
  const skills: SkillBlock[] = [];
  const rest = text.replace(SKILL_BLOCK, (_m, name: string, body: string) => {
    skills.push({ name: unescapeAttr(name), body: body.trim() });
    return "";
  });
  return { skills, rest: skills.length ? rest.trim() : text };
}

function unescapeAttr(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
