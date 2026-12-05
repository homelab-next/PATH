// SPDX-License-Identifier: Apache-2.0
// What each route of the service answers. The request has been admitted already (auth.ts); the body is parsed JSON or null.
import type { Json } from "../base/canonical";
import type { Schema } from "../base/schema";
import { validate } from "../base/schema";
import type { Observables } from "../catalogue/observables";
import type { Registry } from "../catalogue/registry";
import { catalogueOf } from "../catalogue/views";
import { COST_CLASSES, GRADES } from "../plan/explorer-types";
import { explorerGraph } from "../plan/graph";
import type { PlanDeps } from "../connectors/deps";
import { scrub } from "../connectors/shared";
import { proposeGoals, MAX_QUESTION } from "../goals/goals";
import type { GoalModel } from "../goals/model";
import { VERSION } from "../version";
import { followRoutes } from "../plan/follow";
import type { HopRun } from "../plan/follow";
import { explore, EXPLORE_CAPS } from "../plan/explore";
import type { ExploreInput, ExploreSort, ExploreStart } from "../plan/explore";
import { renderPivot } from "../plan/render";
import { planRoutes, SEARCH_CAPS } from "../plan/search";
import type { Goal, PlanInput, Start } from "../plan/search";
import { MAX_WHY, runLogged } from "../run/run";
import type { Spent } from "../run/run";
import type { RunDeps, RunResult } from "../run/run";
import type { TimeWindow } from "../types";
import type { Caller } from "./auth";
import type { PivotConfig } from "./config";

export interface ServiceContext { config: PivotConfig; registry: Registry; observables: Observables; deps: PlanDeps; run: RunDeps | null; model: GoalModel | null; inFlight: { n: number }; goalsInFlight: { n: number } }
export type Answer = { status: number; body: Record<string, Json> };
export interface Route { method: "GET" | "POST"; needsRun: boolean; handle: (ctx: ServiceContext, body: Json, caller: Caller) => Promise<Answer> }

/** The most values one recognise call takes. */
export const MAX_RECOGNISE = 1000;

/** A value built of plain data (the planner's and runner's results) as the JSON it is. */
const asJson = (x: object): Record<string, Json> => x as unknown as Record<string, Json>;
const refuse = (status: number, ...reasons: string[]): Answer => ({ status, body: { ok: false, reasons } });
const answer = (body: object): Answer => ({ status: 200, body: { ok: true, ...asJson(body) } });

const str: Schema = { type: "string" };
const WINDOW: Schema = { type: "object", additionalProperties: false, properties: { from: { type: ["string", "null"] }, to: { type: ["string", "null"] } } };
const START: Schema = { type: "object", additionalProperties: false, required: ["type", "value"], properties: { type: str, value: str } };
const GOAL: Schema = {
  anyOf: [
    { type: "object", additionalProperties: false, required: ["kind", "type"], properties: { kind: { const: "type" }, type: str } },
    { type: "object", additionalProperties: false, required: ["kind", "inventory"], properties: { kind: { const: "inventory" }, inventory: str } },
  ],
};
const LIMITS: Schema = {
  type: "object", additionalProperties: false,
  properties: { max_hops: { type: "integer", minimum: 1 }, max_routes: { type: "integer", minimum: 1 }, max_weight: { type: ["number", "null"], minimum: 0 }, allow_unconfirmed: { type: "boolean" } },
};
const PLAN_PROPS: Record<string, Schema> = {
  starts: { type: "array", maxItems: SEARCH_CAPS.starts, items: START },
  goals: { type: "array", maxItems: SEARCH_CAPS.goals, items: GOAL },
  window: WINDOW, limits: LIMITS,
};
// a start is a type or a column. One object keeps the reasons field by field (a bad value names `value`); the schema asks for one of the
// two keys, and a start that gives both is refused by explore with its own sentence (still a 400).
const EXPLORE_START: Schema = {
  type: "object", additionalProperties: false, anyOf: [{ required: ["type"] }, { required: ["column"] }],
  properties: { type: str, column: str, value: { type: ["string", "null"] } },
};
const EXPLORE_GOAL: Schema = { anyOf: [...GOAL.anyOf!, { type: "object", additionalProperties: false, required: ["kind", "column"], properties: { kind: { const: "column" }, column: str } }] };
const EXPLORE_FILTERS: Schema = {
  type: "object", additionalProperties: false,
  properties: { max_cost: { type: "string", enum: [...COST_CLASSES] }, min_evidence: { type: "string", enum: [...GRADES] } },
};
const EXPLORE_LIMITS: Schema = {
  type: "object", additionalProperties: false,
  properties: {
    max_hops: { type: "integer", minimum: 1, maximum: EXPLORE_CAPS.max_hops }, max_routes: { type: "integer", minimum: 1, maximum: EXPLORE_CAPS.max_routes },
    max_weight: { type: ["number", "null"], minimum: 0 }, allow_unconfirmed: { type: "boolean" },
  },
};
const EXPLORE_PROPS: Record<string, Schema> = {
  starts: { type: "array", maxItems: EXPLORE_CAPS.starts, items: EXPLORE_START },
  goals: { type: "array", maxItems: EXPLORE_CAPS.goals, items: EXPLORE_GOAL },
  window: WINDOW,
  taken: { type: "array", maxItems: EXPLORE_CAPS.taken, items: str },
  sort: { type: "string", enum: ["hops", "cost"] },
  limits: EXPLORE_LIMITS,
  filters: EXPLORE_FILTERS,
};
const RENDER_PROPS: Record<string, Schema> = { pivot: str, value: str, window: WINDOW };
const object = (properties: Record<string, Schema>, required: string[]): Schema => ({ type: "object", additionalProperties: false, required, properties });

