// SPDX-License-Identifier: Apache-2.0
// Routes from many starts to many goals in one bounded walk. Pure: it reads the registry and contacts nothing.
import type { Observables } from "../catalogue/observables";
import { pivotWeight } from "../catalogue/manifests";
import type { PivotManifest, Registry, SourceManifest } from "../catalogue/registry";
import type { Cost, EmptyMeans, TimeWindow } from "../types";
import { reachOf } from "./pivots";
import type { Hop, Route, SeekLimits } from "./seeker";
import { checkWindow, overlaps } from "./window";

export interface Start { type: string; value: string }
export type Goal = { kind: "type"; type: string } | { kind: "inventory"; inventory: string };
export const goalKey = (g: Goal): string => (g.kind === "type" ? `type:${g.type}` : `inventory:${g.inventory}`);
export interface SearchLimits extends SeekLimits { max_routes: number; max_steps: number }
export const DEFAULT_SEARCH: SearchLimits = { max_weight: null, allow_unconfirmed: false, max_hops: 4, max_routes: 5, max_steps: 20000 };
export const SEARCH_CAPS = { max_hops: 6, max_routes: 20, starts: 50, goals: 20 } as const;
export interface RouteProof { empty: EmptyMeans; inventory: { id: string; title: string; scope: string; complete: boolean; basis: string } | null; line: string }
export interface PlannedRoute { from: string; hops: Hop[]; weight: number; costs: Cost[]; proof: RouteProof; caveats: string[] }
export interface GoalRoutes { goal: Goal; key: string; routes: PlannedRoute[]; reason: string | null }
export interface RoutePlan { goals: GoalRoutes[]; starts: { type: string; values: string[] }[]; refused: string[]; caveats: string[] }
export interface PlanInput { starts: Start[]; goals: Goal[]; window: TimeWindow; limits?: Partial<SearchLimits>; blocked?: ReadonlySet<string> }

function hopOf(p: PivotManifest, s: SourceManifest, trusted: boolean): Hop {
  const weight = pivotWeight(p, s);
  return {
    pivot: p.id, title: trusted ? p.title : p.id, source: s.id, from: p.from, to: p.to, free: weight === 0, weight,
    needs_window: p.needs_window, empty_means: p.empty_means, confirmed: s.confirmed, marking: s.marking, unit: trusted || /^[A-Za-z_][\w$.]{0,127}$/.test(s.cost.unit) ? s.cost.unit : "",
    inventory: p.inventory,
  };
}

/** True when the hop reaches the goal: a type goal by any type the lookup reaches (`reach`), an inventory goal by the inventory it asks. */
export const arrives = (hop: Hop, g: Goal, reach: readonly string[]): boolean => (g.kind === "type" ? reach.includes(g.type) : hop.inventory === g.inventory);
const routeKey = (r: Route): string => r.hops.map((h) => h.pivot).join(">");

/**
 * Routes per goal key over the given start types; the shared walk. Each pivot is an edge from its `from` type to every type it
 * reaches (`to` and every typed yield, as the explorer counts them); simple paths (no pivot twice) are walked depth-first from each
 * distinct start type, shortest routes first, up to `max_hops`. A hop that `arrives` at a goal records the route for
 * that goal, and the walk carries on down that path for the other goals only, so a route ends at its first arrival. Each hop tried is
 * a step; at `max_steps` the walk stops and says so. Per goal, routes are sorted by weight, hops, then pivot ids and cut to `max_routes`.
 */
