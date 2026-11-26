// SPDX-License-Identifier: Apache-2.0
// What an answer proves: the two rules the workbench's runner applies to every result.
import type { InventoryManifest } from "../catalogue/inventories";
import type { PivotManifest } from "../catalogue/manifests";
import type { Coverage, EmptyMeans } from "../types";

/**
 * What an empty answer means, or null when there are rows. Proven negative only when the pivot says an empty answer is one,
 * the inventory it asks (if any) is declared complete, and the source reports full coverage; else not seen.
 */
export function emptyMeans(pivot: Pick<PivotManifest, "empty_means"> | null, inventory: Pick<InventoryManifest, "complete"> | null, coverage: Coverage, rows: number): EmptyMeans | null {
  const proves = pivot?.empty_means === "proven-negative" && (inventory === null || inventory.complete);
  return rows > 0 ? null : proves && coverage.kind === "full" ? "proven-negative" : "not-seen";
}

/**
 * The card's one-line reading. For a pivot that asks an inventory it says what the answer proves: in the list, absent from a complete
 * list, or not seen in one that is not declared complete. An empty answer from a complete list that is not a proven negative (partial
 * coverage) says not seen, and the partial suffix says why.
 */
export function readingOf(rows: number, coverage: Coverage, empty: EmptyMeans | null, inv: InventoryManifest | null): string {
  let body = rows === 0 ? (empty === "proven-negative" ? "No rows · proven negative" : "No rows · not seen (not proof of absence)") : `${rows} rows`;
  if (inv !== null) {
    if (rows > 0) body += ` · in ${inv.title}`;
    else if (empty === "proven-negative") body += ` · not in ${inv.title}, which is complete for ${inv.scope}`;
    else if (!inv.complete) body += ` · ${inv.title} is not declared complete`;
  }
  if (coverage.kind === "partial") body += ` · partial: ${coverage.reason}${coverage.detail ? ` (${coverage.detail})` : ""}`;
  return body;
}
