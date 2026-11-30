// SPDX-License-Identifier: Apache-2.0
// The route explorer: routes from start types (a value is optional and never planned on) over a growing reached set of types. One
// lookup reaches every type its row yields at once. Pure: it reads the registry and contacts nothing.
import type { Observables } from "../catalogue/observables";
import { pivotWeight } from "../catalogue/manifests";
import type { PivotManifest, Registry } from "../catalogue/registry";
import type { Cost, TimeWindow } from "../types";
import { caveatsOf, costsOf, goalKey, hopFor, routeProof } from "./search";
import type { Goal, RouteProof } from "./search";
import type { Hop } from "./seeker";
import { checkWindow } from "./window";

export type ExploreSort = "hops" | "cost";
export interface ExploreStart { type: string; value?: string | null }
export interface ExploreLimits { max_hops: number; max_routes: number; max_weight: number | null; allow_unconfirmed: boolean }
export const EXPLORE_DEFAULTS: ExploreLimits = { max_hops: 6, max_routes: 20, max_weight: null, allow_unconfirmed: false };
export const EXPLORE_CAPS = { max_hops: 6, max_routes: 20, max_steps: 100_000, starts: 50, goals: 20, taken: 20 } as const;
export interface ExploreInput {
  starts: ExploreStart[]; goals: Goal[]; window: TimeWindow;
  taken?: string[]; sort?: ExploreSort; limits?: Partial<ExploreLimits>; blocked?: ReadonlySet<string>;
}
/** A hop with every type its row reaches, and those of them not reached before it (both sorted). */
export interface ExploreHop extends Hop { reaches: string[]; new: string[] }
export interface ExploreRoute {
  id: string; hops: ExploreHop[]; hop_count: number; weight: number; costs: Cost[]; free: boolean; needs_window: boolean;
  /** The union of the hops' reaches, sorted. */
  reaches: string[];
  /** The keys of the not-yet-reached goals some hop reaches, in input goal order. */
  goals: string[];
  proof: RouteProof; caveats: string[];
}
export interface ExploreGoal { goal: Goal; key: string; status: "open" | "held" | "reached"; by: string | null; routes: string[]; reason: string | null }
/** by: the taken pivot that first reached the type; null for a start. */
export interface ReachedType { type: string; by: string | null }
export interface ExplorePlaybook { playbook: string; title: string; inputs: string[]; reaches: string[]; goals: string[] }
export interface ExplorePlan {
  sort: ExploreSort; limits: ExploreLimits;
  /** Start types in order of first appearance, each with its values (deduplicated, in order). */
  starts: { type: string; values: string[] }[];
  taken: ExploreHop[];
  /** Starts first (input order), then by taken order, each type once. */
  reached: ReachedType[];
  /** Input order; a duplicate (same key) is kept once, at its first position. */
  goals: ExploreGoal[];
  routes: ExploreRoute[]; playbooks: ExplorePlaybook[];
  refused: string[]; caveats: string[]; complete: boolean; steps: number;
}

/** "a" or "an" before a type id, by its first letter: an before a vowel letter (a e i o u), a otherwise. */
export const article = (type: string): string => (/^[aeiou]/i.test(type) ? "an" : "a");
/** The type with its article: "an address", "a host". */
export const aType = (type: string): string => `${article(type)} ${type}`;

/** Code-unit order, never the locale's. */
const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The distinct types one lookup of the pivot reaches: its `to` and every type it yields, sorted. Extract rules do not count. */
export function reachOf(p: PivotManifest): string[] {
  return [...new Set([p.to, ...Object.values(p.yields)])].sort(byCode);
}

interface Edge { id: string; from: string; reach: string[]; reachSet: ReadonlySet<string>; inventory: string | null; weight: number; source: string; confirmed: boolean }

const arrives = (e: Pick<Edge, "reachSet" | "inventory">, g: Goal): boolean => (g.kind === "type" ? e.reachSet.has(g.type) : e.inventory === g.inventory);

