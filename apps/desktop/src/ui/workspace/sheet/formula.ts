// Spreadsheet formulas: a small, dependency-free engine for the Sheets editor.
//
// `=SUM(B2:B9) * 1.2`, comparisons, `&` concatenation, %, cross-sheet refs ('Q1 Plan'!A1),
// absolute refs ($A$1), and the common functions. Errors are values (#DIV/0!, #REF!, #NAME?,
// #VALUE!, #N/A, #CIRC!) and propagate like a spreadsheet's.

export type Scalar = number | string | boolean | null;
export type ErrorCode = "#DIV/0!" | "#REF!" | "#NAME?" | "#VALUE!" | "#N/A" | "#CIRC!" | "#ERROR!";
export class CellError {
  constructor(readonly code: ErrorCode) {}
  toString() {
    return this.code;
  }
}
export type Value = Scalar | CellError;
/** A range argument: rows of values. */
type Grid = Value[][];
type Arg = Value | Grid;

// ------------------------------------------------------------------ references

/** "B12" → { row: 12, col: 2 } (1-based); null if not a reference. */
export function parseRef(ref: string): { row: number; col: number } | null {
  const m = /^\$?([A-Z]{1,3})\$?([1-9][0-9]{0,6})$/.exec(ref.toUpperCase());
  if (!m) return null;
  const col = [...m[1]].reduce((n, c) => n * 26 + (c.charCodeAt(0) - 64), 0);
  return col <= 16384 ? { row: Number(m[2]), col } : null;
}

