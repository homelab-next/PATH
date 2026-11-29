// SPDX-License-Identifier: Apache-2.0
// The synthetic lake's catalog: what the lake writer writes last and the connector reads first.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LAKE_FORMAT, LAKE_KIND, META_TABLES, readLakeCatalog, writeLakeCatalog, type LakeCatalog } from "../../src/synth/format";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "pivot-format-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const CATALOG: Omit<LakeCatalog, "format"> = {
  params: { seed: 15, start: "2026-10-01", days: 2, scale: 50000 },
  digest: "a".repeat(64),
  tables: [
    { name: "assets", columns: ["host", "owner"], row_bytes: 80, partitioned: false },
    { name: "dns", columns: ["ts", "host", "query", "dt"], row_bytes: 120, partitioned: true },
  ],
  partitions: [
    { table: "assets", dt: "", rows: 16, bytes: 64_000_000 },
    { table: "dns", dt: "2026-10-01", rows: 10, bytes: 60_000_000 },
    { table: "dns", dt: "2026-10-02", rows: 11, bytes: 66_000_000 },
  ],
};

function lake(name: string): Database {
  const db = new Database(join(dir, name));
  writeLakeCatalog(db, CATALOG);
  return db;
}

test("a catalog written is the catalog read", () => {
  expect(LAKE_FORMAT).toBe(1);
  expect(LAKE_KIND).toBe("pivot-synthetic-lake");
  expect([...META_TABLES]).toEqual(["_lake_meta", "_lake_tables", "_lake_partitions"]);
  const db = lake("a.sqlite");
  try {
    expect(readLakeCatalog(db)).toEqual({ format: 1, ...CATALOG });
    const meta = db.query("select key, value from _lake_meta order by key").all() as { key: string; value: string }[];
    expect(meta.map((r) => r.key)).toEqual(["digest", "format", "kind", "params"]);
    expect(meta.find((r) => r.key === "kind")!.value).toBe(LAKE_KIND);
    expect(meta.find((r) => r.key === "format")!.value).toBe("1");
  } finally { db.close(); }
});

test("a database with no _lake_meta, another kind, format 2, or a partition row that is not numbers is not a lake", () => {
  const empty = new Database(join(dir, "empty.sqlite"));
  try {
    empty.run("create table t (x integer)");
    expect(readLakeCatalog(empty)).toBeNull();
  } finally { empty.close(); }

  const spoil = [
    "update _lake_meta set value = 'some-other-lake' where key = 'kind'",
    "update _lake_meta set value = '2' where key = 'format'",
    "update _lake_partitions set rows = 'many' where tbl = 'dns' and dt = '2026-10-01'",
    "update _lake_meta set value = 'not json' where key = 'params'",
    "update _lake_tables set columns = '[1, 2]' where name = 'dns'",
    "delete from _lake_meta where key = 'digest'",
    "drop table _lake_partitions",
  ];
  spoil.forEach((sql, i) => {
    const db = lake(`spoiled-${i}.sqlite`);
    try {
      expect(readLakeCatalog(db)).not.toBeNull();
      db.run(sql);
      expect(readLakeCatalog(db)).toBeNull();
    } finally { db.close(); }
  });
});

test("readLakeCatalog writes nothing: the file's bytes are the same after it", () => {
  const path = join(dir, "still.sqlite");
  lake("still.sqlite").close();
  const before = readFileSync(path);
  const db = new Database(path);
  try { expect(readLakeCatalog(db)).not.toBeNull(); } finally { db.close(); }
  expect(readFileSync(path).equals(before)).toBe(true);
  const ro = new Database(path, { readonly: true });
  try { expect(readLakeCatalog(ro)).toEqual({ format: 1, ...CATALOG }); } finally { ro.close(); }
  expect(readFileSync(path).equals(before)).toBe(true);
});

test("a catalog whose tables have widths is format 2: _lake_tables has a widths column and it reads back; without widths it is format 1 as before", () => {
  const WIDE: Omit<LakeCatalog, "format"> = {
    ...CATALOG,
    tables: [
      { name: "assets", columns: ["host", "owner"], row_bytes: 80, partitioned: false, widths: [40, 40] },
      { name: "dns", columns: ["ts", "host", "query", "dt"], row_bytes: 120, partitioned: true, widths: [24, 40, 46, 10] },
    ],
  };
  const db = new Database(join(dir, "wide.sqlite"));
  try {
    writeLakeCatalog(db, WIDE);
    expect(readLakeCatalog(db)).toEqual({ format: 2, ...WIDE });
    expect((db.query("select value from _lake_meta where key = 'format'").get() as { value: string }).value).toBe("2");
    const cols = (db.query("PRAGMA table_info(_lake_tables)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(["name", "columns", "row_bytes", "partitioned", "widths"]);
    expect((db.query("select widths from _lake_tables where name = 'dns'").get() as { widths: string }).widths).toBe("[24,40,46,10]");
    db.run("update _lake_tables set widths = '[1, 2]' where name = 'dns'");
    expect(readLakeCatalog(db)).toBeNull();
  } finally { db.close(); }
  const plain = lake("plain.sqlite");
  try {
    const cols = (plain.query("PRAGMA table_info(_lake_tables)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(["name", "columns", "row_bytes", "partitioned"]);
    expect(readLakeCatalog(plain)).toEqual({ format: 1, ...CATALOG });
  } finally { plain.close(); }
});
