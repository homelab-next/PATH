// SPDX-License-Identifier: Apache-2.0
// Slice 15, Task 11: acceptance. A tiny synthetic company is built twice in a fresh temporary folder (removed after), its root is
// loaded as a trusted root, and every pivot below is run through the run log, as the service and the CLI run one. Everything in
// it is synthetic: the company, its addresses (computed, never written out here) and its storylines.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { ConnectorPool, makeConnector } from "../../src/connectors";
import type { QueryRequest } from "../../src/connectors";
import { statsOfRaw } from "../../src/connectors/fakeathena";
import { ESTIMATE_PREFIX, MIN_BILLED_BYTES, TB, FAKEATHENA_USD_PER_TB } from "../../src/connectors/fakeathena-cost";
import { GuardError } from "../../src/guard/sqlguard";
import { RunLog } from "../../src/run/log";
import type { LogEntry } from "../../src/run/log";
import { ResultStore } from "../../src/run/results";
import { runLogged } from "../../src/run/run";
import type { RunDeps, RunInput, RunResult, Spent } from "../../src/run/run";
import { verifyLog } from "../../src/run/verify";
import { Secrets } from "../../src/secrets";
import { buildSynth, type SynthBuild } from "../../src/synth/build";
import { makeCompany } from "../../src/synth/company";
import { makeMess } from "../../src/synth/mess";
import { TINY_PARAMS } from "../../src/synth/params";
import { readGroundTruth, type GroundTruth } from "../../src/synth/truth";
import type { TimeWindow } from "../../src/types";
import { cleanUp } from "../helpers/temp-dir";

const NINE = ["backup-job", "cloud-key", "crypto-miner", "insider-exfil", "it-admin", "password-spray", "phish-chain", "smart-tv", "vpn-travel"];
/** The content digest of the TINY_PARAMS company: the rows, not the file layout. A change to the generator, a storyline or the mess moves it. */
const TINY_DIGEST = "ed5ba20f7baf2b5e87d3ca6b32419addf090976547fa0a21293a948e5744d851";
/** sha256 of src/guard/sqlguard.ts. A change to the guard is deliberate: last for the SQLite dialect and the exported `select *` pattern. */
const GUARD_PIN = "2b0b2f728ade23d429d8daa6b94151f1e49a0635244b5745d960fb28caa50a43";

const PERIOD: TimeWindow = { from: "2026-10-01T00:00:00.000Z", to: "2026-10-05T00:00:00.000Z" };
const DAY_ONE: TimeWindow = { from: "2026-10-01T00:00:00.000Z", to: "2026-10-02T00:00:00.000Z" };

let base: string | undefined;
let a: SynthBuild;
let b: SynthBuild;
let registry: Registry;
let observables: Observables;
let pool: ConnectorPool;
let lake: Database;
let sessions = 0;
const opened: RunLog[] = [];
const realFetch = globalThis.fetch;
let fetches = 0;

beforeAll(() => {
  globalThis.fetch = Object.assign(async () => { fetches++; throw new Error("no network in the synthetic company"); }, { preconnect: () => {} }) as typeof fetch;
  base = mkdtempSync(join(tmpdir(), "pivot-synth-acceptance-"));
  a = buildSynth(join(base, "a"), TINY_PARAMS);
  b = buildSynth(join(base, "b"), TINY_PARAMS);
  registry = Registry.load([{ path: a.root, trusted: true, credentials: [] }]);
  observables = new Observables(registry.types());
  pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
  lake = new Database(a.lake, { readonly: true });
}, 120_000);
afterAll(() => {
  // every step runs and the suite's own folder goes by its exact path, even when a test failed or setup stopped short
  cleanUp(base, [
    () => { globalThis.fetch = realFetch; },
    ...opened.map((l) => () => l.close()),
    () => pool?.closeAll(),
    () => lake?.close(),
  ]);
});

/** A run log and a result store of their own, in the test folder, over the shared registry and pool. */
function session(budgets: Record<string, number>): { deps: RunDeps; log: string; results: string } {
  const dir = join(base!, `session-${++sessions}`);
  mkdirSync(dir);
  const log = join(dir, "run-log.sqlite");
  const results = join(dir, "results");
  const runLog = RunLog.open(log, { version: "acceptance" });
  opened.push(runLog);
  return { deps: { registry, pool, observables, log: runLog, results: new ResultStore(results), budgets }, log, results };
}
const input = (pivot: string, value: string, window: TimeWindow, over: Partial<RunInput> = {}): RunInput =>
  ({ pivot, value, window, why: "acceptance of the synthetic company", caller: "loopback", ...over });