const SCHEMAS = {
  recognise: object({ values: { type: "array", maxItems: MAX_RECOGNISE, items: str } }, ["values"]),
  routes: object(PLAN_PROPS, ["starts", "goals"]),
  explore: object(EXPLORE_PROPS, ["starts", "goals"]),
  render: object(RENDER_PROPS, ["pivot", "value"]),
  // start_types (optional): the page's start types with no value; the explorer plans from them with the value starts
  goals: object({ question: { type: "string", minLength: 1, maxLength: MAX_QUESTION }, starts: PLAN_PROPS.starts!, start_types: { type: "array", maxItems: EXPLORE_CAPS.starts, items: str }, window: WINDOW }, ["question"]),
  // no field carries query text: a body that names one is refused for its unexpected property
  run: object({ ...RENDER_PROPS, why: { type: "string", minLength: 1, maxLength: MAX_WHY }, pivot_hash: { type: ["string", "null"] }, budget: { type: ["number", "null"], minimum: 0 } }, ["pivot", "value", "why"]),
  follow: object({ ...PLAN_PROPS, why: { type: "string", minLength: 1, maxLength: MAX_WHY } }, ["starts", "goals", "why"]),
} satisfies Record<string, Schema>;

/** The body's problems as reasons naming each field, or null when it has the shape. */
function shapeProblems(schema: Schema, body: Json): string[] | null {
  const errors = validate(schema, body);
  if (errors.length === 0) return null;
  // a field's own problem first; what the body as a whole lacks after it
  const ordered = [...errors.filter((e) => e.path !== "$"), ...errors.filter((e) => e.path === "$")];
  return ordered.slice(0, 5).map((e) => `${e.path.replace(/^\$\.?/, "") || "the body"}: ${e.message}`);
}

const windowOf = (w: Json | undefined): TimeWindow => {
  const o = (w ?? {}) as { from?: string | null; to?: string | null };
  return { from: o.from ?? null, to: o.to ?? null };
};

function planInput(b: Record<string, Json>): PlanInput {
  return {
    starts: b.starts as unknown as Start[], goals: b.goals as unknown as Goal[], window: windowOf(b.window),
    ...(b.limits !== undefined ? { limits: b.limits as unknown as PlanInput["limits"] } : {}),
  };
}

