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

/** A type graph that also shows same-row reach: an `also` edge from a pivot's from-type to each type its row yields beside its `to`. */
export interface ReachGraph extends TypeGraph {
  /** `reached`: a start type or a type a taken hop reached. */
  nodes: (LayoutNode & { pivots: string[]; reached: boolean })[];
  /** `also`: no pivot goes there by its `to`; some pivot's row yields it. */
  edges: (LayoutEdge & { pivots: string[]; also: boolean })[];
}

/** A hop as the graph needs it: an explore hop lists every type its row reaches; a hop with no `reaches` reaches its `to`. */
export interface ReachHop { from: string; to: string; reaches?: readonly string[] }

/** `typeGraph`, plus an `also` edge for each yields type that is not the pivot's `to` (read from `catalogue.adapters[].out`, role
 * `yield`, with a type), the reached types marked, and the route's hops walked from each hop's from-type to every type it reaches. */
export function reachGraph(catalogue: Catalogue, starts: readonly { type: string }[], goals: Goal[], route: { hops: readonly ReachHop[] } | null, reached: readonly { type: string }[]): ReachGraph {
  const base = typeGraph(catalogue, starts.map((s) => ({ type: s.type, value: "" })), goals, null);
  const known = new Set(base.nodes.map((n) => n.key));
  const edges = new Map(base.edges.map((e) => [e.key, { ...e, pivots: [...e.pivots], also: false }]));
  const pivots = new Map(catalogue.pivots.map((p) => [p.id, p]));
  for (const a of catalogue.adapters) {
    for (const o of a.out) {
      const p = pivots.get(o.pivot);
      if (p === undefined || o.role !== "yield" || o.type === null || o.type === p.to || o.type === p.from || !known.has(p.from) || !known.has(o.type)) continue;
      const key = edgeKey(p.from, o.type);
      const e = edges.get(key) ?? { key, from: p.from, to: o.type, pivots: [], also: true };
      if (!e.pivots.includes(p.id)) e.pivots.push(p.id);
      e.pivots.sort();
      edges.set(key, e);
    }
  }
  const got = new Set(reached.map((r) => r.type));
  const onRoute: string[] = [];
  for (const h of route?.hops ?? []) {
    for (const t of h.reaches ?? [h.to]) {
      const key = edgeKey(h.from, t);
      if (t !== h.from && edges.has(key) && !onRoute.includes(key)) onRoute.push(key);
    }
  }
  return { ...base, nodes: base.nodes.map((n) => ({ ...n, reached: got.has(n.key) })), edges: [...edges.values()], onRoute };
}
