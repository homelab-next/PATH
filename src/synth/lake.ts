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
import { dayStart, iso, layoutOf } from "./params";
import { hasDt, rowBytes, tablesOf, timeOf, type Row, type TableSpec } from "./tables";

/** Rows a caller adds to the noise (the storylines'). */
export interface RowSource { name: string; rows(table: TableSpec, day: number, company: Company): Row[] }
/** A change to one table's rows of one day, after the noise and the added rows are merged and sorted (the mess). */
export interface DayTransform { name: string; apply(table: TableSpec, day: number, rows: Row[], company: Company): Row[] }
/** A row an effects build tagged: its beat's tag, the table, the rowid it was inserted at and its time. */
export interface TaggedRow { tag: string; table: string; rowid: number; ts: string }
export interface LakeBuild { file: string; digest: string; tables: { name: string; rows: number; bytes: number }[]; tagged: TaggedRow[] }
/** A mess transform changed a row an effects storyline tagged (the tag would be unreachable): the storyline, its beat and the table the storyline may not write. */
export class EffectTagError extends Error {
  /** `sequenced`: the beat's row (or its derivation) lands in a table with a per-day id sequence, which a mask would leave a hole in. */
  constructor(readonly storyline: string, readonly beat: string, readonly table: string, readonly why: "changed" | "sequenced" = "changed") {
    super(why === "changed" ? `storyline ${storyline}: a mess transform changed a row of beat ${beat}; an effects storyline may not write table ${table}`
      : `storyline ${storyline}: beat ${beat} writes table ${table}, which has a per-day id sequence; an effects storyline may not tag rows there`);
    this.name = "EffectTagError";
  }
}

const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

interface Prepared { values: (string | number | null)[]; ts: string; key: string; tag?: string }

