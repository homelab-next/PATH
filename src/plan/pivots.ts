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

/**
 * Distinct values of the pivot's `to` type in a finished result. Only the columns the pivot's `yields` maps to that type are read
 * (the registry refuses a pivot with none). Nulls, non-strings and values that fail the type's pattern are dropped.
 */
export function yielded(pivot: PivotManifest, columns: string[], rows: Json[][], observables: Observables): Observable[] {
  const named = columns.map((c, i) => ({ c, i })).filter(({ c }) => Object.hasOwn(pivot.yields, c) && pivot.yields[c] === pivot.to);
  const cols = named.map((x) => x.i);
  const seen = new Set<string>();
  const out: Observable[] = [];
  for (const row of rows) {
    for (const i of cols) {
      const v = row[i];
      if (typeof v !== "string" || seen.has(v) || !observables.matches(pivot.to, v)) continue;
      seen.add(v);
      out.push({ type: pivot.to, value: v });
    }
  }
  return out;
}
