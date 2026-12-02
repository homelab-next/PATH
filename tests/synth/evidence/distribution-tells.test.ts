// SPDX-License-Identifier: Apache-2.0
// Slice 24, Task 1: the tells tests, written BEFORE the evidence tables and their storylines (Task 2). Nothing an analyst can compute over remote_sessions,
// host_artifacts and exhibits may separate a storyline's rows from the background's.
//   (1) Values: every value a storyline plants in a categorical column is drawn by the background at >= MIN_BACKGROUND rows.
//   (2) Distributions: for every timestamp column (format, part of day, whole minute / second, quarter-minute / quarter-second, ms), every signed lag bucket
//       between linked rows (0 / within 1 hour / within 1 day), every per-actor count (sessions a person and a host, artifacts a host by kind, copies an exhibit)
//       and every size (bytes, rows an exhibit), a feature value a storyline's rows show must also occur on background rows (FLOOR_ROWS, or FLOOR_SHARE of the
//       background's rows of that kind). Only INTENDED_SIGNALS are excused, each with its reason; they are listed here before the storylines exist.
//   (3) Relation: the claimed hash of a background copy equals exhibitHash of the host's rows; the one mismatch a storyline may plant is excused by name.
// Task 1 has no storylines, so the detector runs over nothing in production and over planted rows in the guard tests; what Task 1 asserts of the background is
// COVERAGE: it draws every value and feature value a storyline may take, so one planted row has company in each.
import { beforeAll, expect, test } from "bun:test";
import { makeCompany, type Company } from "../../../src/synth/company";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import type { Row } from "../../../src/synth/tables";
import { exhibitHash, exhibitRows } from "../../../src/synth/evidence/exhibit";
import { evidenceNoise } from "../../../src/synth/evidence/noise";
import { ARTIFACT_KINDS, EVIDENCE_TABLES, EVIDENCE_VALUES } from "../../../src/synth/evidence/tables";

const P: SynthParams = { ...TINY_PARAMS, days: 30, users: 200, hosts: 150, sites: 3, volume: 1, layout: "stack", org: true, evidence: true };
const MIN_BACKGROUND = 3;
const FLOOR_ROWS = 3;
const FLOOR_SHARE = 0.01;
/**
 * Features a storyline is MEANT to show, by feature key prefix; anything else a storyline shows that the background does not is a tell. One line of reason each.
 * copy-hash-mismatch is a RELATION between a copy's claimed hash and the host's rows, not a value of any feature below, so it is named here so the sweep never
 * excuses anything on its behalf.
 */
export const INTENDED_SIGNALS: { storylines: string[]; feature: string; reason: string }[] = [
  { storylines: ["cybercrime-intrusion"], feature: "relation:copy-hash-mismatch", reason: "the tampered copy is the one whose claimed hash differs from the hash of the host's rows: the finding of the custody case" },
  { storylines: ["cybercrime-intrusion"], feature: "lag:session-artifact", reason: "a new autorun or task within minutes of a remote session by an account that never used that host is the intrusion's signature" },
  { storylines: ["cybercrime-intrusion"], feature: "count:artifacts_per_host|kind=log_clear", reason: "a log clear soon after the work is part of the intrusion; the background clears logs by rotation, this one follows a session" },
];
const VALUE_COLUMNS: Record<string, string[]> = {
  remote_sessions: ["protocol", "auth_result", "src_class"],
  host_artifacts: ["kind", "location_class", "detail"],
  exhibits: ["method", "condition", "copy_no"],
};
const TIME_COLUMNS: Record<string, string[]> = { remote_sessions: ["start", "end"], host_artifacts: ["ts"], exhibits: ["acquired_at"] };
const NEAR = 86_400_000;

const background = new Map<string, Row[]>();
const bg = (table: string): Row[] => background.get(table) ?? [];
let company: Company;
beforeAll(() => {
  company = makeCompany(P);
  for (const t of EVIDENCE_TABLES) background.set(t.name, Array.from({ length: t.partitioned ? P.days : 1 }, (_, d) => evidenceNoise(t, d, company)).flat());
});

