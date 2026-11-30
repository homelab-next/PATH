// SPDX-License-Identifier: Apache-2.0
// The route explorer: routes from start types (a value is optional and never planned on) over a growing reached set of types. One
// lookup reaches every type its row yields at once. Pure: it reads the registry and contacts nothing.
import type { Observables } from "../catalogue/observables";
import { pivotWeight } from "../catalogue/manifests";
import type { PivotManifest, Registry } from "../catalogue/registry";
import type { Cost, TimeWindow } from "../types";
import { columnsOf, pivotColumns } from "./columns";
import { COST_CLASSES, GRADES } from "./explorer-types";
import type { CostClass, ExploreFilters, ExplorerColumn, Grade, HopNotes, RouteNotes } from "./explorer-types";
import { costClassOf, costRank, gateOf, gradeOf, gradeRank, highest, paidSource, weakest } from "./grade";
import { caveatsOf, costsOf, goalKey as typeGoalKey, hopFor, routeProof } from "./search";
import type { Goal as SearchGoal, RouteProof } from "./search";
import type { Hop } from "./seeker";
import { checkWindow } from "./window";

/** A goal of the explorer: a type, an inventory, or one column (`source.table.column`). */
export type Goal = SearchGoal | { kind: "column"; column: string };
export const exploreGoalKey = (g: Goal): string => (g.kind === "column" ? `column:${g.column}` : typeGoalKey(g));
const goalKey = exploreGoalKey;
export type ExploreSort = "hops" | "cost";
/** Exactly one of `type` and `column`. */
/** A start the page and store build: a type. */
export interface ExploreTypeStart { type: string; value?: string | null }
export interface ExploreStart { type?: string; column?: string; value?: string | null }
export interface ExploreLimits { max_hops: number; max_routes: number; max_weight: number | null; allow_unconfirmed: boolean }
export const EXPLORE_DEFAULTS: ExploreLimits = { max_hops: 6, max_routes: 20, max_weight: null, allow_unconfirmed: false };
export const EXPLORE_CAPS = { max_hops: 6, max_routes: 20, max_steps: 100_000, starts: 50, goals: 20, taken: 20 } as const;
export interface ExploreInput {
  starts: ExploreStart[]; goals: Goal[]; window: TimeWindow;
  taken?: string[]; sort?: ExploreSort; limits?: Partial<ExploreLimits>; blocked?: ReadonlySet<string>;
  /** Asking for filters (even `{}`) turns on the per-hop and per-route annotations. Defaults: max_cost XL, min_evidence weak. */
  filters?: ExploreFilters;
}
/** A hop with every type its row reaches, and those of them not reached before it (both sorted). */
export interface ExploreHop extends Hop { reaches: string[]; new: string[]; pivot_hash?: string; evidence?: Grade; cost_class?: CostClass; gate?: HopNotes["gate"]; in_columns?: string[]; out_columns?: string[] }
export interface ExploreRoute {
  id: string; hops: ExploreHop[]; hop_count: number; weight: number; costs: Cost[]; free: boolean; needs_window: boolean;
  /** The union of the hops' reaches, sorted. */
  reaches: string[];
  /** The keys of the not-yet-reached goals some hop reaches, in input goal order. */
  goals: string[];
  proof: RouteProof; caveats: string[];
  weakest?: Grade; highest_cost?: CostClass; gates?: number;
}
export interface ExploreGoal { goal: Goal; key: string; status: "open" | "held" | "reached"; by: string | null; routes: string[]; reason: string | null }
/** by: the taken pivot that first reached the type; null for a start. */
export interface ReachedType { type: string; by: string | null }
export interface ExplorePlaybook { playbook: string; title: string; inputs: string[]; reaches: string[]; goals: string[] }
export interface ExplorePlan {
  sort: ExploreSort; limits: ExploreLimits;
  /** Present only when the request had `filters`: the defaults filled in. */
  filters?: Required<ExploreFilters>;
  /** Start types in order of first appearance, each with its values (deduplicated, in order); `columns` (sorted) when a column start gave the type. */
  starts: { type: string; values: string[]; columns?: string[] }[];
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

interface Edge {
  id: string; from: string; reach: string[]; reachSet: ReadonlySet<string>; inventory: string | null; weight: number; source: string; confirmed: boolean;
  /** The columns a lookup yields (only read when a goal is a column). */
  cols: ReadonlySet<string>; grade: Grade; cost: CostClass;
}

const arrives = (e: Pick<Edge, "reachSet" | "inventory" | "cols">, g: Goal): boolean =>
  g.kind === "type" ? e.reachSet.has(g.type) : g.kind === "column" ? e.cols.has(g.column) : e.inventory === g.inventory;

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
  input.starts.forEach((s, i) => {
    if (s.type !== undefined && s.column !== undefined) throw new RangeError(`start ${i + 1}: give a type or a column, not both`);
    if (s.type === undefined && s.column === undefined) throw new RangeError(`start ${i + 1}: give a type or a column`);
  });
  const filtered = input.filters !== undefined;
  const filters: Required<ExploreFilters> = { max_cost: input.filters?.max_cost ?? "XL", min_evidence: input.filters?.min_evidence ?? "weak" };
  if (!(COST_CLASSES as readonly string[]).includes(filters.max_cost)) throw new RangeError("filters.max_cost must be one of free, S, M, L, XL");
  if (!(GRADES as readonly string[]).includes(filters.min_evidence)) throw new RangeError("filters.min_evidence must be one of verified, api-model, tool-name, weak");

