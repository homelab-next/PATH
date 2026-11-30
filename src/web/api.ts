// SPDX-License-Identifier: Apache-2.0
// The page's calls to the service. The token is held in this closure and sent as a header: never in storage and never in a URL.
import type { Catalogue } from "../catalogue/views";
import type { GoalProposal } from "../goals/check";
import type { ExploreLimits, ExplorePlan, ExploreSort, ExploreStart } from "../plan/explore";
import type { ExploreFilters, ExplorerGraph, NodeRef } from "../plan/explorer-types";
import type { Rendered } from "../plan/render";
import type { Goal, RoutePlan, Start } from "../plan/search";
import type { RunResult } from "../run/run";
import type { TimeWindow } from "../types";

export interface Health { ok: true; version: string; run_enabled: boolean; goals_enabled: boolean; problems: number }
export interface Recognised { value: string; type: string | null }
export type RunAnswer = (Extract<RunResult, { status: "done" }> & { ok: true }) | { ok: false; status?: string; reasons: string[]; query?: string };
export type GoalsAnswer = { ok: true; proposal: GoalProposal } | { ok: false; reasons: string[] };
export interface RoutesInput { starts: Start[]; goals: Goal[]; window: TimeWindow }
/** The body of POST /v1/explore: starts with or without a value, the hops taken so far, the sort and the limits. */
export interface ExploreRequest { starts: ExploreStart[]; goals: Goal[]; window: TimeWindow; taken?: string[]; sort?: ExploreSort; limits?: Partial<ExploreLimits> }
/** A start or goal of the explorer page: a type, a column (`source.table.column`), or (goals only) an inventory. */
export type GoalRef = NodeRef | { kind: "inventory"; inventory: string };
/** The body of POST /v1/explore as the page sends it: mixed type and column starts and goals, and the filters. */
export interface ExploreRequestV2 {
  starts: ExploreStart[]; goals: GoalRef[]; window: TimeWindow; sort?: ExploreSort; limits?: Partial<ExploreLimits>; filters?: ExploreFilters;
}
export interface RenderInput { pivot: string; value: string; window: TimeWindow }
export interface RunInput extends RenderInput { why: string; pivot_hash: string }

export interface Api {
  health(): Promise<Health>;
  catalogue(): Promise<Catalogue>;
  recognise(values: string[]): Promise<Recognised[]>;
  routes(input: RoutesInput): Promise<RoutePlan>;
  /** Plans only: the explorer never runs a lookup. A refusal is an ApiError with its sentence. */
  explore(input: ExploreRequest): Promise<ExplorePlan>;
  /** The explorer graph: types, columns, sources and graded pivots. */
  graph(): Promise<ExplorerGraph>;
  /** Plans from mixed type and column starts and goals under filters. Plans only. */
  exploreV2(input: ExploreRequestV2): Promise<ExplorePlan>;
  render(input: RenderInput): Promise<Rendered>;
  run(input: RunInput): Promise<RunAnswer>;
  /** start_types: the page's start types with no value; the explorer plans the proposal from them too. */
  planGoals(input: { question: string; starts: Start[]; start_types?: string[] }): Promise<GoalsAnswer>;
  setToken(token: string | null): void;
}

/** A call the service refused (a 4xx or 5xx): its status and its reasons. 401 means a token is needed. */
export class ApiError extends Error {
  readonly status: number;
  readonly reasons: string[];
  constructor(status: number, reasons: string[]) {
    super(reasons.join("; ") || `the service answered ${status}`);
    this.status = status;
    this.reasons = reasons;
  }
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export function makeApi(fetcher: Fetcher): Api {
  let token: string | null = null;
  async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (token !== null) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetcher(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    let data: unknown = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    const o = (typeof data === "object" && data !== null ? data : {}) as { ok?: boolean; reasons?: unknown };
    // render, run and plan-goals answer a refusal as 200 with ok false: the caller shows its reasons
    if (!res.ok) throw new ApiError(res.status, Array.isArray(o.reasons) ? o.reasons.map(String) : []);
    return data as T;
  }
  return {
    health: () => call("GET", "/v1/health"),
    catalogue: () => call("GET", "/v1/catalogue"),
    recognise: async (values) => (await call<{ values: Recognised[] }>("POST", "/v1/recognise", { values })).values,
    routes: (input) => call("POST", "/v1/routes", input),
    explore: (input) => call("POST", "/v1/explore", input),
    graph: () => call("GET", "/v1/graph"),
    exploreV2: (input) => call("POST", "/v1/explore", input),
    render: (input) => call("POST", "/v1/render", input),
    run: (input) => call("POST", "/v1/run", input),
    planGoals: (input) => call("POST", "/v1/plan-goals", input),
    setToken: (t) => { token = t === "" ? null : t; },
  };
}

/** An error as one line of text for the person: the service's reasons, or the first line of what went wrong. */
export function reasonText(err: unknown): string {
  if (err instanceof ApiError) return err.reasons.length > 0 ? err.reasons.join("; ") : `the service answered ${err.status}`;
  return (err instanceof Error ? err.message : String(err)).split("\n")[0]!;
}