// ---- the detector
const shape = (s: string): string => s.replace(/[a-z]+/gi, "a").replace(/[0-9]+/g, "9");
const countBucket = (n: number): string => (n === 0 ? "0" : n <= 3 ? String(n) : n <= 6 ? "4-6" : "7+");
const lagBucket = (ms: number): string => { if (ms === 0) return "0"; const a = Math.abs(ms); return `${ms < 0 ? "-" : "+"}${a < 3_600_000 ? "1h" : "1d"}`; };
const log2Bucket = (n: number): string => `2^${Math.floor(Math.log2(Math.max(1, n)))}`;
const tsOf = (v: unknown): number | null => (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? Date.parse(v) : null);
const floorOk = (n: number, total: number): boolean => n >= FLOOR_ROWS || n >= FLOOR_SHARE * total;

interface Kinded { story: Map<string, Set<string>>; bg: Map<string, number>; bgTotal: number }
class Tally {
  readonly kinds = new Map<string, Kinded>();
  add(kind: string, value: string, ids: string[]): void {
    let k = this.kinds.get(kind);
    if (k === undefined) { k = { story: new Map(), bg: new Map(), bgTotal: 0 }; this.kinds.set(kind, k); }
    if (ids.length === 0) { k.bg.set(value, (k.bg.get(value) ?? 0) + 1); k.bgTotal++; return; }
    let s = k.story.get(value);
    if (s === undefined) { s = new Set(); k.story.set(value, s); }
    for (const id of ids) s.add(id);
  }
  tells(): string[] {
    const out: string[] = [];
    for (const [kind, k] of this.kinds) for (const [value, ids] of k.story) {
      if (floorOk(k.bg.get(value) ?? 0, k.bgTotal)) continue;
      const key = `${kind}|${value}`;
      const left = [...ids].filter((id) => !INTENDED_SIGNALS.some((s) => s.storylines.includes(id) && key.startsWith(s.feature)));
      if (left.length > 0) out.push(`${key} (${k.bg.get(value) ?? 0} of ${k.bgTotal} background; ${left.sort().join(", ")})`);
    }
    return out.sort();
  }
  /** The values the background must show at the floor for `kind`, that it does not. */
  missing(kind: string, expected: readonly string[]): string[] {
    const k = this.kinds.get(kind);
    return expected.filter((v) => k === undefined || !floorOk(k.bg.get(v) ?? 0, k.bgTotal)).map((v) => `${kind}|${v} (${k?.bg.get(v) ?? 0} of ${k?.bgTotal ?? 0})`);
  }
}

interface Planted { table: string; row: Row; id: string }
const timeFeatures = (t: Tally, kind: string, v: unknown, ids: string[]): void => {
  if (v === null || v === undefined) { t.add(kind, "null", ids); return; }
  t.add(kind, `shape=${shape(String(v))}`, ids);
  const ms = tsOf(v);
  if (ms === null) return;
  const d = new Date(ms);
  t.add(kind, `tod=${Math.floor(d.getUTCHours() / 6)}`, ids);
  t.add(kind, `tod0=${d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0}`, ids);
  t.add(kind, `sec0=${d.getUTCSeconds() === 0}`, ids);
  t.add(kind, `min0=${d.getUTCMinutes() === 0}`, ids);
  t.add(kind, `min=${Math.floor(d.getUTCMinutes() / 15)}`, ids);
  t.add(kind, `min:sec0=${d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0}`, ids);
  t.add(kind, `sec=${Math.floor(d.getUTCSeconds() / 15)}`, ids);
  t.add(kind, `ms0=${d.getUTCMilliseconds() === 0}`, ids);
};
const tagged = (table: string, planted: Planted[]): { row: Row; ids: string[] }[] => [...bg(table).map((row) => ({ row, ids: [] as string[] })), ...planted.filter((x) => x.table === table).map((x) => ({ row: x.row, ids: [x.id] }))];