  // the columns are read only when a start or goal names one, or the request has filters (which annotate every hop)
  const wantsColumns = filtered || input.starts.some((s) => s.column !== undefined) || input.goals.some((g) => g.kind === "column");
  const columnMap = wantsColumns ? new Map(columnsOf(registry).map((c): [string, ExplorerColumn] => [c.key, c])) : new Map<string, ExplorerColumn>();
  const needCols = input.goals.some((g) => g.kind === "column");
  const pcols = new Map<string, { in: string[]; out: string[] }>();
  const colsFor = (p: PivotManifest): { in: string[]; out: string[] } => {
    let c = pcols.get(p.id);
    if (c === undefined) { const x = pivotColumns(registry, p); c = { in: x.in, out: x.out }; pcols.set(p.id, c); }
    return c;
  };
  const edgeOf = (p: PivotManifest, s: NonNullable<ReturnType<Registry["source"]>>, reach: string[]): Edge => {
    const weight = pivotWeight(p, s);
    return {
      id: p.id, from: p.from, reach, reachSet: new Set(reach), inventory: p.inventory, weight, source: s.id, confirmed: s.confirmed,
      cols: needCols ? new Set(colsFor(p).out) : new Set(), grade: gradeOf(registry, p).evidence, cost: costClassOf(weight),
    };
  };

  const refused: string[] = [];
  const byType = new Map<string, string[]>();
  const startColumns = new Map<string, Set<string>>();
  input.starts.forEach((s, i) => {
    const value = typeof s.value === "string" && s.value !== "" ? s.value : null;
    let type = s.type;
    let key: string | null = null;
    if (s.column !== undefined) {
      key = s.column;
      const col = columnMap.get(key);
      if (col === undefined) { refused.push(`start ${i + 1}: unknown column ${key}`); return; }
      if (col.type === null) { refused.push(`start ${i + 1}: the column ${key} carries no type`); return; }
      type = col.type;
    }
    if (type === undefined || !known.has(type)) refused.push(`start ${i + 1}: unknown type ${type}`);
    else if (value !== null && !observables.matches(type, value)) refused.push(`start ${i + 1}: the value is not ${aType(type)}`);
    else {
      const values = byType.get(type) ?? [];
      if (value !== null && !values.includes(value)) values.push(value);
      byType.set(type, values);
      if (key !== null) startColumns.set(type, (startColumns.get(type) ?? new Set()).add(key));
    }
  });

