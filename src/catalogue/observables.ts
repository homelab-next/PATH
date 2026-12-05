// SPDX-License-Identifier: Apache-2.0
import type { Json } from "../base/canonical";

/** An observable type. `recognise: false` (present only when stated) keeps a value from ever being recognised as one: it still matches. */
export interface ObservableType {
  id: string; title: string; pattern: string; recognise?: false;
  /** How a value of the type is written canonically, in a line; present only when stated. */
  normalise?: string;
  /** STIX 2.1 object names the type maps to (`[]`: none fits); present only when stated. */
  stix?: string[];
  tags?: string[];
}

/** Longest string tested against a type; anything longer matches no type. */
export const MAX_VALUE_LENGTH = 512;

const QUANTIFIER = /^(?:[+*]|\{\d+(?:,\d*)?\})/;

/**
 * True when a pattern has a quantified group whose body holds an unbounded quantifier (+, *, {n,}) or an
 * alternation: the shapes that make a backtracking matcher take exponential time. A conservative scan, not a parser.
 */
export function hasNestedQuantifier(pattern: string): boolean {
  const stack: { unbounded: boolean; alt: boolean }[] = [{ unbounded: false, alt: false }];
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    const top = stack[stack.length - 1]!;
    if (c === "\\") {
      i++;
    } else if (c === "[") {
      for (i++; i < pattern.length && pattern[i] !== "]"; i++) if (pattern[i] === "\\") i++;
    } else if (c === "(") {
      stack.push({ unbounded: false, alt: false });
    } else if (c === "|") {
      top.alt = true;
    } else if (c === "+" || c === "*") {
      top.unbounded = true;
    } else if (c === "{") {
      const q = QUANTIFIER.exec(pattern.slice(i));
      if (q !== null && /,\}$/.test(q[0])) top.unbounded = true;
    } else if (c === ")" && stack.length > 1) {
      const group = stack.pop()!;
      const parent = stack[stack.length - 1]!;
      const q = QUANTIFIER.exec(pattern.slice(i + 1));
      if (q !== null && (group.unbounded || group.alt)) return true;
      parent.unbounded ||= group.unbounded || (q !== null && /^(?:[+*]|\{\d+,\})$/.test(q[0]));
      parent.alt ||= group.alt;
    }
  }
  return false;
}

/** The largest `m` of `{n,m}` that does not count as unbounded. */
const WIDE_REPEAT = 255;

/**
 * True when a pattern has more than one unbounded repeat (+, *, {n,}, or {n,m} with m over 255) outside character classes: two of
 * them can share the same text in many ways, so a match that fails takes time that grows with a power of the text's length. A
 * conservative count, not a parser: two that cannot overlap are counted too. Bounded repeats and optional items are not counted.
 */
export function hasManyUnbounded(pattern: string): boolean {
  let count = 0;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "\\") {
      i++;
    } else if (c === "[") {
      for (i++; i < pattern.length && pattern[i] !== "]"; i++) if (pattern[i] === "\\") i++;
    } else if (c === "+" || c === "*") {
      count++;
    } else if (c === "{") {
      const q = /^\{\d+,(\d*)\}/.exec(pattern.slice(i));
      if (q !== null && (q[1] === "" || Number(q[1]) > WIDE_REPEAT)) count++;
    }
  }
  return count > 1;
}

/** What a refusal says of a pattern hasManyUnbounded refuses. */
export const MANY_UNBOUNDED = "it has more than one unbounded repeat (+, *, {n,}, or {n,m} with m over 255), which can take a long time on text that does not match; bound all but one, as in {1,64}";

/** Compiles a type's pattern so that it must match the whole string, whatever anchors it has. Throws on an invalid or catastrophic pattern. */
export function compileType(pattern: string): RegExp {
  if (hasNestedQuantifier(pattern)) throw new Error("pattern has a quantified group that repeats a repeat or an alternation, which can take exponential time");
  if (hasManyUnbounded(pattern)) throw new Error(MANY_UNBOUNDED);
  return new RegExp(`^(?:${pattern})$`);
}

export class Observables {
  private readonly compiled: { id: string; re: RegExp; recognise: boolean }[];

  constructor(types: ObservableType[]) {
    this.compiled = types.map(t => ({ id: t.id, re: compileType(t.pattern), recognise: t.recognise !== false }));
  }

  /** The id of the first type whose pattern matches the whole value, or null. Only strings can match. */
  recognise(value: unknown): string | null {
    if (typeof value !== "string" || value.length > MAX_VALUE_LENGTH) return null;
    for (const t of this.compiled) if (t.recognise && t.re.test(value)) return t.id;
    return null;
  }

  matches(type: string, value: string): boolean {
    const t = this.compiled.find(c => c.id === type);
    return t !== undefined && typeof value === "string" && value.length <= MAX_VALUE_LENGTH && t.re.test(value);
  }

  /** Per column: its hint if one is given, else the type recognised for more than half of the column's non-null strings, else null. */
  columnTypes(columns: string[], hints: Record<string, string | null>, rows: Json[][]): (string | null)[] {
    return columns.map((name, i) => {
      const hint = Object.hasOwn(hints, name) ? hints[name] : null;
      if (hint !== null && hint !== undefined) return hint;
      const counts = new Map<string, number>();
      let strings = 0;
      for (const row of rows) {
        const v = row[i];
        if (typeof v !== "string") continue;
        strings++;
        const t = this.recognise(v);
        if (t !== null) counts.set(t, (counts.get(t) ?? 0) + 1);
      }
      for (const [t, n] of counts) if (n * 2 > strings) return t;
      return null;
    });
  }
}