const entries = (deps: RunDeps): LogEntry[] => deps.log.read();
const issued = (deps: RunDeps, purpose: "estimate" | "result"): LogEntry[] => entries(deps).filter((e) => e.type === "query.issued" && e.payload.purpose === purpose);
const truthOf = (id: string): GroundTruth => readGroundTruth(readFileSync(join(a.truth, `${id}.json`)))!;
const done = (r: RunResult): Extract<RunResult, { status: "done" }> => {
  expect(r.status).toBe("done");
  return r as Extract<RunResult, { status: "done" }>;
};

/** Every regular file under a folder, relative, sorted with `<`. */
function files(dir: string, at = ""): string[] {
  return readdirSync(join(dir, at)).flatMap((n) => {
    const rel = at === "" ? n : `${at}/${n}`;
    return statSync(join(dir, rel)).isDirectory() ? files(dir, rel) : [rel];
  }).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
}

/**
 * What a pivot's statement costs over a window, worked out here from the lake's own lists (_lake_tables, _lake_partitions): the days the
 * window touches, the share of the table's columns the statement names, at least ten megabytes billed, five dollars a terabyte.
 */
function priceFromPartitions(pivotId: string, window: TimeWindow): { bytes: number; usd: number } {
  const pivot = registry.pivot(pivotId)!;
  const table = registry.source(pivot.source)!.tables[0]!.name;
  const t = lake.query("SELECT columns FROM _lake_tables WHERE name = ?").get(table) as { columns: string };
  const columns = JSON.parse(t.columns) as string[];
  const text = pivot.query.toLowerCase().replace(/'[^']*'/g, "''").replace(/\{[^}]*\}/g, "");
  const named = columns.filter((c) => new RegExp(`(?<![\\w$])${c}(?![\\w$])`).test(text)).length;
  const first = window.from!.slice(0, 10);
  const last = new Date(Date.parse(window.to!) - 1).toISOString().slice(0, 10);
  const parts = lake.query("SELECT bytes FROM _lake_partitions WHERE tbl = ? AND dt >= ? AND dt <= ?").all(table, first, last) as { bytes: number }[];
  const bytes = Math.ceil(parts.reduce((s, p) => s + p.bytes, 0) * named / columns.length);
  const billed = Math.max(bytes, MIN_BILLED_BYTES);
  return { bytes, usd: Math.round(billed * FAKEATHENA_USD_PER_TB / TB * 1e6) / 1e6 };
}

// ---------- determinism ----------

test("the tiny company's digest is the one this test holds", () => {
  expect(a.digest).toBe(TINY_DIGEST);
  expect(lake.query("SELECT value FROM _lake_meta WHERE key = 'digest'").get()).toEqual({ value: TINY_DIGEST });
});

test("two builds in two folders have the same lake bytes, root files and truth files", () => {
  expect(b.digest).toBe(a.digest);
  expect(readFileSync(b.lake).equals(readFileSync(a.lake))).toBe(true);
  for (const [x, y] of [[a.root, b.root], [a.truth, b.truth]] as const) {
    expect(files(y)).toEqual(files(x));
    for (const f of files(x)) expect({ f, same: readFileSync(join(y, f)).equals(readFileSync(join(x, f))) }).toEqual({ f, same: true });
  }
});