  /** The annotations a hop gains when the request has filters (after `new`). */
  const notesOf = (p: PivotManifest, e: Edge): Partial<HopNotes> => {
    if (!filtered) return {};
    const c = colsFor(p);
    return { pivot_hash: p.hash, evidence: e.grade, cost_class: e.cost, gate: gateOf(e.cost, e.confirmed, paidSource(registry.source(p.source)!)), in_columns: c.in, out_columns: c.out };
  };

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
    const edge = edgeOf(p, s, reach);
    takenEdges.push(edge);
    taken.push({ ...hopFor(registry, id)!, reaches: reach, new: added, ...notesOf(p, edge) });
  });
  const have = reached.map((r) => r.type);
  const takenSet = new Set(takenIds);

  const goals: Goal[] = [];
  for (const g of input.goals) if (!goals.some((x) => goalKey(x) === goalKey(g))) goals.push(g);
  const unknown = (g: Goal): string | null =>
    g.kind === "type" ? (known.has(g.type) ? null : `unknown type: ${g.type}`) : g.kind === "column" ? (columnMap.has(g.column) ? null : `unknown column: ${g.column}`)
      : registry.inventory(g.inventory) === null ? `unknown inventory: ${g.inventory}` : null;
  const reachedBy = (g: Goal): string | null => takenEdges.find((e) => arrives(e, g))?.id ?? null;
  const searchable = goals.filter((g) => unknown(g) === null && reachedBy(g) === null);

  const edgesFor = (l: ExploreLimits, f: Required<ExploreFilters> = filters): Edge[] => {
    const out: Edge[] = [];
    for (const p of [...registry.pivots()].sort((a, b) => byCode(a.id, b.id))) {
      const s = registry.source(p.source);
      // a profile pivot counts a source's rows: it is never a route; a taken pivot is never used again
      if (s === null || p.profile === true || blocked.has(p.id) || takenSet.has(p.id) || (!s.confirmed && !l.allow_unconfirmed)) continue;
      const e = edgeOf(p, s, reachOf(p));
      if (filtered && (costRank(e.cost) > costRank(f.max_cost) || gradeRank(e.grade) > gradeRank(f.min_evidence))) continue;
      out.push(e);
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
  // a column start is honoured: a first hop from a type started only by columns must read one of those exact columns
  const typeStarted = new Set<string>();
  input.starts.forEach((s) => { if (s.column === undefined && s.type !== undefined) typeStarted.add(s.type); });
  const honours = (r: Edge[]): boolean => {
    const first = registry.pivot(r[0]?.id ?? "");
    const cols = first === null ? undefined : startColumns.get(first.from);
    return cols === undefined || typeStarted.has(first!.from) || colsFor(first!).in.some((c) => cols.has(c));
  };
  const kept = new Map<string, Edge[][]>();
  for (const g of searchable) kept.set(goalKey(g), [...(main.found.get(goalKey(g))?.values() ?? [])].filter(honours).sort(compare).slice(0, limits.max_routes));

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
  // each relaxed search lifts one limit: unconfirmed sources (only when the floor is weak, else they are filtered anyway), the weight
  // limit, the cost ceiling, the evidence floor
  const again2 = (l: ExploreLimits, f: Required<ExploreFilters>): Map<string, Map<string, Edge[]>> => {
    const r = search(edgesFor(l, f), have, missing, l, sort, cut);
    againSteps += r.steps;
    if (r.stopped) againStopped = true;
    return r.found;
  };
  const unconfirmed = retry && !limits.allow_unconfirmed && filters.min_evidence === "weak" ? again({ ...limits, allow_unconfirmed: true }) : null;
  const heavy = retry && limits.max_weight !== null ? again({ ...limits, max_weight: null }) : null;
  const costly = retry && filtered && filters.max_cost !== "XL" ? again2(limits, { ...filters, max_cost: "XL" }) : null;
  const weaker = retry && filtered && filters.min_evidence !== "weak" ? again2(limits, { ...filters, min_evidence: "weak" }) : null;

  const routeOf = (route: Edge[]): ExploreRoute => {
    const set = new Set(have);
    const hops: ExploreHop[] = route.map((e) => {
      const hop = hopFor(registry, e.id)!;
      const added = e.reach.filter((t) => !set.has(t));
      for (const t of e.reach) set.add(t);
      return { ...hop, reaches: [...e.reach], new: added, ...notesOf(registry.pivot(e.id)!, e) };
    });
    const notes: Partial<RouteNotes> = filtered
      ? { weakest: weakest(route.map((e) => e.grade)), highest_cost: highest(route.map((e) => e.cost)), gates: hops.filter((h) => h.gate!.length > 0).length }
      : {};
    return {
      id: idOf(route), hops, hop_count: hops.length, weight: weightOf(route), costs: costsOf(hops), free: hops.every((h) => h.free),
      needs_window: hops.some((h) => h.needs_window), reaches: [...new Set(route.flatMap((e) => e.reach))].sort(byCode),
      goals: searchable.filter((g) => route.some((e) => arrives(e, g))).map(goalKey),
      proof: routeProof(registry, hops), caveats: caveatsOf(registry, hops, window), ...notes,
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
    if (g.kind === "column" && !pivots.some((p) => colsFor(p).out.includes(g.column))) return `no pivot reaches the column ${g.column}`;
    const viaUnconfirmed = [...(unconfirmed?.get(goalKey(g))?.values() ?? [])];
    if (viaUnconfirmed.length > 0) {
      const ids = new Set(viaUnconfirmed.flatMap((r) => r.filter((e) => !e.confirmed).map((e) => e.source)));
      return `the only routes use unconfirmed sources: ${[...ids].sort(byCode).join(", ")}`;
    }
    if ((heavy?.get(goalKey(g))?.size ?? 0) > 0) return "the only routes are over the weight limit";
    if ((costly?.get(goalKey(g))?.size ?? 0) > 0) return `the only routes have a hop costlier than ${filters.max_cost}`;
    if ((weaker?.get(goalKey(g))?.size ?? 0) > 0) return `the only routes have a hop weaker than ${filters.min_evidence}`;
    if (main.stopped || againStopped) return "no route found before the search stopped";
    return `no route within ${limits.max_hops} hops`;
  };
  const outGoals: ExploreGoal[] = goals.map((goal) => {
    const key = goalKey(goal);
    const by = unknown(goal) === null ? reachedBy(goal) : null;
    if (by !== null) return { goal, key, status: "reached", by, routes: [], reason: null };
    const ids = (kept.get(key) ?? []).map(idOf);
    const status = (goal.kind === "type" && byType.has(goal.type)) || (goal.kind === "column" && [...startColumns.values()].some((s) => s.has(goal.column))) ? "held" : "open";
    return { goal, key, status, by: null, routes: ids, reason: ids.length > 0 ? null : reasonFor(goal) };
  });

  // playbooks whose every input type is reached, by id; never ranked with the routes
  const playbooks: ExplorePlaybook[] = [];
  for (const b of [...registry.playbooks()].sort((x, y) => byCode(x.id, y.id))) {
    if (!b.inputs.every((i) => reachedSet.has(i.type))) continue;
    const steps = b.steps.map((st) => registry.pivot(st.pivot)).filter((p): p is PivotManifest => p !== null);
    const as = steps.map((p) => ({ reachSet: new Set(reachOf(p)), inventory: p.inventory, cols: needCols ? new Set(colsFor(p).out) : new Set<string>() }));
    playbooks.push({
      playbook: b.id, title: b.title, inputs: b.inputs.map((i) => i.type),
      reaches: [...new Set(steps.flatMap(reachOf))].sort(byCode),
      goals: searchable.filter((g) => as.some((e) => arrives(e, g))).map(goalKey),
    });
  }

  return {
    sort, limits, ...(filtered ? { filters } : {}),
    starts: [...byType].map(([type, values]) => (startColumns.has(type) ? { type, values, columns: [...startColumns.get(type)!].sort(byCode) } : { type, values })),
    taken, reached,
    goals: outGoals, routes, playbooks, refused,
    caveats: main.stopped ? [`the search stopped after ${EXPLORE_CAPS.max_steps} steps: some routes may be missing`] : [],
    complete: !main.stopped, steps: main.steps + againSteps,
  };
}
