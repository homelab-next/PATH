// SPDX-License-Identifier: Apache-2.0
// Slice 15, Task 4: the fakeathena connector runs guarded SQL over a synthetic lake (a SQLite file made by hand here) and bills the scan.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GuardError } from "../../src/guard/sqlguard";
import { Observables } from "../../src/catalogue/observables";
import { Secrets } from "../../src/secrets";
import type { SourceManifest, TableManifest } from "../../src/catalogue/manifests";
import { ConnectorError } from "../../src/connectors/types";
import type { QueryRequest } from "../../src/connectors/types";
import { ConnectorPool, makeConnector } from "../../src/connectors";
import { TrinoConnector } from "../../src/connectors/trino";
import { FakeAthenaConnector, statsOfRaw } from "../../src/connectors/fakeathena";
import { pricingOf, scanOf } from "../../src/connectors/fakeathena-cost";
import type { Scan } from "../../src/connectors/fakeathena-cost";
import { planTables } from "../../src/connectors/fakeathena-plan";
import { LocalQueryHost } from "../../src/connectors/local-host";
import { rowsOfBlob } from "../../src/connectors/rows";
import { rowsOfSqlRaw, sqlRaw } from "../../src/connectors/sqlite";
import { readLakeCatalog, writeLakeCatalog } from "../../src/synth/format";
import type { LakePartition, LakeTable } from "../../src/synth/format";

const ctx = { secrets: new Secrets({}, null), observables: new Observables([]) };
let dir: string;
let lake: string;

// three days of sign-ins and of dns, one undated asset table; simulated bytes per partition are rows * row_bytes * scale
const DAYS = ["2026-10-01", "2026-10-02", "2026-10-03"];
const SCALE = 50000;
const TABLES: LakeTable[] = [
  { name: "assets", columns: ["host", "owner", "site"], row_bytes: 60, partitioned: false },
  { name: "dns", columns: ["ts", "host", "query", "answer", "dt"], row_bytes: 120, partitioned: true },
  { name: "signins", columns: ["ts", "account", "src_ip", "result", "dt"], row_bytes: 100, partitioned: true },
];

function makeLake(path: string): void {
  const db = new Database(path);
  db.run("PRAGMA journal_mode = OFF");
  db.run("CREATE TABLE signins (ts TEXT, account TEXT, src_ip TEXT, result TEXT, dt TEXT)");
  db.run("CREATE TABLE dns (ts TEXT, host TEXT, query TEXT, answer TEXT, dt TEXT)");
  db.run("CREATE TABLE assets (host TEXT, owner TEXT, site TEXT)");
  db.run("CREATE INDEX signins_dt ON signins (dt)");
  db.run("CREATE INDEX dns_host_ts ON dns (host, ts)");
  const partitions: LakePartition[] = [];
  DAYS.forEach((dt, d) => {
    for (let i = 0; i < 4; i++) {
      db.run("INSERT INTO signins VALUES (?, ?, ?, ?, ?)", [`${dt}T0${i}:00:00.000Z`, i % 2 === 0 ? "ada" : "bo", `192.0.2.${10 + i}`, i === 3 ? "fail" : "ok", dt]);
      db.run("INSERT INTO dns VALUES (?, ?, ?, ?, ?)", [`${dt}T0${i}:30:00.000Z`, "ws-0001", `q${d}${i}.example.com`, "198.51.100.1", dt]);
    }
    partitions.push({ table: "dns", dt, rows: 4, bytes: 4 * 120 * SCALE });
    partitions.push({ table: "signins", dt, rows: 4, bytes: 4 * 100 * SCALE * (d + 1) });
  });
  db.run("INSERT INTO assets VALUES ('ws-0001', 'ada', 'one'), ('ws-0002', 'bo', 'two')");
  partitions.push({ table: "assets", dt: "", rows: 2, bytes: 2 * 60 * SCALE });
  partitions.sort((a, b) => (a.table < b.table ? -1 : a.table > b.table ? 1 : a.dt < b.dt ? -1 : 1));
  writeLakeCatalog(db, { params: { seed: 15 }, digest: "d".repeat(64), tables: TABLES, partitions });
  db.close();
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "fakeathena-"));
  lake = join(dir, "lake.sqlite");
  makeLake(lake);
  const plain = new Database(join(dir, "plain.sqlite"));
  plain.run("CREATE TABLE signins (ts TEXT)");
  plain.close();
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

