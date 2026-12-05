// SPDX-License-Identifier: Apache-2.0
// The one way pivot sends a query to a source: rendered again here, checked again, and recorded in the run log around the contact.
import type { Json } from "../base/canonical";
import { isPlainObject } from "../base/canonical";
import type { InventoryManifest } from "../catalogue/inventories";
import type { PivotManifest, SourceManifest } from "../catalogue/registry";
import type { Connector, QueryOutcome, QueryRequest } from "../connectors";
import type { PlanDeps } from "../connectors/deps";
import { scrub } from "../connectors/shared";
import { GuardError } from "../guard/sqlguard";
import { observe } from "../plan/observe";
import { emptyMeans, readingOf } from "../plan/proof";
import { locationsOf, prepare, rowsHash, withoutLocation } from "../plan/render";
import type { Cost, Coverage, EmptyMeans, Observed, TimeWindow } from "../types";
import { isCoverage } from "../types";
import type { RunLog } from "./log";
import type { ResultStore } from "./results";

export interface RunDeps extends PlanDeps { log: RunLog; results: ResultStore | null; budgets: Record<string, number> }
/**
 * What a series of runs has spent so far, per cost unit. Pass one map to every run of a follow: the ceiling then caps the follow's
 * total, not each lookup. A run adds its cost once its query is issued, whatever the source answers.
 */
export type Spent = Map<string, number>;
export interface RunInput { pivot: string; value: string; window: TimeWindow; why: string; caller: string; pivot_hash?: string | null; budget?: number | null; spent?: Spent | null }
export type RunResult =
  | { status: "done"; query: string; seq: number; outcome: "answered" | "empty" | "partial"; rows: number; rows_hash: string; coverage: Coverage;
      columns: string[]; data: Json[][]; empty: EmptyMeans | null; reading: string; observed: Observed; cost: Cost | null }
  | { status: "failed"; query: string; error: string }
  | { status: "needs_budget"; estimate: Cost | null; ceiling: number | null; unit: string }
  | { status: "refused"; reasons: string[] };

export const MAX_WHY = 500;

const firstLine = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split("\n")[0]!;
const refusedBy = (err: unknown): { status: "refused"; reasons: string[] } =>
  ({ status: "refused", reasons: err instanceof GuardError ? [...err.violations] : [firstLine(err)] });
const isCost = (c: unknown): c is Cost => isPlainObject(c) && typeof c.amount === "number" && Number.isFinite(c.amount) && c.amount >= 0 && typeof c.unit === "string";
/** A cost in the given unit with a finite amount of zero or more. */
const isEstimate = (c: unknown, unit: string): c is Cost => isCost(c) && c.unit === unit;
const isAmount = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

/** Where the source is: kept out of an error before it is written to the log or returned. */
const redactions = (source: SourceManifest): string[] => locationsOf(source);

interface Issue {
  deps: RunDeps; input: RunInput; pivot: PivotManifest; source: SourceManifest; inventory: InventoryManifest | null; connector: Connector;
  req: QueryRequest; text: string; purpose: "result" | "estimate";
}
type Issued = { status: "done"; query: string; seq: number; out: QueryOutcome; rows_hash: string; empty: EmptyMeans | null } | { status: "failed"; query: string; error: string };

/** query.issued, committed; then the contact; then query.result or query.failed. */
async function issueAndRun(q: Issue): Promise<Issued> {
  const { deps, input, pivot, source, inventory, connector, req } = q;
  const issued = deps.log.append("query.issued", {
    pivot: pivot.id, pivot_hash: pivot.hash, source: source.id, source_hash: source.hash,
    inventory: inventory === null ? null : { id: inventory.id, hash: inventory.hash, complete: inventory.complete },
    connector: source.connector, text: q.text, bound: { ...req.bound }, window: { ...req.window }, why: input.why, caller: input.caller, purpose: q.purpose,
  });
  const query = `Q-${issued.seq}`;
  const fail = (error: string): Issued => {
    deps.log.append("query.failed", { query, error });
    return { status: "failed", query, error };
  };

  const started = Date.now();
  let out: QueryOutcome;
  try {
    out = await connector.run(req);
    // an engine's own words about a partial answer are logged and returned, so they lose the source's location as an error does
    if (out.coverage?.kind === "partial" && typeof out.coverage.detail === "string") {
      out = { ...out, coverage: { ...out.coverage, detail: scrub(out.coverage.detail, redactions(source)) } };
    }
  } catch (err) {
    return fail(scrub(firstLine(err), redactions(source)));
  }
  let payload: Record<string, Json>;
  let hash: string;
  let empty: EmptyMeans | null;
  try {
    if (!isCoverage(out.coverage)) return fail("the source returned an invalid result: coverage is malformed");
    if (!Array.isArray(out.columns) || !out.columns.every((c) => typeof c === "string") || !Array.isArray(out.rows) || !out.rows.every(Array.isArray)) {
      return fail("the source returned an invalid result: columns are not a list of strings");
    }
    if (out.cost !== null && !isCost(out.cost)) return fail("the source returned an invalid result: cost is malformed");
    hash = rowsHash(out.columns, out.rows);
    const rows = out.rows.length;
    empty = emptyMeans(q.purpose === "result" ? pivot : null, inventory, out.coverage, rows);
    const kept = deps.results === null ? null : deps.results.put(out.raw);
    payload = {
      query, rows, rows_hash: hash, coverage: { ...out.coverage }, cost: out.cost === null ? null : { amount: out.cost.amount, unit: out.cost.unit },
      duration_ms: Date.now() - started, empty, result: kept,
    };
  } catch (err) {
    return fail(scrub(firstLine(err), redactions(source)));
  }
  const entry = deps.log.append("query.result", payload);
  return { status: "done", query, seq: entry.seq, out, rows_hash: hash, empty };
}