function exploreInput(b: Record<string, Json>): ExploreInput {
  return {
    starts: b.starts as unknown as ExploreStart[], goals: b.goals as unknown as ExploreInput["goals"], window: windowOf(b.window),
    ...(b.taken !== undefined ? { taken: b.taken as string[] } : {}),
    ...(b.sort !== undefined ? { sort: b.sort as ExploreSort } : {}),
    ...(b.limits !== undefined ? { limits: b.limits as unknown as ExploreInput["limits"] } : {}),
    ...(b.filters !== undefined ? { filters: b.filters as unknown as ExploreInput["filters"] } : {}),
  };
}

/** The handler, once the body has its route's shape. */
const shaped = (schema: Schema, handle: (ctx: ServiceContext, body: Record<string, Json>, caller: Caller) => Promise<Answer>): Route["handle"] =>
  async (ctx, body, caller) => {
    const problems = shapeProblems(schema, body);
    return problems !== null ? refuse(400, ...problems) : handle(ctx, body as Record<string, Json>, caller);
  };

/** At most run.parallel requests of one count at once; a request over that is told to try again. */
const limitedBy = (count: (ctx: ServiceContext) => { n: number }, doing: (n: number) => string, handle: Route["handle"]): Route["handle"] => async (ctx, body, caller) => {
  const c = count(ctx);
  if (c.n >= ctx.config.run.parallel) return refuse(429, `the service is ${doing(c.n)}; try again`);
  c.n++;
  try {
    return await handle(ctx, body, caller);
  } finally {
    c.n--;
  }
};

/** Run and follow share one count. */
const limited = (handle: Route["handle"]): Route["handle"] => limitedBy((c) => c.inFlight, (n) => `running ${n} lookups`, handle);

/** A route search's own refusals (too many starts or goals, a window it cannot read) are a bad request. */
async function orBadRequest(f: () => Promise<Answer>): Promise<Answer> {
  try {
    return await f();
  } catch (err) {
    if (err instanceof RangeError) return refuse(400, err.message);
    throw err;
  }
}

function needsBudgetReason(r: Extract<RunResult, { status: "needs_budget" }>): string {
  if (r.ceiling === null) return `no ceiling is configured for ${r.unit}: set run.budgets.${r.unit}`;
  return `the lookup is taken to cost ${r.estimate?.amount ?? "an unknown number of"} ${r.unit}, more than the budget allows (ceiling ${r.ceiling})`;
}

/** A run's result as an answer: ok only when it was done; a refusal before contact, a failure, or a wait for a budget otherwise. */
function runAnswer(r: RunResult): Answer {
  switch (r.status) {
    case "done": return answer(r);
    case "refused": return { status: 200, body: { ok: false, status: r.status, reasons: r.reasons } };
    case "failed": return { status: 200, body: { ok: false, status: r.status, query: r.query, error: r.error, reasons: [r.error] } };
    case "needs_budget": return { status: 200, body: { ok: false, ...asJson(r), reasons: [needsBudgetReason(r)] } };
  }
}

type ServiceHop = HopRun & { query: string | null };
function hopRunOf(r: RunResult): ServiceHop {
  switch (r.status) {
    case "done": return { status: "done", query: r.query, coverage: r.coverage, columns: r.columns, rows: r.data };
    case "failed": return { status: "failed", query: r.query };
    case "needs_budget": return { status: "needs_budget", query: null };
    case "refused": return { status: "refused", query: null, reasons: r.reasons };
  }
}