function limitsOf(given: Partial<ExploreLimits> | undefined): ExploreLimits {
  const pick = <K extends keyof ExploreLimits>(k: K): ExploreLimits[K] => (given?.[k] === undefined ? EXPLORE_DEFAULTS[k] : given[k]) as ExploreLimits[K];
  const l: ExploreLimits = { max_hops: pick("max_hops"), max_routes: pick("max_routes"), max_weight: pick("max_weight"), allow_unconfirmed: pick("allow_unconfirmed") === true };
  const whole = (n: unknown, max: number): boolean => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= max;
  if (!whole(l.max_hops, EXPLORE_CAPS.max_hops)) throw new RangeError(`max_hops must be a whole number from 1 to ${EXPLORE_CAPS.max_hops}`);
  if (!whole(l.max_routes, EXPLORE_CAPS.max_routes)) throw new RangeError(`max_routes must be a whole number from 1 to ${EXPLORE_CAPS.max_routes}`);
  if (l.max_weight !== null && !(typeof l.max_weight === "number" && Number.isFinite(l.max_weight) && l.max_weight >= 0)) {
    throw new RangeError("max_weight must be null or a number of at least 0");
  }
  return l;
}

type Search = (edges: Edge[], have: string[], goals: Goal[], limits: ExploreLimits, sort: ExploreSort, cut: boolean) => { found: Map<string, Map<string, Edge[]>>; steps: number; stopped: boolean };

/**
 * The goal cut's bound per goal at a depth. A route found deeper has more hops than every route already found, and a weight no less
 * than its partial route's. So a goal is not sought down a path once it holds max_routes earlier routes that outrank whatever that
 * path could still give: under hops, as soon as it is full; under cost, once the path weighs at least its max_routes-th lightest route.
 */
function boundsAt(found: Map<string, Map<string, Edge[]>>, goals: Goal[], limits: ExploreLimits, sort: ExploreSort, cut: boolean): Map<Goal, number> {
  const bound = new Map<Goal, number>();
  for (const g of goals) {
    const weights = [...found.get(goalKey(g))!.values()].map((r) => r.reduce((x, e) => x + e.weight, 0)).sort((a, b) => a - b);
    const full = weights.length >= limits.max_routes;
    bound.set(g, !full || !cut ? Infinity : sort === "hops" ? -Infinity : weights[limits.max_routes - 1]!);
  }
  return bound;
}

/**
 * Every minimal route per goal, by iterative deepening (depth 1 .. max_hops) with a depth-first walk over candidate hops in ascending
 * pivot id. A step is one candidate hop tried; the walk stops at the step cap.
 *
 * A minimal route is a chain. Each hop's from-type is reached first by exactly one earlier hop, or is a start (its producer). A hop that
 * is not final must be needed (rule 4): dropping it leaves a later hop unapplied, so some later hop's producer is it. Every hop has one
 * producer and every non-final hop produces for a later one, so the only hop no hop starts from is the final one: the hops form a single
 * path from a start, h1.from a start type and each later hop's from-type among the types its predecessor reached first. Such a chain is
 * minimal (each hop's successor starts from a type no other earlier hop reaches) and is the only order of its pivot set. So the walk
 * places h1 from the start types and each later hop from the previous hop's new types only, and it leaves a partial chain as soon as
 * no goal it still seeks can be arrived at within the hops left: an admissible bound, the fewest hops from a type to a hop that arrives
 * at the goal over the type graph (each hop from its from-type to every type it reaches; a hop before the last never arrives).
 */