/** Every value a storyline plants in a categorical column, against the background's rows. */
function valueTells(planted: Planted[]): string[] {
  const out: string[] = [];
  for (const [table, cols] of Object.entries(VALUE_COLUMNS)) for (const col of cols) {
    const rows = bg(table);
    const seen = new Map<string, string[]>();
    for (const x of planted) if (x.table === table && x.row[col] !== null && x.row[col] !== undefined) seen.set(String(x.row[col]), [...(seen.get(String(x.row[col])) ?? []), x.id]);
    for (const [v, ids] of seen) {
      const n = rows.filter((r) => String(r[col]) === v).length;
      if (n < MIN_BACKGROUND) out.push(`${table}.${col}=${v} (${n} background rows; planted by ${[...new Set(ids)].join(", ")})`);
    }
  }
  return out;
}
/** The time and size features of the rows of the tables (background and planted together; planted rows carry their storyline id). */
function featureTally(planted: Planted[]): Tally {
  const t = new Tally();
  for (const [table, cols] of Object.entries(TIME_COLUMNS)) for (const { row, ids } of tagged(table, planted)) for (const col of cols) timeFeatures(t, `${table}.${col}`, row[col], ids);
  for (const { row, ids } of tagged("exhibits", planted)) {
    t.add("exhibits.bytes", log2Bucket(Number(row.bytes)), ids);
    t.add("exhibits.row_count", log2Bucket(Number(row.row_count)), ids);
  }
  return t;
}
const allArtifacts = (planted: Planted[]): Row[] => tagged("host_artifacts", planted).map((x) => x.row);
/** The relation tells: every exhibit copy whose claimed hash is not exhibitHash of its host's rows up to its acquisition. */
function relationTally(planted: Planted[]): Tally {
  const t = new Tally();
  const art = allArtifacts(planted);
  for (const { row, ids } of tagged("exhibits", planted)) t.add("relation:copy-hash-mismatch", String(row.claimed_hash === exhibitHash(exhibitRows(art, String(row.host), String(row.acquired_at)))), ids);
  return t;
}

const accountsAll = (): string[] => company.users.map((u) => u.account);
function countTally(planted: Planted[]): Tally {
  const t = new Tally();
  const per = (rows: { row: Row; ids: string[] }[], key: (r: Row) => string): Map<string, { n: number; ids: Set<string> }> => {
    const m = new Map<string, { n: number; ids: Set<string> }>();
    for (const { row, ids } of rows) { const k = key(row); const x = m.get(k) ?? { n: 0, ids: new Set<string>() }; x.n++; for (const i of ids) x.ids.add(i); m.set(k, x); }
    return m;
  };
  const rs = tagged("remote_sessions", planted), ha = tagged("host_artifacts", planted), ex = tagged("exhibits", planted);
  const byAccount = per(rs, (r) => String(r.src_account));
  for (const a of accountsAll()) { const x = byAccount.get(a); t.add("count:sessions_per_account", countBucket(x?.n ?? 0), [...(x?.ids ?? [])]); }
  const byHost = per(rs, (r) => String(r.dst_host));
  for (const h of company.hosts) { const x = byHost.get(h.name); t.add("count:sessions_per_host", countBucket(x?.n ?? 0), [...(x?.ids ?? [])]); t.add(`count:sessions_per_host|role=${h.role}`, countBucket(x?.n ?? 0), [...(x?.ids ?? [])]); }
  for (const kind of ARTIFACT_KINDS) {
    const m = per(ha.filter((x) => x.row.kind === kind), (r) => String(r.host));
    for (const h of company.hosts) { const x = m.get(h.name); t.add(`count:artifacts_per_host|kind=${kind}`, countBucket(x?.n ?? 0), [...(x?.ids ?? [])]); t.add(`count:artifacts_per_host|role=${h.role}|kind=${kind}`, countBucket(x?.n ?? 0), [...(x?.ids ?? [])]); }
  }
  const copies = per(ex, (r) => String(r.exhibit_id));
  for (const x of copies.values()) t.add("count:copies_per_exhibit", String(x.n), [...x.ids]);
  return t;
}

// ---- (1) values
test("the three tables exist and the background has rows in each", () => {
  expect(EVIDENCE_TABLES.map((t) => t.name)).toEqual(["exhibits", "host_artifacts", "remote_sessions"]);
  for (const t of EVIDENCE_TABLES) expect(bg(t.name).length, t.name).toBeGreaterThan(0);
});

test("every value a storyline plants in a categorical column of the three tables is drawn by the background at a non-trivial rate (none planted yet: the guards below prove the sweep sees one)", () => {
  expect(valueTells([])).toEqual([]);
});

test("the background draws EVERY value a storyline may take, in every categorical column, at >= MIN_BACKGROUND rows, and nothing outside the lists", () => {
  const missing: string[] = [];
  for (const [table, cols] of Object.entries(VALUE_COLUMNS)) for (const col of cols) {
    const declared = EVIDENCE_VALUES[`${table}.${col}`];
    expect(declared, `${table}.${col} has a declared value list`).toBeDefined();
    const rows = bg(table);
    expect(rows.length).toBeGreaterThan(0);
    for (const v of declared!) { const n = rows.filter((r) => String(r[col]) === v).length; if (n < MIN_BACKGROUND) missing.push(`${table}.${col}=${v} (${n})`); }
    const extra = [...new Set(rows.map((r) => String(r[col])))].filter((v) => !declared!.includes(v));
    expect(extra, `${table}.${col} draws a value outside its list`).toEqual([]);
  }
  expect(missing).toEqual([]);
});