export function colName(col: number): string {
  let s = "";
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export const refName = (row: number, col: number) => `${colName(col)}${row}`;

// ------------------------------------------------------------------ tokens

type Tok =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "bool"; v: boolean }
  | { t: "ref"; sheet: string | null; a: string; b: string | null }
  | { t: "name"; v: string }
  | { t: "op"; v: string }
  | { t: "("; }
  | { t: ")"; }
  | { t: ","; };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const ref = /^\$?[A-Za-z]{1,3}\$?[0-9]+(?::\$?[A-Za-z]{1,3}\$?[0-9]+)?/;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      const m = /^[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i));
      if (!m) throw new SyntaxError(`bad number at ${i + 1}`);
      out.push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (c === '"') {
      let s = "";
      i++;
      while (i < src.length) {
        if (src[i] === '"' && src[i + 1] === '"') {
          s += '"';
          i += 2;
        } else if (src[i] === '"') break;
        else s += src[i++];
      }
      if (src[i] !== '"') throw new SyntaxError("unclosed string");
      i++;
      out.push({ t: "str", v: s });
      continue;
    }
    // Sheet-qualified reference: 'My sheet'!A1 or Sheet2!A1:B3
    const q = /^(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!/.exec(src.slice(i));
    if (q) {
      const sheet = (q[1] ?? q[2]).replace(/''/g, "'");
      const m = ref.exec(src.slice(i + q[0].length));
      if (!m) throw new SyntaxError(`expected a cell after ${q[0]}`);
      const [a, b] = m[0].toUpperCase().split(":");
      out.push({ t: "ref", sheet, a, b: b ?? null });
      i += q[0].length + m[0].length;
      continue;
    }
    const r = ref.exec(src.slice(i));
    if (r && !/[A-Za-z0-9_(]/.test(src[i + r[0].length] ?? "")) {
      const [a, b] = r[0].toUpperCase().split(":");
      out.push({ t: "ref", sheet: null, a, b: b ?? null });
      i += r[0].length;
      continue;
    }
    const n = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(src.slice(i));
    if (n) {
      const up = n[0].toUpperCase();
      if (up === "TRUE" || up === "FALSE") out.push({ t: "bool", v: up === "TRUE" });
      else out.push({ t: "name", v: up });
      i += n[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "<>") {
      out.push({ t: "op", v: two });
      i += 2;
      continue;
    }
    if ("+-*/^&=<>%".includes(c)) {
      out.push({ t: "op", v: c });
      i++;
      continue;
    }
    if (c === "(" || c === ")" || c === ",") {
      out.push({ t: c } as Tok);
      i++;
      continue;
    }
    throw new SyntaxError(`unexpected "${c}"`);
  }
  return out;
}

// ------------------------------------------------------------------ parser (Pratt)

export type Node =
  | { k: "lit"; v: Value }
  | { k: "ref"; sheet: string | null; a: string; b: string | null }
  | { k: "un"; op: string; x: Node }
  | { k: "bin"; op: string; l: Node; r: Node }
  | { k: "pct"; x: Node }
  | { k: "call"; name: string; args: Node[] };

const BIN: Record<string, number> = { "=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "^": 6 };

export function parse(formula: string): Node {
  const toks = tokenize(formula.replace(/^=/, ""));
  let p = 0;
  const peek = () => toks[p];
  const next = () => toks[p++];
  const expr = (min: number): Node => {
    let left = prefix();
    for (;;) {
      const t = peek();
      if (t?.t === "op" && t.v === "%") {
        next();
        left = { k: "pct", x: left };
        continue;
      }
      if (t?.t !== "op" || !(t.v in BIN) || BIN[t.v] < min) break;
      next();
      const prec = BIN[t.v];
      // ^ is right-associative; the rest are left-associative.
      left = { k: "bin", op: t.v, l: left, r: expr(t.v === "^" ? prec : prec + 1) };
    }
    return left;
  };
  const prefix = (): Node => {
    const t = next();
    if (!t) throw new SyntaxError("formula ends early");
    switch (t.t) {
      case "num":
        return { k: "lit", v: t.v };
      case "str":
        return { k: "lit", v: t.v };
      case "bool":
        return { k: "lit", v: t.v };
      case "ref":
        return { k: "ref", sheet: t.sheet, a: t.a, b: t.b };
      case "op":
        // Unary minus binds tighter than ^ (=-2^2 is 4), as in spreadsheets.
        if (t.v === "-" || t.v === "+") return { k: "un", op: t.v, x: expr(7) };
        throw new SyntaxError(`unexpected "${t.v}"`);
      case "(": {
        const e = expr(0);
        if (next()?.t !== ")") throw new SyntaxError("missing )");
        return e;
      }
      case "name": {
        if (peek()?.t !== "(") throw new SyntaxError(`unknown name ${t.v}`);
        next();
        const args: Node[] = [];
        if (peek()?.t !== ")") {
          for (;;) {
            args.push(peek()?.t === "," || peek()?.t === ")" ? { k: "lit", v: null } : expr(0));
            const sep = next();
            if (sep?.t === ")") break;
            if (sep?.t !== ",") throw new SyntaxError("expected , or )");
          }
        } else next();
        return { k: "call", name: t.v, args };
      }
      default:
        throw new SyntaxError("unexpected token");
    }
  };
  const node = expr(0);
  if (p < toks.length) throw new SyntaxError("unexpected text after the formula");
  return node;
}

/** Cells a formula reads, as "Sheet!A1" keys (`sheet` is the formula's own sheet). */
export function references(node: Node, sheet: string, out = new Set<string>()): Set<string> {
  switch (node.k) {
    case "ref": {
      const s = node.sheet ?? sheet;
      for (const r of expand(node.a, node.b)) out.add(`${s}!${r}`);
      break;
    }
    case "un":
    case "pct":
      references(node.x, sheet, out);
      break;
    case "bin":
      references(node.l, sheet, out);
      references(node.r, sheet, out);
      break;
    case "call":
      node.args.forEach((a) => references(a, sheet, out));
      break;
  }
  return out;
}

/** Every cell name in A1:B3 (bounded so a typo like A1:XFD1048576 can't hang the app). */
function expand(a: string, b: string | null): string[] {
  const x = parseRef(a.replace(/\$/g, ""));
  const y = b ? parseRef(b.replace(/\$/g, "")) : x;
  if (!x || !y) return [];
  const [r0, r1] = [Math.min(x.row, y.row), Math.max(x.row, y.row)];
  const [c0, c1] = [Math.min(x.col, y.col), Math.max(x.col, y.col)];
  if ((r1 - r0 + 1) * (c1 - c0 + 1) > 100_000) return [];
  const out: string[] = [];
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push(refName(r, c));
  return out;
}

// ------------------------------------------------------------------ evaluation

export interface Env {
  /** The value of a cell (already evaluated, or evaluated on demand). */
  get(sheet: string, ref: string): Value;
  /** The sheet the formula is on. */
  sheet: string;
  hasSheet(name: string): boolean;
}

const isErr = (v: unknown): v is CellError => v instanceof CellError;

function num(v: Value): number | CellError {
  if (isErr(v)) return v;
  if (v === null || v === "") return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = Number(v.replace(/,/g, ""));
  return Number.isFinite(n) && v.trim() !== "" ? n : new CellError("#VALUE!");
}

function text(v: Value): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return formatNumber(v);
  return String(v);
}

/** Up to 10 significant decimals, no trailing zeros (0.1 + 0.2 shows 0.3). */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return "#NUM!";
  const s = Number(n.toPrecision(12)).toString();
  return s;
}

