// SPDX-License-Identifier: Apache-2.0
// What the page knows, in one place: views read `state` and call `update`, and repaint when told. Nothing is saved.
import type { Catalogue } from "../catalogue/views";
import type { GoalProposal } from "../goals/check";
import type { ExplorePlan, ExploreSort, ExploreTypeStart } from "../plan/explore";
import type { Goal, RoutePlan } from "../plan/search";
import type { ExploreFilters, ExplorerGraph, NodeRef } from "../plan/explorer-types";
import type { DraftHop, DraftStart, PlanDraft } from "../plan/finalplan";
import type { ExploreHop, ExploreStart } from "../plan/explore";
import type { ExploreRequestV2, GoalRef, Health } from "./api";
import { DEFAULT_VIEW } from "./session";
import type { ViewState } from "./session";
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

  // explorer v2: the graph, the mixed refs, the answer, the plan being assembled, the view and the selection
  xgraph: ExplorerGraph | null;
  xgraphError: string | null;
  refs: { starts: NodeRef[]; goals: GoalRef[] };
  filters: Required<ExploreFilters>;
  /** The explorer's answer for the current refs and filters, why it failed, and whether the refs or filters changed since. */
  found: ExplorePlan | null;
  foundError: string | null;
  stale: boolean;
  /** The picks; its starts and goals are rebuilt from `refs` by `draftOf`. */
  draft: PlanDraft;
  planNote: string | null;
  view: ViewState["view"];
  /** The view before focus switched to Path. */
  prevView: ViewState["view"];
  depth: number;
  kinds: ViewState["kinds"];
  pathShows: ViewState["pathShows"];
  field: boolean;
  /** The found route under the pointer (or focus) in the paths list: drawn as a faint hint on the graph, never as the plan. */
  hover: string | null;
  /** Find a node: the text. */
  find: string;
  /** The selected node. */
  node: NodeRef | null;
  /** Type ids whose satellites are shown. */
  expanded: string[];
  /** The column a person marked as their pivot field in focus mode. */
  pivotField: string | null;
  situation: string;
  suggestNote: string | null;
}

export class Store {
  state: State = {
    health: null, catalogue: null, starts: [], startTypes: [], goals: [], taken: [], sort: "hops", explore: null, exploreError: null, chosen: null, window: { from: null, to: null }, plan: null, planError: null, route: null, proposal: null,
    tab: "types", values: emptyValues([]), selected: null, needToken: false,
    xgraph: null, xgraphError: null, refs: { starts: [], goals: [] }, filters: { max_cost: "XL", min_evidence: "weak" },
    found: null, foundError: null, stale: false, draft: { starts: [], goals: [], picks: [] }, planNote: null,
    view: DEFAULT_VIEW.view, prevView: DEFAULT_VIEW.view, depth: DEFAULT_VIEW.depth, kinds: { ...DEFAULT_VIEW.kinds }, pathShows: DEFAULT_VIEW.pathShows, field: DEFAULT_VIEW.field, hover: null,
    find: "", node: null, expanded: [], pivotField: null, situation: "", suggestNote: null,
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

// explorer v2 helpers

/** A ref as the person reads it. */
export const refLabel = (r: GoalRef): string => (r.kind === "type" ? r.type : r.kind === "column" ? r.column : `inventory ${r.inventory}`);
/** The key a ref has in the explorer's goals and the plan JSON. */
export const refKey = (r: GoalRef): string => (r.kind === "type" ? `type:${r.type}` : r.kind === "column" ? `column:${r.column}` : `inventory:${r.inventory}`);

/** The request for POST /v1/explore: refs as they are, 20 routes, the filters; unconfirmed sources are allowed only at floor weak (R5). */
export function exploreRequestOf(state: State): ExploreRequestV2 {
  const starts: ExploreStart[] = state.refs.starts.map((r) => (r.kind === "type" ? { type: r.type, value: null } : { column: r.column, value: null }));
  return {
    starts, goals: state.refs.goals.map((g) => ({ ...g })), window: { from: null, to: null }, sort: "hops",
    limits: { max_routes: 20, allow_unconfirmed: state.filters.min_evidence === "weak" }, filters: { ...state.filters },
  };
}

/** A route's hop as a plan hop: the fields the plan keeps (the answer carries them when the request had filters). */
export function draftHopOf(hop: ExploreHop): DraftHop {
  return {
    pivot: hop.pivot, title: hop.title, pivot_hash: hop.pivot_hash ?? "", source: hop.source, from: hop.from, reaches: [...hop.reaches],
    in_columns: [...(hop.in_columns ?? [])], out_columns: [...(hop.out_columns ?? [])], evidence: hop.evidence ?? "weak", cost_class: hop.cost_class ?? "XL",
    weight: hop.weight, unit: hop.unit, needs_window: hop.needs_window, gate: [...(hop.gate ?? [])],
    ...(hop.inventory !== null ? { inventory: hop.inventory } : {}),
  };
}

/** The draft with starts and goals taken from the current refs (a column start carries its column's type). */
export function draftOf(state: State): PlanDraft {
  const cols = new Map((state.xgraph?.columns ?? []).map((c) => [c.key, c.type]));
  const starts: DraftStart[] = state.refs.starts.map((r) => (r.kind === "type" ? { kind: "type", type: r.type } : { kind: "column", column: r.column, type: cols.get(r.column) ?? null }));
  return { starts, goals: state.refs.goals.map((g) => ({ ...g })), picks: state.draft.picks };
}

const REFS = ["refs", "filters"] as const;
/** The patch to apply when refs or filters may change: a real change marks the paths stale. Pure. */
export function withRefsChanged(state: State, patch: Partial<State>): Partial<State> {
  const changes = REFS.some((k) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(state[k]));
  return changes ? { ...patch, stale: true } : patch;
}
