// SPDX-License-Identifier: Apache-2.0
// The synthetic lake's catalog: three meta tables that say a SQLite file is a pivot synthetic lake,
// which tables it holds and how many simulated bytes each day of each table weighs.
import type { Database } from "bun:sqlite";
import { canonical, isPlainObject, parseJson, type Json } from "../base/canonical";

export const LAKE_FORMAT = 1;
export const LAKE_KIND = "pivot-synthetic-lake";
export const META_TABLES = ["_lake_meta", "_lake_tables", "_lake_partitions"] as const;

export interface LakeTable { name: string; columns: string[]; row_bytes: number; partitioned: boolean }
export interface LakePartition { table: string; dt: string; rows: number; bytes: number }
export interface LakeCatalog { format: 1; params: Record<string, Json>; digest: string; tables: LakeTable[]; partitions: LakePartition[] }

/** Creates the three meta tables in an open database and writes them. Called once, last, by the lake writer (and by a test that makes a lake by hand). */
export function writeLakeCatalog(db: Database, c: Omit<LakeCatalog, "format">): void {
  db.transaction(() => {
    db.run("CREATE TABLE _lake_meta (key TEXT PRIMARY KEY, value TEXT)");
    db.run("CREATE TABLE _lake_tables (name TEXT PRIMARY KEY, columns TEXT, row_bytes INTEGER, partitioned INTEGER)");
    db.run("CREATE TABLE _lake_partitions (tbl TEXT, dt TEXT, rows INTEGER, bytes INTEGER, PRIMARY KEY (tbl, dt))");
    const meta = db.prepare("INSERT INTO _lake_meta (key, value) VALUES (?, ?)");
    meta.run("kind", LAKE_KIND);
    meta.run("format", String(LAKE_FORMAT));
    meta.run("params", canonical(c.params));
    meta.run("digest", c.digest);
    const table = db.prepare("INSERT INTO _lake_tables (name, columns, row_bytes, partitioned) VALUES (?, ?, ?, ?)");
    for (const t of c.tables) table.run(t.name, canonical(t.columns), t.row_bytes, t.partitioned ? 1 : 0);
    const part = db.prepare("INSERT INTO _lake_partitions (tbl, dt, rows, bytes) VALUES (?, ?, ?, ?)");
    for (const p of c.partitions) part.run(p.table, p.dt, p.rows, p.bytes);
  })();
}

const isCount = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;

/** The catalog of an open database, or null when it is not a synthetic lake of this format (no `_lake_meta`, another kind, another format, a malformed row). Reads; never writes. */
export function readLakeCatalog(db: Database): LakeCatalog | null {
  try {
    const present = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: unknown }[]).map((r) => r.name);
    if (!META_TABLES.every((t) => present.includes(t))) return null;

    const meta = new Map<string, unknown>();
    for (const r of db.query("SELECT key, value FROM _lake_meta").all() as { key: unknown; value: unknown }[]) {
      if (typeof r.key === "string") meta.set(r.key, r.value);
    }
    if (meta.get("kind") !== LAKE_KIND || meta.get("format") !== String(LAKE_FORMAT)) return null;
    const digest = meta.get("digest");
    if (typeof digest !== "string") return null;
    const params = parseJson(meta.get("params"));
    if (params === null || !isPlainObject(params.value)) return null;

    const tables: LakeTable[] = [];
    for (const r of db.query("SELECT name, columns, row_bytes, partitioned FROM _lake_tables ORDER BY name").all() as Record<string, unknown>[]) {
      const columns = parseJson(r.columns);
      if (typeof r.name !== "string" || columns === null || !Array.isArray(columns.value) || !columns.value.every((c) => typeof c === "string")) return null;
      if (!isCount(r.row_bytes) || (r.partitioned !== 0 && r.partitioned !== 1)) return null;
      tables.push({ name: r.name, columns: columns.value as string[], row_bytes: r.row_bytes, partitioned: r.partitioned === 1 });
    }

    const partitions: LakePartition[] = [];
    for (const r of db.query("SELECT tbl, dt, rows, bytes FROM _lake_partitions ORDER BY tbl, dt").all() as Record<string, unknown>[]) {
      if (typeof r.tbl !== "string" || typeof r.dt !== "string" || !isCount(r.rows) || !isCount(r.bytes)) return null;
      partitions.push({ table: r.tbl, dt: r.dt, rows: r.rows, bytes: r.bytes });
    }

    return { format: LAKE_FORMAT, params: params.value as Record<string, Json>, digest, tables, partitions };
  } catch {
    return null;
  }
}