function truthy(v: Value): boolean | CellError {
  if (isErr(v)) return v;
  if (typeof v === "string") {
    const u = v.toUpperCase();
    if (u === "TRUE") return true;
    if (u === "FALSE" || u === "") return false;
    return new CellError("#VALUE!");
  }
  return !!v;
}

function evalArg(n: Node, env: Env): Arg {
  if (n.k === "ref" && n.b) {
    const sheet = n.sheet ?? env.sheet;
    if (!env.hasSheet(sheet)) return new CellError("#REF!");
    const x = parseRef(n.a.replace(/\$/g, ""))!;
    const y = parseRef(n.b.replace(/\$/g, ""))!;
    const rows: Grid = [];
    for (let r = Math.min(x.row, y.row); r <= Math.max(x.row, y.row); r++) {
      const row: Value[] = [];
      for (let c = Math.min(x.col, y.col); c <= Math.max(x.col, y.col); c++) row.push(env.get(sheet, refName(r, c)));
      rows.push(row);
    }
    return rows;
  }
  return evaluate(n, env);
}

const flat = (args: Arg[]): Value[] => args.flatMap((a) => (Array.isArray(a) ? a.flat() : [a]));
/** Numbers in ranges (text and blanks skipped, like Excel); direct arguments must be numbers. */
function numbers(args: Arg[]): number[] | CellError {
  const out: number[] = [];
  for (const a of args) {
    if (Array.isArray(a)) {
      for (const v of a.flat()) {
        if (isErr(v)) return v;
        if (typeof v === "number") out.push(v);
      }
    } else {
      const n = num(a);
      if (isErr(n)) return n;
      out.push(n);
    }
  }
  return out;
}

function criteria(test: Value): (v: Value) => boolean {
  const s = text(test);
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/.exec(s)!;
  const op = m[1] ?? "=";
  const rhs = m[2];
  const rn = Number(rhs);
  const numeric = rhs.trim() !== "" && Number.isFinite(rn);
  return (v) => {
    if (isErr(v)) return false;
    if (numeric && (typeof v === "number" || (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))))) {
      const x = Number(v);
      return op === "=" ? x === rn : op === "<>" ? x !== rn : op === "<" ? x < rn : op === ">" ? x > rn : op === "<=" ? x <= rn : x >= rn;
    }
    const a = text(v).toLowerCase();
    const b = rhs.toLowerCase();
    return op === "<>" ? a !== b : op === "=" ? a === b : false;
  };
}

type Fn = (args: Node[], env: Env) => Value;
const reduce = (f: (xs: number[]) => Value): Fn => (args, env) => {
  const xs = numbers(args.map((a) => evalArg(a, env)));
  return isErr(xs) ? xs : f(xs);
};
const one = (f: (v: Value) => Value): Fn => (args, env) => {
  if (args.length < 1) return new CellError("#VALUE!");
  const v = evalArg(args[0], env);
  return Array.isArray(v) ? new CellError("#VALUE!") : isErr(v) ? v : f(v);
};
const numFn = (f: (...xs: number[]) => number): Fn => (args, env) => {
  const xs: number[] = [];
  for (const a of args) {
    const v = evalArg(a, env);
    if (Array.isArray(v)) return new CellError("#VALUE!");
    const n = num(v);
    if (isErr(n)) return n;
    xs.push(n);
  }
  const r = f(...xs);
  return Number.isFinite(r) ? r : new CellError("#DIV/0!");
};

