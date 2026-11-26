// SPDX-License-Identifier: Apache-2.0
// The workbench's route walker, with the lookup passed in: `exec` is the only thing here that can reach a source.
import type { Json } from "../base/canonical";
import type { Observables } from "../catalogue/observables";
import type { Registry } from "../catalogue/registry";
import type { Coverage, Observable } from "../types";
import { yielded } from "./pivots";
import { DEFAULT_SEARCH, enumerate, goalKey, planRoutes, SEARCH_CAPS } from "./search";
import type { Goal, PlanInput, SearchLimits } from "./search";
import type { Hop, Route } from "./seeker";

export type HopRun =
  | { status: "done"; coverage: Coverage; columns: string[]; rows: Json[][] }
  | { status: "failed" } | { status: "needs_budget" } | { status: "refused"; reasons?: string[] };
export interface FollowItem<R extends HopRun> { hop: Hop; value: string; run: R; found: string[] }
/**
 * `routes`, when given, is the seeker: the routes to the goal from the types held, around the blocked pivots, best first. It defaults
 * to the search's own `enumerate` (cheapest first), so a caller with another seeker can keep it.
 */
export interface FollowOneInput {
  have: Observable[]; goal: Goal; limits: SearchLimits; max_fanout?: number; max_runs?: number;
  routes?: (have: string[], blocked: ReadonlySet<string>) => Route[];
}
export interface FollowOneResult<R extends HopRun> { outcome: "answered" | "blocked"; reached: Observable[]; trail: FollowItem<R>[]; blocked: string[]; caveats: string[]; complete: boolean; clean: string[] }
export interface FollowResult<R extends HopRun> {
  goals: { key: string; outcome: "answered" | "proven-negative" | "not-seen" | "blocked"; reached: Observable[] }[];
  trail: FollowItem<R>[]; caveats: string[]; refused: string[];
}

/** The most lookups one call sends, whatever the routes and values. */
export const MAX_PIVOT_RUNS = 50;

const arrives = (hop: Hop, g: Goal): boolean => (g.kind === "type" ? hop.to === g.type : hop.inventory === g.inventory);
const runCap = (n: number | undefined): number => Math.max(1, Math.min(MAX_PIVOT_RUNS, Math.floor(n ?? MAX_PIVOT_RUNS)));

