// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { ConnectorPool } from "../../src/connectors";
import type { Connector, QueryOutcome, QueryRequest } from "../../src/connectors";
import { Secrets } from "../../src/secrets";
import type { TimeWindow } from "../../src/types";
import { RunLog } from "../../src/run/log";
import { ResultStore } from "../../src/run/results";
import { runLogged } from "../../src/run/run";
import type { RunDeps, RunInput } from "../../src/run/run";
import { verifyLog } from "../../src/run/verify";
import { renderPivot } from "../../src/plan/render";
import { sampleDeps } from "../helpers/sample-deps";
import { startTrino } from "../helpers/trino-standin";

const W: TimeWindow = { from: "2026-11-16T00:00:00.000Z", to: "2026-11-23T00:00:00.000Z" };
const ok: RunInput = { pivot: "address_to_asset", value: "192.0.2.10", window: W, why: "x", caller: "loopback" };
const verdict: RunInput = { pivot: "address_to_verdict", value: "192.0.2.10", window: W, why: "x", caller: "loopback" };

let dir: string;
let sample: ReturnType<typeof sampleDeps>;
let deps: RunDeps;
let logPath: string;
let resultsDir: string;
let fixtureHits = 0;
const realFetch = globalThis.fetch;
const fixtureRequests = (): number => fixtureHits;

/** Calls `before` each time a connector's run is entered, before the source is contacted. */
function wrapRun(d: RunDeps, before: (req: QueryRequest) => void): void {
  const real = d.pool.for.bind(d.pool);
  const wrapped = new WeakSet<Connector>();
  d.pool.for = (source) => {
    const c = real(source);
    if (!wrapped.has(c)) {
      wrapped.add(c);
      const run = c.run.bind(c);
      c.run = (req) => { before(req); return run(req); };
    }
    return c;
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "run-"));
  sample = sampleDeps(dir);
  logPath = join(dir, "run-log.sqlite");
  resultsDir = join(dir, "results");
  deps = { ...sample.deps, log: RunLog.open(logPath, { version: "test" }), results: new ResultStore(resultsDir), budgets: {} };
  fixtureHits = 0;
  globalThis.fetch = Object.assign((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(sample.fixture.url)) fixtureHits++;
    return realFetch(input, init);
  }, realFetch);
});
afterEach(() => {
  globalThis.fetch = realFetch;
  deps.log.close();
  sample.close();
  rmSync(dir, { recursive: true, force: true });
});

test("issued is in the log before the source is contacted, and the result after", async () => {
  const seen: number[] = [];
  wrapRun(deps, () => seen.push(deps.log.head().entries)); // records the log length at the moment run() is entered
  const r = await runLogged(deps, { pivot: "address_to_asset", value: "192.0.2.10", window: W, why: "triage", caller: "loopback" });
  expect(r).toMatchObject({ status: "done", outcome: "answered", rows: 1, reading: "1 rows · in Asset list", empty: null });
  const [, issued, result] = deps.log.read();
  expect(seen).toEqual([2]);
  expect(issued).toMatchObject({ type: "query.issued", payload: { pivot: "address_to_asset", bound: { value: "192.0.2.10" }, why: "triage", caller: "loopback", purpose: "result", inventory: { id: "assets", complete: true } } });
  expect(result).toMatchObject({ type: "query.result", payload: { query: "Q-2", rows: 1, coverage: { kind: "full" } } });
  expect(verifyLog(logPath, { results: resultsDir }).ok).toBe(true);
});

test("the issued entry names what ran and the result entry what came back", async () => {
  const r = await runLogged(deps, ok);
  if (r.status !== "done") throw new Error(JSON.stringify(r));
  const pivot = deps.registry.pivot("address_to_asset")!;
  const source = deps.registry.source("assets")!;
  const inv = deps.registry.inventory("assets")!;
  const [, issued, result] = deps.log.read();
  expect(issued!.payload).toEqual({
    pivot: pivot.id, pivot_hash: pivot.hash, source: source.id, source_hash: source.hash,
    inventory: { id: inv.id, hash: inv.hash, complete: true }, connector: "files", text: issued!.payload.text!,
    bound: { value: "192.0.2.10" }, window: { ...W }, why: "x", caller: "loopback", purpose: "result",
  });
  expect(issued!.payload.text).toContain("from assets where address =");
  expect(Object.keys(result!.payload).sort()).toEqual(["cost", "coverage", "duration_ms", "empty", "query", "result", "rows", "rows_hash"]);
  expect(result!.payload).toMatchObject({ query: "Q-2", rows: 1, rows_hash: r.rows_hash, empty: null });
  expect(r).toMatchObject({ query: "Q-2", seq: 3, columns: ["asset"], data: [["ws-10.example.net"]], observed: { pivot: "address_to_asset", from: { type: "address", value: "192.0.2.10" } } });
  const kept = result!.payload.result as { sha256: string; bytes: number };
  expect(readdirSync(resultsDir)).toEqual([kept.sha256]);
  expect(statSync(join(resultsDir, kept.sha256)).mode & 0o777).toBe(0o600);
  expect(statSync(join(resultsDir, kept.sha256)).size).toBe(kept.bytes);
});

