// SPDX-License-Identifier: Apache-2.0
import type { Json } from "../base/canonical";
import type { Observables } from "../catalogue/observables";
import type { PivotManifest } from "../catalogue/registry";
import type { Bound } from "../connectors";
import { placeholders } from "../connectors/placeholders";
import type { Observable } from "../types";

export class PivotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PivotError";
  }
}

/**
 * The pivot's query template with the value to bind. Throws PivotError unless the value is of the pivot's `from` type. A profile pivot
 * whose query has no {value} binds nothing: the value (its source's id) only says which source it profiles.
 */
export function bindPivot(pivot: PivotManifest, value: string, observables: Observables): { text: string; bound: Bound } {
  if (!observables.matches(pivot.from, value)) throw new PivotError(`pivot ${pivot.id} takes a ${pivot.from}; the value given is not one`);
  if (pivot.profile === true && !placeholders(pivot.query).includes("value")) return { text: pivot.query, bound: {} };
  return { text: pivot.query, bound: { value } };
}

/** The distinct types one lookup of the pivot reaches: its `to` and every type it yields, sorted. Extract rules do not count. */
export function reachOf(p: Pick<PivotManifest, "to" | "yields">): string[] {
  return [...new Set([p.to, ...Object.values(p.yields)])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The result's columns the pivot's `yields` types, in the result's order, read for the types `want` allows. */
function readYields(pivot: PivotManifest, columns: string[], rows: Json[][], observables: Observables, want: (type: string) => boolean): Observable[] {
  const named = columns.map((c, i) => ({ c, i })).filter(({ c }) => Object.hasOwn(pivot.yields, c) && want(pivot.yields[c]!));
  const seen = new Set<string>();
  const out: Observable[] = [];
  for (const row of rows) {
    for (const { c, i } of named) {
      const v = row[i];
      const type = pivot.yields[c]!;
      if (typeof v !== "string" || seen.has(`${type}\u0000${v}`) || !observables.matches(type, v)) continue;
      seen.add(`${type}\u0000${v}`);
      out.push({ type, value: v });
    }
  }
  return out;
}

/** Distinct values of every typed yield in a finished result, each with its own type: what a route walker may start the next hop from. */
export function yieldedAll(pivot: PivotManifest, columns: string[], rows: Json[][], observables: Observables): Observable[] {
  return readYields(pivot, columns, rows, observables, () => true);
}

/**
 * Distinct values of the pivot's `to` type in a finished result. Only the columns the pivot's `yields` maps to that type are read
 * (the registry refuses a pivot with none). Nulls, non-strings and values that fail the type's pattern are dropped.
 */
export function yielded(pivot: PivotManifest, columns: string[], rows: Json[][], observables: Observables): Observable[] {
  return readYields(pivot, columns, rows, observables, (type) => type === pivot.to);
}
