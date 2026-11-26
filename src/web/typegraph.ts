// SPDX-License-Identifier: Apache-2.0
// The catalogue as a graph of types: a node per type, an edge per ordered pair of types that some pivot joins. Pure.
import type { Catalogue } from "../catalogue/views";
import type { Goal, PlannedRoute, Start } from "../plan/search";
import type { LayoutEdge, LayoutModel, LayoutNode } from "./graphlayout";

export interface TypeGraph extends LayoutModel {
  /** `pivots`: every pivot that takes the type, including one that returns to it. */
  nodes: (LayoutNode & { pivots: string[] })[];
  edges: (LayoutEdge & { pivots: string[] })[];
  /** The types some goal asks for (an inventory goal: the types its pivots arrive at). */
  goals: string[];
  /** The keys of the edges the route's hops walk. */
  onRoute: string[];
}

export const edgeKey = (from: string, to: string): string => JSON.stringify([from, to]);

/** A node per type (key and value are the type's id and title; starting when a start has that type); an edge per ordered pair of types that some pivot joins. */
export function typeGraph(catalogue: Catalogue, starts: Start[], goals: Goal[], route: PlannedRoute | null): TypeGraph {
  const startTypes = new Set(starts.map((s) => s.type));
  const nodes = catalogue.types.map((t) => ({
    key: t.id, type: t.id, value: t.title, starting: startTypes.has(t.id),
    pivots: catalogue.pivots.filter((p) => p.from === t.id).map((p) => p.id).sort(),
  }));
  const known = new Set(nodes.map((n) => n.key));
  const joined = new Map<string, { from: string; to: string; pivots: string[] }>();
  for (const p of catalogue.pivots) {
    if (p.from === p.to || !known.has(p.from) || !known.has(p.to)) continue;
    const key = edgeKey(p.from, p.to);
    const e = joined.get(key) ?? { from: p.from, to: p.to, pivots: [] };
    e.pivots.push(p.id);
    joined.set(key, e);
  }
  const edges = [...joined].map(([key, e]) => ({ key, from: e.from, to: e.to, pivots: e.pivots.sort() }));
  const goalTypes: string[] = [];
  for (const g of goals) {
    const types = g.kind === "type" ? [g.type] : catalogue.pivots.filter((p) => p.inventory === g.inventory).map((p) => p.to);
    for (const t of types) if (known.has(t) && !goalTypes.includes(t)) goalTypes.push(t);
  }
  return { nodes, edges, goals: goalTypes, onRoute: route === null ? [] : route.hops.map((h) => edgeKey(h.from, h.to)) };
}