const table = (name: string, guarded: boolean): TableManifest => ({
  name, about: "", time_column: guarded ? "ts" : null, guarded, large_columns: [], file: null, format: null, columns: [],
});
function source(over: Partial<SourceManifest> = {}): SourceManifest {
  return {
    id: "signins", title: "Sign-ins", hash: "h1", dir: join(dir, "root", "sources"), root: join(dir, "root"), connector: "fakeathena",
    location: "../../lake.sqlite", credential: null, user: null, tls_verify: true, marking: "TLP:GREEN", where: "machine", confirmed: true, adhoc: false,
    cost: { weight: 0.001, unit: "USD" }, limits: { max_rows: 100, timeout_ms: 5000 }, purpose: "", answers: [], quality: "", quality_notes: [],
    tables: [table("signins", true)], endpoints: [], ...over,
  };
}
const WIN3 = { from: "2026-10-01T00:00:00.000Z", to: "2026-10-04T00:00:00.000Z" };
const WIN1 = { from: "2026-10-02T00:00:00.000Z", to: "2026-10-03T00:00:00.000Z" };
function req(text: string, bound: QueryRequest["bound"] = {}, window: QueryRequest["window"] = WIN3, over: Partial<QueryRequest> = {}): QueryRequest {
  return { text, bound, window, max_rows: 100, timeout_ms: 5000, budget: null, ...over };
}
const make = (over: Partial<SourceManifest> = {}): FakeAthenaConnector => makeConnector(source(over), ctx) as FakeAthenaConnector;
const SHAPED = "select account, src_ip from signins where ts >= {window.from} and ts < {window.to} and account = {who} limit 50";

/** The GuardError's sentences, or the error itself when it is something else. */
function refusal(f: () => unknown): string[] | unknown {
  try { f(); } catch (err) { return err instanceof GuardError ? err.violations : err; }
  return null;
}

// ---------- what is refused ----------

test("a select on a guarded table without the window shape is refused in the guard's own sentences, the ones the trino connector gives for the same text", () => {
  const c = make();
  const trino = new TrinoConnector({ ...source(), connector: "trino", location: "http://127.0.0.1:1" }, ctx);
  try {
    for (const text of [
      "select account from signins",
      "select account from signins where account = {who}",
      "select account from signins where ts >= {window.from} and ts < {window.to} union select account from signins where ts >= {window.from} and ts < {window.to}",
      "select account from signins where ts >= {window.from} and ts < {window.to} limit 500",
    ]) {
      const r = req(text, { who: "ada" });
      const mine = refusal(() => c.render(r));
      expect(Array.isArray(mine)).toBe(true);
      expect((mine as string[]).length).toBeGreaterThan(0);
      expect(mine).toEqual(refusal(() => trino.render(r)));
      expect(c.run(r)).rejects.toBeInstanceOf(GuardError);
    }
    // an open window: a guarded table needs a bounded one
    expect(refusal(() => c.render(req(SHAPED, { who: "ada" }, { from: null, to: null })))).toEqual(["a guarded table needs a bounded window"]);
  } finally { c.close(); trino.close(); }
});

test("a write, two statements, an attach and a pragma are refused by assertReadOnly", async () => {
  const c = make();
  try {
    for (const [text, sentence] of [
      ["delete from signins", "not a read statement (write refused)"],
      ["select 1; select 2", "only one statement is allowed"],
      ["attach database 'x.db' as x", "write keyword refused: attach"],
      ["pragma table_info(signins)", "write keyword refused: pragma"],
    ] as const) {
      expect(refusal(() => c.render(req(text)))).toContain(sentence);
      await expect(c.run(req(text))).rejects.toBeInstanceOf(GuardError);
    }
  } finally { c.close(); }
});

test("a statement that names another source's table, _lake_partitions, sqlite_master or pragma_table_info is refused and the file is not queried", async () => {
  const before = readFileSync(lake);
  const c = make({ tables: [table("signins", true), table("assets", false)] });
  try {
    const cases: [string, string][] = [
      ["select query from dns where ts >= {window.from} and ts < {window.to}", "table dns is not one of source signins's tables"],
      ["select host from assets join dns on dns.host = assets.host", "table dns is not one of source signins's tables"],
      ["select * from _lake_partitions", "this source's queries name only its own tables"],
      ["select name from sqlite_master", "this source's queries name only its own tables"],
      ["select name from pragma_table_info('signins')", "this source's queries name only its own tables"],
    ];
    for (const [text, sentence] of cases) {
      expect(() => c.render(req(text))).toThrow(sentence);
      await expect(c.run(req(text))).rejects.toThrow(sentence);
      await expect(c.run(c.estimateRequest(req(text))!)).rejects.toThrow(sentence);
    }
  } finally { c.close(); }
  expect(readFileSync(lake).equals(before)).toBe(true);
});