export const ROUTES: Record<string, Route> = {
  "/v1/health": {
    method: "GET", needsRun: false,
    handle: async (ctx) => answer({ version: VERSION, run_enabled: ctx.run !== null, goals_enabled: ctx.model !== null, problems: ctx.registry.problems.length }),
  },
  "/v1/graph": { method: "GET", needsRun: false, handle: async (ctx) => answer(explorerGraph(ctx.registry)) },
  "/v1/catalogue": { method: "GET", needsRun: false, handle: async (ctx) => answer(catalogueOf(ctx.registry)) },
  "/v1/recognise": {
    method: "POST", needsRun: false,
    handle: shaped(SCHEMAS.recognise, async (ctx, b) => answer({ values: (b.values as string[]).map((value) => ({ value, type: ctx.observables.recognise(value) })) })),
  },
  "/v1/routes": {
    method: "POST", needsRun: false,
    handle: shaped(SCHEMAS.routes, async (ctx, b) => orBadRequest(async () => answer(planRoutes(ctx.registry, ctx.observables, planInput(b))))),
  },
  "/v1/explore": {
    method: "POST", needsRun: false,
    handle: shaped(SCHEMAS.explore, async (ctx, b) => orBadRequest(async () => answer(explore(ctx.registry, ctx.observables, exploreInput(b))))),
  },
  "/v1/render": {
    method: "POST", needsRun: false,
    handle: shaped(SCHEMAS.render, async (ctx, b) => {
      const r = await renderPivot(ctx.deps, { pivot: b.pivot as string, value: b.value as string, window: windowOf(b.window) });
      return { status: 200, body: asJson(r) };
    }),
  },
  "/v1/plan-goals": {
    method: "POST", needsRun: false,
    handle: async (ctx, body, caller) => {
      const model = ctx.model;
      if (model === null) return refuse(501, "no model is configured for plan-goals");
      // each call can hold a model request, so they are counted too, apart from runs
      return shaped(SCHEMAS.goals, limitedBy((x) => x.goalsInFlight, (n) => `planning goals for ${n} requests`, async (c, body2) => {
        const b = body2 as Record<string, Json>;
        const r = await proposeGoals({ registry: c.registry, observables: c.observables, model }, {
          question: b.question as string, ...(b.starts !== undefined ? { starts: b.starts as unknown as Start[] } : {}),
          ...(b.start_types !== undefined ? { start_types: b.start_types as string[] } : {}), window: windowOf(b.window),
        });
        return r.ok ? answer({ proposal: r.proposal }) : { status: 200, body: { ok: false, reasons: r.reasons } };
      }))(ctx, body, caller);
    },
  },
  "/v1/run": {
    method: "POST", needsRun: true,
    handle: shaped(SCHEMAS.run, limited(async (ctx, body, caller) => {
      const b = body as Record<string, Json>;
      const r = await runLogged(ctx.run!, {
        pivot: b.pivot as string, value: b.value as string, window: windowOf(b.window), why: b.why as string, caller: caller.name,
        pivot_hash: (b.pivot_hash as string | null | undefined) ?? null, budget: (b.budget as number | null | undefined) ?? null,
      });
      return runAnswer(r);
    })),
  },
  "/v1/follow": {
    method: "POST", needsRun: true,
    handle: shaped(SCHEMAS.follow, limited(async (ctx, body, caller) => {
      const b = body as Record<string, Json>;
      const input = planInput(b);
      const why = b.why as string;
      const run = ctx.run!;
      return orBadRequest(async () => {
        const spent: Spent = new Map(); // one tally for the whole follow: the ceiling caps its total
        const r = await followRoutes<ServiceHop>(ctx.registry, ctx.observables, input, async (hop, value) =>
          hopRunOf(await runLogged(run, { pivot: hop.pivot, value, window: input.window, why: `${why} — ${hop.title}`.slice(0, MAX_WHY), caller: caller.name, spent })));
        return answer(r);
      });
    })),
  },
  "/v1/log": { method: "GET", needsRun: true, handle: async (ctx) => answer(ctx.run!.log.head()) },
};

/** Paths and secrets a message could carry, longest first: kept out of a 500's reason. */
export function redactionsOf(ctx: ServiceContext, extra: readonly string[] = []): string[] {
  const out = [ctx.config.data_dir, ...ctx.config.roots.map((r) => r.path), ...(ctx.config.secrets_file === null ? [] : [ctx.config.secrets_file]), ...extra];
  return out.filter((s) => s.length > 2).sort((a, b) => b.length - a.length);
}

/** The reason a 500 gives: the first line of the error, without the places and values it should not show. */
export function failureReason(ctx: ServiceContext, err: unknown, extra: readonly string[] = []): string {
  const line = (err instanceof Error ? err.message : String(err)).split("\n")[0]!.slice(0, 300);
  return `the service could not answer: ${scrub(line, redactionsOf(ctx, extra))}`;
}
