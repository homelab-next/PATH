// SPDX-License-Identifier: Apache-2.0
// The fake lake's cost model: pure functions of the statement, the window, the catalog and the pricing.
import { expect, test } from "bun:test";
import {
  ESTIMATE_PREFIX, FAKEATHENA_USD_PER_TB, MIN_BILLED_BYTES, TB,
  isEstimate, pricingOf, scanOf, tableProblem, type Pricing,
} from "../../src/connectors/fakeathena-cost";
import type { LakeCatalog } from "../../src/synth/format";
import type { TimeWindow } from "../../src/types";

const TEN = (extra: string): string[] => ["ts", "c1", "c2", "c3", "c4", "c5", "c6", "c7", extra, "dt"];
const DAYS = ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05"];
const DAY_BYTES = 1_000_000_001; // odd, so a fraction rounds up

const CATALOG: Pick<LakeCatalog, "tables" | "partitions"> = {
  tables: [
    { name: "alpha", columns: TEN("a8"), row_bytes: 100, partitioned: true },
    { name: "beta", columns: TEN("b8"), row_bytes: 100, partitioned: true },
    { name: "gamma", columns: ["host", "owner"], row_bytes: 50, partitioned: false },
  ],
  partitions: [
    ...DAYS.map((dt) => ({ table: "alpha", dt, rows: 10, bytes: DAY_BYTES })),
    ...DAYS.map((dt) => ({ table: "beta", dt, rows: 10, bytes: 2 * DAY_BYTES })),
    { table: "gamma", dt: "", rows: 5, bytes: 7_000_000_000 },
  ],
};
const PLAIN: Pricing = { per_tb: 5, per_lookup: null };
const win = (from: string | null, to: string | null): TimeWindow => ({ from, to });
const ALL_ALPHA = "select ts, c1, c2, c3, c4, c5, c6, c7, a8, dt from alpha where ts >= $from and ts < $to";

test("a one-day window scans one partition, and a three-day window three", () => {
  const one = scanOf(ALL_ALPHA, win("2026-10-02T00:00:00.000Z", "2026-10-02T23:59:59.999Z"), CATALOG, PLAIN);
  expect(one.partitions).toBe(1);
  expect(one.bytes_scanned).toBe(DAY_BYTES);
  const three = scanOf(ALL_ALPHA, win("2026-10-02T06:00:00.000Z", "2026-10-04T12:00:00.000Z"), CATALOG, PLAIN);
  expect(three.partitions).toBe(3);
  expect(three.bytes_scanned).toBe(3 * DAY_BYTES);
  const both = scanOf("select a.ts, b.ts from alpha a join beta b on a.c1 = b.c1 where a.ts >= $from and a.ts < $to",
    win("2026-10-02T00:00:00.000Z", "2026-10-03T00:00:00.000Z"), CATALOG, PLAIN);
  expect(both.partitions).toBe(2);
});

test("a window that ends at midnight does not touch the day that starts there", () => {
  /* to = day 3 at 00:00:00.000Z touches days up to day 2 */
  const s = scanOf(ALL_ALPHA, win("2026-10-01T00:00:00.000Z", "2026-10-03T00:00:00.000Z"), CATALOG, PLAIN);
  expect(s.partitions).toBe(2);
  expect(s.bytes_scanned).toBe(2 * DAY_BYTES);
  const later = scanOf(ALL_ALPHA, win("2026-10-01T00:00:00.000Z", "2026-10-03T00:00:00.001Z"), CATALOG, PLAIN);
  expect(later.partitions).toBe(3);
});

test("an open window end scans every partition", () => {
  for (const w of [win(null, "2026-10-02T00:00:00.000Z"), win("2026-10-04T00:00:00.000Z", null), win(null, null)]) {
    const s = scanOf(ALL_ALPHA, w, CATALOG, PLAIN);
    expect(s.partitions).toBe(5);
    expect(s.bytes_scanned).toBe(5 * DAY_BYTES);
  }
});