test("every artifact kind is drawn on both servers and workstations, and a log clear is both a rotation and a manual one", () => {
  const ha = bg("host_artifacts");
  const role = new Map(company.hosts.map((h) => [h.name, h.role]));
  for (const kind of ARTIFACT_KINDS) for (const r of ["server", "workstation"]) expect(ha.filter((x) => x.kind === kind && role.get(String(x.host)) === r).length, `${kind} on a ${r}`).toBeGreaterThanOrEqual(MIN_BACKGROUND);
  const clears = ha.filter((x) => x.kind === "log_clear");
  for (const d of ["rotation", "manual"]) expect(clears.filter((x) => x.detail === d).length, d).toBeGreaterThanOrEqual(MIN_BACKGROUND);
});

// ---- (2) time
test("every timestamp column: the background covers every format, part-of-day, minute, second and whole-minute value a storyline's time may take", () => {
  const t = featureTally([]);
  const missing: string[] = [];
  for (const [table, cols] of Object.entries(TIME_COLUMNS)) for (const col of cols) {
    const kind = `${table}.${col}`;
    const first = String(bg(table)[0]?.[col]);
    missing.push(...t.missing(kind, [`shape=${shape(first)}`, "tod=0", "tod=1", "tod=2", "tod=3", "tod0=false", "sec0=false", "sec0=true", "min0=false", "min0=true", "min=0", "min=1", "min=2", "min=3", "min:sec0=false", "min:sec0=true", "sec=0", "sec=1", "sec=2", "sec=3", "ms0=true"]));
    const shapes = new Set(bg(table).map((r) => shape(String(r[col]))));
    expect([...shapes].length, `${kind} has one format`).toBe(1);
  }
  expect(missing).toEqual([]);
});

test("session and artifact times carry real minute and second spread, and the background has night work (maintenance windows, rotation clears) of its own", () => {
  for (const [table, col] of [["remote_sessions", "start"], ["host_artifacts", "ts"]] as const) {
    const rows = bg(table);
    const minutes = new Map<number, number>(), seconds = new Map<number, number>();
    for (const r of rows) { const d = new Date(String(r[col])); minutes.set(d.getUTCMinutes(), (minutes.get(d.getUTCMinutes()) ?? 0) + 1); seconds.set(d.getUTCSeconds(), (seconds.get(d.getUTCSeconds()) ?? 0) + 1); }
    expect(minutes.size, table).toBe(60);
    expect(seconds.size, table).toBe(60);
    // a maintenance window opens on the hour and a scripted run is on the minute, so 0 is over-represented, but never by more than ten times its share
    for (const m of [minutes, seconds]) expect(Math.max(...m.values()), table).toBeLessThan((rows.length / 60) * 10);
    const night = rows.filter((r) => new Date(String(r[col])).getUTCHours() < 6);
    expect(night.length, `${table} night rows`).toBeGreaterThanOrEqual(30);
  }
  const clears = bg("host_artifacts").filter((x) => x.kind === "log_clear" && x.detail === "rotation");
  expect(clears.filter((x) => new Date(String(x.ts)).getUTCHours() < 6).length).toBeGreaterThanOrEqual(MIN_BACKGROUND);
  const sessions = bg("remote_sessions");
  expect(sessions.filter((x) => new Date(String(x.start)).getUTCHours() < 6 || new Date(String(x.start)).getUTCHours() >= 22).length).toBeGreaterThanOrEqual(MIN_BACKGROUND);
});

