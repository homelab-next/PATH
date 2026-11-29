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
  const startTypes = new Set(starts.map((s) => s.type));
  const nodes: (LayoutNode & { pivots: string[] })[] = [...base.nodes];
  const known = new Set(nodes.map((n) => n.key));
  // a type only a row yields (no catalogue type names it) is still a node: an also edge, and a route, can reach it
  const addNode = (type: string): void => {
    if (known.has(type)) return;
    known.add(type);
    nodes.push({ key: type, type, value: type, starting: startTypes.has(type), pivots: [] });
  };
  const edges = new Map(base.edges.map((e) => [e.key, { ...e, pivots: [...e.pivots], also: false }]));
  const alsoEdge = (from: string, to: string, pivot: string | null): void => {
    addNode(to);
    const key = edgeKey(from, to);
    const e = edges.get(key) ?? { key, from, to, pivots: [], also: true };
    if (pivot !== null && !e.pivots.includes(pivot)) e.pivots.push(pivot);
    e.pivots.sort();
    edges.set(key, e);
  };
  const pivots = new Map(catalogue.pivots.map((p) => [p.id, p]));
  for (const a of catalogue.adapters) {
    for (const o of a.out) {
      const p = pivots.get(o.pivot);
      if (p === undefined || o.role !== "yield" || o.type === null || o.type === p.to || o.type === p.from || !known.has(p.from)) continue;
      alsoEdge(p.from, o.type, p.id);
    }
  }
  const got = new Set(reached.map((r) => r.type));
  const onRoute: string[] = [];
  for (const h of route?.hops ?? []) {
    for (const t of h.reaches ?? [h.to]) {
      if (t === h.from || !known.has(h.from)) continue;
      const key = edgeKey(h.from, t);
      // a type the hop reaches that no edge goes to yet is drawn as an also edge, so the chosen route shows every type it reaches
      if (!edges.has(key)) alsoEdge(h.from, t, null);
      if (!onRoute.includes(key)) onRoute.push(key);
    }
  }
  const goalTypes = [...base.goals];
  for (const g of goals) if (g.kind === "type" && known.has(g.type) && !goalTypes.includes(g.type)) goalTypes.push(g.type);
  return { ...base, nodes: nodes.map((n) => ({ ...n, reached: got.has(n.key) })), edges: [...edges.values()], goals: goalTypes, onRoute };
}
