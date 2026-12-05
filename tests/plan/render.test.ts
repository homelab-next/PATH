// SPDX-License-Identifier: Apache-2.0
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { ConnectorPool } from "../../src/connectors";
import type { Connector } from "../../src/connectors";
import type { PlanDeps } from "../../src/connectors/deps";
import { Secrets } from "../../src/secrets";
import type { TimeWindow } from "../../src/types";
import { prepare, renderPivot } from "../../src/plan/render";
import { sampleDeps } from "../helpers/sample-deps";
import { startTrino } from "../helpers/trino-standin";

const W: TimeWindow = { from: "2026-11-16T00:00:00.000Z", to: "2026-11-23T00:00:00.000Z" };

let dir: string;
let sample: ReturnType<typeof sampleDeps>;
let deps: PlanDeps;
let fixtureHits = 0;
let runs = 0;
const realFetch = globalThis.fetch;
const fixtureRequests = (): number => fixtureHits;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "render-"));
  sample = sampleDeps(dir);
  deps = sample.deps;
  // every request to the reputation fixture, and every connector run, is counted
  globalThis.fetch = Object.assign((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(sample.fixture.url)) fixtureHits++;
    return realFetch(input, init);
  }, realFetch);
  const real = deps.pool.for.bind(deps.pool);
  const wrapped = new WeakSet<Connector>();
  deps.pool.for = (source) => {
    const c = real(source);
    if (!wrapped.has(c)) {
      wrapped.add(c);
      const run = c.run.bind(c);
      c.run = (req) => { runs++; return run(req); };
    }
    return c;
  };
});
afterAll(() => {
  globalThis.fetch = realFetch;
  sample.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a sample pivot renders the text its source would be sent", async () => {
  const r = await renderPivot(deps, { pivot: "address_to_asset", value: "192.0.2.10", window: W });
  expect(r).toMatchObject({ ok: true, source: "assets", connector: "files", weight: 0, bound: { value: "192.0.2.10" } });
  if (r.ok) {
    expect(r.text).toContain("from assets where address =");
    expect(r.pivot_hash).toBe(deps.registry.pivot("address_to_asset")!.hash);
    expect(r.source_hash).toBe(deps.registry.source("assets")!.hash);
    expect(r.proof.empty).toBe("proven-negative");
    expect(r.caveats).toEqual([]);
    expect(r.window).toEqual(W);
  }
});

test("a value of the wrong type is refused in the runner's words", async () => {
  expect(await renderPivot(deps, { pivot: "address_to_asset", value: "ws-10.example.net", window: W })).toEqual({ ok: false, reasons: ["pivot address_to_asset takes a address; the value given is not one"] });
});

test("an unknown pivot, an open window on a pivot that needs one, and a bad window are refused", async () => {
  expect(await renderPivot(deps, { pivot: "nope", value: "192.0.2.10", window: W })).toEqual({ ok: false, reasons: ["unknown pivot: nope"] });
  expect(await renderPivot(deps, { pivot: "asset_to_accounts", value: "ws-17.example.net", window: { from: W.from, to: null } }))
    .toEqual({ ok: false, reasons: ["pivot asset_to_accounts needs a window with both ends set"] });
  expect(await renderPivot(deps, { pivot: "asset_to_accounts", value: "ws-17.example.net", window: { from: W.to, to: W.from } }))
    .toEqual({ ok: false, reasons: ["the window's from is later than its to"] });
  expect(await renderPivot(deps, { pivot: "address_to_asset", value: "192.0.2.10", window: { from: "yesterday", to: null } as unknown as TimeWindow }))
    .toEqual({ ok: false, reasons: ["the window's from must be null or a UTC timestamp like 2026-11-20T00:00:00.000Z"] });
});

test("a guarded table gets the window's own literals, and a pivot that breaks the guard is refused with the guard's reasons", async () => {
  const standin = startTrino();
  const tdir = mkdtempSync(join(tmpdir(), "render-trino-"));
  try {
    const root = join(tdir, "root");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "types.yaml"), `kind: types
types:
  - { id: address, title: Address, pattern: '(?:\\d{1,3}\\.){3}\\d{1,3}' }
  - { id: host, title: Host, pattern: '[a-z]{2,6}-\\d{1,3}' }
`);
    writeFileSync(join(root, "lake.yaml"), `kind: source
id: lake
title: Lake
connector: trino
location: ${standin.url}
user: reader
marking: "TLP:GREEN"
where: network
cost: { weight: 0, unit: rows }
tables:
  - { name: lake.main.events, time_column: ts, guarded: true, columns: [{ name: host, type: host }, { name: addr, type: address }] }
`);
    writeFileSync(join(root, "pivots.yaml"), `kind: pivots
pivots:
  - { id: good, title: Good, from: address, to: host, source: lake, needs_window: true, yields: { host: host }, query: "select host from lake.main.events where ts >= {window.from} and ts < {window.to} and addr = {value}" }
  - { id: bad, title: Bad, from: address, to: host, source: lake, yields: { host: host }, query: "select host from lake.main.events where addr = {value}" }
`);
    const registry = Registry.load([{ path: root, trusted: true, credentials: [] }]);
    expect(registry.problems).toEqual([]);
    const observables = new Observables(registry.types());
    const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
    const tdeps: PlanDeps = { registry, pool, observables };
    const good = await renderPivot(tdeps, { pivot: "good", value: "192.0.2.10", window: W });
    const bad = await renderPivot(tdeps, { pivot: "bad", value: "192.0.2.10", window: W });
    pool.closeAll();
    expect(good).toMatchObject({ ok: true, connector: "trino" });
    if (good.ok) expect(good.text).toContain("TIMESTAMP '");
    expect(bad).toEqual({ ok: false, reasons: expect.arrayContaining(["the where clause must begin with ts >= {window.from} and ts < {window.to}"]) });
    expect(standin.statements).toHaveLength(0);
  } finally {
    standin.stop();
    rmSync(tdir, { recursive: true, force: true });
  }
});