const FUNCTIONS: Record<string, Fn> = {
  SUM: reduce((xs) => xs.reduce((a, b) => a + b, 0)),
  AVERAGE: reduce((xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : new CellError("#DIV/0!"))),
  MIN: reduce((xs) => (xs.length ? Math.min(...xs) : 0)),
  MAX: reduce((xs) => (xs.length ? Math.max(...xs) : 0)),
  PRODUCT: reduce((xs) => xs.reduce((a, b) => a * b, 1)),
  MEDIAN: reduce((xs) => {
    if (!xs.length) return new CellError("#VALUE!");
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }),
  COUNT: (args, env) => flat(args.map((a) => evalArg(a, env))).filter((v) => typeof v === "number").length,
  COUNTA: (args, env) => flat(args.map((a) => evalArg(a, env))).filter((v) => v !== null && v !== "").length,
  COUNTBLANK: (args, env) => flat(args.map((a) => evalArg(a, env))).filter((v) => v === null || v === "").length,
  COUNTIF: (args, env) => {
    if (args.length < 2) return new CellError("#VALUE!");
    const test = evalArg(args[1], env);
    if (Array.isArray(test)) return new CellError("#VALUE!");
    const ok = criteria(test);
    return flat([evalArg(args[0], env)]).filter(ok).length;
  },
  SUMIF: (args, env) => {
    if (args.length < 2) return new CellError("#VALUE!");
    const test = evalArg(args[1], env);
    if (Array.isArray(test)) return new CellError("#VALUE!");
    const ok = criteria(test);
    const range = flat([evalArg(args[0], env)]);
    const sums = args[2] ? flat([evalArg(args[2], env)]) : range;
    let total = 0;
    range.forEach((v, i) => {
      const s = sums[i];
      if (ok(v) && typeof s === "number") total += s;
    });
    return total;
  },
  AVERAGEIF: (args, env) => {
    const s = FUNCTIONS.SUMIF(args, env);
    const c = FUNCTIONS.COUNTIF(args.slice(0, 2), env);
    return isErr(s) ? s : isErr(c) ? c : c ? (s as number) / (c as number) : new CellError("#DIV/0!");
  },
  ROUND: numFn((x, d = 0) => Math.round(x * 10 ** d) / 10 ** d),
  ROUNDUP: numFn((x, d = 0) => Math.sign(x) * Math.ceil(Math.abs(x) * 10 ** d) / 10 ** d),
  ROUNDDOWN: numFn((x, d = 0) => Math.sign(x) * Math.floor(Math.abs(x) * 10 ** d) / 10 ** d),
  ABS: numFn(Math.abs),
  SQRT: numFn((x) => (x < 0 ? NaN : Math.sqrt(x))),
  POWER: numFn((x, y) => x ** y),
  MOD: numFn((x, y) => (y === 0 ? NaN : x - y * Math.floor(x / y))),
  INT: numFn(Math.floor),
  PI: () => Math.PI,
  IF: (args, env) => {
    const c = truthy(evaluate(args[0] ?? { k: "lit", v: false }, env));
    if (isErr(c)) return c;
    const pick = c ? args[1] : args[2];
    return pick ? evaluate(pick, env) : c ? true : false;
  },
  IFERROR: (args, env) => {
    const v = evaluate(args[0] ?? { k: "lit", v: null }, env);
    return isErr(v) ? evaluate(args[1] ?? { k: "lit", v: "" }, env) : v;
  },
  AND: (args, env) => {
    for (const v of flat(args.map((a) => evalArg(a, env)))) {
      const t = truthy(v);
      if (isErr(t)) return t;
      if (!t) return false;
    }
    return true;
  },
  OR: (args, env) => {
    let any = false;
    for (const v of flat(args.map((a) => evalArg(a, env)))) {
      const t = truthy(v);
      if (isErr(t)) return t;
      any ||= t;
    }
    return any;
  },
  NOT: one((v) => {
    const t = truthy(v);
    return isErr(t) ? t : !t;
  }),
  CONCAT: (args, env) => {
    const vs = flat(args.map((a) => evalArg(a, env)));
    const e = vs.find(isErr);
    return e ?? vs.map(text).join("");
  },
  LEN: one((v) => text(v).length),
  UPPER: one((v) => text(v).toUpperCase()),
  LOWER: one((v) => text(v).toLowerCase()),
  TRIM: one((v) => text(v).trim().replace(/\s+/g, " ")),
  LEFT: (args, env) => {
    const s = evaluate(args[0], env);
    const n = args[1] ? num(evaluate(args[1], env)) : 1;
    return isErr(s) ? s : isErr(n) ? n : text(s).slice(0, n);
  },
  RIGHT: (args, env) => {
    const s = evaluate(args[0], env);
    const n = args[1] ? num(evaluate(args[1], env)) : 1;
    return isErr(s) ? s : isErr(n) ? n : n <= 0 ? "" : text(s).slice(-n);
  },
  VLOOKUP: (args, env) => {
    if (args.length < 3) return new CellError("#VALUE!");
    const key = evaluate(args[0], env);
    const table = evalArg(args[1], env);
    const idx = num(evaluate(args[2], env));
    if (isErr(key)) return key;
    if (isErr(idx)) return idx;
    if (!Array.isArray(table)) return new CellError("#VALUE!");
    if (idx < 1 || idx > (table[0]?.length ?? 0)) return new CellError("#REF!");
    const exact = args[3] ? !truthy(evaluate(args[3], env)) : false;
    const eq = (v: Value) => text(v).toLowerCase() === text(key).toLowerCase();
    let hit: Value[] | undefined;
    if (exact) hit = table.find((r) => eq(r[0]));
    else {
      // Approximate: the last row whose key is ≤ the lookup (sorted ascending).
      const k = num(key);
      for (const r of table) {
        const v = num(r[0]);
        if (!isErr(v) && !isErr(k) && v <= k) hit = r;
        else if (eq(r[0])) hit = r;
      }
    }
    return hit ? hit[idx - 1] : new CellError("#N/A");
  },
  TODAY: () => new Date().toISOString().slice(0, 10),
};
FUNCTIONS.CONCATENATE = FUNCTIONS.CONCAT;
FUNCTIONS.AVG = FUNCTIONS.AVERAGE;