test("all nine storylines are placed in the tiny company", () => {
  expect(a.storylines.map((s) => s.id)).toEqual(NINE);
  expect(a.left_out).toEqual([]);
  expect(files(a.truth)).toEqual([...NINE.map((id) => `${id}.json`), "mess.json", "source-health-1.json"].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
  for (const id of NINE) expect(truthOf(id).storyline).toBe(id);
  expect(a.tasks.map((t) => t.storyline)).toEqual([...NINE, "source-health-1"]);
});

test("every truth the tiny company writes is format 2: the nine storylines' with their parts, and the week's source health", () => {
  for (const id of NINE) expect([truthOf(id).format, truthOf(id).kind, truthOf(id).parts!.map((p) => p.id).filter((x) => x !== "not-benign")]).toEqual([2, "storyline", ["verdict", "entities", "window"]]);
  const health = truthOf("source-health-1");
  expect([health.format, health.kind, health.task.case_type, health.task.starting]).toEqual([2, "source-health", "source-gap", []]);
});

test("every ground-truth entity is a value in at least one lake row", () => {
  const tables = (lake.query("SELECT name, columns FROM _lake_tables ORDER BY name").all() as { name: string; columns: string }[])
    .map((t) => ({ name: t.name, columns: JSON.parse(t.columns) as string[] }));
  const missing: string[] = [];
  let checked = 0;
  for (const id of NINE) {
    for (const e of truthOf(id).entities) {
      checked++;
      const found = tables.some((t) => t.columns.some((c) => lake.query(`SELECT 1 FROM "${t.name}" WHERE "${c}" = ? LIMIT 1`).get(e.value) !== null));
      if (!found) missing.push(`${id}: ${e.role} ${e.value}`);
    }
  }
  expect(checked).toBeGreaterThan(30);
  expect(missing).toEqual([]);
});

test("site-a is never the site whose flows are not collected, for every number of sites", () => {
  const mess = JSON.parse(readFileSync(join(a.truth, "mess.json"), "utf8")) as { record: { rule: string; detail: { site?: string } }[] };
  const coverage = mess.record.find((r) => r.rule === "coverage")!;
  expect(coverage.detail.site).toBe("site-b");
  for (let sites = 2; sites <= 8; sites++) {
    const m = makeMess(makeCompany({ ...TINY_PARAMS, sites }));
    const site = m.record.find((r) => r.rule === "coverage")!.detail.site;
    expect({ sites, site }).toEqual({ sites, site: `site-${String.fromCharCode(96 + sites)}` });
    expect(site).not.toBe("site-a");
  }
});

// ---------- cost and pruning, through the run log ----------

// host_to_processes on a server: a costly pivot whose estimate, even over one day of the tiny lake, is above the source's weight,
// so the price charged is the estimate and not the weight.
const SERVER = (): string => truthOf("crypto-miner").task.starting[0]!.value;
const COSTLY = "host_to_processes";

test("a costly pivot with no budget for USD is needs_budget and nothing is written to the log", async () => {
  const { deps } = session({});
  const r = await runLogged(deps, input(COSTLY, SERVER(), PERIOD));
  expect(r).toMatchObject({ status: "needs_budget", ceiling: null, unit: "USD" });
  expect(entries(deps).map((e) => e.type)).toEqual(["log.opened"]);
});

test("with a budget, the estimate is a query of its own in the log (purpose estimate) and the result's cost is the estimate", async () => {
  const { deps } = session({ USD: 5 });
  const r = done(await runLogged(deps, input(COSTLY, SERVER(), PERIOD)));
  expect(entries(deps).map((e) => e.type)).toEqual(["log.opened", "query.issued", "query.result", "query.issued", "query.result"]);
  const [est] = issued(deps, "estimate");
  expect(est!.payload.text as string).toStartWith(ESTIMATE_PREFIX);
  expect(est!.seq).toBe(2);
  expect(issued(deps, "result").map((e) => e.seq)).toEqual([4]);
  const want = priceFromPartitions(COSTLY, PERIOD);
  expect(r.cost).toEqual({ amount: want.usd, unit: "USD" });
  expect(r.rows).toBeGreaterThan(0);
});

test("the same pivot over one day costs less than over the whole period, by the partitions' bytes", async () => {
  const { deps } = session({ USD: 5 });
  const whole = done(await runLogged(deps, input(COSTLY, SERVER(), PERIOD)));
  const day = done(await runLogged(deps, input(COSTLY, SERVER(), DAY_ONE)));
  const wantWhole = priceFromPartitions(COSTLY, PERIOD);
  const wantDay = priceFromPartitions(COSTLY, DAY_ONE);
  expect(wantDay.bytes).toBeGreaterThan(MIN_BILLED_BYTES);
  expect(wantDay.usd).toBeGreaterThan(registry.source("process")!.cost.weight);
  expect(wantDay.bytes).toBeLessThan(wantWhole.bytes);
  expect(whole.cost).toEqual({ amount: wantWhole.usd, unit: "USD" });
  expect(day.cost).toEqual({ amount: wantDay.usd, unit: "USD" });
  expect(day.cost!.amount).toBeLessThan(whole.cost!.amount);
});

test("a ceiling below the estimate is needs_budget with the estimate, and the result query was never issued", async () => {
  const want = priceFromPartitions(COSTLY, PERIOD);
  const weight = registry.source("process")!.cost.weight;
  expect(want.usd / 2).toBeGreaterThan(weight); // the ceiling lets the estimate be asked for, and is below its answer
  const { deps } = session({ USD: want.usd / 2 });
  const r = await runLogged(deps, input(COSTLY, SERVER(), PERIOD));
  expect(r).toEqual({ status: "needs_budget", estimate: { amount: want.usd, unit: "USD" }, ceiling: want.usd / 2, unit: "USD" });
  expect(issued(deps, "estimate").length).toBe(1);
  expect(issued(deps, "result")).toEqual([]);
});

test("a shared spent map stops the second lookup of a follow once the ceiling is used", async () => {
  const want = priceFromPartitions(COSTLY, PERIOD);
  const { deps } = session({ USD: want.usd * 1.5 });
  const spent: Spent = new Map();
  done(await runLogged(deps, input(COSTLY, SERVER(), PERIOD, { spent })));
  expect(spent.get("USD")).toBe(want.usd);
  const second = await runLogged(deps, input(COSTLY, SERVER(), PERIOD, { spent }));
  expect(second).toMatchObject({ status: "needs_budget", estimate: { amount: want.usd, unit: "USD" } });
  expect(issued(deps, "result").length).toBe(1);
  expect(spent.get("USD")).toBe(want.usd);
});

test("the reputation pivot costs its per_lookup, with no estimate query", async () => {
  const { deps } = session({ USD: 5 });
  const r = done(await runLogged(deps, input("domain_to_reputation", "update.demodisplays.example", truthOf("smart-tv").task.window)));
  expect(r.cost).toEqual({ amount: 0.002, unit: "USD" });
  expect(issued(deps, "estimate")).toEqual([]);
  expect(entries(deps).map((e) => e.type)).toEqual(["log.opened", "query.issued", "query.result"]);
  expect(r.data.map((row) => row[1])).toEqual(["benign"]);
});

test("a free pivot on assets runs with no budget and still reports what it scanned", async () => {
  const { deps, results } = session({});
  const host = truthOf("crypto-miner").task.starting[0]!.value;
  const r = done(await runLogged(deps, input("host_to_asset", host, PERIOD)));
  expect(r.rows).toBe(1);
  expect(issued(deps, "estimate")).toEqual([]);
  const kept = entries(deps).find((e) => e.type === "query.result")!.payload.result as { sha256: string };
  const stats = statsOfRaw(readFileSync(join(results, kept.sha256)))!;
  expect(stats.bytes_scanned).toBeGreaterThan(0);
  expect(stats.partitions).toBe(1);
});

test("the stored result of every query holds its bytes scanned, and verifyLog passes", async () => {
  const { deps, log, results } = session({ USD: 5 });
  const tv = truthOf("smart-tv").task;
  done(await runLogged(deps, input(COSTLY, SERVER(), PERIOD)));
  done(await runLogged(deps, input("address_to_lease", tv.starting[0]!.value, tv.window)));
  done(await runLogged(deps, input("address_to_queries_guest", tv.starting[0]!.value, tv.window)));
  done(await runLogged(deps, input("domain_to_reputation", "stream.demodisplays.example", tv.window)));
  const kept = entries(deps).filter((e) => e.type === "query.result");
  expect(kept.length).toBe(6); // two estimates and four results
  for (const e of kept) {
    const raw = readFileSync(join(results, (e.payload.result as { sha256: string }).sha256));
    const doc = JSON.parse(raw.toString("utf8")) as { columns: string[]; rows: unknown[][] };
    const scanned = doc.columns[0] === "bytes_scanned" ? doc.rows[0]![0] : statsOfRaw(raw)?.bytes_scanned;
    expect({ query: e.payload.query, scanned: typeof scanned }).toEqual({ query: e.payload.query, scanned: "number" });
  }
  const report = verifyLog(log, { results });
  expect(report.ok).toBe(true);
  expect(report.bad_results).toEqual([]);
});

// ---------- the guard, the network, and a storyline end to end ----------

test("the guard changes only on purpose: src/guard/sqlguard.ts has its pinned hash", () => {
  const text = readFileSync(join(import.meta.dir, "..", "..", "src", "guard", "sqlguard.ts"));
  expect(createHash("sha256").update(text).digest("hex")).toBe(GUARD_PIN);
});

test("an agent-style query on a costly source without the window shape is refused before any contact, with the guard's sentence", async () => {
  const c = makeConnector(registry.source("signins")!, { secrets: new Secrets({}, null), observables });
  const handle = (): unknown => (c as unknown as { db: Database | null; host: unknown }).db ?? (c as unknown as { host: unknown }).host;
  const req: QueryRequest = { text: "select user, src_ip from signins where user = {who} limit 50", bound: { who: truthOf("vpn-travel").task.starting[0]!.value }, window: PERIOD, max_rows: 50, timeout_ms: 5000, budget: 5 };
  try {
    let err: unknown = null;
    try { c.render(req); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(GuardError);
    expect((err as GuardError).violations).toEqual([
      "the where clause must begin with ts >= {window.from} and ts < {window.to}",
      "needs a time filter on ts",
    ]);
    expect(c.run(req)).rejects.toBeInstanceOf(GuardError);
    expect(c.estimateRequest(req)).not.toBeNull();
    expect(c.run(c.estimateRequest(req)!)).rejects.toBeInstanceOf(GuardError);
    expect(handle()).toBeNull(); // the lake was never opened, and no query child was started
  } finally { c.close(); }
});

test("a truth's values are found in the lake by its storyline's task alone: starting value, window, catalogue pivots", async () => {
  // smart-tv: the analyst is given one address and a window; the pivots the catalogue offers from an address, then from the domains it
  // looked up, reach every entity the truth names.
  const truth = truthOf("smart-tv");
  const { starting, window } = truth.task;
  expect(starting).toEqual([{ type: "address", value: starting[0]!.value }]);
  const { deps } = session({ USD: 5 });
  const seen = new Set<string>();
  const run = async (pivot: string, value: string): Promise<Extract<RunResult, { status: "done" }>> => {
    const r = done(await runLogged(deps, input(pivot, value, window)));
    for (const row of r.data) for (const cell of row) if (typeof cell === "string") seen.add(cell);
    return r;
  };
  const address = starting[0]!.value;
  const asset = await run("address_to_asset", address);
  expect(asset.rows).toBe(0);
  expect(asset.empty).toBe("proven-negative");
  await run("address_to_lease", address);
  const queries = await run("address_to_queries_guest", address);
  const domains = queries.data.map((row) => row[0] as string);
  expect(domains.length).toBeGreaterThan(0);
  for (const d of domains) {
    await run("domain_to_addresses", d);
    const rep = await run("domain_to_reputation", d);
    expect(rep.data.map((row) => row[1])).toEqual(["benign"]);
  }
  const unreached = truth.entities.filter((e) => !seen.has(e.value) && e.value !== address).map((e) => `${e.role}: ${e.value}`);
  expect(unreached).toEqual([]);
  expect(verifyLog(join(base!, `session-${sessions}`, "run-log.sqlite"), { results: join(base!, `session-${sessions}`, "results") }).ok).toBe(true);
});

const ROOT = join(import.meta.dir, "..", "..");
const NETWORK = [/\bfetch\b/, /\bBun\.(?:connect|listen|serve)\b/, /\bWebSocket\b/, /["']node:(?:net|http|https|http2|tls|dgram|dns)["']/];
function tsUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? tsUnder(join(dir, n)) : n.endsWith(".ts") ? [join(dir, n)] : []));
}

// Last in the file: it counts what every test before it did.
test("a build and every query of this file called fetch zero times, and no file of the synth code or the connector names a network API", () => {
  expect(sessions).toBeGreaterThan(5);
  expect(fetches).toBe(0);
  const code = [...tsUnder(join(ROOT, "src", "synth")), join(ROOT, "src", "connectors", "fakeathena.ts"), join(ROOT, "src", "connectors", "fakeathena-cost.ts"), join(ROOT, "scripts", "make-synth.ts")];
  expect(code.length).toBeGreaterThan(10);
  const hits: string[] = [];
  for (const f of code) {
    const text = readFileSync(f, "utf8");
    for (const re of NETWORK) if (re.test(text)) hits.push(`${f.slice(ROOT.length + 1)}: ${re}`);
    if (/from\s+["'][^"']*connectors\/(?:http|trino)["']|from\s+["']\.\/(?:http|trino)["']/.test(text)) hits.push(`${f.slice(ROOT.length + 1)}: imports a network connector`);
  }
  expect(hits).toEqual([]);
});
