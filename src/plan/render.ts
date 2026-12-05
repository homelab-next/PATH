// SPDX-License-Identifier: Apache-2.0
// What a pivot on a value over a window would send its source, with every guard the connector runs. Contacts nothing, writes nothing.
import type { Json } from "../base/canonical";
import { canonical, isPlainObject } from "../base/canonical";
import { sha256Hex } from "../base/hash";
import { pivotWeight } from "../catalogue/manifests";
import type { PivotManifest, SourceManifest } from "../catalogue/registry";
import type { Bound, Connector, QueryRequest } from "../connectors";
import type { PlanDeps } from "../connectors/deps";
import { scrub } from "../connectors/shared";
import { GuardError } from "../guard/sqlguard";
import type { Cost, TimeWindow } from "../types";
import { PivotError, bindPivot } from "./pivots";
import { caveatsOf, hopFor, routeProof } from "./search";
import type { RouteProof } from "./search";
import { checkWindow } from "./window";

/** A copy of the bound values taken once, so the caller cannot change them while the query runs; or why they are refused. */
export function checkBound(bound: unknown): Bound | string {
  if (!isPlainObject(bound)) return "the bound values must be a mapping of name to value";
  const out: Bound = {};
  for (const [name, v] of Object.entries(bound)) {
    if (v === null || typeof v === "string") out[name] = v;
    else if (typeof v === "number" && Number.isFinite(v)) out[name] = v;
    else return `the value for {${name}} is ${typeof v === "number" ? "not a finite number" : `a ${Array.isArray(v) ? "list" : typeof v}`}; only strings, finite numbers and null can be bound`;
  }
  return out;
}

export function rowsHash(columns: string[], rows: Json[][]): string {
  return sha256Hex(canonical({ columns, rows }));
}

/** Where a source is: its location (with and without a trailing slash), its origin and host when it is a URL, its folder and root. Longest first. */
export function locationsOf(source: SourceManifest): string[] {
  const out = [source.location, source.location.replace(/\/+$/, ""), source.dir, source.root];
  try {
    const u = new URL(source.location);
    if (u.host !== "") out.push(u.origin, u.host, u.hostname);
  } catch {
    // a path, not a URL
  }
  return [...new Set(out.filter((s) => s.length > 2))].sort((a, b) => b.length - a.length);
}

/**
 * What a render answer and the log show of a rendered query: an http request's base URL, where it stands after the method, replaced
 * by the source's id in braces (`GET {reputation}/v1/…`). Nothing else is rewritten, so the query shown is the query sent: only an
 * http render's text is built from the location.
 */
export function withoutLocation(text: string, source: SourceManifest): string {
  if (source.connector !== "http") return text;
  const method = /^[A-Z]+ /.exec(text)?.[0];
  const base = source.location.replace(/\/+$/, "");
  if (method === undefined || !text.startsWith(base, method.length)) return text;
  return `${method}{${source.id}}${text.slice(method.length + base.length)}`;
}

export interface RenderInput { pivot: string; value: string; window: TimeWindow }
export type Rendered =
  | {
    ok: true; pivot: string; pivot_hash: string; source: string; source_hash: string; connector: string; text: string; bound: Bound; window: TimeWindow;
    weight: number; unit: string; estimate: Cost | null; proof: RouteProof; caveats: string[];
  }
  | { ok: false; reasons: string[] };

type Prepared = { rendered: Extract<Rendered, { ok: true }>; pivot: PivotManifest; source: SourceManifest; connector: Connector; req: QueryRequest };

const firstLine = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split("\n")[0]!;
const refusedBy = (err: unknown): { ok: false; reasons: string[] } =>
  ({ ok: false, reasons: err instanceof GuardError ? [...err.violations] : [firstLine(err)] });

/**
 * The same checks as renderPivot, also returning what a caller needs in order to run it: the pivot and source as the registry has them
 * now, the pooled connector, and the request. For src/run and for the workbench's runner. Contacts no source and writes nothing.
 */
export async function prepare(deps: PlanDeps, input: RenderInput): Promise<Prepared | { ok: false; reasons: string[] }> {
  const pivot = deps.registry.pivot(input.pivot);
  if (pivot === null) return { ok: false, reasons: [`unknown pivot: ${input.pivot}`] };
  let bound: { text: string; bound: Bound };
  try {
    bound = bindPivot(pivot, input.value, deps.observables);
  } catch (err) {
    if (err instanceof PivotError) return { ok: false, reasons: [err.message] };
    throw err;
  }
  const window = checkWindow(input.window);
  if (typeof window === "string") return { ok: false, reasons: [window] };
  if (pivot.needs_window && (window.from === null || window.to === null)) {
    return { ok: false, reasons: [`pivot ${pivot.id} needs a window with both ends set`] };
  }
  const source = deps.registry.source(pivot.source);
  // the registry refuses a pivot whose source it does not hold; this is the runner's refusal, should one slip through
  if (source === null) return { ok: false, reasons: [`unknown source: ${pivot.source}`] };
  const req: QueryRequest = {
    text: bound.text, bound: bound.bound, window, max_rows: source.limits.max_rows, timeout_ms: source.limits.timeout_ms, budget: null,
  };
  let connector: Connector;
  let text: string;
  try {
    connector = deps.pool.for(source);
    // the source's address stays on the server: the text shown and logged names the source by id, and source_hash binds it
    text = withoutLocation(connector.render(req), source);
  } catch (err) {
    const r = refusedBy(err);
    return { ok: false, reasons: r.reasons.map((x) => scrub(x, locationsOf(source))) };
  }
  let estimate: Cost | null;
  try {
    estimate = await connector.estimate(req);
  } catch {
    estimate = null;
  }

  // The one-hop route over this pivot: its hop, caveats and proof are built by the search's own helpers.
  const hop = hopFor(deps.registry, pivot.id);
  const hops = hop === null ? [] : [hop];

  const rendered: Extract<Rendered, { ok: true }> = {
    ok: true, pivot: pivot.id, pivot_hash: pivot.hash, source: source.id, source_hash: source.hash, connector: source.connector,
    text, bound: { ...req.bound }, window: { ...window },
    weight: pivotWeight(pivot, source), unit: hop?.unit ?? source.cost.unit, estimate,
    proof: routeProof(deps.registry, hops), caveats: caveatsOf(deps.registry, hops, window),
  };
  return { rendered, pivot, source, connector, req };
}

/** Renders what the source would be sent and runs every guard the connector runs. Contacts no source and writes nothing. */
export async function renderPivot(deps: PlanDeps, input: RenderInput): Promise<Rendered> {
  const p = await prepare(deps, input);
  return "rendered" in p ? p.rendered : p;
}