test("an address absent from a complete inventory is a proven negative", async () => {
  const r = await runLogged(deps, { pivot: "address_to_asset", value: "203.0.113.250", window: W, why: "x", caller: "loopback" });
  expect(r).toMatchObject({ status: "done", outcome: "empty", empty: "proven-negative", reading: "No rows · proven negative · not in Asset list, which is complete for internal hosts" });
});

test("the same question of an incomplete list is only not seen", async () => {
  const r = await runLogged(deps, { pivot: "address_to_asset_by_lease", value: "203.0.113.250", window: W, why: "x", caller: "loopback" });
  expect(r).toMatchObject({ status: "done", outcome: "empty", empty: "not-seen" });
  expect(deps.log.read()[2]).toMatchObject({ type: "query.result", payload: { empty: "not-seen" } });
});

test("a refusal writes nothing", async () => {
  for (const input of [{ ...ok, value: "nope" }, { ...ok, why: "" }, { ...ok, why: "w".repeat(501) }, { ...ok, pivot_hash: "0".repeat(64) }, { ...ok, pivot: "none" }]) {
    expect((await runLogged(deps, input)).status).toBe("refused");
  }
  expect((await runLogged(deps, { ...ok, why: "" }))).toEqual({ status: "refused", reasons: ["a run needs a why (at most 500 characters)"] });
  expect(deps.log.head().entries).toBe(1);
});

test("a stale pivot_hash says the pivot changed", async () => {
  const r = await runLogged(deps, { ...ok, pivot_hash: "0".repeat(64) });
  expect(r).toEqual({ status: "refused", reasons: ["pivot address_to_asset has changed since it was rendered"] });
  const fresh = await runLogged(deps, { ...ok, pivot_hash: deps.registry.pivot("address_to_asset")!.hash });
  expect(fresh.status).toBe("done");
});

test("a costly pivot with no configured ceiling needs a budget and sends nothing", async () => {
  const r = await runLogged(deps, { ...verdict, budget: 100 });
  expect(r).toMatchObject({ status: "needs_budget", ceiling: null, unit: "lookups" });
  expect(fixtureRequests()).toBe(0);
  expect(deps.log.head().entries).toBe(1);
});

test("a costly pivot within the configured ceiling runs", async () => {
  deps.budgets = { lookups: 10 };
  let budget = null as number | null;
  wrapRun(deps, (req) => { budget = req.budget; });
  const r = await runLogged(deps, verdict);
  expect(r).toMatchObject({ status: "done", cost: { unit: "lookups" } });
  expect(fixtureRequests()).toBe(1);
  expect(budget).toBe(10);
});

test("a request cannot raise the ceiling", async () => {
  deps.budgets = { lookups: 3 };
  const r = await runLogged(deps, { ...verdict, budget: 100 });
  expect(r).toMatchObject({ status: "needs_budget", ceiling: 3, unit: "lookups", estimate: { amount: 5, unit: "lookups" } });
  expect(fixtureRequests()).toBe(0);
  expect(deps.log.head().entries).toBe(1);
});

test("a request's budget below the estimate needs a budget; one under the ceiling is the one sent", async () => {
  deps.budgets = { lookups: 10 };
  expect(await runLogged(deps, { ...verdict, budget: 4 })).toMatchObject({ status: "needs_budget", ceiling: 10 });
  let budget = null as number | null;
  wrapRun(deps, (req) => { budget = req.budget; });
  expect(await runLogged(deps, { ...verdict, budget: 6 })).toMatchObject({ status: "done" });
  expect(budget).toBe(6);
});

