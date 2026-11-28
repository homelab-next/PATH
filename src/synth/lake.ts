// SPDX-License-Identifier: Apache-2.0
// The lake writer: every table of the synthetic company in one SQLite file, each day's rows the noise plus what the
// sources add, changed by the transforms, sorted, inserted, counted into its partition; then the indexes, the catalog
// and a VACUUM. Nothing in the file depends on the clock or on the folder it is written in.
import { Database } from "bun:sqlite";
import { existsSync, rmSync } from "node:fs";
import { canonical, type Json } from "../base/canonical";
import type { Company } from "./company";
import { writeLakeCatalog, type LakePartition } from "./format";
import { noiseRows } from "./noise";
import { dayStart, iso } from "./params";
import { rowBytes, TABLES, type Row, type TableSpec } from "./tables";

/** Rows a caller adds to the noise (the storylines'). */
export interface RowSource { name: string; rows(table: TableSpec, day: number, company: Company): Row[] }
/** A change to one table's rows of one day, after the noise and the added rows are merged and sorted (the mess). */
export interface DayTransform { name: string; apply(table: TableSpec, day: number, rows: Row[], company: Company): Row[] }
export interface LakeBuild { file: string; digest: string; tables: { name: string; rows: number; bytes: number }[] }

const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

interface Prepared { values: (string | number | null)[]; ts: string; key: string }

/** A row as the table stores it: every column in order, `dt` computed from `ts`, nothing the table does not have. */
function prepare(t: TableSpec, row: Row, from: string): Prepared {
  for (const k of Object.keys(row)) {
    if (k !== "dt" && !t.columns.some((c) => c.name === k)) throw new Error(`${t.name} has no column ${k} (a row from ${from})`);
  }
  let ts = "";
  if (t.partitioned) {
    const v = row.ts;
    if (typeof v !== "string" || !TS.test(v) || !Number.isFinite(Date.parse(v)) || iso(Date.parse(v)) !== v) {
      throw new Error(`${t.name} row from ${from} has no ts written YYYY-MM-DDTHH:MM:SS.mmmZ`);
    }
    ts = v;
  }
  const values = t.columns.map((c): string | number | null => {
    if (c.name === "dt") return ts.slice(0, 10);
    const v = row[c.name];
    if (v === undefined || v === null) return null;
    if (c.sql === "INTEGER" ? !(typeof v === "number" && Number.isSafeInteger(v)) : typeof v !== "string") {
      throw new Error(`${t.name}.${c.name} of a row from ${from} must be ${c.sql === "INTEGER" ? "a whole number" : "text"}`);
    }
    return v;
  });
  const obj: Record<string, Json> = {};
  t.columns.forEach((c, i) => { obj[c.name] = values[i]!; });
  return { values, ts, key: canonical(obj) };
}

const order = (a: Prepared, b: Prepared): number => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** The rows of one table's day: the noise, each source's rows, then each transform in order. */
function dayRows(t: TableSpec, day: number, company: Company, sources: RowSource[], transforms: DayTransform[]): Prepared[] {
  const tagged: { row: Row; from: string }[] = noiseRows(t, day, company).map((row) => ({ row, from: "the noise" }));
  for (const s of sources) for (const row of s.rows(t, day, company)) tagged.push({ row, from: `source ${s.name}` });
  let rows = tagged.map((x) => prepare(t, x.row, x.from)).sort(order);
  for (const x of transforms) {
    const asRows = rows.map((p): Row => Object.fromEntries(t.columns.map((c, i) => [c.name, p.values[i]!])));
    rows = x.apply(t, day, asRows, company).map((row) => prepare(t, row, `transform ${x.name}`)).sort(order);
  }
  return rows;
}

const quote = (name: string): string => `"${name}"`;

/** Writes the lake of a company to `file`, which must not exist. Returns its content digest and each table's totals. */
export function buildLake(file: string, company: Company, opts: { sources?: RowSource[]; transforms?: DayTransform[] } = {}): LakeBuild {
  if (existsSync(file)) throw new Error(`${file} already exists`);
  const sources = opts.sources ?? [];
  const transforms = opts.transforms ?? [];
  const p = company.params;
  const db = new Database(file, { create: true, readwrite: true });
  try {
    db.run("PRAGMA page_size = 4096");
    db.run("PRAGMA journal_mode = OFF");
    db.run("PRAGMA synchronous = OFF");

    const partitions: LakePartition[] = [];
    const totals: LakeBuild["tables"] = [];
    for (const t of TABLES) {
      db.run(`CREATE TABLE ${quote(t.name)} (${t.columns.map((c) => `${quote(c.name)} ${c.sql}`).join(", ")})`);
      const insert = db.prepare(`INSERT INTO ${quote(t.name)} (${t.columns.map((c) => quote(c.name)).join(", ")}) VALUES (${t.columns.map(() => "?").join(", ")})`);
      const counts = new Map<string, number>();
      const days = t.partitioned ? Array.from({ length: p.days }, (_, n) => n) : [0];
      for (const n of days) counts.set(t.partitioned ? iso(dayStart(p, n)).slice(0, 10) : "", 0);
      db.transaction(() => {
        for (const n of days) {
          for (const row of dayRows(t, n, company, sources, transforms)) {
            insert.run(...row.values);
            const dt = row.ts.slice(0, 10);
            counts.set(dt, (counts.get(dt) ?? 0) + 1);
          }
        }
      })();
      insert.finalize();
      const width = rowBytes(t);
      let rows = 0, bytes = 0;
      for (const dt of [...counts.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
        const n = counts.get(dt)!;
        const b = n * width * p.scale;
        partitions.push({ table: t.name, dt, rows: n, bytes: b });
        rows += n;
        bytes += b;
      }
      totals.push({ name: t.name, rows, bytes });
    }

    for (const t of TABLES) {
      if (t.partitioned) db.run(`CREATE INDEX ${quote(`${t.name}__dt`)} ON ${quote(t.name)} (dt)`);
      for (const k of t.keys) {
        db.run(`CREATE INDEX ${quote(`${t.name}__${k}`)} ON ${quote(t.name)} (${t.partitioned ? `${quote(k)}, ts` : quote(k)})`);
      }
    }

    const hasher = new Bun.CryptoHasher("sha256");
    for (const t of TABLES) {
      hasher.update(canonical(t.name) + "\n");
      for (const row of db.query(`SELECT * FROM ${quote(t.name)} ORDER BY rowid`).iterate() as IterableIterator<Record<string, Json>>) {
        hasher.update(canonical(row) + "\n");
      }
    }
    const digest = hasher.digest("hex");

    writeLakeCatalog(db, {
      params: { ...p },
      digest,
      tables: TABLES.map((t) => ({ name: t.name, columns: t.columns.map((c) => c.name), row_bytes: rowBytes(t), partitioned: t.partitioned })),
      partitions,
    });
    db.run("VACUUM");
    db.close();
    return { file, digest, tables: totals };
  } catch (e) {
    db.close();
    rmSync(file, { force: true });
    throw e;
  }
}
