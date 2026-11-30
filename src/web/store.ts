// SPDX-License-Identifier: Apache-2.0
// What the page knows, in one place: views read `state` and call `update`, and repaint when told. Nothing is saved.
import type { Catalogue } from "../catalogue/views";
import type { GoalProposal } from "../goals/check";
import type { ExplorePlan, ExploreSort, ExploreTypeStart } from "../plan/explore";
import type { Goal, RoutePlan } from "../plan/search";
import type { Health } from "./api";
import { emptyValues } from "./valuegraph";
import type { ValueGraph } from "./valuegraph";

/** A pasted value and the type it is taken to be (null: no type, not sent). */
export interface StartItem { value: string; type: string | null }
export interface State {
  health: Health | null;
  catalogue: Catalogue | null;
  starts: StartItem[];
  /** Start types with no value (chips): the explorer plans from them as from a typed value. */
  startTypes: string[];
  goals: Goal[];
  window: { from: string | null; to: string | null };
  /** The pivots taken so far, in the order chosen: the explorer's reached set grows by each. */
  taken: string[];
  sort: ExploreSort;
  /** The explorer's answer for the current question, and why it was refused. */
  explore: ExplorePlan | null;
  exploreError: string | null;
  /** The explore route the Types graph marks (its id). */
  chosen: string | null;
  /** The old planner's answer; kept for compatibility, the routes view no longer fills it. */
  plan: RoutePlan | null;
  planError: string | null;
  /** The route whose hops the Types graph marks. */
  route: { goal: string; index: number } | null;
  proposal: GoalProposal | null;
  tab: "types" | "values";
  values: ValueGraph;
  /** A type id on the Types tab, a value key on the Values tab. */
  selected: string | null;
  /** The service answered 401: the page asks for a token. */
  needToken: boolean;
}

export class Store {
  state: State = {
    health: null, catalogue: null, starts: [], startTypes: [], goals: [], taken: [], sort: "hops", explore: null, exploreError: null, chosen: null, window: { from: null, to: null }, plan: null, planError: null, route: null, proposal: null,
    tab: "types", values: emptyValues([]), selected: null, needToken: false,
  };
  private readonly listeners = new Set<() => void>();

  /** True once the page is torn down: a timer that fires after that does nothing. */
  closed = false;

  update(patch: Partial<State>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of [...this.listeners]) fn();
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }
}

/** The starts the service is sent: those with a type. */
export const typedStarts = (state: State): { type: string; value: string }[] => state.starts.filter((s): s is { value: string; type: string } => s.type !== null).map((s) => ({ type: s.type, value: s.value }));

/** The most starts the explorer takes (EXPLORE_CAPS.starts: the service refuses more; src/web imports only types from the planner). */
export const MAX_EXPLORE_STARTS = 50;

/** The starts the explorer is sent: the typed values first, then each start type with no value that has none, once, as `value: null`;
 * at most MAX_EXPLORE_STARTS of them (`startsLeftOut` counts the rest). */
export function exploreStarts(state: State): ExploreTypeStart[] {
  return allExploreStarts(state).slice(0, MAX_EXPLORE_STARTS);
}

/** How many starts `exploreStarts` leaves out for the cap. */
export function startsLeftOut(state: State): number {
  return Math.max(0, allExploreStarts(state).length - MAX_EXPLORE_STARTS);
}

function allExploreStarts(state: State): ExploreTypeStart[] {
  const out: ExploreTypeStart[] = typedStarts(state);
  // a type that already has a value is not sent again with none
  const seen = new Set(out.map((s) => s.type));
  for (const t of state.startTypes) {
    if (seen.has(t)) continue;
    seen.add(t);
    out.push({ type: t, value: null });
  }
  return out;
}

const QUESTION = ["starts", "startTypes", "goals"] as const;

/** The patch to apply when starts, start types or goals may change: a real change clears `taken` and `chosen` (a new question starts the
 * reached set again). Any other patch (the sort among them) is returned as it is. Pure. */
export function withStartsChanged(state: State, patch: Partial<State>): Partial<State> {
  const changes = QUESTION.some((k) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(state[k]));
  return changes ? { ...patch, taken: [], chosen: null } : patch;
}