test("three of ten columns scan three tenths of the bytes, rounded up; select * scans them all; a column named only in a string literal is not counted", () => {
  const day = win("2026-10-01T00:00:00.000Z", "2026-10-02T00:00:00.000Z");
  const three = scanOf("select c1, c2 from alpha where ts >= $from and ts < $to", day, CATALOG, PLAIN);
  expect(three.bytes_scanned).toBe(Math.ceil(DAY_BYTES * 3 / 10));
  expect(three.bytes_scanned).toBe(300_000_001);
  const star = scanOf("select * from alpha where ts >= $from", day, CATALOG, PLAIN);
  expect(star.bytes_scanned).toBe(DAY_BYTES);
  const dotted = scanOf("select a.* from alpha a", day, CATALOG, PLAIN);
  expect(dotted.bytes_scanned).toBe(DAY_BYTES);
  const literal = scanOf("select c1, c2 from alpha where ts >= $from and c1 = 'c3 c4 c5 from beta'", day, CATALOG, PLAIN);
  expect(literal.bytes_scanned).toBe(three.bytes_scanned);
  expect(literal.partitions).toBe(1);
  const none = scanOf("select count(1) from alpha", day, CATALOG, PLAIN);
  expect(none.bytes_scanned).toBe(Math.ceil(DAY_BYTES / 10));
  const nothing = scanOf("select 1", day, CATALOG, PLAIN);
  expect(nothing).toEqual({ bytes_scanned: 0, billed_bytes: MIN_BILLED_BYTES, partitions: 0, usd: 0.00005 });
});

test("a table with no dt is one partition whatever the window", () => {
  for (const w of [win("2026-10-01T00:00:00.000Z", "2026-10-02T00:00:00.000Z"), win("2030-01-01T00:00:00.000Z", "2030-01-02T00:00:00.000Z"), win(null, null)]) {
    const s = scanOf("select host, owner from gamma", w, CATALOG, PLAIN);
    expect(s.partitions).toBe(1);
    expect(s.bytes_scanned).toBe(7_000_000_000);
  }
});

test("the price is billed bytes times 5 over a terabyte, to a millionth of a dollar, and never below ten megabytes' worth", () => {
  // 1 TB exactly is 5; 123_456_789_012 bytes is 0.617284; 1 byte is billed as 10 MB: 0.00005
  expect(FAKEATHENA_USD_PER_TB).toBe(5);
  expect(TB).toBe(1_000_000_000_000);
  expect(MIN_BILLED_BYTES).toBe(10_000_000);
  const one = (bytes: number): Pick<LakeCatalog, "tables" | "partitions"> => ({
    tables: [{ name: "gamma", columns: ["host"], row_bytes: 1, partitioned: false }],
    partitions: [{ table: "gamma", dt: "", rows: 1, bytes }],
  });
  const price = (bytes: number) => scanOf("select host from gamma", win(null, null), one(bytes), PLAIN);
  expect(price(TB)).toEqual({ bytes_scanned: TB, billed_bytes: TB, partitions: 1, usd: 5 });
  expect(price(123_456_789_012).usd).toBe(0.617284);
  expect(price(1)).toEqual({ bytes_scanned: 1, billed_bytes: MIN_BILLED_BYTES, partitions: 1, usd: 0.00005 });
});

test("per_tb in the pricing replaces 5; per_lookup is the price whatever is scanned", () => {
  expect(pricingOf({})).toEqual({ per_tb: 5, per_lookup: null });
  expect(pricingOf({ per_tb: 7 })).toEqual({ per_tb: 7, per_lookup: null });
  expect(pricingOf({ per_lookup: 0.002 })).toEqual({ per_tb: 5, per_lookup: 0.002 });
  const g = scanOf("select host from gamma", win(null, null), CATALOG, pricingOf({ per_tb: 7 }));
  expect(g.usd).toBe(Math.round(3_500_000_000 * 7 / TB * 1e6) / 1e6);
  const lookup = pricingOf({ per_lookup: 0.002 });
  const small = scanOf("select host from gamma", win(null, null), CATALOG, lookup);
  const big = scanOf("select * from beta", win(null, null), CATALOG, lookup);
  expect(small.usd).toBe(0.002);
  expect(big.usd).toBe(0.002);
  expect(big.bytes_scanned).toBe(10 * DAY_BYTES);
});

test("tableProblem names a table that is another source's, and refuses the meta tables, sqlite_master and pragma_table_info", () => {
  expect(tableProblem("select c1 from alpha where ts >= $from", "a", ["alpha"], CATALOG)).toBeNull();
  expect(tableProblem("select a.c1 from alpha a join beta b on a.c1 = b.c1", "a", ["alpha"], CATALOG))
    .toBe("table beta is not one of source a's tables");
  expect(tableProblem("select c1 from alpha where c1 = 'beta'", "a", ["alpha"], CATALOG)).toBeNull();
  for (const sql of [
    "select key from _lake_meta", "select name from _lake_tables", "select tbl from _lake_partitions",
    "select name from sqlite_master", "select name from pragma_table_info('alpha')",
  ]) expect(tableProblem(sql, "a", ["alpha"], CATALOG)).toBe("this source's queries name only its own tables");
});