export function enumerate(registry: Registry, have: string[], goals: Goal[], limits: SearchLimits, blocked: ReadonlySet<string> = new Set()): { routes: Map<string, Route[]>; stopped: boolean } {
  const edges = new Map<string, Hop[]>();
  const reach = new Map<string, string[]>();
  /** Registry order, so a walk that continues from several types tries hops in the order one type would give. */
  const order = new Map<string, number>();
  for (const p of registry.pivots()) {
    const s = registry.source(p.source);
    // a profile pivot counts a source's rows: it is a plan step a stage proposes, never a route
    if (s === null || p.profile === true || blocked.has(p.id) || (!s.confirmed && !limits.allow_unconfirmed)) continue;
    const list = edges.get(p.from) ?? [];
    list.push(hopOf(p, s, registry.rootOf(s.dir)?.trusted === true));
    edges.set(p.from, list);
    reach.set(p.id, reachOf(p));
    order.set(p.id, order.size);
  }
  const unique = new Map<string, Goal>();
  for (const g of goals) if (!unique.has(goalKey(g))) unique.set(goalKey(g), g);
  const found = new Map<string, Map<string, Route>>([...unique.keys()].map((k) => [k, new Map()]));
  let steps = 0;
  let stopped = false;
  const open = [...unique.entries()];
  // per goal, the fewest hops from a type to a hop that arrives at it, so a path that cannot end in time is not walked
  const near = new Map<string, Map<string, number>>();
  for (const [key, g] of open) {
    let dist = new Map<string, number>();
    for (let k = 1; k <= limits.max_hops; k++) {
      const next = new Map<string, number>();
      for (const [from, list] of edges) {
        for (const hop of list) {
          const d = arrives(hop, g, reach.get(hop.pivot)!) ? 1 : 1 + Math.min(...reach.get(hop.pivot)!.map((t) => dist.get(t) ?? Infinity));
          if (d < (next.get(from) ?? Infinity)) next.set(from, d);
        }
      }
      dist = next;
    }
    near.set(key, dist);
  }
  const within = (key: string, types: string[], left: number): boolean => types.some((t) => (near.get(key)!.get(t) ?? Infinity) <= left);
  /** Records the routes of exactly `depth` hops. */
  const walk = (types: string[], depth: number, path: Hop[], used: Set<string>, weight: number, wanted: [string, Goal][]): void => {
    for (const hop of types.flatMap((t) => edges.get(t) ?? []).sort((a, b) => order.get(a.pivot)! - order.get(b.pivot)!)) {
      if (stopped) return;
      if (used.has(hop.pivot)) continue;
      if (steps >= limits.max_steps) { stopped = true; return; }
      steps++;
      const w = weight + hop.weight;
      if (limits.max_weight !== null && w > limits.max_weight) continue;
      const to = reach.get(hop.pivot)!;
      const last = path.length + 1 === depth;
      path.push(hop);
      const rest: [string, Goal][] = [];
      for (const [key, g] of wanted) {
        if (arrives(hop, g, to)) {
          // a route ends at its first arrival: a shorter one was recorded at its own depth
          if (last) {
            const route = { hops: [...path], weight: w };
            found.get(key)!.set(routeKey(route), route);
          }
        } else if (!last && within(key, to, depth - path.length)) rest.push([key, g]);
      }
      if (rest.length > 0) {
        used.add(hop.pivot);
        walk(to, depth, path, used, w, rest);
        used.delete(hop.pivot);
      }
      path.pop();
    }
  };
  const starts = [...new Set(have)].sort();
  // shortest first, so a search the step cap stops has every shorter route and loses only longer ones
  for (let depth = 1; depth <= limits.max_hops && !stopped; depth++) {
    for (const start of starts) {
      const wanted = open.filter(([key]) => within(key, [start], depth));
      if (wanted.length > 0) walk([start], depth, [], new Set(), 0, wanted);
    }
  }
  const routes = new Map<string, Route[]>();
  for (const [key, byKey] of found) {
    routes.set(key, [...byKey.values()]
      .sort((a, b) => a.weight - b.weight || a.hops.length - b.hops.length || (routeKey(a) < routeKey(b) ? -1 : routeKey(a) > routeKey(b) ? 1 : 0))
      .slice(0, limits.max_routes));
  }
  return { routes, stopped };
}

