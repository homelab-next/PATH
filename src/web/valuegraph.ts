// SPDX-License-Identifier: Apache-2.0
// The values a person has met: the starts, then every value a run found, linked from the value the lookup ran on. Pure.
import type { Observed } from "../types";
import type { LayoutEdge, LayoutModel, LayoutNode } from "./graphlayout";

export interface ValueGraph extends LayoutModel {
  nodes: (LayoutNode & { queries: string[] })[];
  edges: (LayoutEdge & { via: { pivot: string; query: string }[] })[];
}

export const valueKey = (type: string, value: string): string => JSON.stringify([type, value]);

export function emptyValues(starts: { type: string; value: string }[]): ValueGraph {
  const nodes: ValueGraph["nodes"] = [];
  const seen = new Set<string>();
  for (const s of starts) {
    const key = valueKey(s.type, s.value);
    if (seen.has(key)) continue;
    seen.add(key);
    nodes.push({ key, type: s.type, value: s.value, starting: true, queries: [] });
  }
  return { nodes, edges: [] };
}

/** The graph with what one lookup found: new values as nodes, an edge from the value it ran on to each (a repeat adds a via), the query noted on each value it touched. */
export function addObserved(graph: ValueGraph, observed: Observed, query: string): ValueGraph {
  const nodes = graph.nodes.map((n) => ({ ...n, queries: [...n.queries] }));
  const edges = graph.edges.map((e) => ({ ...e, via: e.via.map((v) => ({ ...v })) }));
  const at = new Map(nodes.map((n) => [n.key, n]));
  const touch = (type: string, value: string): string => {
    const key = valueKey(type, value);
    let n = at.get(key);
    if (n === undefined) {
      n = { key, type, value, starting: false, queries: [] };
      at.set(key, n);
      nodes.push(n);
    }
    if (!n.queries.includes(query)) n.queries.push(query);
    return key;
  };
  const from = touch(observed.from.type, observed.from.value);
  for (const f of observed.found) {
    const to = touch(f.type, f.value);
    if (to === from) continue;
    const key = `${from}>${to}`;
    const via = { pivot: observed.pivot, query };
    const e = edges.find((x) => x.key === key);
    if (e === undefined) edges.push({ key, from, to, via: [via] });
    else e.via.push(via);
  }
  return { nodes, edges };
}