test("isEstimate is true for the connector's own prefix in any letter case and false for a plain select", () => {
  expect(ESTIMATE_PREFIX).toBe("EXPLAIN (TYPE IO, FORMAT JSON) ");
  expect(isEstimate(ESTIMATE_PREFIX + "select c1 from alpha")).toBe(true);
  expect(isEstimate("explain (type io, format json) select c1 from alpha")).toBe(true);
  expect(isEstimate("select c1 from alpha")).toBe(false);
  expect(isEstimate("explain select c1 from alpha")).toBe(false);
});

test("scanOf is pure: the same inputs give the same Scan, and its inputs are not changed", () => {
  const catalog = structuredClone(CATALOG);
  const w = win("2026-10-02T00:00:00.000Z", "2026-10-04T00:00:00.000Z");
  const pricing = pricingOf({ per_tb: 6 });
  const before = JSON.stringify([catalog, w, pricing]);
  const a = scanOf("select c1, c2 from beta where ts >= $from", w, catalog, pricing);
  const b = scanOf("select c1, c2 from beta where ts >= $from", w, catalog, pricing);
  expect(a).toEqual(b);
  expect(JSON.stringify([catalog, w, pricing])).toBe(before);
  expect(catalog).toEqual(CATALOG);
});

// ---------- v0.3.1: review findings ----------

test("tableProblem refuses a string literal in a table's place, and any quoted name, that names another source's table, in any letter case", () => {
  for (const sql of [
    "select * from 'beta'",
    "select * from 'BeTa'",
    "select c1 from alpha join 'beta' on alpha.c1 = 1",
    "select c1 from alpha where c1 in (select c1 from 'beta')",
    "with b as (select c1 from 'beta') select c1 from b",
    "select * from (select * from 'beta') v",
    "select * from \"Beta\"",
    "select * from `beta`",
    "select * from [beta]",
  ]) expect(`${sql} -> ${tableProblem(sql, "a", ["alpha"], CATALOG)}`).toBe(`${sql} -> table beta is not one of source a's tables`);
});

test("tableProblem refuses a literal or quoted name that is a meta table, sqlite_* or pragma_*, wherever it stands", () => {
  for (const sql of [
    "select name, sql from 'sqlite_master'", "select * from 'SQLITE_SCHEMA'", "select key, value from '_lake_meta'",
    "select * from \"_lake_partitions\"", "select * from `sqlite_master`", "select * from [_Lake_Tables]",
    "select name from 'pragma_table_info'", "select c1 from alpha where c1 in (select name from 'sqlite_master')",
  ]) expect(`${sql} -> ${tableProblem(sql, "a", ["alpha"], CATALOG)}`).toBe(`${sql} -> this source's queries name only its own tables`);
});

test("tableProblem still lets a value that happens to be a table's name, and the source's own table quoted", () => {
  for (const sql of [
    "select c1 from alpha where c1 = 'beta'",
    "select c1 from alpha where c1 in ('beta', 'gamma')",
    "select c1 from 'alpha' where ts >= $from",
    "select c1 from \"ALPHA\" where ts >= $from",
    "with b as (select c1 from alpha) select c1 from b",
  ]) expect(`${sql} -> ${tableProblem(sql, "a", ["alpha"], CATALOG)}`).toBe(`${sql} -> null`);
});

test("a window end with an offset is priced by its UTC day, so a positive offset never drops a day", () => {
  // 01:00 at +05:00 on the 3rd is 20:00 UTC on the 2nd: the 2nd and 3rd are touched
  const zoned = scanOf(ALL_ALPHA, win("2026-10-03T01:00:00+05:00", "2026-10-04T00:00:00.000Z"), CATALOG, PLAIN);
  expect(zoned.partitions).toBe(2);
  expect(zoned.bytes_scanned).toBe(2 * DAY_BYTES);
  // and a to with an offset: 02:00 at +03:00 on the 4th is 23:00 UTC on the 3rd
  const toZoned = scanOf(ALL_ALPHA, win("2026-10-02T00:00:00.000Z", "2026-10-04T02:00:00+03:00"), CATALOG, PLAIN);
  expect(toZoned.partitions).toBe(2);
});

