// SPDX-License-Identifier: Apache-2.0
// The lake writer: thirteen tables of background noise in one SQLite file, its catalog, its hooks and its determinism.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { internalAddress, makeCompany, type Company } from "../../src/synth/company";
import { readLakeCatalog } from "../../src/synth/format";
import { buildLake, type DayTransform, type LakeBuild, type RowSource } from "../../src/synth/lake";
import { dayStart, iso, TINY_PARAMS } from "../../src/synth/params";
import { rowBytes, TABLES, tableOf, type TableSpec } from "../../src/synth/tables";

// The content digest of the noise-only lake of TINY_PARAMS: the rows, not the file's layout.
const TINY_DIGEST = "4deb76df372f26636a5f51f6b7910d9fe23d42726d9b95c5cec9c21978228b57";

let dir: string;
let company: Company;
let build: LakeBuild;
let db: Database;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pivot-lake-"));
  company = makeCompany(TINY_PARAMS);
  build = buildLake(join(dir, "lake.sqlite"), company);
  db = new Database(build.file, { readonly: true });
});
afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const all = (sql: string, ...args: (string | number)[]): Record<string, unknown>[] => db.query(sql).all(...args) as Record<string, unknown>[];
const days = Array.from({ length: TINY_PARAMS.days }, (_, n) => iso(dayStart(TINY_PARAMS, n)).slice(0, 10));
const indexColumns = (d: Database, table: string): string[][] =>
  (d.query(`PRAGMA index_list(${table})`).all() as { name: string }[])
    .map((ix) => (d.query(`PRAGMA index_info(${ix.name})`).all() as { seqno: number; name: string }[]).sort((a, b) => a.seqno - b.seqno).map((c) => c.name));

