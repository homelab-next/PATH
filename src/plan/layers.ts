// SPDX-License-Identifier: Apache-2.0
// The Layers view's rings out from the starts (explorer v2, R20): layer 0 the starts, layer n the types first reached in n hops by
// the pivots the filters allow. Pure over an ExplorerGraph; it imports only types and the constants, so the page may bundle it.
import { COST_CLASSES, GRADES } from "./explorer-types";
import type { ExploreFilters, ExplorerGraph, NodeRef } from "./explorer-types";

const MAX_LAYER = 6;
const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * `layer` holds node keys (`type:<id>`, `column:<key>`, `source:<id>`) in code-unit order; a node no allowed hop reaches is absent.
 * A column's layer is its type's (a column start: 0); a source's is the least of its columns'. `max` is the largest layer present.
 */
export function layersOf(
  graph: ExplorerGraph, starts: NodeRef[], filters: Required<ExploreFilters>, allowUnconfirmed: boolean,
): { layer: Record<string, number>; max: number } {
  const typeLayer = new Map<string, number>();
  const columnLayer = new Map<string, number>();
  const known = new Map(graph.columns.map((c) => [c.key, c]));
  for (const s of starts) {
    if (s.kind === "type") typeLayer.set(s.type, 0);
    else {
      const c = known.get(s.column);
      if (c === undefined) continue;
      columnLayer.set(c.key, 0);
      if (c.type !== null) typeLayer.set(c.type, 0);
    }
  }
  const allowed = graph.pivots.filter((p) =>
    COST_CLASSES.indexOf(p.cost_class) <= COST_CLASSES.indexOf(filters.max_cost) &&
    GRADES.indexOf(p.evidence) <= GRADES.indexOf(filters.min_evidence) && (p.confirmed || allowUnconfirmed));
  for (let depth = 1; depth <= MAX_LAYER; depth++) {
    const fresh: string[] = [];
    for (const p of allowed) {
      if (typeLayer.get(p.from) !== depth - 1) continue;
      for (const t of p.reaches) if (!typeLayer.has(t) && !fresh.includes(t)) fresh.push(t);
    }
    if (fresh.length === 0) break;
    for (const t of fresh) typeLayer.set(t, depth);
  }

  const nodes = new Map<string, number>();
  for (const [t, n] of typeLayer) nodes.set(`type:${t}`, n);
  const colLayer = new Map<string, number>();
  for (const c of graph.columns) {
    const n = columnLayer.get(c.key) ?? (c.type === null ? undefined : typeLayer.get(c.type));
    if (n === undefined) continue;
    colLayer.set(c.key, n);
    nodes.set(`column:${c.key}`, n);
  }
  for (const s of graph.sources) {
    const ns = s.columns.map((k) => colLayer.get(k)).filter((n): n is number => n !== undefined);
    if (ns.length > 0) nodes.set(`source:${s.id}`, Math.min(...ns));
  }
  const layer: Record<string, number> = {};
  for (const k of [...nodes.keys()].sort(byCode)) layer[k] = nodes.get(k)!;
  return { layer, max: Math.max(0, ...nodes.values()) };
}
