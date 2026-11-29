// SPDX-License-Identifier: Apache-2.0
// What a statement on the fake lake would scan and cost: pure functions of the statement, the request's window,
// the lake's table and partition lists and the source's pricing. No file, no clock, no network.
import { escapeRe, stripForAnalysis, tablePattern } from "../guard/sqlguard";
import type { TimeWindow } from "../types";
import type { LakeCatalog } from "../synth/format";
import { PLACEHOLDER } from "./placeholders";

export const FAKEATHENA_USD_PER_TB = 5;
export const TB = 1_000_000_000_000;
export const MIN_BILLED_BYTES = 10_000_000;
export const ESTIMATE_PREFIX = "EXPLAIN (TYPE IO, FORMAT JSON) ";

export interface Pricing { per_tb: number; per_lookup: number | null }
export interface Scan { bytes_scanned: number; billed_bytes: number; partitions: number; usd: number }

// Copied from SELECT_STAR in src/guard/sqlguard.ts, which exports none of it (and is not edited): `select *`, `, *` or `t.*`.
const SELECT_STAR = /(?:\b(?:select|distinct|all)\s+|,\s*)\*(?=\s*(?:,|from\b|$))|[\w$]\.\*/;
const META_NAMES = ["_lake_meta", "_lake_tables", "_lake_partitions"] as const;
const SYSTEM_NAME = /(?<![\w$])(?:sqlite|pragma)_\w+/;
const SYSTEM_QUOTED = /^(?:_lake_|sqlite_|pragma_)/;
// a comment (skipped), a string literal, or a quoted name in any of SQLite's three spellings
const QUOTED = /--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|'((?:[^']|'')*)'|"((?:[^"]|"")*)"|`((?:[^`]|``)*)`|\[([^\]]*)\]/g;
const TABLE_PLACE = /\b(?:from|join)\s*$/i;
const ESTIMATE_RE = new RegExp(`^\\s*${escapeRe(ESTIMATE_PREFIX.trim()).replace(/ /g, "\\s*")}\\s`, "i");

export function pricingOf(cost: { per_tb?: number; per_lookup?: number }): Pricing {
  return { per_tb: cost.per_tb ?? FAKEATHENA_USD_PER_TB, per_lookup: cost.per_lookup ?? null };
}

/** The first and last day (`YYYY-MM-DD`, both included) the window touches, or null when an end is open. */
function windowDays(window: TimeWindow): { first: string; last: string } | null {
  if (window.from === null || window.to === null) return null;
  // both ends to their UTC day, whatever offset they are written with
  const start = Date.parse(window.from);
  const end = Date.parse(window.to);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return { first: new Date(start).toISOString().slice(0, 10), last: new Date(end - 1).toISOString().slice(0, 10) };
}

/** A plain name, the only thing a double-quoted text can be as an identifier. */
const PLAIN_NAME = /^[A-Za-z_][\w$]*$/;
/**
 * The statement with every double-quoted text that cannot be a name (`"$.id"`, which SQLite reads as a string) written as an empty
 * string literal, so the words inside it are not billed as columns. Single-quoted literals are emptied by stripForAnalysis already.
 */
function textOnlyStrings(sql: string): string {
  return sql.replace(QUOTED, (m, _single: string | undefined, double: string | undefined) => (double !== undefined && !PLAIN_NAME.test(double.replace(/""/g, '"')) ? "''" : m));
}

/**
 * What the statement would scan and cost. `sql` is the request's text (placeholders left in, and not counted as columns); `opened` the
 * tables its plan opens (planTables), each priced whether or not the text names it, so the bill never undercounts a table it reads. Pure.
 */
export function scanOf(sql: string, window: TimeWindow, catalog: Pick<LakeCatalog, "tables" | "partitions">, pricing: Pricing, opened: readonly string[] = []): Scan {
  const s = stripForAnalysis(textOnlyStrings(sql.replace(PLACEHOLDER, " null ")));
  const star = SELECT_STAR.test(s);
  const days = windowDays(window);
  let bytesScanned = 0;
  let partitions = 0;
  for (const t of catalog.tables) {
    if (!opened.includes(t.name) && !tablePattern(t.name).test(s)) continue;
    const named = star ? t.columns.length
      : t.columns.filter((c) => new RegExp(`(?<![\\w$])${escapeRe(c.toLowerCase())}(?![\\w$])`).test(s)).length;
    let tableBytes = 0;
    for (const p of catalog.partitions) {
      if (p.table !== t.name) continue;
      if (t.partitioned && days !== null && (p.dt < days.first || p.dt > days.last)) continue;
      tableBytes += p.bytes;
      partitions += 1;
    }
    if (t.widths !== undefined && t.widths.length === t.columns.length && t.widths.length > 0) {
      // format 2: the share is the named columns' widths over the row's (at least the narrowest column's), so a wide JSON column costs what it weighs
      const total = t.widths.reduce((a, w) => a + w, 0);
      const namedWidth = star ? total
        : t.columns.reduce((a, c, i) => a + (new RegExp(`(?<![\\w$])${escapeRe(c.toLowerCase())}(?![\\w$])`).test(s) ? t.widths![i]! : 0), 0);
      const share = Math.min(Math.max(namedWidth, Math.min(...t.widths)), total);
      bytesScanned += total === 0 ? 0 : Math.ceil(tableBytes * share / total);
      continue;
    }
    const all = Math.max(t.columns.length, 1);
    bytesScanned += Math.ceil(tableBytes * Math.min(Math.max(named, 1), all) / all);
  }
  const billed = Math.max(bytesScanned, MIN_BILLED_BYTES);
  const usd = pricing.per_lookup !== null ? pricing.per_lookup : Math.round(billed * pricing.per_tb / TB * 1e6) / 1e6;
  return { bytes_scanned: bytesScanned, billed_bytes: billed, partitions, usd };
}

/** Why the statement may not run for a source whose tables are `own`; null when it may. */
export function tableProblem(sql: string, source: string, own: readonly string[], catalog: Pick<LakeCatalog, "tables">): string | null {
  for (const m of sql.matchAll(QUOTED)) {
    const literal = m[1] !== undefined;
    const body = m[1] ?? m[2] ?? m[3] ?? m[4];
    if (body === undefined) continue; // a comment
    const name = body.replace(/''|""|``/g, (q) => q[0]!).toLowerCase();
    if (SYSTEM_QUOTED.test(name)) return "this source's queries name only its own tables";
    // a string literal is a table only where a table stands; a value that is a table's name is a value
    if (literal && !TABLE_PLACE.test(sql.slice(0, m.index))) continue;
    const other = catalog.tables.find((t) => t.name === name && !own.includes(t.name));
    if (other !== undefined) return `table ${other.name} is not one of source ${source}'s tables`;
  }
  const s = stripForAnalysis(sql);
  if (META_NAMES.some((m) => tablePattern(m).test(s)) || SYSTEM_NAME.test(s)) return "this source's queries name only its own tables";
  for (const t of catalog.tables) {
    if (!own.includes(t.name) && tablePattern(t.name).test(s)) return `table ${t.name} is not one of source ${source}'s tables`;
  }
  return null;
}

/** True when the request's text is this connector's own estimate of another. */
export function isEstimate(text: string): boolean {
  return ESTIMATE_RE.test(text);
}