test("a location that is not there, a SQLite file that is not a lake, and a manifest table the lake lacks are each refused with their sentence", async () => {
  const r = req(SHAPED, { who: "ada" });
  const cases: [Partial<SourceManifest>, string][] = [
    [{ location: "../../missing.sqlite" }, "lake file not found: ../../missing.sqlite"],
    [{ location: "../../plain.sqlite" }, "../../plain.sqlite is not a synthetic lake"],
    [{ tables: [table("signins", true), table("vpn", false)] }, "table vpn is not in the lake"],
  ];
  for (const [over, sentence] of cases) {
    const c = make(over);
    try {
      expect(() => c.render(r)).toThrow(sentence);
      await expect(c.run(r)).rejects.toThrow(sentence);
      await expect(c.run(r)).rejects.toBeInstanceOf(ConnectorError);
    } finally { c.close(); }
  }
  // a text file is not a lake either
  writeFileSync(join(dir, "text.sqlite"), "not a database");
  const c = make({ location: "../../text.sqlite" });
  try { expect(() => c.render(r)).toThrow(ConnectorError); } finally { c.close(); }
});

// ---------- rows and cost ----------

const lakeCatalog = (): ReturnType<typeof readLakeCatalog> & object => {
  const db = new Database(lake, { readonly: true });
  try { return readLakeCatalog(db)!; } finally { db.close(); }
};
const priceOf = (text: string, window: QueryRequest["window"], pricing = pricingOf({})): Scan => scanOf(text, window, lakeCatalog(), pricing);

test("run binds values instead of pasting them, and returns the rows the window holds", async () => {
  const c = make();
  try {
    expect(c.render(req(SHAPED, { who: "ada" }))).toBe("select account, src_ip from signins where ts >= $window_from and ts < $window_to and account = $who limit 50");
    expect((await c.run(req(SHAPED, { who: "ada' OR '1'='1" }))).rows).toEqual([]);
    const three = await c.run(req(SHAPED, { who: "ada" }));
    expect(three.columns).toEqual(["account", "src_ip"]);
    expect(three.rows).toHaveLength(6);
    expect(three.coverage).toEqual({ kind: "full" });
    const one = await c.run(req(`select ts from signins where ts >= {window.from} and ts < {window.to} and account = {who} order by ts limit 10`, { who: "ada" }, WIN1));
    expect(one.rows).toEqual([["2026-10-02T00:00:00.000Z"], ["2026-10-02T02:00:00.000Z"]]);
  } finally { c.close(); }
});

test("a result's cost is scanOf's price for the statement and window, in USD", async () => {
  const c = make();
  try {
    const out = await c.run(req(SHAPED, { who: "ada" }));
    // three partitions of 20, 40 and 60 million bytes, three of five columns named: 72 million bytes at 5 USD a terabyte
    expect(priceOf(SHAPED, WIN3)).toEqual({ bytes_scanned: 72_000_000, billed_bytes: 72_000_000, partitions: 3, usd: 0.00036 });
    expect(out.cost).toEqual({ amount: 0.00036, unit: "USD" });
    const dear = make({ cost: { weight: 0.001, unit: "USD", per_tb: 50 } });
    try { expect((await dear.run(req(SHAPED, { who: "ada" }))).cost).toEqual({ amount: priceOf(SHAPED, WIN3, pricingOf({ per_tb: 50 })).usd, unit: "USD" }); } finally { dear.close(); }
  } finally { c.close(); }
});

test("the raw bytes hold the columns, the rows and the stats; rowsOfBlob reads the rows back; statsOfRaw reads the stats", async () => {
  const s = source();
  const c = makeConnector(s, ctx);
  try {
    const r = req(SHAPED, { who: "bo" });
    const out = await c.run(r);
    const scan = priceOf(SHAPED, WIN3);
    expect(JSON.parse(new TextDecoder().decode(out.raw))).toEqual({ columns: out.columns, rows: out.rows, stats: scan });
    expect(rowsOfBlob(s, { connector: "fakeathena", text: c.render(r), bound: r.bound, window: r.window }, out.raw, null)).toEqual({ columns: out.columns, rows: out.rows });
    expect(statsOfRaw(out.raw)).toEqual(scan);
    expect(statsOfRaw(sqlRaw(["a"], [[1]]))).toBeNull();
    expect(statsOfRaw(new Uint8Array([1, 2, 3]))).toBeNull();
  } finally { c.close(); }
});