/** The walk itself. `may(hop, value)` says whether one more lookup is allowed; `cap` is the number the caveat names. */
async function walk<R extends HopRun>(
  registry: Registry, observables: Observables, input: FollowOneInput, exec: (hop: Hop, value: string) => Promise<R>,
  may: (hop: Hop, value: string) => boolean, cap: number,
): Promise<FollowOneResult<R>> {
  const { goal, limits } = input;
  const fanout = Math.max(1, Math.floor(input.max_fanout ?? 5));
  const known = new Map<string, string[]>();
  const add = (o: Observable): boolean => {
    const list = known.get(o.type) ?? [];
    if (list.includes(o.value)) return false;
    list.push(o.value);
    known.set(o.type, list);
    return true;
  };
  const given = new Set<string>();
  for (const o of input.have) {
    add(o);
    given.add(`${o.type}\u0000${o.value}`);
  }
  // a value is reached only when a hop that arrives at the goal found it, and it was not given
  const reached = new Map<string, Observable>();
  const done = new Set<string>();
  const blocked: string[] = [];
  const trail: FollowItem<R>[] = [];
  const caveats: string[] = [];
  const caveat = (text: string): void => { if (!caveats.includes(text)) caveats.push(text); };
  let complete = true;

  const untried = (h: Hop): string[] => (known.get(h.from) ?? []).filter((v) => !done.has(`${h.pivot}|${v}`));
  // per pivot, the values it ran on with status done and full coverage
  const fullyRun = new Map<string, Set<string>>();
  const finish = (): FollowOneResult<R> => {
    const list = [...reached.values()];
    // a pivot is clean when it ran on every value it had, each done with full coverage: a value cut by the fan-out or the run cap,
    // or one that failed, was refused or waited for a budget, leaves it unclean
    const clean: string[] = [];
    for (const [p, values] of fullyRun) {
      const pivot = registry.pivot(p);
      const had = pivot === null ? [] : known.get(pivot.from) ?? [];
      if (had.length > 0 && had.every((v) => values.has(v))) clean.push(p);
    }
    return { outcome: list.length > 0 ? "answered" : "blocked", reached: list, trail, blocked, caveats, complete, clean };
  };
  const block = (pivot: string): boolean => {
    if (blocked.includes(pivot)) return false;
    blocked.push(pivot);
    return true;
  };
  const routesOf = (have: string[], without: ReadonlySet<string>): Route[] =>
    [...(input.routes?.(have, without) ?? enumerate(registry, have, [goal], limits, without).routes.get(goalKey(goal)) ?? [])];

  for (;;) {
    if (reached.size > 0) return finish();
    // a blocked pivot that has gained an untried value is open again
    for (const p of [...blocked]) {
      const pivot = registry.pivot(p);
      if (pivot !== null && (known.get(pivot.from) ?? []).some((v) => !done.has(`${p}|${v}`))) blocked.splice(blocked.indexOf(p), 1);
    }
    const have = [...known.entries()].filter(([, v]) => v.length > 0).map(([t]) => t);
    // Routes around the blocked pivots come first. Routes through them follow: a hop ahead of a blocked pivot may still
    // find the new values that would open it again.
    const routes = routesOf(have, new Set(blocked));
    if (blocked.length > 0) routes.push(...routesOf(have, new Set()));
    let hop: Hop | undefined;
    let newlyBlocked = false;
    for (const route of routes) {
      hop = route.hops.find((h) => untried(h).length > 0);
      if (hop !== undefined) break;
      // dry: the hop just before the first one with nothing to start from (or the last hop) is the one that ran dry
      const gap = route.hops.findIndex((h) => (known.get(h.from) ?? []).length === 0);
      const dry = route.hops[gap === -1 ? route.hops.length - 1 : gap - 1];
      if (dry !== undefined && block(dry.pivot)) newlyBlocked = true;
    }
    if (hop === undefined) {
      if (newlyBlocked) continue;
      return finish();
    }
    const pending = untried(hop);
    for (const v of pending) done.add(`${hop.pivot}|${v}`); // values beyond the fan-out cap are never run for this pivot
    let ran = 0;
    let reachedGoal = false;
    for (const value of pending.slice(0, fanout)) {
      if (!may(hop, value)) {
        caveat(`stopped after ${cap} lookups`);
        complete = false;
        return finish();
      }
      ran++;
      const r = await exec(hop, value);
      const pivot = registry.pivot(hop.pivot);
      const found = pivot !== null && r.status === "done" ? yielded(pivot, r.columns, r.rows, observables) : [];
      for (const o of found) {
        add(o);
        if (arrives(hop, goal) && !given.has(`${o.type}\u0000${o.value}`)) reached.set(`${o.type}\u0000${o.value}`, o);
      }
      if (r.status === "done") {
        if (r.coverage.kind === "partial") {
          caveat(`${hop.pivot}: partial coverage (${r.coverage.reason})`);
          complete = false;
        }
        else {
          const set = fullyRun.get(hop.pivot) ?? new Set<string>();
          set.add(value);
          fullyRun.set(hop.pivot, set);
        }
        if (!hop.confirmed) caveat(`${hop.pivot}: unconfirmed source ${hop.source}`);
      } else complete = false;
      if (r.status === "refused") {
        const why = r.reasons?.[0];
        caveat(`${hop.pivot}: refused${why === undefined ? "" : ` (${why})`}`);
      }
      trail.push({ hop, value, run: r, found: found.map((o) => o.value) });
      if (r.status === "needs_budget") {
        caveat(`${hop.pivot}: needs a budget`);
        break; // asking again for the next value would only repeat the request
      }
      if (arrives(hop, goal) && reached.size > 0) {
        reachedGoal = true; // the goal is known; the hop's other values are not worth a lookup, but the answer says so
        break;
      }
    }
    const left = pending.length - ran;
    if (reachedGoal && left > 0) caveat(`${hop.pivot}: ${left} value${left === 1 ? "" : "s"} not followed after the goal was reached`);
    else if (!reachedGoal && pending.length > fanout) {
      caveat(`${hop.pivot}: ${pending.length - fanout} values not tried (fan-out limit ${fanout})`);
      complete = false;
    }
  }
}