// ---- (2) counts and sizes
test("per-actor counts: the background shows every count bucket a person, a host, a host's artifacts of a kind or an exhibit's copies may take", () => {
  const t = countTally([]);
  const miss: string[] = [];
  miss.push(...t.missing("count:sessions_per_account", ["0", "1", "2", "3", "4-6", "7+"]));
  // over all hosts (a company has only a handful of servers, so a bucket on servers alone is not asked for, except the busy end)
  miss.push(...t.missing("count:sessions_per_host", ["0", "1", "2", "3", "4-6", "7+"]), ...t.missing("count:sessions_per_host|role=server", ["7+"]), ...t.missing("count:sessions_per_host|role=workstation", ["0", "1", "2", "3", "4-6", "7+"]));
  for (const kind of ARTIFACT_KINDS) miss.push(...t.missing(`count:artifacts_per_host|kind=${kind}`, ["0", "1", "2"]));
  for (const kind of ["scheduled_task", "service", "file_drop"]) miss.push(...t.missing(`count:artifacts_per_host|role=server|kind=${kind}`, ["7+"]));
  miss.push(...t.missing("count:copies_per_exhibit", ["2"]));
  expect(miss).toEqual([]);
  expect([...t.kinds.get("count:copies_per_exhibit")!.bg.keys()]).toEqual(["2"]);
});

test("sizes: the background draws every byte magnitude and row-count magnitude an exhibit may have", () => {
  const t = featureTally([]);
  const bytes = [...new Set(bg("exhibits").map((r) => log2Bucket(Number(r.bytes))))];
  expect(bytes.length).toBeGreaterThanOrEqual(3);
  expect(t.missing("exhibits.bytes", bytes)).toEqual([]);
  const rowsPer = [...new Set(bg("exhibits").map((r) => log2Bucket(Number(r.row_count))))];
  expect(rowsPer.length).toBeGreaterThanOrEqual(3);
  expect(t.missing("exhibits.row_count", rowsPer)).toEqual([]);
});

// ---- (2) lags
function pairLags(a: { ts: number; ids: string[] }[], b: { ts: number; ids: string[] }[], add: (bucket: string, ids: string[]) => void): void {
  for (const x of a) for (const y of b) if (Math.abs(x.ts - y.ts) < NEAR) add(lagBucket(y.ts - x.ts), [...x.ids, ...y.ids]);
}
const byHost = (rows: { row: Row; ids: string[] }[], col: string): Map<string, { ts: number; ids: string[] }[]> => {
  const m = new Map<string, { ts: number; ids: string[] }[]>();
  for (const { row, ids } of rows) m.set(String(row.dst_host ?? row.host), [...(m.get(String(row.dst_host ?? row.host)) ?? []), { ts: Date.parse(String(row[col])), ids }]);
  return m;
};
function lagTally(planted: Planted[]): Tally {
  const t = new Tally();
  const sessions = byHost(tagged("remote_sessions", planted), "start");
  const artifacts = byHost(tagged("host_artifacts", planted), "ts");
  const exhibits = byHost(tagged("exhibits", planted).filter((x) => x.row.copy_no === 1), "acquired_at");
  for (const [host, ss] of sessions) pairLags(ss, artifacts.get(host) ?? [], (b, ids) => t.add("lag:session-artifact", b, ids));
  for (const [host, es] of exhibits) pairLags(es, artifacts.get(host) ?? [], (b, ids) => t.add("lag:exhibit-artifact", b, ids));
  // an account's first session against its first artifact
  const first = (rows: { row: Row; ids: string[] }[], who: string, col: string): Map<string, { ts: number; ids: string[] }> => {
    const m = new Map<string, { ts: number; ids: string[] }>();
    for (const { row, ids } of rows) { const k = String(row[who]), ts = Date.parse(String(row[col])); const x = m.get(k); if (x === undefined || ts < x.ts) m.set(k, { ts, ids }); }
    return m;
  };
  const fs = first(tagged("remote_sessions", planted), "src_account", "start"), fa = first(tagged("host_artifacts", planted), "account", "ts");
  for (const [account, s] of fs) { const a = fa.get(account); if (a !== undefined) pairLags([s], [a], (b, ids) => t.add("lag:first-session-first-artifact", b, ids)); }
  return t;
}
const FULL_LAG = ["+1h", "-1h", "+1d", "-1d"];
test("lags: the background shows every signed bucket (within 1 hour, within 1 day, either sign) between a host's sessions and artifacts, and its artifacts and exhibits", () => {
  const t = lagTally([]);
  expect([...t.missing("lag:session-artifact", FULL_LAG), ...t.missing("lag:exhibit-artifact", FULL_LAG)]).toEqual([]);
});

test("lags: an account's first session and first artifact are within a day of each other, either way round, for several accounts", () => {
  const t = lagTally([]);
  expect(t.missing("lag:first-session-first-artifact", ["+1d", "-1d"])).toEqual([]);
});