test("a costly pivot renders with its weight, unit and a caveat", async () => {
  const r = await renderPivot(deps, { pivot: "address_to_verdict", value: "192.0.2.10", window: W });
  expect(r).toMatchObject({ ok: true, weight: 5, unit: "lookups", caveats: ["address_to_verdict: needs a budget (5 lookups)"] });
  expect(fixtureRequests()).toBe(0);
});

test("a source's quality note that overlaps the window is a caveat; an unconfirmed source is one too", async () => {
  const dns = await renderPivot(deps, { pivot: "address_to_domains", value: "192.0.2.10", window: W });
  expect(dns).toMatchObject({ ok: true, caveats: ["dns-logs: duplicated-logging: resolver logging was duplicated"] });
  const outside = await renderPivot(deps, { pivot: "address_to_domains", value: "192.0.2.10", window: { from: "2026-11-21T00:00:00.000Z", to: "2026-11-22T00:00:00.000Z" } });
  expect(outside).toMatchObject({ ok: true, caveats: [] });
  const lease = await renderPivot(deps, { pivot: "address_to_asset_by_lease", value: "192.0.2.10", window: W });
  expect(lease).toMatchObject({ ok: true, caveats: ["address_to_asset_by_lease: unconfirmed source leases"], proof: { empty: "not-seen" } });
});

test("prepare hands back what a caller needs to run it", async () => {
  const p = await prepare(deps, { pivot: "address_to_asset", value: "192.0.2.10", window: W });
  if (!("rendered" in p)) throw new Error(JSON.stringify(p));
  const source = deps.registry.source("assets")!;
  expect(p.pivot.id).toBe("address_to_asset");
  expect(p.source.id).toBe("assets");
  expect(p.connector).toBe(deps.pool.for(source));
  expect(p.req).toEqual({ text: p.pivot.query, bound: { value: "192.0.2.10" }, window: W, max_rows: source.limits.max_rows, timeout_ms: source.limits.timeout_ms, budget: null });
});

test("rendering never contacts a source", async () => {
  const values: Record<string, string> = { address: "192.0.2.17", domain: "www.example.com", asset: "ws-17.example.net", account: "j.doe" };
  const pivots = deps.registry.pivots();
  expect(pivots).toHaveLength(8);
  for (const p of pivots) {
    const r = await renderPivot(deps, { pivot: p.id, value: values[p.from]!, window: W });
    expect(r).toMatchObject({ ok: true, pivot: p.id });
  }
  expect(fixtureRequests()).toBe(0);
  expect(runs).toBe(0);
});

afterEach(() => {
  expect(runs).toBe(0);
});

test("query text is never rewritten: words that match a source's host name stay as written", async () => {
  const tdir = mkdtempSync(join(tmpdir(), "render-words-"));
  try {
    writeFileSync(join(tdir, "types.yaml"), "kind: types\ntypes:\n  - { id: address, title: Address, pattern: '(?:\\d{1,3}\\.){3}\\d{1,3}' }\n");
    writeFileSync(join(tdir, "lake.yaml"), 'kind: source\nid: lakehouse\ntitle: Lake\nconnector: trino\nlocation: https://localhost:8443\nuser: reader\nmarking: "TLP:GREEN"\nwhere: network\ncost: { weight: 0, unit: rows }\n');
    writeFileSync(join(tdir, "pivots.yaml"), `kind: pivots\npivots:\n  - { id: p, from: address, to: address, source: lakehouse, yields: { a: address }, query: "select metadata_localhost as a from localhost.ocsf.flows where src = {value} and note = 'localhost'" }\n`);
    const registry = Registry.load([{ path: tdir, trusted: true, credentials: [] }]);
    expect(registry.problems).toEqual([]);
    const observables = new Observables(registry.types());
    const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
    const r = await renderPivot({ registry, pool, observables }, { pivot: "p", value: "192.0.2.10", window: W });
    pool.closeAll();
    expect(r).toMatchObject({ ok: true, text: "select metadata_localhost as a from localhost.ocsf.flows where src = '192.0.2.10' and note = 'localhost'" });
  } finally {
    rmSync(tdir, { recursive: true, force: true });
  }
});