test("a one-day window costs less than a three-day window of the same statement, and naming fewer columns costs less", async () => {
  const c = make();
  const fewer = "select account from signins where ts >= {window.from} and ts < {window.to} limit 50";
  try {
    const three = (await c.run(req(SHAPED, { who: "ada" }))).cost!.amount;
    const one = (await c.run(req(SHAPED, { who: "ada" }, WIN1))).cost!.amount;
    const narrow = (await c.run(req(fewer))).cost!.amount;
    expect(one).toBeLessThan(three);
    expect(narrow).toBeLessThan(three);
    expect(one).toBe(priceOf(SHAPED, WIN1).usd);
    expect(narrow).toBe(priceOf(fewer, WIN3).usd);
  } finally { c.close(); }
});

test("estimateRequest's request renders, passes the guard, runs without executing the statement and readEstimate gives the price run then reports", async () => {
  // a statement that would fail in SQLite (a function that does not exist) still gets its estimate: nothing was executed
  const c = make();
  try {
    const r = req(SHAPED, { who: "ada" });
    const e = c.estimateRequest(r)!;
    expect(e).toEqual({ ...r, text: `EXPLAIN (TYPE IO, FORMAT JSON) ${SHAPED}`, max_rows: 2, budget: null });
    expect(c.render(e)).toStartWith("EXPLAIN (TYPE IO, FORMAT JSON) select account, src_ip from signins where ts >= $window_from");
    const est = await c.run(e);
    expect(est.columns).toEqual(["bytes_scanned", "billed_bytes", "partitions", "usd"]);
    expect(est.rows).toEqual([[72_000_000, 72_000_000, 3, 0.00036]]);
    expect(est.cost).toBeNull();
    expect(est.coverage).toEqual({ kind: "full" });
    expect(rowsOfSqlRaw(est.raw)).toEqual({ columns: est.columns, rows: est.rows });
    expect(c.readEstimate(est)).toEqual((await c.run(r)).cost);

    const broken = "select nosuchfn(account) from signins where ts >= {window.from} and ts < {window.to}";
    const be = await c.run(c.estimateRequest(req(broken))!);
    expect(c.readEstimate(be)).toEqual({ amount: priceOf(broken, WIN3).usd, unit: "USD" });
    await expect(c.run(req(broken))).rejects.toThrow("the source refused the query");

    expect(c.readEstimate({ ...est, rows: [] })).toBeNull();
    expect(c.readEstimate({ ...est, columns: ["a", "b", "c", "d"] })).toBeNull();
    expect(c.readEstimate({ ...est, coverage: { kind: "partial", reason: "row_limit", detail: "" } })).toBeNull();
    expect(c.readEstimate({ ...est, rows: [[1, 1, 1, "x"]] })).toBeNull();
  } finally { c.close(); }
});

test("a budget below the price runs nothing and says the price; a budget of exactly the price runs", async () => {
  const c = make();
  try {
    await expect(c.run(req(SHAPED, { who: "ada" }, WIN3, { budget: 0.0003 })))
      .rejects.toThrow("the budget of 0.0003 USD is below the cost of this query (0.00036 USD); not run");
    await expect(c.run(req(SHAPED, { who: "ada" }, WIN3, { budget: 0.0003 }))).rejects.toBeInstanceOf(ConnectorError);
    const out = await c.run(req(SHAPED, { who: "ada" }, WIN3, { budget: 0.00036 }));
    expect(out.rows).toHaveLength(6);
    expect(out.cost).toEqual({ amount: 0.00036, unit: "USD" });
  } finally { c.close(); }
});

