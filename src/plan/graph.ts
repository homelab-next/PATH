// SPDX-License-Identifier: Apache-2.0
// The explorer graph (explorer v2): everything the page draws, in one value. Types with their metadata and columns, the columns, the
// sources, and every non-profile pivot with its grade, cost class and gate. Pure: it reads the registry only.
import type { Registry } from "../catalogue/registry";
import { columnNotes, columnsByType, columnsOf, pivotColumns } from "./columns";
import type { ExplorerGraph, ExplorerPivot, ExplorerSource, ExplorerType } from "./explorer-types";
import { costClassOf, gateOf, gradeOf, paidSource, weightOf } from "./grade";
import { reachOf } from "./explore";

const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (xs: readonly string[] | undefined): string[] => [...new Set(xs ?? [])].sort(byCode);

/** The graph of a registry. Free text of an untrusted root (a type's normalise rule, a column's meaning) is withheld, as the catalogue withholds text. */
export function explorerGraph(registry: Registry): ExplorerGraph {
  const columns = columnsOf(registry);
  const byType = columnsByType(columns);
  const types: ExplorerType[] = registry.types().map((t) => {
    const root = registry.get("type", t.id);
    const trusted = root !== null && registry.rootOf(root.dir)?.trusted === true;
    return { id: t.id, title: t.title, normalise: trusted ? (t.normalise ?? "") : "", stix: sorted(t.stix), tags: sorted(t.tags), columns: byType[t.id] ?? [] };
  }).sort((a, b) => byCode(a.id, b.id));

  const sources: ExplorerSource[] = registry.sources().map((s) => ({
    id: s.id, title: s.title, confirmed: s.confirmed, where: s.where, columns: columns.filter((c) => c.source === s.id).map((c) => c.key).sort(byCode),
  })).sort((a, b) => byCode(a.id, b.id));

  const pivots: ExplorerPivot[] = [];
  for (const p of registry.pivots()) {
    const s = registry.source(p.source);
    if (p.profile === true || s === null) continue;
    const { evidence, basis } = gradeOf(registry, p);
    const weight = weightOf(registry, p);
    const cost = costClassOf(weight);
    const c = pivotColumns(registry, p);
    pivots.push({
      id: p.id, title: p.title, hash: p.hash, from: p.from, to: p.to, source: p.source, inventory: p.inventory,
      reaches: reachOf(p), in_columns: c.in, out_columns: c.out, evidence, evidence_basis: basis, cost_class: cost, weight, unit: s.cost.unit,
      gate: gateOf(cost, s.confirmed, paidSource(s)), confirmed: s.confirmed, needs_window: p.needs_window,
    });
  }
  pivots.sort((a, b) => byCode(a.id, b.id));
  return { format: "path-graph", version: 1, types, columns, sources, pivots, notes: columnNotes(registry) };
}
