// SPDX-License-Identifier: Apache-2.0
// Columns for explorer v2: every column has a key, `source.table.column`; every pivot has the columns it reads (`in`, from the text of its
// query, a heuristic as `selectsByName` is: R7) and the columns it yields (`out`, with a derived column for a computed result: R22).
// Pure: it reads the registry only.
import { escapeRe } from "../guard/sqlguard";
import { selectsByName } from "../catalogue/manifests";
import type { FieldManifest, PivotManifest, SourceManifest } from "../catalogue/manifests";
import type { Registry } from "../catalogue/registry";
import type { ExplorerColumn } from "./explorer-types";

const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const columnKey = (source: string, table: string, column: string): string => `${source}.${table}.${column}`;

/** Splits a key at its first two dots, so a column name may hold dots (`dst_endpoint.ip`). Null when there are fewer than two. */
export function parseColumnKey(key: string): { source: string; table: string; column: string } | null {
  const a = key.indexOf(".");
  const b = a < 0 ? -1 : key.indexOf(".", a + 1);
  if (a <= 0 || b < 0 || b === a + 1 || b === key.length - 1) return null;
  return { source: key.slice(0, a), table: key.slice(a + 1, b), column: key.slice(b + 1) };
}

/** A table, or an http endpoint, as the columns see it. */
interface Unit { name: string; fields: FieldManifest[] }
const unitsOf = (s: SourceManifest): Unit[] =>
  s.connector === "http" ? s.endpoints.map((e) => ({ name: e.name, fields: e.fields })) : s.tables.map((t) => ({ name: t.name, fields: t.columns }));
const keyed = (s: SourceManifest, u: Unit): boolean => !s.id.includes(".") && !u.name.includes(".");

/** The units a pivot's query reads: tables named as words in it, in source order (an http source: the endpoint it names). */
function readBy(s: SourceManifest, p: Pick<PivotManifest, "query">): Unit[] {
  const units = unitsOf(s);
  if (s.connector === "http") return units.filter((u) => u.name === p.query);
  const words = new Set(p.query.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? []);
  return units.filter((u) => words.has(u.name.toLowerCase()));
}

const stripQuotes = (t: string): string => t.replace(/^"(.*)"$/, "$1");
/** The column of a unit named by an identifier as the query writes it: exact, then without a table prefix, then in lower case. */
function columnNamed(units: Unit[], ident: string): { unit: Unit; field: FieldManifest } | null {
  const id = stripQuotes(ident);
  const tries = [id, id.slice(id.lastIndexOf(".") + 1)];
  for (const t of tries) {
    for (const u of units) {
      const f = u.fields.find((x) => x.name === t) ?? u.fields.find((x) => x.name.toLowerCase() === t.toLowerCase());
      if (f !== undefined) return { unit: u, field: f };
    }
  }
  return null;
}

const IDENT = /"[^"]+"|[A-Za-z_][\w.]*/g;
/** The first identifier in `text`, outside string literals, that is a column of the units. */
function firstColumnIn(units: Unit[], text: string): { unit: Unit; field: FieldManifest } | null {
  for (const m of text.replace(/'(?:[^']|'')*'/g, " ").matchAll(IDENT)) {
    const c = columnNamed(units, m[0]);
    if (c !== null) return c;
  }
  return null;
}

/** The text between the parenthesis that closes `text` and its opening one (text ends with `)`), or null. */
function lastGroup(text: string): string | null {
  let depth = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    const c = text[i];
    if (c === ")") depth++;
    else if (c === "(" && --depth === 0) return text.slice(i + 1, text.length - 1);
  }
  return null;
}