test("a per_lookup source costs per_lookup for every query, gives that as its estimate with no estimate request, and never opens the file to price", async () => {
  const lookup = { cost: { weight: 0.002, unit: "USD", per_lookup: 0.002 }, tables: [table("assets", false)] };
  const c = make(lookup);
  try {
    const r = req("select host, owner from assets where host = {h}", { h: "ws-0001" });
    expect(c.estimateRequest(r)).toBeNull();
    expect(await c.estimate(r)).toEqual({ amount: 0.002, unit: "USD" });
    const out = await c.run(r);
    expect(out.rows).toEqual([["ws-0001", "ada"]]);
    expect(out.cost).toEqual({ amount: 0.002, unit: "USD" });
    expect((await c.run(req("select * from assets"))).cost).toEqual({ amount: 0.002, unit: "USD" });
  } finally { c.close(); }
  // pricing a lookup touches no file: a source whose lake is not there still has its price, and a per-terabyte source has no local estimate
  const gone = make({ ...lookup, location: "../../missing.sqlite" });
  try { expect(await gone.estimate(req("select host from assets"))).toEqual({ amount: 0.002, unit: "USD" }); } finally { gone.close(); }
  const plain = make({ location: "../../missing.sqlite" });
  try { expect(await plain.estimate(req(SHAPED, { who: "ada" }))).toBeNull(); } finally { plain.close(); }
});

test("max_rows stops the result with partial coverage, and a statement past its time limit comes back partial, as for a sql source", async () => {
  const c = make();
  try {
    const all = "select account from signins where ts >= {window.from} and ts < {window.to}";
    const capped = await c.run(req(all, {}, WIN3, { max_rows: 3 }));
    expect(capped.rows).toHaveLength(3);
    expect(capped.coverage).toEqual({ kind: "partial", reason: "row_limit", detail: "stopped at 3 rows" });
    expect(capped.cost).toEqual({ amount: priceOf(all, WIN3).usd, unit: "USD" });

    const forever = "with recursive n(x) as (select 1 union all select x + 1 from n) select count(*) as c from n";
    const slow = await c.run(req(forever, {}, WIN3, { timeout_ms: 300 }));
    expect(slow.coverage).toEqual({ kind: "partial", reason: "timeout", detail: "no complete result within 300 ms" });
    expect(slow.rows).toEqual([]);
    // the lake bills what it scanned: the least billed amount, ten megabytes
    const scan = priceOf(forever, WIN3);
    expect(scan.billed_bytes).toBe(10_000_000);
    expect(slow.cost).toEqual({ amount: scan.usd, unit: "USD" });
    expect(statsOfRaw(slow.raw)).toEqual(scan);
    expect(rowsOfSqlRaw(slow.raw)).toEqual({ columns: [], rows: [] });
  } finally { c.close(); }
});

// ---------- the edges ----------

test("a statement in another dialect (approx_distinct) is a ConnectorError 'the source refused the query', not a crash", async () => {
  const c = make();
  try {
    const r = req("select approx_distinct(account) as n from signins where ts >= {window.from} and ts < {window.to}");
    const err = await c.run(r).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectorError);
    expect((err as Error).message).toStartWith("the source refused the query: ");
    // the connector is still usable
    expect((await c.run(req(SHAPED, { who: "ada" }))).rows).toHaveLength(6);
  } finally { c.close(); }
});

test("the pool gives one connector a source and closes its handle; a closed connector opens again on the next run", async () => {
  const pool = new ConnectorPool(ctx);
  const s = source();
  const c = pool.for(s) as FakeAthenaConnector;
  const handle = (x: FakeAthenaConnector): unknown => (x as unknown as { db: Database | null }).db;
  try {
    expect(c).toBeInstanceOf(FakeAthenaConnector);
    expect(pool.for(s)).toBe(c);
    expect(handle(c)).toBeNull(); // nothing is opened until the first query
    await c.run(req(SHAPED, { who: "ada" }));
    expect(handle(c)).not.toBeNull();
  } finally { pool.closeAll(); }
  expect(handle(c)).toBeNull();
  const again = await c.run(req(SHAPED, { who: "ada" }));
  expect(again.rows).toHaveLength(6);
  expect(handle(c)).not.toBeNull();
  c.close();
  expect(handle(c)).toBeNull();
});