/** What an empty answer along the route would mean, at planning time. */
export function routeProof(registry: Registry, hops: Hop[]): RouteProof {
  const empty: EmptyMeans = hops.length > 0 && hops.every((h) => h.empty_means === "proven-negative") ? "proven-negative" : "not-seen";
  const last = hops.at(-1);
  const inv = last?.inventory ? registry.inventory(last.inventory) : null;
  const inventory = inv ? { id: inv.id, title: inv.title, scope: inv.scope, complete: inv.complete, basis: inv.basis } : null;
  const line = empty === "proven-negative"
    ? inventory !== null
      ? `an empty answer is a proven negative for ${inventory.scope}, if every lookup reports full coverage and no value is left unfollowed`
      : "an empty answer is a proven negative, if every lookup reports full coverage and no value is left unfollowed"
    : inventory !== null && !inventory.complete
      ? `${inventory.title} is not declared complete: an empty answer means not seen`
      : "an empty answer means not seen (not proof of absence)";
  return { empty, inventory, line };
}

export function costsOf(hops: Hop[]): Cost[] {
  const sums = new Map<string, number>();
  for (const h of hops) if (!h.free) sums.set(h.unit, (sums.get(h.unit) ?? 0) + h.weight);
  return [...sums].map(([unit, amount]) => ({ amount, unit }));
}

/** The hop a pivot makes, as the search builds it; null when the registry holds no such pivot or no source for it. */
export function hopFor(registry: Registry, pivotId: string): Hop | null {
  const p = registry.pivot(pivotId);
  const s = p === null ? null : registry.source(p.source);
  return p === null || s === null ? null : hopOf(p, s, registry.rootOf(s.dir)?.trusted === true);
}

/** A route's caveats, in fixed wording: budget, unconfirmed source, window, overlapping quality notes. */
export function caveatsOf(registry: Registry, hops: Hop[], window: TimeWindow): string[] {
  const out: string[] = [];
  for (const h of hops) {
    if (!h.free) out.push(`${h.pivot}: needs a budget (${h.weight} ${h.unit})`);
    if (!h.confirmed) out.push(`${h.pivot}: unconfirmed source ${h.source}`);
    if (h.needs_window && (window.from === null || window.to === null)) out.push(`${h.pivot}: needs a window with both ends set`);
    const s = registry.source(h.source);
    // a note's text is shown as it is written: only a trusted root's notes are
    if (s !== null && registry.rootOf(s.dir)?.trusted === true) {
      for (const n of s.quality_notes) if (overlaps(n, window)) out.push(`${s.id}: ${n.id}: ${n.text}`);
    }
  }
  return [...new Set(out)];
}

/** The limits asked, over the defaults and within the caps. */
export function capped(given: Partial<SearchLimits> | undefined): SearchLimits {
  const l = { ...DEFAULT_SEARCH, ...given };
  return {
    ...l,
    max_hops: Math.min(l.max_hops, SEARCH_CAPS.max_hops),
    max_routes: Math.min(l.max_routes, SEARCH_CAPS.max_routes),
    // the step cap is what keeps a dense catalogue from hanging a request: it is never raised
    max_steps: Math.min(l.max_steps, DEFAULT_SEARCH.max_steps),
  };
}

/**
 * Per goal, the routes from any valid start, cheapest first, each with its costs, caveats and proof; or the reason there are none.
 * Starts that are of an unknown type or not of their type are listed under `refused`. Too many starts or goals, or a window
 * `checkWindow` refuses, is thrown as a RangeError whose message is the reason.
 */