const search: Search = (edges, have, goals, limits, sort, cut) => {
  const found = new Map<string, Map<string, Edge[]>>(goals.map((g) => [goalKey(g), new Map()]));
  let steps = 0;
  let stopped = false;
  const reached = new Set(have);
  const path: Edge[] = [];
  const used = new Set<string>();
  const order = new Map(edges.map((e, i) => [e.id, i]));
  const byFrom = new Map<string, Edge[]>();
  for (const e of edges) byFrom.set(e.from, [...(byFrom.get(e.from) ?? []), e]);
  const candidates = (from: Iterable<string>): Edge[] =>
    [...new Set(from)].flatMap((t) => byFrom.get(t) ?? []).sort((a, b) => order.get(a.id)! - order.get(b.id)!);

  // per goal, the fewest hops from a hop's from-type to arriving at the goal (Infinity when it cannot within max_hops)
  const hopsTo = new Map<Goal, Map<string, number>>();
  for (const g of goals) {
    let dist = new Map<string, number>();
    for (let k = 1; k <= limits.max_hops; k++) {
      const next = new Map<string, number>();
      for (const e of edges) {
        const d = arrives(e, g) ? 1 : 1 + Math.min(...e.reach.map((t) => dist.get(t) ?? Infinity));
        if (d < (next.get(e.from) ?? Infinity)) next.set(e.from, d);
      }
      dist = next;
    }
    hopsTo.set(g, dist);
  }
  const within = (g: Goal, from: string[], left: number): boolean => {
    const dist = hopsTo.get(g)!;
    return from.some((t) => (dist.get(t) ?? Infinity) <= left);
  };

  const place = (depth: number, weight: number, open: Goal[], from: string[]): void => {
    const pos = path.length;
    for (const e of candidates(from)) {
      if (used.has(e.id)) continue;
      if (steps >= EXPLORE_CAPS.max_steps) { stopped = true; return; }
      steps++;
      const w = weight + e.weight;
      if (limits.max_weight !== null && w > limits.max_weight) continue;
      if (pos === depth - 1) {
        const at = open.filter((g) => arrives(e, g));
        if (at.length === 0) continue;
        const route = [...path, e];
        const set = route.map((h) => h.id).sort(byCode).join("\0");
        for (const g of at) {
          const byset = found.get(goalKey(g))!;
          if (!byset.has(set)) byset.set(set, route);
        }
        continue;
      }
      const added = e.reach.filter((t) => !reached.has(t));
      if (added.length === 0) continue;
      const left = depth - pos - 1;
      const rest = open.filter((g) => !arrives(e, g) && w < bound.get(g)! && within(g, added, left));
      if (rest.length === 0) continue;
      path.push(e); used.add(e.id);
      for (const t of added) reached.add(t);
      place(depth, w, rest, added);
      for (const t of added) reached.delete(t);
      path.pop(); used.delete(e.id);
      if (stopped) return;
    }
  };

  let bound = new Map<Goal, number>();
  for (let depth = 1; depth <= limits.max_hops && !stopped; depth++) {
    bound = boundsAt(found, goals, limits, sort, cut);
    const open = goals.filter((g) => bound.get(g)! > 0 && within(g, have, depth));
    if (goals.every((g) => bound.get(g)! <= 0)) break;
    if (open.length === 0) continue;
    place(depth, 0, open, have);
  }
  return { found, steps, stopped };
};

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

/**
 * Per goal, the ranked minimal routes from the start types and the taken hops to its first arrival, with what each hop reaches; or the
 * reason there are none. A start of an unknown type, or with a value that is not of its type, is listed under `refused` and its type is
 * not used. Too many starts, goals or taken hops, a limit out of range, a bad sort, a bad window or a taken hop that does not apply is
 * thrown as a RangeError whose message is the reason.
 */
export function explore(registry: Registry, observables: Observables, input: ExploreInput): ExplorePlan {
  return exploreWith(registry, observables, input, true, search);
}

/** The same plan searched without the goal cut (a goal stops being sought once its kept routes outrank anything deeper). For ruling R19's test only. */
export function exploreWithoutGoalCut(registry: Registry, observables: Observables, input: ExploreInput): ExplorePlan {
  return exploreWith(registry, observables, input, false, search);
}

/** The same plan by the reference search (every reached hop tried at every position). For the oracle test of the chain search only. */
export function exploreReference(registry: Registry, observables: Observables, input: ExploreInput): ExplorePlan {
  return exploreWith(registry, observables, input, true, searchReference);
}