/**
 * Runs a pivot on a value with custody. Renders and checks it again from the registry as it is now (nothing a caller rendered is
 * trusted), keeps a costly pivot within the configured ceiling for its unit (less what `spent` says has gone already), writes query.issued before the source is contacted and
 * query.result or query.failed after. A refusal or a wait for a budget before any contact writes nothing.
 */
export async function runLogged(deps: RunDeps, input: RunInput): Promise<RunResult> {
  if (typeof input.why !== "string" || input.why.trim() === "" || input.why.length > MAX_WHY) {
    return { status: "refused", reasons: [`a run needs a why (at most ${MAX_WHY} characters)`] };
  }
  const p = await prepare(deps, { pivot: input.pivot, value: input.value, window: input.window });
  if (!("rendered" in p)) return { status: "refused", reasons: p.reasons };
  const { rendered, pivot, source, connector } = p;
  if (input.pivot_hash != null && input.pivot_hash !== pivot.hash) {
    return { status: "refused", reasons: [`pivot ${pivot.id} has changed since it was rendered`] };
  }
  const inventory = pivot.inventory === null ? null : deps.registry.inventory(pivot.inventory);
  const unit = source.cost.unit;
  const issue = { deps, input, pivot, source, inventory, connector };
  let req: QueryRequest = { ...p.req, bound: { ...p.req.bound }, window: { ...p.req.window } };
  let charged: Cost | null = null;

  if (rendered.weight > 0) {
    const configured = Object.hasOwn(deps.budgets, unit) ? deps.budgets[unit] : undefined;
    const ceiling = isAmount(configured) ? configured : null;
    let estimate: Cost | null = isEstimate(rendered.estimate, unit) ? rendered.estimate : null;
    if (ceiling === null) return { status: "needs_budget", estimate: { amount: Math.max(rendered.weight, estimate?.amount ?? 0), unit }, ceiling: null, unit };
    // the request may lower the ceiling, never raise it
    const asked = input.budget ?? ceiling;
    if (!isAmount(asked)) return { status: "refused", reasons: ["the budget must be a number of zero or more"] };
    // what is left for this run: the figure, less what the runs that share `spent` have already used
    const used = input.spent?.get(unit) ?? 0;
    const budget = Math.max(0, Math.min(asked, ceiling) - used);
    // the declared weight is the least a run costs: past the budget, nothing is sent, not even an estimate
    if (budget <= 0 || rendered.weight > budget) return { status: "needs_budget", estimate: { amount: Math.max(rendered.weight, estimate?.amount ?? 0), unit }, ceiling, unit };
    req = { ...req, budget };
    let estimateReq: QueryRequest | null;
    let estimateText = "";
    try {
      estimateReq = connector.estimateRequest(req);
      if (estimateReq !== null) estimateText = withoutLocation(connector.render(estimateReq), source);
    } catch (err) {
      const r = refusedBy(err);
      return { status: "refused", reasons: r.reasons.map((x) => scrub(x, redactions(source))) };
    }
    if (estimateReq !== null) {
      // pricing that asks the source is a query like any other: issued, run and recorded before it is read
      const priced = await issueAndRun({ ...issue, req: estimateReq, text: estimateText, purpose: "estimate" });
      estimate = null;
      if (priced.status === "done") {
        try {
          const read = connector.readEstimate(priced.out);
          estimate = isEstimate(read, unit) ? read : null;
        } catch {
          estimate = null;
        }
      }
    }
    // the pivot's declared weight is the least a run of it is taken to cost; an estimate can only raise that
    const cost: Cost = { amount: Math.max(rendered.weight, estimate?.amount ?? 0), unit };
    if (cost.amount > budget) return { status: "needs_budget", estimate: cost, ceiling, unit };
    charged = cost;
  }

  const ran = await issueAndRun({ ...issue, req, text: rendered.text, purpose: "result" });
  if (charged !== null && input.spent != null) input.spent.set(charged.unit, (input.spent.get(charged.unit) ?? 0) + charged.amount);
  if (ran.status === "failed") return ran;
  const { out } = ran;
  const rows = out.rows.length;
  return {
    status: "done", query: ran.query, seq: ran.seq, outcome: out.coverage.kind === "partial" ? "partial" : rows === 0 ? "empty" : "answered",
    rows, rows_hash: ran.rows_hash, coverage: out.coverage, columns: out.columns, data: out.rows, empty: ran.empty,
    reading: readingOf(rows, out.coverage, ran.empty, inventory), observed: observe(pivot, input.value, out.columns, out.rows, deps.observables), cost: out.cost,
  };
}