export const FUNCTION_NAMES = Object.keys(FUNCTIONS).sort();

function compare(a: Value, b: Value): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const na = a === null ? 0 : a;
  const nb = b === null ? 0 : b;
  if (typeof na === "number" && typeof nb === "number") return na - nb;
  return text(a).toLowerCase().localeCompare(text(b).toLowerCase());
}

export function evaluate(n: Node, env: Env): Value {
  switch (n.k) {
    case "lit":
      return n.v;
    case "ref": {
      if (n.b) return new CellError("#VALUE!"); // a range where one value is needed
      const sheet = n.sheet ?? env.sheet;
      if (!env.hasSheet(sheet)) return new CellError("#REF!");
      return env.get(sheet, n.a.replace(/\$/g, ""));
    }
    case "pct": {
      const x = num(evaluate(n.x, env));
      return isErr(x) ? x : x / 100;
    }
    case "un": {
      const x = num(evaluate(n.x, env));
      return isErr(x) ? x : n.op === "-" ? -x : x;
    }
    case "bin": {
      const l = evaluate(n.l, env);
      const r = evaluate(n.r, env);
      if (isErr(l)) return l;
      if (isErr(r)) return r;
      if (n.op === "&") return text(l) + text(r);
      if (["=", "<>", "<", ">", "<=", ">="].includes(n.op)) {
        const c = compare(l, r);
        return n.op === "=" ? c === 0 : n.op === "<>" ? c !== 0 : n.op === "<" ? c < 0 : n.op === ">" ? c > 0 : n.op === "<=" ? c <= 0 : c >= 0;
      }
      const a = num(l);
      const b = num(r);
      if (isErr(a)) return a;
      if (isErr(b)) return b;
      switch (n.op) {
        case "+":
          return a + b;
        case "-":
          return a - b;
        case "*":
          return a * b;
        case "/":
          return b === 0 ? new CellError("#DIV/0!") : a / b;
        case "^":
          return a ** b;
      }
      return new CellError("#ERROR!");
    }
    case "call": {
      const f = FUNCTIONS[n.name];
      return f ? f(n.args, env) : new CellError("#NAME?");
    }
  }
}

// ------------------------------------------------------------------ workbook recalculation

export interface FormulaCell {
  v?: Scalar;
  f?: string;
}

/**
 * Evaluate every cell of a workbook: `sheets` maps sheet name → cells by ref. Returns
 * computed values by "Sheet!A1". Cycles become #CIRC!, bad formulas #ERROR!.
 */
export function computeAll(sheets: Record<string, Record<string, FormulaCell>>): Map<string, Value> {
  const out = new Map<string, Value>();
  const parsed = new Map<string, Node | CellError>();
  const visiting = new Set<string>();
  const hasSheet = (s: string) => Object.prototype.hasOwnProperty.call(sheets, s);
  const get = (sheet: string, ref: string): Value => {
    const key = `${sheet}!${ref}`;
    if (out.has(key)) return out.get(key)!;
    const cell = sheets[sheet]?.[ref];
    if (!cell) return null;
    if (cell.f === undefined) {
      out.set(key, cell.v ?? null);
      return cell.v ?? null;
    }
    if (visiting.has(key)) return new CellError("#CIRC!");
    let node = parsed.get(key);
    if (!node) {
      try {
        node = parse(cell.f);
      } catch {
        node = new CellError("#ERROR!");
      }
      parsed.set(key, node);
    }
    if (node instanceof CellError) {
      out.set(key, node);
      return node;
    }
    visiting.add(key);
    let v = evaluate(node, { get, sheet, hasSheet });
    visiting.delete(key);
    // A cell that read itself (directly or through others) is circular.
    if (v instanceof CellError && v.code === "#CIRC!") v = new CellError("#CIRC!");
    out.set(key, v);
    return v;
  };
  for (const [s, cells] of Object.entries(sheets)) for (const ref of Object.keys(cells)) get(s, ref);
  return out;
}

/** What a cell shows for a computed value. */
export function display(v: Value): string {
  if (v instanceof CellError) return v.code;
  return text(v);
}