test("a source error is a failed query with a scrubbed first line", async () => {
  deps.budgets = { lookups: 10 };
  sample.fixture.stop();
  const r = await runLogged(deps, verdict);
  if (r.status !== "failed") throw new Error(JSON.stringify(r));
  expect(r.query).toBe("Q-2");
  expect(r.error).not.toContain(sample.fixture.url);
  expect(r.error).not.toContain("127.0.0.1");
  expect(r.error).not.toContain("\n");
  const types = deps.log.read().map((e) => e.type);
  expect(types).toEqual(["log.opened", "query.issued", "query.failed"]);
  expect(deps.log.read()[2]!.payload).toEqual({ query: "Q-2", error: r.error });
  expect(verifyLog(logPath, { results: resultsDir }).ok).toBe(true);
});

test("a malformed outcome is a failed query with the runner's message", async () => {
  const bad = (patch: Partial<QueryOutcome>) => {
    const real = deps.pool.for.bind(deps.pool);
    deps.pool.for = (source) => {
      const c = real(source);
      return Object.assign(Object.create(Object.getPrototypeOf(c) as object) as Connector, c, {
        run: async (req: QueryRequest) => ({ ...(await c.run(req)), ...patch }),
      });
    };
    return () => { deps.pool.for = real; };
  };
  const cases: [Partial<QueryOutcome>, string][] = [
    [{ coverage: { kind: "most" } as unknown as QueryOutcome["coverage"] }, "the source returned an invalid result: coverage is malformed"],
    [{ columns: [1] as unknown as string[] }, "the source returned an invalid result: columns are not a list of strings"],
    [{ rows: "x" as unknown as QueryOutcome["rows"] }, "the source returned an invalid result: columns are not a list of strings"],
    [{ cost: { amount: -1, unit: "x" } }, "the source returned an invalid result: cost is malformed"],
  ];
  for (const [patch, error] of cases) {
    const undo = bad(patch);
    const r = await runLogged(deps, ok);
    undo();
    expect(r).toMatchObject({ status: "failed", error });
    expect(deps.log.read().at(-1)).toMatchObject({ type: "query.failed", payload: { error } });
  }
  expect(verifyLog(logPath, { results: resultsDir }).ok).toBe(true);
});

test("with no result store the hash is kept and the bytes are not", async () => {
  deps.results = null;
  const r = await runLogged(deps, ok);
  expect(r.status).toBe("done");
  const result = deps.log.read()[2]!;
  expect(result.payload.result).toBeNull();
  expect(result.payload.rows_hash).toMatch(/^[0-9a-f]{64}$/);
  expect(() => readdirSync(resultsDir)).toThrow();
});

test("a result store writes each result once, named by its hash", () => {
  const store = new ResultStore(join(dir, "store"));
  const a = store.put(new TextEncoder().encode("rows"));
  const b = store.put(new TextEncoder().encode("rows"));
  expect(a).toEqual(b);
  expect(a.bytes).toBe(4);
  expect(readdirSync(join(dir, "store"))).toEqual([a.sha256]);
});