/**
 * The loop of the workbench's runRoute; `exec` is the only thing that can reach a source.
 * Follows the routes to one goal hop by hop until a hop that arrives at the goal finds a value not given in `have`. Each pass
 * walks the routes in order and runs the first hop that has a value not yet tried with it, up to the fan-out limit. A lookup
 * marks only that pivot and value as done, whatever it returned. A route with nothing left to try has run dry: the pivot that
 * ran dry is blocked, and stays blocked only while it has no untried value. Routes around blocked pivots are walked first, then
 * routes through them. Stops when no route has anything left to try, or after `max_runs` (at most MAX_PIVOT_RUNS) lookups.
 * `complete` is true when no fan-out cap, run cap, failure, refusal or budget wait occurred anywhere in the walk and every done run had
 * full coverage. `clean` lists the pivots that ran on every value they had, each with status done and full coverage: what design 6.4
 * asks of every hop of a route whose negative is proven.
 */
export async function followRoute<R extends HopRun>(registry: Registry, observables: Observables, input: FollowOneInput, exec: (hop: Hop, value: string) => Promise<R>): Promise<FollowOneResult<R>> {
  const cap = runCap(input.max_runs);
  let runs = 0;
  return walk(registry, observables, input, (hop, value) => { runs++; return exec(hop, value); }, () => runs < cap, cap);
}

function capped(given: Partial<SearchLimits> | undefined): SearchLimits {
  const l = { ...DEFAULT_SEARCH, ...given };
  return {
    ...l,
    max_hops: Math.min(l.max_hops, SEARCH_CAPS.max_hops),
    max_routes: Math.min(l.max_routes, SEARCH_CAPS.max_routes),
    max_steps: Math.min(l.max_steps, DEFAULT_SEARCH.max_steps),
  };
}

/**
 * Every goal in turn over one memo of (pivot, value) → run, so no lookup is sent twice; at most max_runs (50) sends in all.
 * A goal is proven negative only when its walk reached nothing and the plan gives it a route whose proof is a proven negative and
 * every one of whose hops is clean: it ran on every value it had, each with status done and full coverage (design 6.4). What happened
 * on other routes does not count against it. Blocked when nothing ran for it; else not seen. Starts the plan refuses are listed and
 * left out. Throws what planRoutes throws (too many starts or goals, a bad window) as a RangeError.
 */
export async function followRoutes<R extends HopRun>(
  registry: Registry, observables: Observables, input: PlanInput & { max_fanout?: number; max_runs?: number }, exec: (hop: Hop, value: string) => Promise<R>,
): Promise<FollowResult<R>> {
  const plan = planRoutes(registry, observables, input);
  const have: Observable[] = plan.starts.flatMap((s) => s.values.map((value) => ({ type: s.type, value })));
  const limits = capped(input.limits);
  const cap = runCap(input.max_runs);
  const memo = new Map<string, R>();
  const keyOf = (hop: Hop, value: string): string => `${hop.pivot}\u0000${value}`;
  const memoExec = async (hop: Hop, value: string): Promise<R> => {
    const k = keyOf(hop, value);
    const hit = memo.get(k);
    if (hit !== undefined) return hit;
    const r = await exec(hop, value);
    memo.set(k, r);
    return r;
  };
  const may = (hop: Hop, value: string): boolean => memo.has(keyOf(hop, value)) || memo.size < cap;

  const goals: FollowResult<R>["goals"] = [];
  const trail: FollowItem<R>[] = [];
  const inTrail = new Set<string>();
  const caveats: string[] = [];
  for (const g of plan.goals) {
    const r = have.length === 0
      ? { outcome: "blocked" as const, reached: [], trail: [], blocked: [], caveats: [], complete: true, clean: [] }
      : await walk(registry, observables, { have, goal: g.goal, limits, max_fanout: input.max_fanout }, memoExec, may, cap);
    for (const t of r.trail) {
      const k = keyOf(t.hop, t.value);
      if (!inTrail.has(k)) { inTrail.add(k); trail.push(t); }
    }
    for (const c of r.caveats) if (!caveats.includes(c)) caveats.push(c);
    const clean = new Set(r.clean);
    const proven = r.reached.length === 0
      && g.routes.some((route) => route.proof.empty === "proven-negative" && route.hops.every((h) => clean.has(h.pivot)));
    const outcome = r.outcome === "answered" ? "answered" : proven ? "proven-negative" : r.trail.length === 0 ? "blocked" : "not-seen";
    goals.push({ key: g.key, outcome, reached: r.reached });
  }
  return { goals, trail, caveats, refused: plan.refused };
}