test("a placeholder's name is not counted as a column the statement names", () => {
  const two = scanOf("select ts from alpha where ts >= $from and c1 = 1", win(DAYS[0]!, "2026-10-02"), CATALOG, PLAIN);
  const placeholder = scanOf("select ts from alpha where ts >= {window.from} and c1 = {c2}", win(DAYS[0]!, "2026-10-02"), CATALOG, PLAIN);
  expect(placeholder.bytes_scanned).toBe(two.bytes_scanned);
});

test("scanOf prices a table the plan opened even when the text does not name it", () => {
  const text = scanOf("select ts from alpha where ts >= $from", win(DAYS[0]!, "2026-10-02"), CATALOG, PLAIN);
  const withPlan = scanOf("select ts from alpha where ts >= $from", win(DAYS[0]!, "2026-10-02"), CATALOG, PLAIN, ["alpha", "gamma"]);
  expect(withPlan.bytes_scanned).toBeGreaterThan(text.bytes_scanned);
  expect(scanOf("select ts from alpha where ts >= $from", win(DAYS[0]!, "2026-10-02"), CATALOG, PLAIN, ["alpha"])).toEqual(text);
});

test("a table with widths (format 2) is priced by the widths of the columns named; without widths, by their count as before", () => {
  const day = win("2026-10-01T00:00:00.000Z", "2026-10-02T00:00:00.000Z");
  const WIDE: Pick<LakeCatalog, "tables" | "partitions"> = {
    tables: [{ name: "wide", columns: ["event_timestamp", "agent_name", "data_json"], row_bytes: 738, partitioned: true, widths: [24, 14, 700] }],
    partitions: [{ table: "wide", dt: "2026-10-01", rows: 10, bytes: DAY_BYTES }],
  };
  const json = scanOf("select data_json from wide where event_timestamp >= $from", day, WIDE, PLAIN);
  expect(json.bytes_scanned).toBe(Math.ceil(DAY_BYTES * (24 + 700) / 738));
  const lean = scanOf("select agent_name from wide", day, WIDE, PLAIN);
  expect(lean.bytes_scanned).toBe(Math.ceil(DAY_BYTES * 14 / 738));
  const star = scanOf("select * from wide", day, WIDE, PLAIN);
  expect(star.bytes_scanned).toBe(DAY_BYTES);
  // naming no column costs the smallest column's share, as the count share costs one column's
  const none = scanOf("select count(1) from wide", day, WIDE, PLAIN);
  expect(none.bytes_scanned).toBe(Math.ceil(DAY_BYTES * 14 / 738));
  // the same table without widths: the count share exactly as today
  const counted = { ...WIDE, tables: [{ name: "wide", columns: ["event_timestamp", "agent_name", "data_json"], row_bytes: 738, partitioned: true }] };
  expect(scanOf("select data_json from wide where event_timestamp >= $from", day, counted, PLAIN).bytes_scanned).toBe(Math.ceil(DAY_BYTES * 2 / 3));
});

test("a JSON path in a string literal is not a column: json_extract(data_json, '$.id') bills data_json and the time, never id", () => {
  const wide: Pick<LakeCatalog, "tables" | "partitions"> = {
    tables: [{ name: "wazuh_alerts", columns: ["timestamp", "id", "data_json"], row_bytes: 748, partitioned: true, widths: [24, 24, 700] }],
    partitions: [{ table: "wazuh_alerts", dt: "2026-10-01", rows: 10, bytes: 748_000_000 }],
  };
  const day = win("2026-10-01T00:00:00.000Z", "2026-10-02T00:00:00.000Z");
  const want = Math.ceil(748_000_000 * (24 + 700) / 748);
  // single-quoted, as every pivot writes it, and double-quoted, which SQLite also reads as a string when no column has that name
  for (const sql of [
    "select json_extract(data_json, '$.id') as x from wazuh_alerts where timestamp >= $from",
    "select json_extract(data_json,'$.id') from wazuh_alerts where timestamp >= $from",
    'select json_extract(data_json, "$.id") as x from wazuh_alerts where timestamp >= $from',
    "select json_extract(data_json, '$.rule.id') as x from wazuh_alerts where timestamp >= $from and data_json like '%\"id\"%'",
  ]) expect({ sql, bytes: scanOf(sql, day, wide, PLAIN).bytes_scanned }).toEqual({ sql, bytes: want });
  // a quoted name that is a column is still the column
  expect(scanOf('select "id", data_json from wazuh_alerts where timestamp >= $from', day, wide, PLAIN).bytes_scanned).toBe(748_000_000);
});
