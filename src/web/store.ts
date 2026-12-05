// SPDX-License-Identifier: Apache-2.0
// What the page knows, in one place: views read `state` and call `update`, and repaint when told. Nothing is saved.
import type { Catalogue } from "../catalogue/views";
import type { ExplorePlan } from "../plan/explore";
import type { ExploreFilters, ExplorerGraph, NodeRef } from "../plan/explorer-types";
import type { DraftHop, DraftStart, PlanDraft } from "../plan/finalplan";
import type { ExploreHop, ExploreStart } from "../plan/explore";
import type { ExploreRequestV2, GoalRef, Health } from "./api";
import { DEFAULT_VIEW } from "./session";
import type { ViewState } from "./session";

export interface State {
  health: Health | null;
  catalogue: Catalogue | null;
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
    health: null, catalogue: null, needToken: false,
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