function exploreWith(registry: Registry, observables: Observables, input: ExploreInput, cut: boolean, search: Search): ExplorePlan {
  if (input.starts.length > EXPLORE_CAPS.starts) throw new RangeError(`at most ${EXPLORE_CAPS.starts} starts`);
  if (input.goals.length > EXPLORE_CAPS.goals) throw new RangeError(`at most ${EXPLORE_CAPS.goals} goals`);
  const takenIds = input.taken ?? [];
  if (takenIds.length > EXPLORE_CAPS.taken) throw new RangeError(`at most ${EXPLORE_CAPS.taken} taken hops`);
  const limits = limitsOf(input.limits);
  const sort = input.sort ?? "hops";
  if (sort !== "hops" && sort !== "cost") throw new RangeError("sort must be hops or cost");
  const window = checkWindow(input.window);
  if (typeof window === "string") throw new RangeError(window);
  const blocked = input.blocked ?? new Set<string>();
  const known = new Set(registry.types().map((t) => t.id));

  const refused: string[] = [];
  const byType = new Map<string, string[]>();
  input.starts.forEach((s, i) => {
    const value = typeof s.value === "string" && s.value !== "" ? s.value : null;
    if (!known.has(s.type)) refused.push(`start ${i + 1}: unknown type ${s.type}`);
    else if (value !== null && !observables.matches(s.type, value)) refused.push(`start ${i + 1}: the value is not ${aType(s.type)}`);
    else {
      const values = byType.get(s.type) ?? [];
      if (value !== null && !values.includes(value)) values.push(value);
      byType.set(s.type, values);
    }
  });

  // the taken hops, in order: each must apply to what the starts and the hops before it reached
  const reached: ReachedType[] = [...byType.keys()].map((type) => ({ type, by: null }));
  const reachedSet = new Set(byType.keys());
  const takenEdges: Edge[] = [];
  const taken: ExploreHop[] = [];
  takenIds.forEach((id, i) => {
    const n = i + 1;
    const p = registry.pivot(id);
    const s = p === null ? null : registry.source(p.source);
    if (p === null || s === null) throw new RangeError(`taken ${n}: there is no pivot ${id}`);
    if (p.profile === true) throw new RangeError(`taken ${n}: ${id} is a profile pivot`);
    if (blocked.has(id)) throw new RangeError(`taken ${n}: ${id} is blocked`);
    if (!s.confirmed && !limits.allow_unconfirmed) throw new RangeError(`taken ${n}: ${id} uses the unconfirmed source ${s.id}`);
    if (takenEdges.some((e) => e.id === id)) throw new RangeError(`taken ${n}: ${id} is taken twice`);
    if (!reachedSet.has(p.from)) throw new RangeError(`taken ${n}: ${id} takes ${aType(p.from)}, which is not reached`);
    const reach = reachOf(p);
    const added = reach.filter((t) => !reachedSet.has(t));
    for (const t of added) { reachedSet.add(t); reached.push({ type: t, by: id }); }
    takenEdges.push({ id, from: p.from, reach, reachSet: new Set(reach), inventory: p.inventory, weight: pivotWeight(p, s), source: s.id, confirmed: s.confirmed });
    taken.push({ ...hopFor(registry, id)!, reaches: reach, new: added });
  });
  const have = reached.map((r) => r.type);
  const takenSet = new Set(takenIds);

  const goals: Goal[] = [];
  for (const g of input.goals) if (!goals.some((x) => goalKey(x) === goalKey(g))) goals.push(g);
  const unknown = (g: Goal): string | null =>
    g.kind === "type" ? (known.has(g.type) ? null : `unknown type: ${g.type}`) : registry.inventory(g.inventory) === null ? `unknown inventory: ${g.inventory}` : null;
  const reachedBy = (g: Goal): string | null => takenEdges.find((e) => arrives(e, g))?.id ?? null;
  const searchable = goals.filter((g) => unknown(g) === null && reachedBy(g) === null);

  const edgesFor = (l: ExploreLimits): Edge[] => {
    const out: Edge[] = [];
    for (const p of [...registry.pivots()].sort((a, b) => byCode(a.id, b.id))) {
      const s = registry.source(p.source);
      // a profile pivot counts a source's rows: it is never a route; a taken pivot is never used again
      if (s === null || p.profile === true || blocked.has(p.id) || takenSet.has(p.id) || (!s.confirmed && !l.allow_unconfirmed)) continue;
      const reach = reachOf(p);
      out.push({ id: p.id, from: p.from, reach, reachSet: new Set(reach), inventory: p.inventory, weight: pivotWeight(p, s), source: s.id, confirmed: s.confirmed });
    }
    return out;
  };
  const starts = byType.size > 0;
  const none = { found: new Map<string, Map<string, Edge[]>>(), steps: 0, stopped: false };
  const main = starts && searchable.length > 0 ? search(edgesFor(limits), have, searchable, limits, sort, cut) : none;

  const idOf = (r: Edge[]): string => r.map((e) => e.id).join(">");
  const weightOf = (r: Edge[]): number => r.reduce((s, e) => s + e.weight, 0);
  const compare = (a: Edge[], b: Edge[]): number => {
    const byHops = a.length - b.length, byWeight = weightOf(a) - weightOf(b);
    return (sort === "hops" ? byHops || byWeight : byWeight || byHops) || byCode(idOf(a), idOf(b));
  };
  const kept = new Map<string, Edge[][]>();
  for (const g of searchable) kept.set(goalKey(g), [...(main.found.get(goalKey(g))?.values() ?? [])].sort(compare).slice(0, limits.max_routes));

  // reasons 4 and 5: the goals with no route, searched again with unconfirmed sources allowed, then with no weight limit
  const missing = searchable.filter((g) => kept.get(goalKey(g))!.length === 0);
  // not when the main search stopped: its missing goals may only be missing because it stopped. A second search's own stop and steps count.
  let againSteps = 0;
  let againStopped = false;
  const again = (l: ExploreLimits): Map<string, Map<string, Edge[]>> => {
    const r = search(edgesFor(l), have, missing, l, sort, cut);
    againSteps += r.steps;
    if (r.stopped) againStopped = true;
    return r.found;
  };
  const retry = starts && missing.length > 0 && !main.stopped;
  const unconfirmed = retry && !limits.allow_unconfirmed ? again({ ...limits, allow_unconfirmed: true }) : null;
  const heavy = retry && limits.max_weight !== null ? again({ ...limits, max_weight: null }) : null;

  const routeOf = (route: Edge[]): ExploreRoute => {
    const set = new Set(have);
    const hops: ExploreHop[] = route.map((e) => {
      const hop = hopFor(registry, e.id)!;
      const added = e.reach.filter((t) => !set.has(t));
      for (const t of e.reach) set.add(t);
      return { ...hop, reaches: [...e.reach], new: added };
    });
    return {
      id: idOf(route), hops, hop_count: hops.length, weight: weightOf(route), costs: costsOf(hops), free: hops.every((h) => h.free),
      needs_window: hops.some((h) => h.needs_window), reaches: [...new Set(route.flatMap((e) => e.reach))].sort(byCode),
      goals: searchable.filter((g) => route.some((e) => arrives(e, g))).map(goalKey),
      proof: routeProof(registry, hops), caveats: caveatsOf(registry, hops, window),
    };
  };
  // the union of every goal's kept routes, each once, in the same order as each goal's list
  const routes = [...new Map([...kept.values()].flat().map((r) => [idOf(r), r])).values()].sort(compare).map(routeOf);

  const pivots = registry.pivots().filter((p) => p.profile !== true);
  const reasonFor = (g: Goal): string => {
    const why = unknown(g);
    if (why !== null) return why;
    if (!starts) return "no start is given";
    if (g.kind === "type" && !pivots.some((p) => reachOf(p).includes(g.type))) return `no pivot reaches ${aType(g.type)}`;
    if (g.kind === "inventory" && !pivots.some((p) => p.inventory === g.inventory)) return `no pivot asks ${g.inventory}`;
    const viaUnconfirmed = [...(unconfirmed?.get(goalKey(g))?.values() ?? [])];
    if (viaUnconfirmed.length > 0) {
      const ids = new Set(viaUnconfirmed.flatMap((r) => r.filter((e) => !e.confirmed).map((e) => e.source)));
      return `the only routes use unconfirmed sources: ${[...ids].sort(byCode).join(", ")}`;
    }
    if ((heavy?.get(goalKey(g))?.size ?? 0) > 0) return "the only routes are over the weight limit";
    if (main.stopped || againStopped) return "no route found before the search stopped";
    return `no route within ${limits.max_hops} hops`;
  };
  const outGoals: ExploreGoal[] = goals.map((goal) => {
    const key = goalKey(goal);
    const by = unknown(goal) === null ? reachedBy(goal) : null;
    if (by !== null) return { goal, key, status: "reached", by, routes: [], reason: null };
    const ids = (kept.get(key) ?? []).map(idOf);
    const status = goal.kind === "type" && byType.has(goal.type) ? "held" : "open";
    return { goal, key, status, by: null, routes: ids, reason: ids.length > 0 ? null : reasonFor(goal) };
  });

  // playbooks whose every input type is reached, by id; never ranked with the routes
  const playbooks: ExplorePlaybook[] = [];
  for (const b of [...registry.playbooks()].sort((x, y) => byCode(x.id, y.id))) {
    if (!b.inputs.every((i) => reachedSet.has(i.type))) continue;
    const steps = b.steps.map((st) => registry.pivot(st.pivot)).filter((p): p is PivotManifest => p !== null);
    const as = steps.map((p) => ({ reachSet: new Set(reachOf(p)), inventory: p.inventory }));
    playbooks.push({
      playbook: b.id, title: b.title, inputs: b.inputs.map((i) => i.type),
      reaches: [...new Set(steps.flatMap(reachOf))].sort(byCode),
      goals: searchable.filter((g) => as.some((e) => arrives(e, g))).map(goalKey),
    });
  }

  return {
    sort, limits,
    starts: [...byType].map(([type, values]) => ({ type, values })),
    taken, reached,
    goals: outGoals, routes, playbooks, refused,
    caveats: main.stopped ? [`the search stopped after ${EXPLORE_CAPS.max_steps} steps: some routes may be missing`] : [],
    complete: !main.stopped, steps: main.steps + againSteps,
  };
}
