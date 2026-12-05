// SPDX-License-Identifier: Apache-2.0
// What the explorer's search is held to by test: the reference search, and the search without the goal cut. Not in production code.
import type { Observables } from "../../src/catalogue/observables";
import type { Registry } from "../../src/catalogue/registry";
import { arrives, boundsAt, EXPLORE_CAPS, exploreGoalKey as goalKey, exploreWith } from "../../src/plan/explore";
import type { Edge, ExploreInput, ExplorePlan, Goal, Search } from "../../src/plan/explore";

const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The reference search (v0.5.0 to v0.7.0), kept for the oracle test that holds the chain search to it: every minimal route per goal,
 * by iterative deepening with a depth-first walk over every unused hop whose from-type is reached, in ascending pivot id. Per goal,
 * routes are kept by pivot set; the first found at a depth is the least valid order of its set.
 */
const searchReference: Search = function searchReference(edges, have, goals, limits, sort, cut) {
  const found = new Map<string, Map<string, Edge[]>>(goals.map((g) => [goalKey(g), new Map()]));
  let steps = 0;
  let stopped = false;
  const reached = new Set(have);
  const path: Edge[] = [];
  const fresh: string[][] = [];
  const consumers: number[] = [];
  const owner = new Map<string, number>();
  const used = new Set<string>();

  /** Rule 4, read literally: dropping any non-final hop leaves a hop whose from-type is not reached. */
  const minimal = (route: Edge[]): boolean => {
    for (let i = 0; i < route.length - 1; i++) {
      const set = new Set(have);
      let applies = true;
      for (let j = 0; j < route.length && applies; j++) {
        if (j === i) continue;
        if (!set.has(route[j]!.from)) applies = false;
        else for (const t of route[j]!.reach) set.add(t);
      }
      if (applies) return false;
    }
    return true;
  };

  const place = (depth: number, weight: number, open: Goal[]): void => {
    const pos = path.length;
    const prev = pos > 0 ? path[pos - 1]! : null;
    for (const e of edges) {
      if (used.has(e.id) || !reached.has(e.from)) continue;
      if (steps >= EXPLORE_CAPS.max_steps) { stopped = true; return; }
      steps++;
      // cut (a): a hop that applied before the previous one, with a smaller id, is tried at that earlier position instead
      if (prev !== null && e.id < prev.id && !fresh[pos - 1]!.includes(e.from)) continue;
      const w = weight + e.weight;
      if (limits.max_weight !== null && w > limits.max_weight) continue;
      if (pos === depth - 1) {
        const at = open.filter((g) => arrives(e, g));
        if (at.length === 0) continue;
        const route = [...path, e];
        if (!minimal(route)) continue;
        const set = route.map((h) => h.id).sort(byCode).join("\0");
        for (const g of at) {
          const byset = found.get(goalKey(g))!;
          if (!byset.has(set)) byset.set(set, route);
        }
        continue;
      }
      const added = e.reach.filter((t) => !reached.has(t));
      if (added.length === 0) continue;
      const rest = open.filter((g) => !arrives(e, g) && w < bound.get(g)!);
      if (rest.length === 0) continue;
      path.push(e); fresh.push(added); consumers.push(0); used.add(e.id);
      const fed = owner.get(e.from);
      if (fed !== undefined) consumers[fed]!++;
      for (const t of added) { reached.add(t); owner.set(t, pos); }
      // cut (b): each later hop starts from one type, so it can use the new types of at most one earlier hop
      const unused = consumers.filter((c) => c === 0).length;
      if (unused <= depth - path.length) place(depth, w, rest);
      for (const t of added) { reached.delete(t); owner.delete(t); }
      if (fed !== undefined) consumers[fed]!--;
      path.pop(); fresh.pop(); consumers.pop(); used.delete(e.id);
      if (stopped) return;
    }
  };

  // deepening ends when no goal is sought (which is not a stop)
  let bound = new Map<Goal, number>();
  for (let depth = 1; depth <= limits.max_hops && !stopped; depth++) {
    bound = boundsAt(found, goals, limits, sort, cut);
    const open = goals.filter((g) => bound.get(g)! > 0);
    if (open.length === 0) break;
    place(depth, 0, open);
  }
  return { found, steps, stopped };
};

/** The same plan searched without the goal cut (a goal stops being sought once its kept routes outrank anything deeper). For ruling R19's test. */
export function exploreWithoutGoalCut(registry: Registry, observables: Observables, input: ExploreInput): ExplorePlan {
  return exploreWith(registry, observables, input, false);
}

/** The same plan by the reference search (every reached hop tried at every position). For the oracle tests of the chain search. */
export function exploreReference(registry: Registry, observables: Observables, input: ExploreInput): ExplorePlan {
  return exploreWith(registry, observables, input, true, searchReference);
}
