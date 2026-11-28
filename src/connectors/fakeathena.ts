// SPDX-License-Identifier: Apache-2.0
// The fakeathena connector: guarded SQL over a synthetic lake (one SQLite file that says it is one), billed by what the statement would scan.
// It reaches no network: it imports no network connector, and its queries run in a local child process, as a sql source's do.
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Cost } from "../types";
import type { SourceManifest } from "../catalogue/manifests";
import { assertReadOnly, checkGuardedShape, checkGuardrails, GuardError } from "../guard/sqlguard";
import type { TableGuard } from "../guard/sqlguard";
import { readLakeCatalog } from "../synth/format";
import type { LakeCatalog } from "../synth/format";
import { ESTIMATE_PREFIX, isEstimate, pricingOf, scanOf, tableProblem } from "./fakeathena-cost";
import type { Pricing, Scan } from "./fakeathena-cost";
import { renderLiteral } from "./literals";
import { LocalQueryHost } from "./local-host";
import { effectiveBound, PLACEHOLDER } from "./placeholders";
import { renderSql, sqlRaw } from "./sqlite";
import { ConnectorError } from "./types";
import type { Connector, ConnectorContext, QueryOutcome, QueryRequest } from "./types";

const SCAN_COLUMNS = ["bytes_scanned", "billed_bytes", "partitions", "usd"] as const;
const isCount = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0;

/** The stats a fakeathena result's raw bytes carry; null when they carry none. Pure. */
export function statsOfRaw(bytes: Uint8Array): Scan | null {
  let doc: unknown;
  try {
    doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return null;
  const stats = (doc as { stats?: unknown }).stats;
  if (typeof stats !== "object" || stats === null || Array.isArray(stats)) return null;
  const s = stats as Record<string, unknown>;
  if (!SCAN_COLUMNS.every((k) => isCount(s[k]))) return null;
  return { bytes_scanned: s.bytes_scanned as number, billed_bytes: s.billed_bytes as number, partitions: s.partitions as number, usd: s.usd as number };
}

export class FakeAthenaConnector implements Connector {
  readonly kind = "fakeathena" as const;
  private db: Database | null = null;
  private lake: LakeCatalog | null = null;
  private host: LocalQueryHost | null = null;
  private readonly pricing: Pricing;

  constructor(private readonly source: SourceManifest, _ctx: ConnectorContext) {
    this.pricing = pricingOf(source.cost);
  }

  /** The lake file: a path relative to the manifest, which may lead outside the root (the source is accepted only from a trusted root). */
  private path(): string {
    const path = resolve(this.source.dir, this.source.location);
    if (!existsSync(path)) throw new ConnectorError(`lake file not found: ${this.source.location}`);
    return path;
  }

  /** The lake's catalog, read once on this thread from a read-only handle that close() closes. */
  private catalog(): LakeCatalog {
    if (this.lake !== null) return this.lake;
    const path = this.path();
    let db: Database;
    try {
      db = new Database(path, { readonly: true });
    } catch {
      throw new ConnectorError(`${this.source.location} is not a synthetic lake`);
    }
    const lake = readLakeCatalog(db);
    if (lake === null) {
      db.close();
      throw new ConnectorError(`${this.source.location} is not a synthetic lake`);
    }
    for (const t of this.source.tables) {
      if (!lake.tables.some((l) => l.name === t.name)) {
        db.close();
        throw new ConnectorError(`table ${t.name} is not in the lake`);
      }
    }
    this.db = db;
    this.lake = lake;
    return lake;
  }

  private guards(): TableGuard[] {
    return this.source.tables.filter((t) => t.guarded).map((t) => ({ table: t.name, time_column: t.time_column, large_columns: t.large_columns }));
  }

  /** Guards the request as the trino connector does (a literal rendering, with an estimate's prefix in place) and keeps it to its own tables. Returns the statement without the prefix. */
  private check(req: QueryRequest): { rest: string; estimate: boolean; lake: LakeCatalog } {
    const estimate = isEstimate(req.text);
    const rest = estimate ? req.text.replace(/^\s*explain\s*\([^)]*\)\s*/i, "") : req.text;
    const guarded = estimate ? ESTIMATE_PREFIX + rest : rest;
    const bound = effectiveBound(req);
    const sql = guarded.replace(PLACEHOLDER, (_m, n: string) => {
      if (!Object.hasOwn(bound, n)) throw new ConnectorError(`no value is bound for placeholder {${n}}`);
      return renderLiteral(n, bound[n] ?? null);
    });
    assertReadOnly(sql);
    const guards = this.guards();
    const window = req.window.from === null || req.window.to === null
      ? null
      : { from: renderLiteral("window.from", req.window.from), to: renderLiteral("window.to", req.window.to) };
    const violations = [...checkGuardedShape(sql, guards, window, this.source.limits.max_rows), ...checkGuardrails(sql, guards)];
    if (violations.length > 0) throw new GuardError(violations);
    const lake = this.catalog();
    const problem = tableProblem(rest, this.source.id, this.source.tables.map((t) => t.name), lake);
    if (problem !== null) throw new ConnectorError(problem);
    return { rest, estimate, lake };
  }

  render(req: QueryRequest): string {
    this.check(req);
    return renderSql(req);
  }

  /** A per-lookup source's price, known without the lake; else null (the estimate is a query of its own). Never opens the file. */
  async estimate(_req: QueryRequest): Promise<Cost | null> {
    return this.pricing.per_lookup !== null ? { amount: this.pricing.per_lookup, unit: "USD" } : null;
  }

  /** The EXPLAIN of the same text, answered from the lake's partition list; null for a per-lookup source. */
  estimateRequest(req: QueryRequest): QueryRequest | null {
    if (this.pricing.per_lookup !== null) return null;
    return { ...req, text: `${ESTIMATE_PREFIX}${req.text.replace(/[\s;]+$/, "")}`, max_rows: 2, budget: null };
  }

  /** The price an estimate's one row states, in USD; null for anything else. */
  readEstimate(out: QueryOutcome): Cost | null {
    if (out.coverage.kind !== "full" || out.rows.length !== 1) return null;
    if (out.columns.length !== SCAN_COLUMNS.length || !SCAN_COLUMNS.every((c, i) => out.columns[i] === c)) return null;
    const usd = out.rows[0]![3];
    return isCount(usd) ? { amount: usd, unit: "USD" } : null;
  }

  async run(req: QueryRequest): Promise<QueryOutcome> {
    const { rest, estimate, lake } = this.check(req);
    const scan = scanOf(rest, req.window, lake, this.pricing);
    if (estimate) {
      const columns = [...SCAN_COLUMNS];
      const rows = [[scan.bytes_scanned, scan.billed_bytes, scan.partitions, scan.usd]];
      return { columns, rows, raw: sqlRaw(columns, rows), media: "application/json", coverage: { kind: "full" }, cost: null };
    }
    const cost: Cost = { amount: scan.usd, unit: "USD" };
    if (req.budget !== null && req.budget < cost.amount) {
      throw new ConnectorError(`the budget of ${req.budget} USD is below the cost of this query (${cost.amount} USD); not run`);
    }
    // each query carries its own price to the child, which writes it into the result beside the rows
    const spec = { kind: "fakeathena" as const, path: this.path(), scan, cost };
    this.host ??= new LocalQueryHost(spec);
    return this.host.query(req, spec);
  }

  close(): void {
    this.host?.close();
    this.host = null;
    this.db?.close();
    this.db = null;
    this.lake = null;
  }
}