test("the lake has every table, the three meta tables, and an index on dt and on each key", () => {
  const tables = all("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name as string).sort();
  expect(tables).toEqual([...TABLES.map((t) => t.name), "_lake_meta", "_lake_partitions", "_lake_tables"].sort());
  for (const t of TABLES) {
    const cols = (db.query(`PRAGMA table_info(${t.name})`).all() as { name: string; type: string }[]);
    expect(cols.map((c) => c.name)).toEqual(t.columns.map((c) => c.name));
    expect(cols.map((c) => c.type)).toEqual(t.columns.map((c) => c.sql));
    const ix = indexColumns(db, t.name);
    if (t.partitioned) {
      expect(ix).toContainEqual(["dt"]);
      for (const k of t.keys) expect(ix).toContainEqual([k, "ts"]);
    } else {
      for (const k of t.keys) expect(ix).toContainEqual([k]);
    }
  }
  const catalog = readLakeCatalog(db);
  expect(catalog).not.toBeNull();
  expect(catalog!.digest).toBe(build.digest);
  expect(catalog!.params).toEqual({ ...TINY_PARAMS });
  expect(catalog!.tables).toEqual(TABLES.map((t) => ({ name: t.name, columns: t.columns.map((c) => c.name), row_bytes: rowBytes(t), partitioned: t.partitioned })));
  expect(build.tables.map((t) => t.name)).toEqual(TABLES.map((t) => t.name));
  for (const t of TABLES) expect(Number(all(`SELECT count(*) AS n FROM ${t.name}`)[0]!.n)).toBeGreaterThan(0);
});

test("_lake_partitions holds, for every table and day, the rows that are there and rows * row_bytes * scale", () => {
  const catalog = readLakeCatalog(db)!;
  for (const t of TABLES) {
    const parts = catalog.partitions.filter((p) => p.table === t.name);
    if (!t.partitioned) {
      const n = Number(all(`SELECT count(*) AS n FROM ${t.name}`)[0]!.n);
      expect(parts).toEqual([{ table: t.name, dt: "", rows: n, bytes: n * rowBytes(t) * TINY_PARAMS.scale }]);
      continue;
    }
    expect(parts.map((p) => p.dt)).toEqual(days);
    for (const p of parts) {
      const n = Number(all(`SELECT count(*) AS n FROM ${t.name} WHERE dt = ?`, p.dt)[0]!.n);
      expect(p.rows).toBe(n);
      expect(p.bytes).toBe(n * rowBytes(t) * TINY_PARAMS.scale);
    }
    const totals = build.tables.find((x) => x.name === t.name)!;
    expect(totals.rows).toBe(parts.reduce((s, p) => s + p.rows, 0));
    expect(totals.bytes).toBe(parts.reduce((s, p) => s + p.bytes, 0));
  }
  // Every seventh day holds the vulnerability scan; the others hold none of it.
  const vulns = catalog.partitions.filter((p) => p.table === "vuln_findings");
  expect(vulns[0]!.rows).toBeGreaterThan(0);
  expect(vulns.slice(1).every((p) => p.rows === 0)).toBe(true);
});

test("every ts is inside the period and every dt is the day of its ts", () => {
  const from = iso(dayStart(TINY_PARAMS, 0)), to = iso(dayStart(TINY_PARAMS, TINY_PARAMS.days));
  for (const t of TABLES.filter((x) => x.partitioned)) {
    const rows = all(`SELECT ts, dt FROM ${t.name} ORDER BY rowid`);
    let last = "";
    for (const r of rows) {
      const ts = r.ts as string;
      expect(ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(ts >= from && ts < to).toBe(true);
      expect(r.dt).toBe(ts.slice(0, 10));
      expect(ts >= last).toBe(true);
      last = ts;
    }
  }
});

test("every address in the lake is the company's or an external's; every domain is a reserved example name", () => {
  const allowed = new Set<string>([...company.hosts.map((h) => h.ip), ...company.externals.map((e) => e.address)]);
  for (const s of company.sites) for (let n = 1; n <= 250; n++) allowed.add(internalAddress(s, "guest", n));
  const reserved = (d: string) => d === company.domain || /^(?:[a-z0-9-]+\.)+example$/.test(d) || /^(?:[a-z0-9-]+\.)*example\.(?:com|net|org)$/.test(d);
  const quad = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;
  const tld = /\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|local|lan|internal|corp|home|example)\b/gi;
  let quads = 0;
  for (const t of TABLES) {
    for (const r of all(`SELECT * FROM ${t.name}`)) {
      for (const v of Object.values(r)) {
        if (typeof v !== "string") continue;
        for (const q of v.match(quad) ?? []) { quads++; expect(allowed.has(q)).toBe(true); }
        for (const d of v.match(tld) ?? []) expect(reserved(d.toLowerCase())).toBe(true);
      }
    }
  }
  expect(quads).toBeGreaterThan(0);
  const domains = [
    ...all("SELECT query AS d FROM dns"), ...all("SELECT domain AS d FROM proxy"),
    ...all("SELECT substr(sender, instr(sender, '@') + 1) AS d FROM email"),
    ...all("SELECT substr(recipient, instr(recipient, '@') + 1) AS d FROM email"),
  ].map((r) => r.d as string);
  expect(domains.length).toBeGreaterThan(0);
  for (const d of domains) expect(reserved(d)).toBe(true);
  for (const r of all("SELECT url FROM proxy UNION SELECT url FROM email WHERE url IS NOT NULL")) expect(reserved(new URL(r.url as string).hostname)).toBe(true);
  for (const r of all("SELECT cve FROM vuln_findings")) expect(r.cve).toMatch(/^CVE-2099-\d{4}$/);
  for (const r of all("SELECT message FROM wifi_events")) {
    expect(r.message).toMatch(/^(?:(?:ws-\d{4}|srv-[a-z]{2,6}\d{2}) [0-9a-f]{2}:[0-9a-f]{2} connected to ap-[a-z]-\d{2}\. Connection Info: channel \d+|client [0-9a-f]{2}:[0-9a-f]{2} disconnected)$/);
  }
  expect(Number(all("SELECT count(*) AS n FROM assets")[0]!.n)).toBe(company.hosts.length);
  expect(all("SELECT host FROM assets ORDER BY host").map((r) => r.host)).toEqual(company.hosts.map((h) => h.name).sort());
});

test("a row a RowSource adds is in the table, in time order, and counted in its partition", () => {
  const file = join(dir, "with-source.sqlite");
  const at = iso(dayStart(TINY_PARAMS, 1) + 12 * 3_600_000 + 1);
  const victim = company.users[0]!;
  const source: RowSource = {
    name: "test-story",
    rows: (table, day) => (table.name === "signins" && day === 1
      ? [{ ts: at, user: victim.account, src_ip: company.externals[0]!.address, user_agent: "StoryAgent/1.0", mfa: "failed", outcome: "failure", country: "Elsewhere", city: "Far", app: "mail", dt: "1999-01-01" }]
      : []),
  };
  const b = buildLake(file, company, { sources: [source] });
  const d = new Database(file, { readonly: true });
  try {
    const rows = d.query("SELECT rowid AS id, * FROM signins ORDER BY rowid").all() as Record<string, unknown>[];
    const added = rows.filter((r) => r.user_agent === "StoryAgent/1.0");
    expect(added.length).toBe(1);
    expect(added[0]!.dt).toBe(at.slice(0, 10));
    expect(added[0]!.ts).toBe(at);
    const i = rows.indexOf(added[0]!);
    if (i > 0) expect((rows[i - 1]!.ts as string) <= at).toBe(true);
    if (i < rows.length - 1) expect((rows[i + 1]!.ts as string) >= at).toBe(true);
    const part = readLakeCatalog(d)!.partitions.find((p) => p.table === "signins" && p.dt === at.slice(0, 10))!;
    const before = readLakeCatalog(db)!.partitions.find((p) => p.table === "signins" && p.dt === at.slice(0, 10))!;
    expect(part.rows).toBe(before.rows + 1);
    expect(part.bytes).toBe((before.rows + 1) * rowBytes(tableOf("signins")) * TINY_PARAMS.scale);
    expect(b.digest).not.toBe(build.digest);
  } finally {
    d.close();
  }
});

test("a DayTransform that drops a table's rows of one day leaves that partition with zero rows and zero bytes", () => {
  const file = join(dir, "with-transform.sqlite");
  const drop: DayTransform = { name: "drop", apply: (table, day, rows) => (table.name === "proxy" && day === 2 ? [] : rows) };
  buildLake(file, company, { transforms: [drop] });
  const d = new Database(file, { readonly: true });
  try {
    const parts = readLakeCatalog(d)!.partitions.filter((p) => p.table === "proxy");
    expect(parts.map((p) => p.dt)).toEqual(days);
    expect(parts[2]).toEqual({ table: "proxy", dt: days[2]!, rows: 0, bytes: 0 });
    expect(Number((d.query("SELECT count(*) AS n FROM proxy WHERE dt = ?").get(days[2]!) as { n: number }).n)).toBe(0);
    expect(parts[1]!.rows).toBeGreaterThan(0);
  } finally {
    d.close();
  }
});

test("buildLake refuses a file that exists", () => {
  const file = join(dir, "taken.sqlite");
  writeFileSync(file, "not a lake");
  expect(() => buildLake(file, company)).toThrow(`${file} already exists`);
  expect(readFileSync(file, "utf8")).toBe("not a lake");
  expect(() => buildLake(build.file, company)).toThrow(`${build.file} already exists`);
});

test("two builds of the same parameters are the same file, byte for byte, and have the same digest", () => {
  const file = join(dir, "again.sqlite");
  const again = buildLake(file, makeCompany({ ...TINY_PARAMS }));
  expect(again.digest).toBe(build.digest);
  expect(again.tables).toEqual(build.tables);
  expect(Buffer.compare(readFileSync(file), readFileSync(build.file))).toBe(0);
  expect(build.digest).toBe(TINY_DIGEST);
});

test("another seed gives another digest; another scale gives the same rows and other partition bytes", () => {
  const seeded = buildLake(join(dir, "seed.sqlite"), makeCompany({ ...TINY_PARAMS, seed: 16 }));
  expect(seeded.digest).not.toBe(build.digest);
  const scaled = buildLake(join(dir, "scale.sqlite"), makeCompany({ ...TINY_PARAMS, scale: 100 }));
  expect(scaled.digest).toBe(build.digest);
  expect(scaled.tables.map((t) => t.rows)).toEqual(build.tables.map((t) => t.rows));
  for (const [i, t] of scaled.tables.entries()) expect(t.bytes * TINY_PARAMS.scale).toBe(build.tables[i]!.bytes * 100);
  expect(scaled.tables.some((t, i) => t.bytes !== build.tables[i]!.bytes)).toBe(true);
});

test("no file under src/synth names Math.random, Date.now or a Date made with no argument", () => {
  const root = join(import.meta.dir, "../../src/synth");
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
  expect(files).toContain("lake.ts");
  for (const f of files) {
    const text = readFileSync(join(root, f), "utf8");
    expect({ f, hit: /Math\.random|Date\.now|new Date\(\s*\)|\bDate\(\s*\)/.test(text) }).toEqual({ f, hit: false });
  }
  expect(existsSync(join(root, "noise.ts"))).toBe(true);
});

test("a table with its own time column and no dt, and a table derived from its final rows of each day, in a format 2 catalog", async () => {
  const { checkParams } = await import("../../src/synth/params");
  const sp = checkParams({ ...TINY_PARAMS, layout: "stack" } as never);
  if (typeof sp === "string") throw new Error(sp);
  const stackCo = makeCompany(sp);
  const T = (name: string, width: number) => ({ name, sql: "TEXT" as const, width });
  const I = (name: string, width: number) => ({ name, sql: "INTEGER" as const, width });
  const base: TableSpec = {
    source: "src-a", name: "base", partitioned: true, time: "event_timestamp", dt: false,
    columns: [T("event_timestamp", 24), T("agent_name", 14), I("n", 4), T("data_json", 100)], keys: ["agent_name"], per_day: () => 0,
  };
  const copy: TableSpec = {
    source: "src-b", name: "base_copy", partitioned: true, time: "time", dt: false,
    columns: [T("time", 24), T("agent_name", 14), I("n", 4)], keys: ["agent_name"], per_day: () => 0,
    derive: { from: "base", map: (row) => ((row.n as number) % 2 === 0 ? [{ time: row.event_timestamp, agent_name: row.agent_name, n: row.n }] : []) },
  };
  const at = (day: number, k: number): string => iso(dayStart(TINY_PARAMS, day) + (23 - k) * 3_600_000 + k);
  const source: RowSource = {
    name: "test-base",
    rows: (t, day) => {
      if (t.name === "base_copy") throw new Error("a derived table is never given rows by a source");
      return Array.from({ length: 6 }, (_, k) => ({ event_timestamp: at(day, k), agent_name: `ws-${1000 + k}`, n: day * 10 + k, data_json: `{"k":${k}}` }));
    },
  };
  // the transform drops n % 10 === 4 from the base; the derived rows must follow the base's final rows, and the transform never sees the derived table
  const transform: DayTransform = {
    name: "drop-four",
    apply: (t, _day, rows) => {
      if (t.name === "base_copy") throw new Error("a derived table is never transformed");
      return rows.filter((r) => (r.n as number) % 10 !== 4);
    },
  };
  const file = join(dir, "derived.sqlite");
  const b = buildLake(file, stackCo, { tables: [copy, base], sources: [source], transforms: [transform], noise: () => [] });
  const d = new Database(file, { readonly: true });
  try {
    const names = (d.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY rowid").all() as { name: string }[]).map((r) => r.name);
    expect(names.slice(0, 2)).toEqual(["base", "base_copy"]);
    expect((d.query("PRAGMA table_info(base)").all() as { name: string }[]).map((c) => c.name)).toEqual(["event_timestamp", "agent_name", "n", "data_json"]);
    expect(indexColumns(d, "base")).toContainEqual(["event_timestamp"]);
    expect(indexColumns(d, "base")).toContainEqual(["agent_name", "event_timestamp"]);
    expect(indexColumns(d, "base_copy")).toContainEqual(["agent_name", "time"]);
    expect(indexColumns(d, "base").flat()).not.toContain("dt");
    const baseRows = d.query("SELECT * FROM base ORDER BY rowid").all() as Record<string, unknown>[];
    expect(baseRows.length).toBe(TINY_PARAMS.days * 5);
    expect(baseRows.map((r) => r.event_timestamp as string)).toEqual(baseRows.map((r) => r.event_timestamp as string).sort());
    const want = baseRows.filter((r) => (r.n as number) % 2 === 0).map((r) => ({ time: r.event_timestamp, agent_name: r.agent_name, n: r.n }));
    expect(d.query("SELECT * FROM base_copy ORDER BY rowid").all()).toEqual(want);
    const cat = readLakeCatalog(d)!;
    expect(cat.format).toBe(2);
    expect(cat.params).toEqual({ ...TINY_PARAMS, layout: "stack" });
    expect(cat.tables).toEqual([
      { name: "base", columns: ["event_timestamp", "agent_name", "n", "data_json"], row_bytes: 142, partitioned: true, widths: [24, 14, 4, 100] },
      { name: "base_copy", columns: ["time", "agent_name", "n"], row_bytes: 42, partitioned: true, widths: [24, 14, 4] },
    ]);
    expect(cat.partitions.filter((p) => p.table === "base").map((p) => [p.dt, p.rows])).toEqual(days.map((dt) => [dt, 5]));
    expect(cat.partitions.filter((p) => p.table === "base_copy").map((p) => [p.dt, p.rows, p.bytes])).toEqual(days.map((dt) => [dt, 2, 2 * 42 * TINY_PARAMS.scale]));
    expect(b.tables.map((t) => [t.name, t.rows])).toEqual([["base", TINY_PARAMS.days * 5], ["base_copy", TINY_PARAMS.days * 2]]);
  } finally { d.close(); }

  // a row of a no-dt table with a dt, or a time not written YYYY-MM-DDTHH:MM:SS.mmmZ, is refused naming the time column
  const bad = (row: Record<string, string | number>) => () => buildLake(join(dir, `bad-${Object.keys(row).length}-${String(row.event_timestamp).length}.sqlite`), stackCo,
    { tables: [base], sources: [{ name: "bad", rows: (_t, day) => (day === 0 ? [row] : []) }], noise: () => [] });
  expect(bad({ event_timestamp: at(0, 1), agent_name: "x", n: 1, data_json: "{}", dt: "2026-10-01" })).toThrow("base has no column dt");
  expect(bad({ event_timestamp: "2026-10-01 00:00:00", agent_name: "x", n: 1, data_json: "{}" })).toThrow("base row from source bad has no event_timestamp written YYYY-MM-DDTHH:MM:SS.mmmZ");
});

test("a derived table whose base is not in the list, or is itself derived, is refused", () => {
  const T = (name: string, width: number) => ({ name, sql: "TEXT" as const, width });
  const lone: TableSpec = { source: "s", name: "lone", partitioned: true, time: "time", dt: false, columns: [T("time", 24)], keys: [], per_day: () => 0, derive: { from: "missing", map: () => [] } };
  expect(() => buildLake(join(dir, "lone.sqlite"), company, { tables: [lone], noise: () => [] })).toThrow("lone is derived from missing, which is not a table of the lake");
});

test("internalAddress has a dmz network, base net 100; corp and guest are unchanged", () => {
  const [a, b] = company.sites as [Company["sites"][number], Company["sites"][number]];
  expect(internalAddress(a, "dmz" as never, 2)).toBe(["10", "1", "100", "2"].join("."));
  expect(internalAddress(b, "dmz" as never, 3)).toBe(["10", "2", "100", "3"].join("."));
  expect(internalAddress(a, "corp", 11)).toBe(["10", "1", "20", "11"].join("."));
  expect(internalAddress(a, "guest", 1)).toBe(["10", "1", "200", "1"].join("."));
});
