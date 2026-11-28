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