const SRC = join(import.meta.dir, "..", "..", "src");
const NETWORK = [/\bfetch\b/, /\bBun\.(?:connect|listen|serve)\b/, /\bWebSocket\b/, /["']node:(?:net|http|https|http2|tls|dgram|dns)["']/];
const NETWORK_HELPERS = /\b(?:parseBase|readCapped|refuseOwnServer|loadCredential)\b/;
/** Every source file a file imports, following relative imports, the file included. */
function importsOf(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const m of readFileSync(file, "utf8").matchAll(/^\s*(?:import|export)\b[^;]*?from\s+["'](\.[^"']+)["']/gm)) {
    const next = join(file, "..", m[1]!) + ".ts";
    importsOf(next, seen);
  }
  return seen;
}

test("the connector and the cost model import nothing that reaches a network, and a run calls fetch zero times", async () => {
  for (const f of ["connectors/fakeathena.ts", "connectors/fakeathena-cost.ts", "connectors/fakeathena-plan.ts", "connectors/literals.ts"]) {
    const text = readFileSync(join(SRC, f), "utf8");
    for (const re of NETWORK) expect(`${f}: ${re.test(text)}`).toBe(`${f}: false`);
    expect(/from\s+["']\.\/(?:http|trino)["']/.test(text)).toBe(false);
    expect(NETWORK_HELPERS.test(text)).toBe(false);
  }
  // nor does anything they import, however far: no network connector is reached
  const reached = [...importsOf(join(SRC, "connectors/fakeathena.ts"))].map((f) => f.slice(SRC.length + 1));
  expect(reached).toContain("connectors/local-host.ts");
  expect(reached.filter((f) => f === "connectors/http.ts" || f === "connectors/trino.ts")).toEqual([]);

  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = Object.assign(async () => { calls++; throw new Error("no network"); }, { preconnect: () => {} }) as typeof fetch;
  const c = make();
  try {
    const r = req(SHAPED, { who: "ada" });
    c.render(r);
    await c.run(c.estimateRequest(r)!);
    await c.run(r);
    await c.estimate(r);
  } finally {
    c.close();
    globalThis.fetch = real;
  }
  expect(calls).toBe(0);
});

test("the file's bytes are the same after a hundred queries", async () => {
  const before = readFileSync(lake);
  const c = make({ tables: [table("signins", true), table("assets", false)] });
  try {
    for (let i = 0; i < 100; i++) {
      const r = i % 2 === 0 ? req(SHAPED, { who: i % 4 === 0 ? "ada" : "bo" }) : req("select host from assets where owner = {o}", { o: "ada" });
      const out = await c.run(i % 5 === 4 ? c.estimateRequest(r)! : r);
      expect(out.rows.length).toBeGreaterThan(0);
    }
  } finally { c.close(); }
  expect(readFileSync(lake).equals(before)).toBe(true);
}, 60_000);

// ---------- v0.3.1: a table named by a string literal or a quoted name, and the plan's own tables ----------

const free = (): FakeAthenaConnector => make({ id: "assets", tables: [table("assets", false)], cost: { weight: 0, unit: "USD" } });
const ESCAPES = [
  "select * from 'signins'",
  "select * from 'SignIns'",
  "select name, sql from 'sqlite_master'",
  "select * from 'sqlite_schema'",
  "select key, value from '_lake_meta'",
  "select host from assets where host in (select account from 'signins')",
  "with s as (select account from 'signins') select * from s",
  "select * from (select * from 'signins') v",
  "select * from \"signins\"",
  "select * from \"SIGNINS\"",
  "select * from `signins`",
  "select * from [signins]",
  "select * from assets, 'signins'",
  "select * from assets, 'sqlite_master'",
  "select * from assets, 'dns' as d where d.host = assets.host",
];

test("a free source cannot read another source's table, a meta table or the schema through a string literal or a quoted name; nothing runs", async () => {
  const before = readFileSync(lake);
  const c = free();
  try {
    for (const text of ESCAPES) {
      const r = req(text);
      expect(`${text}: ${String(refusal(() => c.render(r)))}`).not.toBe(`${text}: null`);
      let ran: unknown = null;
      try { ran = await c.run(r); } catch { /* refused */ }
      expect(`${text}: ${JSON.stringify(ran)}`).toBe(`${text}: null`);
      let estimated: unknown = null;
      try { estimated = await c.run(c.estimateRequest(r)!); } catch { /* refused */ }
      expect(`${text}: ${JSON.stringify(estimated)}`).toBe(`${text}: null`);
    }
  } finally { c.close(); }
  expect(readFileSync(lake).equals(before)).toBe(true);
});

test("the plan's tables: a comma join to a string literal, which the text cannot see, is refused by the plan", async () => {
  const c = free();
  try {
    expect(() => c.render(req("select * from assets, 'signins'"))).toThrow("table signins is not one of source assets's tables");
    expect(() => c.render(req("select * from assets, 'sqlite_master'"))).toThrow("this source's queries name only its own tables");
  } finally { c.close(); }
});

test("planTables reads the tables SQLite opens: an index is its table, the schema and a virtual table are foreign, and nothing is executed", () => {
  const db = new Database(lake, { readonly: true });
  try {
    expect(planTables(db, "select account from signins where ts >= $a and ts < $b")).toEqual({ tables: ["signins"], foreign: false });
    expect(planTables(db, "select host from dns indexed by dns_host_ts where host = 'x'")).toEqual({ tables: ["dns"], foreign: false });
    expect(planTables(db, "select * from assets, 'dns'")).toEqual({ tables: ["assets", "dns"], foreign: false });
    expect(planTables(db, "with s as (select account from 'signins') select * from s join assets on assets.owner = s.account")).toEqual({ tables: ["assets", "signins"], foreign: false });
    expect(planTables(db, "select * from 'sqlite_master'").foreign).toBe(true);
    expect(planTables(db, "select * from temp.sqlite_master").foreign).toBe(true);
    expect(planTables(db, "select * from \"pragma_table_info\"('signins')").foreign).toBe(true);
    expect(() => planTables(db, "select approx_distinct(account) from signins")).toThrow("the source refused the query");
  } finally { db.close(); }
});

test("a guarded table the plan opens but the guard cannot see (a string literal) is refused, not run unwindowed", async () => {
  const c = make();
  try {
    for (const text of [
      "select account from 'signins'",
      "select account from 'SIGNINS' where ts >= {window.from} and ts < {window.to}",
      "with s as (select account from 'signins') select account from s",
    ]) {
      expect(() => c.render(req(text))).toThrow("table signins is read where the guard cannot see it; name it without quotes");
      await expect(c.run(req(text))).rejects.toThrow("table signins is read where the guard cannot see it");
    }
    // a double-quoted name is one the guard sees, so it is held to the window shape
    expect(c.run(req("select account from \"signins\""))).rejects.toBeInstanceOf(GuardError);
  } finally { c.close(); }
});

test("the query child refuses a statement that opens a table its spec does not price, whatever the parent decided", async () => {
  const host = new LocalQueryHost({ kind: "fakeathena", path: lake, scan: { bytes_scanned: 0, billed_bytes: 0, partitions: 0, usd: 0 }, cost: { amount: 0, unit: "USD" }, tables: ["assets"] });
  try {
    for (const text of ["select * from 'signins'", "select * from assets, 'dns'", "select name from 'sqlite_master'"]) {
      await expect(host.query(req(text))).rejects.toThrow("the query opens a table this source may not read");
    }
    const ok = await host.query(req("select host from assets"));
    expect(ok.rows.length).toBe(2);
  } finally { host.close(); }
});

test("legitimate queries still run and price as the text says: own tables plain, quoted, in a CTE and in a subquery", async () => {
  const c = make({ tables: [table("signins", true), table("assets", false)] });
  try {
    const shaped = await c.run(req(SHAPED, { who: "ada" }));
    expect(shaped.cost).toEqual({ amount: priceOf(SHAPED, WIN3).usd, unit: "USD" });
    for (const text of [
      "select host, owner from assets",
      "select host from \"assets\"",
      "select host from 'assets'",
      "with a as (select host, owner from assets) select host from a",
      "select * from (select host from assets) v",
      "select host from assets where owner = 'signins'",
    ]) {
      const out = await c.run(req(text));
      expect(out.rows.length).toBe(text.includes("'signins'") ? 0 : 2);
      expect(out.cost).toEqual({ amount: priceOf(text, WIN3).usd, unit: "USD" });
    }
  } finally { c.close(); }
});

test("on the lake a bracket identifier cannot hide the rest of a statement from the guard, the price or the estimate", async () => {
  const c = make();
  try {
    const text = "select n[a'] from (select count(*) as n from signins) [x' from signins where ts >= {window.from} and ts < {window.to} and n = n]";
    expect(refusal(() => c.render(req(text)))).toContain("bracket identifiers are not allowed");
    await expect(c.run(req(text))).rejects.toThrow("bracket identifiers are not allowed");
    await expect(c.run(c.estimateRequest(req(text))!)).rejects.toThrow("bracket identifiers are not allowed");
  } finally { c.close(); }
});
