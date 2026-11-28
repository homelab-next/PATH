// SPDX-License-Identifier: Apache-2.0
// What a statement on the fake lake would scan and cost: pure functions of the statement, the request's window,
// the lake's table and partition lists and the source's pricing. No file, no clock, no network.
import { escapeRe, stripForAnalysis, tablePattern } from "../guard/sqlguard";
import type { TimeWindow } from "../types";
import type { LakeCatalog } from "../synth/format";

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
const ESTIMATE_RE = new RegExp(`^\\s*${escapeRe(ESTIMATE_PREFIX.trim()).replace(/ /g, "\\s*")}\\s`, "i");

export function pricingOf(cost: { per_tb?: number; per_lookup?: number }): Pricing {
  return { per_tb: cost.per_tb ?? FAKEATHENA_USD_PER_TB, per_lookup: cost.per_lookup ?? null };
}

/** The first and last day (`YYYY-MM-DD`, both included) the window touches, or null when an end is open. */
function windowDays(window: TimeWindow): { first: string; last: string } | null {
  if (window.from === null || window.to === null) return null;
  const end = Date.parse(window.to);
  if (Number.isNaN(end)) return null;
  return { first: window.from.slice(0, 10), last: new Date(end - 1).toISOString().slice(0, 10) };
}

/** What the statement would scan and cost. `sql` is the request's text (placeholders left in); pure. */
export function scanOf(sql: string, window: TimeWindow, catalog: Pick<LakeCatalog, "tables" | "partitions">, pricing: Pricing): Scan {
  const s = stripForAnalysis(sql);
  const star = SELECT_STAR.test(s);
  const days = windowDays(window);
  let bytesScanned = 0;
  let partitions = 0;
  for (const t of catalog.tables) {
    if (!tablePattern(t.name).test(s)) continue;
    const named = star ? t.columns.length
      : t.columns.filter((c) => new RegExp(`(?<![\\w$])${escapeRe(c.toLowerCase())}(?![\\w$])`).test(s)).length;
    let tableBytes = 0;
    for (const p of catalog.partitions) {
      if (p.table !== t.name) continue;
      if (t.partitioned && days !== null && (p.dt < days.first || p.dt > days.last)) continue;
      tableBytes += p.bytes;
      partitions += 1;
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