/** A row as the table stores it: every column in order, `dt` (where the table has one) computed from the time column, nothing the table does not have. */
function prepare(t: TableSpec, row: Row, from: string): Prepared {
  const dt = hasDt(t);
  // a row may carry a dt the table computes itself (the generic tables, as before); a table that says it has none refuses one
  for (const k of Object.keys(row)) {
    if (!(t.dt !== false && k === "dt") && !t.columns.some((c) => c.name === k)) throw new Error(`${t.name} has no column ${k} (a row from ${from})`);
  }
  const time = timeOf(t);
  let ts = "";
  if (t.partitioned) {
    const v = row[time];
    if (typeof v !== "string" || !TS.test(v) || !Number.isFinite(Date.parse(v)) || iso(Date.parse(v)) !== v) {
      throw new Error(`${t.name} row from ${from} has no ${time} written YYYY-MM-DDTHH:MM:SS.mmmZ`);
    }
    ts = v;
  }
  const values = t.columns.map((c): string | number | null => {
    if (dt && c.name === "dt") return ts.slice(0, 10);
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
const asRow = (t: TableSpec, p: Prepared): Row => Object.fromEntries(t.columns.map((c, i) => [c.name, p.values[i]!]));

type Noise = (table: TableSpec, day: number, company: Company) => Row[];

/** The rows of one table's day: the noise, each source's rows, then each transform in order. */
function dayRows(t: TableSpec, day: number, company: Company, noise: Noise, sources: RowSource[], transforms: DayTransform[], tags?: ReadonlyMap<Row, string>): Prepared[] {
  const tagged: { row: Row; from: string }[] = noise(t, day, company).map((row) => ({ row, from: "the noise" }));
  for (const s of sources) for (const row of s.rows(t, day, company)) tagged.push({ row, from: `source ${s.name}` });
  let rows = tagged.map((x) => {
    const p = prepare(t, x.row, x.from);
    const tag = tags?.get(x.row);
    if (tag !== undefined) p.tag = tag;
    return p;
  }).sort(order);
  for (const x of transforms) {
    const asRows = rows.map((p) => asRow(t, p));
    const next = x.apply(t, day, asRows, company).map((row) => prepare(t, row, `transform ${x.name}`)).sort(order);
    rows = rows.some((p) => p.tag !== undefined) ? carryTags(t, rows, next) : next;
  }
  if (t.sequenced === true) refuseTagged(t, rows);
  return rows;
}

/**
 * The tags of the rows a transform was handed, put back on the rows it returned by their canonical key. A tagged row the transform left out is dropped with its tag (a
 * declared drop). A transform that also wrote a row it was not handed (a changed row, a renumbered one, a duplicate) has changed what the tag names: refused.
 */
function carryTags(t: TableSpec, before: Prepared[], after: Prepared[]): Prepared[] {
  const pending = new Map<string, string[]>();
  const had = new Map<string, number>();
  for (const p of before) {
    had.set(p.key, (had.get(p.key) ?? 0) + 1);
    if (p.tag !== undefined) pending.set(p.key, [...(pending.get(p.key) ?? []), p.tag]);
  }
  const got = new Map<string, number>();
  let added = false;
  for (const p of after) {
    const n = (got.get(p.key) ?? 0) + 1;
    got.set(p.key, n);
    if (n > (had.get(p.key) ?? 0)) added = true;
    const tags = pending.get(p.key);
    if (tags !== undefined && tags.length > 0) p.tag = tags.shift()!;
  }
  if (added) {
    for (const [, tags] of pending) {
      const lost = tags[0];
      if (lost !== undefined) { const at = lost.lastIndexOf("/"); throw new EffectTagError(lost.slice(0, at), lost.slice(at + 1), t.name); }
    }
  }
  return after;
}

/** A tag on a row of a table with a per-day id sequence: refused, naming the storyline, the beat and the table. */
function refuseTagged(t: TableSpec, rows: Prepared[]): void {
  for (const p of rows) if (p.tag !== undefined) { const at = p.tag.lastIndexOf("/"); throw new EffectTagError(p.tag.slice(0, at), p.tag.slice(at + 1), t.name, "sequenced"); }
}

/** A derived table's rows of a day: its map of each of the base's final rows of that day, checked and sorted as any table's. Never given noise, a source's rows or a transform. */
function derivedRows(d: TableSpec, base: TableSpec, rows: Prepared[], company: Company): Prepared[] {
  const out: Prepared[] = [];
  rows.forEach((p, index) => { for (const row of d.derive!.map(asRow(base, p), company, index)) { const q = prepare(d, row, `the derivation from ${base.name}`); if (p.tag !== undefined) q.tag = p.tag; out.push(q); } });
  // a tagged base row whose derivation is a row of a table with a per-day id sequence (an alert numbered by its place in the day) is refused: the derived row is never tagged
  if (d.sequenced === true) refuseTagged(d, out);
  return out.sort(order);
}

const quote = (name: string): string => `"${name}"`;
const byName = (a: TableSpec, b: TableSpec): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * Writes the lake of a company to `file`, which must not exist. Returns its content digest and each table's totals.
 * `tables` defaults to the tables of the company's layout; `noise` to the background rows of the generic tables.
 */
export function buildLake(file: string, company: Company, opts: { sources?: RowSource[]; transforms?: DayTransform[]; tables?: readonly TableSpec[]; noise?: Noise; tags?: ReadonlyMap<Row, string> } = {}): LakeBuild {
  if (existsSync(file)) throw new Error(`${file} already exists`);
  const sources = opts.sources ?? [];
  const transforms = opts.transforms ?? [];
  const noise = opts.noise ?? noiseRows;
  const p = company.params;
  const tables = [...(opts.tables ?? tablesOf(layoutOf(p), p.org === true, p.insider === true, p.evidence === true, p.effects === true, p.cti === true))].sort(byName);
  const named = new Map(tables.map((t) => [t.name, t]));
  const derivedOf = new Map<string, TableSpec[]>();
  for (const t of tables) {
    if (t.derive === undefined) continue;
    const base = named.get(t.derive.from);
    if (base === undefined || base.derive !== undefined) throw new Error(`${t.name} is derived from ${t.derive.from}, which is not a table of the lake${base === undefined ? "" : " but a derived one"}`);
    derivedOf.set(base.name, [...(derivedOf.get(base.name) ?? []), t]);
  }
  // the stack layout's catalog carries each column's width (format 2); the generic layout's is format 1, as before
  const widths = layoutOf(p) === "stack";
  const db = new Database(file, { create: true, readwrite: true });
  try {
    db.run("PRAGMA page_size = 4096");
    db.run("PRAGMA journal_mode = OFF");
    db.run("PRAGMA synchronous = OFF");

    const inserts = new Map<string, ReturnType<Database["prepare"]>>();
    const counts = new Map<string, Map<string, number>>();
    const daysOf = (t: TableSpec): number[] => (t.partitioned ? Array.from({ length: p.days }, (_, n) => n) : [0]);
    const tagged: TaggedRow[] = [];
    const insertAll = (t: TableSpec, rows: Prepared[]): void => {
      const insert = inserts.get(t.name)!;
      const c = counts.get(t.name)!;
      const at = t.columns.findIndex((x) => x.name === timeOf(t));
      for (const row of rows) {
        const done = insert.run(...row.values);
        if (row.tag !== undefined) {
          const ts = row.values[at];
          if (typeof ts !== "string" || !TS.test(ts)) throw new Error(`a row of beat ${row.tag} in ${t.name} has no ${timeOf(t)} written YYYY-MM-DDTHH:MM:SS.mmmZ`);
          tagged.push({ tag: row.tag, table: t.name, rowid: Number(done.lastInsertRowid), ts });
        }
        const dt = row.ts.slice(0, 10);
        c.set(dt, (c.get(dt) ?? 0) + 1);
      }
    };
    const open = (t: TableSpec): void => {
      db.run(`CREATE TABLE ${quote(t.name)} (${t.columns.map((c) => `${quote(c.name)} ${c.sql}`).join(", ")})`);
      inserts.set(t.name, db.prepare(`INSERT INTO ${quote(t.name)} (${t.columns.map((c) => quote(c.name)).join(", ")}) VALUES (${t.columns.map(() => "?").join(", ")})`));
      const c = new Map<string, number>();
      for (const n of daysOf(t)) c.set(t.partitioned ? iso(dayStart(p, n)).slice(0, 10) : "", 0);
      counts.set(t.name, c);
    };
    const fill = (t: TableSpec): void => {
      const derived = derivedOf.get(t.name) ?? [];
      db.transaction(() => {
        for (const n of daysOf(t)) {
          const rows = dayRows(t, n, company, noise, sources, transforms, opts.tags);
          insertAll(t, rows);
          // the base's rows of the day are held only while the day's derived rows are written
          for (const d of derived) insertAll(d, derivedRows(d, t, rows, company));
        }
      })();
    };

    if (derivedOf.size === 0) {
      // created and filled one table at a time, in name order, as before derived tables existed
      for (const t of tables) { open(t); fill(t); }
    } else {
      // every table created in name order first, then each base filled with its derived tables, day by day
      for (const t of tables) open(t);
      for (const t of tables) if (t.derive === undefined) fill(t);
    }
    for (const ins of inserts.values()) ins.finalize();

    const partitions: LakePartition[] = [];
    const totals: LakeBuild["tables"] = [];
    for (const t of tables) {
      const c = counts.get(t.name)!;
      const width = rowBytes(t);
      let rows = 0, bytes = 0;
      for (const dt of [...c.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
        const n = c.get(dt)!;
        const b = n * width * p.scale;
        partitions.push({ table: t.name, dt, rows: n, bytes: b });
        rows += n;
        bytes += b;
      }
      totals.push({ name: t.name, rows, bytes });
    }

    for (const t of tables) {
      const time = t.time === undefined ? "ts" : quote(t.time);
      if (t.partitioned) {
        if (hasDt(t)) db.run(`CREATE INDEX ${quote(`${t.name}__dt`)} ON ${quote(t.name)} (dt)`);
        else db.run(`CREATE INDEX ${quote(`${t.name}__${timeOf(t)}`)} ON ${quote(t.name)} (${time})`);
      }
      for (const k of t.keys) {
        db.run(`CREATE INDEX ${quote(`${t.name}__${k}`)} ON ${quote(t.name)} (${t.partitioned ? `${quote(k)}, ${time}` : quote(k)})`);
      }
    }

    const hasher = new Bun.CryptoHasher("sha256");
    for (const t of tables) {
      hasher.update(canonical(t.name) + "\n");
      for (const row of db.query(`SELECT * FROM ${quote(t.name)} ORDER BY rowid`).iterate() as IterableIterator<Record<string, Json>>) {
        hasher.update(canonical(row) + "\n");
      }
    }
    const digest = hasher.digest("hex");

    writeLakeCatalog(db, {
      params: { ...p },
      digest,
      tables: tables.map((t) => ({
        name: t.name, columns: t.columns.map((c) => c.name), row_bytes: rowBytes(t), partitioned: t.partitioned,
        ...(widths ? { widths: t.columns.map((c) => c.width) } : {}),
      })),
      partitions,
    });
    db.run("VACUUM");
    db.close();
    return { file, digest, tables: totals, tagged };
  } catch (e) {
    db.close();
    rmSync(file, { force: true });
    throw e;
  }
}