test("an estimate the source must answer is issued and logged first, with purpose estimate", async () => {
  const standin = startTrino();
  const tdir = join(dir, "lake");
  try {
    mkdirSync(tdir, { recursive: true });
    writeFileSync(join(tdir, "types.yaml"), `kind: types
types:
  - { id: address, title: Address, pattern: '(?:\\d{1,3}\\.){3}\\d{1,3}' }
  - { id: host, title: Host, pattern: '[a-z]{2,6}-\\d{1,3}' }
`);
    writeFileSync(join(tdir, "lake.yaml"), `kind: source
id: lake
title: Lake
connector: trino
location: ${standin.url}
user: reader
marking: "TLP:GREEN"
where: network
cost: { weight: 1, unit: rows }
tables:
  - { name: lake.main.events, time_column: ts, guarded: true, columns: [{ name: host, type: host }, { name: addr, type: address }] }
`);
    writeFileSync(join(tdir, "pivots.yaml"), `kind: pivots
pivots:
  - { id: good, title: Good, from: address, to: host, source: lake, needs_window: true, yields: { host: host }, query: "select host from lake.main.events where ts >= {window.from} and ts < {window.to} and addr = {value}" }
`);
    const registry = Registry.load([{ path: tdir, trusted: true, credentials: [] }]);
    expect(registry.problems).toEqual([]);
    const observables = new Observables(registry.types());
    const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
    const tdeps: RunDeps = { registry, pool, observables, log: deps.log, results: null, budgets: { rows: 100 } };
    const plan = (rows: number) => ({ columns: ["Query Plan"], pages: [[[JSON.stringify({ estimate: { outputRowCount: rows } })]]] });
    const input: RunInput = { pivot: "good", value: "192.0.2.10", window: W, why: "lake", caller: "loopback" };
    standin.on(/^EXPLAIN/, plan(500));
    expect(await runLogged(tdeps, input)).toMatchObject({ status: "needs_budget", estimate: { amount: 500, unit: "rows" }, ceiling: 100, unit: "rows" });
    expect(deps.log.read().map((e) => e.type)).toEqual(["log.opened", "query.issued", "query.result"]);
    expect(deps.log.read()[1]!.payload).toMatchObject({ purpose: "estimate", pivot: "good", why: "lake" });
    expect(String(deps.log.read()[1]!.payload.text)).toStartWith("EXPLAIN");
    standin.on(/^EXPLAIN/, plan(10));
    standin.on(/^SELECT|^select/i, { columns: ["host"], pages: [[["ws-1"]]] });
    standin.on(/^EXPLAIN/, plan(10));
    const r = await runLogged(tdeps, input);
    expect(r).toMatchObject({ status: "done", rows: 1, query: "Q-6" });
    expect(deps.log.read().slice(3).map((e) => [e.type, e.payload.purpose ?? null])).toEqual([
      ["query.issued", "estimate"], ["query.result", null], ["query.issued", "result"], ["query.result", null],
    ]);
    // a budget of nothing, or one below the declared weight, sends no estimate either
    const before = deps.log.read().length;
    expect(await runLogged(tdeps, { ...input, budget: 0 })).toMatchObject({ status: "needs_budget", ceiling: 100, unit: "rows" });
    expect(await runLogged({ ...tdeps, budgets: { rows: 0.5 } }, input)).toMatchObject({ status: "needs_budget", unit: "rows" });
    expect(deps.log.read()).toHaveLength(before);
    pool.closeAll();
  } finally {
    standin.stop();
  }
});

test("an HTTP source's location is in neither the render answer, the run answer nor the log: the source's id stands for it", async () => {
  const host = new URL(sample.fixture.url).host;
  const r = await renderPivot(deps, { pivot: verdict.pivot, value: verdict.value, window: W });
  expect(r.ok).toBe(true);
  const text = (r as { text: string }).text;
  expect(text).not.toContain(host);
  expect(text).toMatch(/^GET \{reputation\}\//);
  const ran = await runLogged({ ...deps, budgets: { lookups: 10 } }, verdict);
  expect(ran.status).toBe("done");
  expect(JSON.stringify(ran)).not.toContain(host);
  deps.log.close();
  const bytes = readFileSync(logPath, "latin1");
  expect(bytes).toContain("{reputation}");
  expect(bytes).not.toContain(host);
  expect(bytes).not.toContain(new URL(sample.fixture.url).hostname + ":");
});

test("runs that share a tally keep to the ceiling in total", async () => {
  const spent = new Map<string, number>();
  const d = { ...deps, budgets: { lookups: 10 } };
  expect((await runLogged(d, { ...verdict, spent })).status).toBe("done");
  expect((await runLogged(d, { ...verdict, value: "192.0.2.11", spent })).status).toBe("done");
  expect(spent.get("lookups")).toBe(10);
  const before = deps.log.read().length;
  expect(await runLogged(d, { ...verdict, value: "192.0.2.12", spent })).toMatchObject({ status: "needs_budget", ceiling: 10, unit: "lookups" });
  expect(deps.log.read()).toHaveLength(before);
  // without the tally each run is judged on its own
  expect((await runLogged(d, { ...verdict, value: "192.0.2.12" })).status).toBe("done");
});

test("a source's own words about a partial answer are scrubbed of its location, in the answer and in the log", async () => {
  const location = deps.registry.source("reputation")!.location;
  const real = deps.pool.for.bind(deps.pool);
  deps.pool.for = (source) => {
    const c = real(source);
    c.run = async () => ({ columns: ["a"], rows: [["b"]], raw: new Uint8Array(), media: "", cost: null, coverage: { kind: "partial", reason: "source_error", detail: `the engine at ${location} failed` } });
    return c;
  };
  const ran = await runLogged({ ...deps, budgets: { lookups: 10 } }, verdict);
  expect(ran).toMatchObject({ status: "done", coverage: { detail: "the engine at [secret] failed" } });
  expect(JSON.stringify(deps.log.read())).not.toContain(location);
});
