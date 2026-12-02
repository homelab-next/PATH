// SPDX-License-Identifier: Apache-2.0
// The detector of the evidence tells tests (slice 24): shared by the background's coverage tests and the storylines' sweep. A pure function of the background
// rows it is handed (`bg`) and the company; planted rows carry their storyline's id.
import type { Company } from "../../src/synth/company";
import { exhibitHash, exhibitRows } from "../../src/synth/evidence/exhibit";
import { ARTIFACT_KINDS } from "../../src/synth/evidence/tables";
import type { Row } from "../../src/synth/tables";

export const MIN_BACKGROUND = 3;
export const FLOOR_ROWS = 3;
export const FLOOR_SHARE = 0.01;
/**
 * Features a storyline is MEANT to show, by feature key prefix; anything else a storyline shows that the background does not is a tell. One line of reason each.
 * copy-hash-mismatch is a RELATION between a copy's claimed hash and the host's rows, not a value of any feature below, so it is named here so the sweep never
 * excuses anything on its behalf.
 */
export const INTENDED_SIGNALS: { storylines: string[]; feature: string; reason: string }[] = [
  { storylines: ["cybercrime-intrusion"], feature: "relation:copy-hash-mismatch", reason: "the tampered copy is the one whose claimed hash differs from the hash of the host's rows: the finding of the custody case" },
  { storylines: ["cybercrime-intrusion", "cybercrime-borrowed"], feature: "lag:session-artifact", reason: "a new autorun or task within minutes of a remote session by an account that never used that host is the intrusion's signature" },
  { storylines: ["cybercrime-intrusion", "cybercrime-borrowed"], feature: "relation:encoded-command-without-change", reason: "an encoded deployment command with no covering change request is the finding; the background's runs are always covered, and the benign twin has its change" },
  { storylines: ["cybercrime-intrusion", "cybercrime-borrowed"], feature: "count:artifacts_per_host|kind=log_clear", reason: "a log clear soon after the work is part of the intrusion; the background clears logs by rotation, this one follows a session" },
];
export const VALUE_COLUMNS: Record<string, string[]> = {
  remote_sessions: ["protocol", "auth_result", "src_class"],
  host_artifacts: ["kind", "location_class", "detail"],
  exhibits: ["method", "condition", "copy_no"],
};
export const TIME_COLUMNS: Record<string, string[]> = { remote_sessions: ["start", "end"], host_artifacts: ["ts"], exhibits: ["acquired_at"] };
export const NEAR = 86_400_000;

export interface Planted { table: string; row: Row; id: string }
/** The detector over `bg` (the background's rows of a table) and the company's hosts and accounts. */
export function makeDetector(ctx: { company: () => Company; bg: (table: string) => Row[] }) {
  const bg = ctx.bg;
  const company = { get users() { return ctx.company().users; }, get hosts() { return ctx.company().hosts; } };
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
  return { shape, countBucket, lagBucket, log2Bucket, floorOk, Tally, timeFeatures, tagged, valueTells, featureTally, relationTally, countTally, lagTally, pairLags, byHost };
}