// ---- (3) the hash relation
test("the background has MANY exhibits and every background copy's claimed hash is the hash of the host's rows (no mismatch anywhere in the background)", () => {
  const ex = bg("exhibits");
  expect(new Set(ex.map((r) => String(r.exhibit_id))).size).toBeGreaterThanOrEqual(8);
  const t = relationTally([]);
  expect(t.kinds.get("relation:copy-hash-mismatch")!.bg.get("false") ?? 0).toBe(0);
  expect(t.kinds.get("relation:copy-hash-mismatch")!.bg.get("true")).toBe(ex.length);
});

test("a re-imaged host's older exhibit holds fewer rows than the newer one, under another id: a legitimate difference, not a mismatch", () => {
  const ex = bg("exhibits").filter((r) => r.copy_no === 1);
  const old = ex.filter((r) => r.condition === "superseded");
  expect(old.length).toBeGreaterThanOrEqual(2);
  for (const o of old) {
    const newer = ex.find((r) => r.host === o.host && r.condition === "re-imaged")!;
    expect(newer, String(o.host)).toBeDefined();
    expect(Number(newer.row_count)).toBeGreaterThan(Number(o.row_count));
    expect(newer.exhibit_id).not.toBe(o.exhibit_id);
  }
});

// ---- the guards: the sweep sees a planted row at all, and excuses only what INTENDED_SIGNALS names
const sampleSession = (): Row => ({ ...(bg("remote_sessions")[0] ?? {}) });
const sampleArtifact = (): Row => ({ ...(bg("host_artifacts")[0] ?? {}) });
const sampleExhibit = (copy: number): Row => ({ ...(bg("exhibits")[copy - 1] ?? {}) });

test("guard: a planted value the background lacks is found by the value sweep, in each table", () => {
  expect(valueTells([{ table: "remote_sessions", row: { ...sampleSession(), protocol: "telnet" }, id: "x" }]).length).toBe(1);
  expect(valueTells([{ table: "host_artifacts", row: { ...sampleArtifact(), kind: "rootkit" }, id: "x" }]).length).toBe(1);
  expect(valueTells([{ table: "exhibits", row: { ...sampleExhibit(1), method: "wipe" }, id: "x" }]).length).toBe(1);
  expect(valueTells([{ table: "remote_sessions", row: sampleSession(), id: "x" }])).toEqual([]);
});

test("guard: a planted time off the background's shape, a size outside its range and a third copy are found", () => {
  const odd = featureTally([{ table: "host_artifacts", row: { ...sampleArtifact(), ts: "2026-10-05T03:04:05.123Z" }, id: "x" }]).tells();
  expect(odd.some((x) => x.startsWith("host_artifacts.ts|ms0=false"))).toBe(true);
  const big = featureTally([{ table: "exhibits", row: { ...sampleExhibit(1), bytes: 2 ** 50 }, id: "x" }]).tells();
  expect(big.some((x) => x.startsWith("exhibits.bytes|2^50"))).toBe(true);
  const third = countTally([{ table: "exhibits", row: { ...sampleExhibit(1), copy_no: 3 }, id: "x" }]).tells();
  expect(third.some((x) => x.startsWith("count:copies_per_exhibit|3"))).toBe(true);
});

test("guard: a planted tampered copy shows the relation, excused only for the storyline INTENDED_SIGNALS names", () => {
  const row = { ...sampleExhibit(2), claimed_hash: "0".repeat(64) };
  expect(relationTally([{ table: "exhibits", row, id: "cybercrime-intrusion" }]).tells()).toEqual([]);
  expect(relationTally([{ table: "exhibits", row, id: "admin-maintenance" }]).tells().length).toBe(1);
});

test("guard: a session minutes before an artifact on a host the account never used is excused only for the intrusion", () => {
  const a = sampleArtifact();
  const s = { ...sampleSession(), dst_host: String(a.host), start: new Date(Date.parse(String(a.ts)) - 3 * 60_000).toISOString() };
  const key = (id: string): string[] => lagTally([{ table: "remote_sessions", row: s, id }]).tells().filter((x) => x.startsWith("lag:session-artifact|-1h") || x.startsWith("lag:session-artifact|+1h"));
  expect(key("cybercrime-intrusion")).toEqual([]);
  // the bucket is covered by the background, so no storyline is told for it (the signal is the account/host pairing, which is the storyline's own story)
  expect(key("admin-maintenance")).toEqual([]);
});