export function planRoutes(registry: Registry, observables: Observables, input: PlanInput): RoutePlan {
  if (input.starts.length > SEARCH_CAPS.starts) throw new RangeError(`at most ${SEARCH_CAPS.starts} starts`);
  if (input.goals.length > SEARCH_CAPS.goals) throw new RangeError(`at most ${SEARCH_CAPS.goals} goals`);
  const window = checkWindow(input.window);
  if (typeof window === "string") throw new RangeError(window);
  const limits = capped(input.limits);
  const blocked = input.blocked ?? new Set<string>();
  const known = new Set(registry.types().map((t) => t.id));

  const refused: string[] = [];
  const byType = new Map<string, string[]>();
  input.starts.forEach((s, i) => {
    if (!known.has(s.type)) refused.push(`start ${i + 1}: unknown type ${s.type}`);
    else if (!observables.matches(s.type, s.value)) refused.push(`start ${i + 1}: the value is not a ${s.type}`);
    else {
      const values = byType.get(s.type) ?? [];
      if (!values.includes(s.value)) values.push(s.value);
      byType.set(s.type, values);
    }
  });
  const have = [...byType.keys()];

  const unknown = (g: Goal): string | null =>
    g.kind === "type" ? (known.has(g.type) ? null : `unknown type: ${g.type}`) : registry.inventory(g.inventory) === null ? `unknown inventory: ${g.inventory}` : null;
  const searchable = input.goals.filter((g) => unknown(g) === null);
  const main = enumerate(registry, have, searchable, limits, blocked);

  const missing = searchable.filter((g) => (main.routes.get(goalKey(g)) ?? []).length === 0);
  const unconfirmed = missing.length > 0 && !limits.allow_unconfirmed ? enumerate(registry, have, missing, { ...limits, allow_unconfirmed: true }, blocked).routes : null;
  const heavy = missing.length > 0 && limits.max_weight !== null ? enumerate(registry, have, missing, { ...limits, max_weight: null }, blocked).routes : null;

  const reasonFor = (g: Goal): string => {
    const why = unknown(g);
    if (why !== null) return why;
    const pivots = registry.pivots().filter((p) => p.profile !== true);
    if (g.kind === "type" && !pivots.some((p) => reachOf(p).includes(g.type))) return `no pivot finds a ${g.type}`;
    if (g.kind === "inventory" && !pivots.some((p) => p.inventory === g.inventory)) return `no pivot asks ${g.inventory}`;
    const viaUnconfirmed = unconfirmed?.get(goalKey(g)) ?? [];
    if (viaUnconfirmed.length > 0) {
      const ids = new Set(viaUnconfirmed.flatMap((r) => r.hops.filter((h) => !h.confirmed).map((h) => h.source)));
      if (ids.size > 0) return `the only routes use unconfirmed sources: ${[...ids].sort().join(", ")}`;
    }
    if ((heavy?.get(goalKey(g)) ?? []).length > 0) return "the only routes are over the weight limit";
    return `no route within ${limits.max_hops} hops`;
  };

  // a column beside the lookup's own `to` may be empty in a row that exists, so a route that ends on one proves no negative
  const proofFor = (g: Goal, hops: Hop[]): RouteProof => {
    const proof = routeProof(registry, hops);
    return g.kind === "type" && hops.at(-1)!.to !== g.type ? { empty: "not-seen", inventory: null, line: "an empty answer means not seen (not proof of absence)" } : proof;
  };

  const goals: GoalRoutes[] = input.goals.map((goal) => {
    const key = goalKey(goal);
    const routes: PlannedRoute[] = (unknown(goal) === null ? main.routes.get(key) ?? [] : []).map((r) => ({
      from: r.hops[0]!.from, hops: r.hops, weight: r.weight, costs: costsOf(r.hops), proof: proofFor(goal, r.hops), caveats: caveatsOf(registry, r.hops, window),
    }));
    return { goal, key, routes, reason: routes.length > 0 ? null : reasonFor(goal) };
  });

  return {
    goals,
    starts: [...byType].map(([type, values]) => ({ type, values })),
    refused,
    caveats: main.stopped ? ["search stopped early"] : [],
  };
}