/** The column a `{value}` placeholder at `at` is compared with (R7), or null. */
function comparedWith(units: Unit[], query: string, at: number): { unit: Unit; field: FieldManifest } | null {
  const after = query.slice(at + "{value}".length);
  const inList = /^\s*in\s*\(/i.exec(after);
  if (inList !== null) {
    const body = lastGroupFrom(after.slice(inList[0].length - 1));
    return body === null ? null : firstColumnIn(units, body);
  }
  let before = query.slice(0, at).replace(/\s+$/, "");
  before = before.replace(/(?:lower|upper|trim)\($/i, "").replace(/\s+$/, "").replace(/=$/, "").replace(/\s+$/, "");
  if (before.endsWith(")")) {
    const body = lastGroup(before);
    return body === null ? null : firstColumnIn(units, body);
  }
  const tail = /("[^"]+"|[A-Za-z_][\w.]*)$/.exec(before);
  return tail === null ? null : columnNamed(units, tail[1]!);
}
/** The text inside the parentheses that open at the start of `text`. */
function lastGroupFrom(text: string): string | null {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(1, i);
  }
  return null;
}

/** What a pivot reads and yields. `derived` are the yields columns no declared column stands for (computed, or renamed from an expression). */
export function pivotColumns(registry: Registry, p: PivotManifest): { in: string[]; out: string[]; derived: ExplorerColumn[] } {
  const s = registry.source(p.source);
  if (s === null) return { in: [], out: [], derived: [] };
  const read = readBy(s, p);
  const key = (u: Unit, col: string): string | null => (keyed(s, u) ? columnKey(s.id, u.name, col) : null);

  const ins = new Set<string>();
  for (const m of p.query.matchAll(/\{value\}/g)) {
    const c = comparedWith(read, p.query, m.index!);
    const k = c === null ? null : key(c.unit, c.field.name);
    if (k !== null) ins.add(k);
  }
  if (ins.size === 0) {
    for (const u of read) for (const f of u.fields) if (f.type === p.from) { const k = key(u, f.name); if (k !== null) ins.add(k); }
  }
  if (ins.size === 0) {
    // no column has the from-type: the column the text mentions last before the first {value}, outside string literals
    const at = p.query.indexOf("{value}");
    if (at >= 0) {
      let before = p.query.slice(0, at).replace(/'(?:[^']|'')*'/g, " ");
      const open = before.lastIndexOf("'");
      if (open >= 0) before = before.slice(0, open);
      let last: { unit: Unit; field: FieldManifest } | null = null;
      for (const m of before.matchAll(IDENT)) last = columnNamed(read, m[0]) ?? last;
      const k = last === null ? null : key(last.unit, last.field.name);
      if (k !== null) ins.add(k);
    }
  }

  const select = /^\s*select\s+([\s\S]*?)\s+from\s/i.exec(p.query)?.[1] ?? p.query;
  const outs = new Set<string>();
  const derived: ExplorerColumn[] = [];
  const home = read[0] ?? unitsOf(s)[0];
  for (const k of Object.keys(p.yields)) {
    const named = read.find((u) => u.fields.some((f) => f.name === k && selectsByName(s, p.query, k)));
    let target: { unit: Unit; column: string } | null = named === undefined ? null : { unit: named, column: k };
    if (target === null) {
      const re = new RegExp(`([A-Za-z_][\\w.]*)\\s+as\\s+"?${escapeRe(k)}"?(?![\\w])`, "i");
      const x = re.exec(select)?.[1];
      const c = x === undefined ? null : columnNamed(read, x);
      if (c !== null) target = { unit: c.unit, column: c.field.name };
    }
    if (target !== null) {
      const ok = key(target.unit, target.column);
      if (ok !== null) outs.add(ok);
    } else if (home !== undefined) {
      const dk = key(home, k);
      if (dk === null) continue;
      outs.add(dk);
      derived.push({ key: dk, source: s.id, table: home.name, column: k, type: p.yields[k] ?? null, derived: true, via: p.id, meaning: "" });
    }
  }
  return { in: [...ins].sort(byCode), out: [...outs].sort(byCode), derived: derived.sort((a, b) => byCode(a.key, b.key)) };
}

const trusted = (registry: Registry, s: SourceManifest): boolean => registry.rootOf(s.dir)?.trusted === true;

/** Every declared column and every derived column, one per key (the least pivot id is `via`), sorted by key. */
export function columnsOf(registry: Registry): ExplorerColumn[] {
  const out = new Map<string, ExplorerColumn>();
  for (const s of registry.sources()) {
    const ok = trusted(registry, s);
    for (const u of unitsOf(s)) {
      if (!keyed(s, u)) continue;
      for (const f of u.fields) {
        const key = columnKey(s.id, u.name, f.name);
        out.set(key, {
          key, source: s.id, table: u.name, column: f.name, type: f.type, derived: false, via: null, meaning: ok ? f.meaning : "",
          ...(ok && f.native !== undefined ? { native: f.native } : {}),
        });
      }
    }
  }
  for (const p of [...registry.pivots()].sort((a, b) => byCode(a.id, b.id))) {
    for (const d of pivotColumns(registry, p).derived) if (!out.has(d.key)) out.set(d.key, d);
  }
  return [...out.values()].sort((a, b) => byCode(a.key, b.key));
}

/** A type's columns: the keys of the columns whose type it is, sorted. */
export function columnsByType(columns: readonly ExplorerColumn[]): Record<string, string[]> {
  const by: Record<string, string[]> = {};
  for (const c of columns) if (c.type !== null) (by[c.type] ??= []).push(c.key);
  for (const k of Object.keys(by)) by[k]!.sort(byCode);
  return by;
}

/** One sentence per source and table whose id holds a dot: its columns have no key. */
export function columnNotes(registry: Registry): string[] {
  const notes: string[] = [];
  for (const s of registry.sources()) {
    for (const u of unitsOf(s)) if (!keyed(s, u)) notes.push(`the columns of ${s.id}.${u.name} have no key: a source or table id holds a dot`);
  }
  return notes.sort(byCode);
}
