// SPDX-License-Identifier: Apache-2.0
// Slice 23, Task 1: the tells tests, written BEFORE the insider tables and their storylines (Task 2). Nothing an analyst can compute over the four
// person-level tables may separate a storyline's rows from the background's.
//   (1) Values: every value a storyline plants in a categorical column is drawn by the background at >= MIN_BACKGROUND rows.
//   (2) Distributions: for every timestamp column (format, part of day, whole minute / second, quarter-minute / quarter-second, ms), every signed lag
//       bucket between linked rows (0 / within 1 hour / within 1 day), every per-actor count (a person's events a day, a person's file actions by action,
//       by status and by unit) and every size (bytes, records), a feature value a storyline's rows show must also occur on background rows (FLOOR_ROWS, or
//       FLOOR_SHARE of the background's rows of that kind). Only INTENDED_SIGNALS are excused, each with its reason; they are listed here before the storylines exist.
// Task 1 has no storylines, so the detector (`tellsOf`) runs over nothing in production and over a planted row in the guard test; what Task 1 asserts of the
// background is COVERAGE: it draws every value and feature value a storyline may take, so one planted row has company in each.
import { beforeAll, expect, test } from "bun:test";
import { makeCompany, type Company } from "../../../src/synth/company";
import { noiseRows } from "../../../src/synth/noise";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { ORG_TABLE_NAMES } from "../../../src/synth/org/tables";
import { INSIDER_TABLE_NAMES, INSIDER_TABLES, INSIDER_VALUES } from "../../../src/synth/insider/tables";
import { orgOf } from "../../../src/synth/org/model";
import { planOf } from "../../../src/synth/org/noise";
import { tablesOf, type Row, type TableSpec } from "../../../src/synth/tables";
import { SYNTH_STORYLINES_STACK, SYNTH_STORYLINES_STACK_ORG, SYNTH_STORYLINES_STACK_ORG_INSIDER } from "../../../src/synth/paths";
import { loadStorylines, placeStorylines, type Placed } from "../../../src/synth/storyline";
import { INSIDER_IDS } from "../../helpers/insider-ids";

const P: SynthParams = { ...TINY_PARAMS, days: 30, users: 200, hosts: 150, sites: 3, volume: 1, layout: "stack", org: true, insider: true };
const MIN_BACKGROUND = 3;
const FLOOR_ROWS = 3;
const FLOOR_SHARE = 0.01;
/**
 * Features a storyline is MEANT to show, by feature key prefix; anything else a storyline shows that the background does not is a tell. One line of reason each.
 * exercise-intrusion's signal is a RELATION between a row and the registry (a source address that is not in the registry for activity inside a registered
 * window), not a value of any feature below, so it has no prefix: it is named here so the sweep never excuses anything on its behalf.
 */
export const INTENDED_SIGNALS: { storylines: string[]; feature: string; reason: string }[] = [
  { storylines: ["departing-insider"], feature: "count:file_access_upload_per_account|status=", reason: "an account that has given notice and sends many files to an outside destination is the finding of the insider case" },
  { storylines: ["departing-insider"], feature: "lag:notice-file_access", reason: "the burst of copies and uploads follows the recorded notice; that order is the signal" },
  { storylines: ["borrowed-badged-out"], feature: "lag:badge_out-session", reason: "a session on a colleague's workstation starts while the holder's badge shows them out of the site: the -500 attribution test" },
  { storylines: ["exercise-intrusion"], feature: "relation:source-not-in-registry", reason: "activity inside a registered window from an address the registry does not list is a real intrusion; a relation, not a value" },
];
const VALUE_COLUMNS: Record<string, string[]> = {
  badge_events: ["site", "zone", "direction"],
  file_access: ["share", "path_class", "action", "label", "dest_class"],
  data_inventory: ["data_class"],
  exercise_registry: ["kind"],
};
const TIME_COLUMNS: Record<string, string[]> = { badge_events: ["ts"], file_access: ["ts"], exercise_registry: ["window_from", "window_to"] };
const NEAR = 86_400_000;

const background = new Map<string, Row[]>();
let company: Company;
let ins: Placed[] = [];
beforeAll(() => {
  company = makeCompany(P);
  // the storylines first: they tell the org plan of their cast, which the plan must hear before it is made
  const r = placeStorylines([...loadStorylines(SYNTH_STORYLINES_STACK, "stack"), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG, "stack", true), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_INSIDER, "stack", true, true)], company);
  ins = r.placed.filter((x) => INSIDER_IDS.includes(x.storyline.id));
  for (const t of INSIDER_TABLES) background.set(t.name, Array.from({ length: t.partitioned ? P.days : 1 }, (_, d) => noiseRows(t, d, company)).flat());
});

// ---- the detector
const shape = (s: string): string => s.replace(/[a-z]+/gi, "a").replace(/[0-9]+/g, "9");
const countBucket = (n: number): string => (n === 0 ? "0" : n <= 3 ? String(n) : n <= 6 ? "4-6" : "7+");
const lagBucket = (ms: number): string => { if (ms === 0) return "0"; const a = Math.abs(ms); return `${ms < 0 ? "-" : "+"}${a < 3_600_000 ? "1h" : "1d"}`; };
const log2Bucket = (n: number): string => `2^${Math.floor(Math.log2(Math.max(1, n)))}`;
const recordBucket = (n: number): string => (n === 0 ? "0" : n < 10 ? "1-9" : n < 100 ? "10-99" : n < 1000 ? "100-999" : "1000+");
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
/** Every value a storyline plants in a categorical column, against the background's rows. */
function valueTells(planted: Planted[]): string[] {
  const out: string[] = [];
  for (const [table, cols] of Object.entries(VALUE_COLUMNS)) for (const col of cols) {
    const bg = background.get(table)!;
    const seen = new Map<string, string[]>();
    for (const x of planted) if (x.table === table && x.row[col] !== null && x.row[col] !== undefined) seen.set(String(x.row[col]), [...(seen.get(String(x.row[col])) ?? []), x.id]);
    for (const [v, ids] of seen) {
      const n = bg.filter((r) => String(r[col]) === v).length;
      if (n < MIN_BACKGROUND) out.push(`${table}.${col}=${v} (${n} background rows; planted by ${[...new Set(ids)].join(", ")})`);
    }
  }
  return out;
}
/** The time and size features of the rows of the tables (background and planted together; planted rows carry their storyline id). */
function featureTally(planted: Planted[]): Tally {
  const t = new Tally();
  const tagged = (table: string): { row: Row; ids: string[] }[] => [...background.get(table)!.map((row) => ({ row, ids: [] as string[] })), ...planted.filter((x) => x.table === table).map((x) => ({ row: x.row, ids: [x.id] }))];
  for (const [table, cols] of Object.entries(TIME_COLUMNS)) for (const { row, ids } of tagged(table)) for (const col of cols) timeFeatures(t, `${table}.${col}`, row[col], ids);
  for (const { row, ids } of tagged("file_access")) {
    t.add("file_access.bytes", log2Bucket(Number(row.bytes)), ids);
    t.add("file_access.record_count", recordBucket(Number(row.record_count)), ids);
  }
  return t;
}

// ---- the person-level facts the lag and count features use
const members = (): ReturnType<typeof orgOf>["members"] => orgOf(company).members;
const dayOf = (ms: number): number => Math.floor((ms - Date.parse(`${P.start}T00:00:00.000Z`)) / 86_400_000);
const weekday = (d: number): boolean => { const w = new Date(Date.parse(`${P.start}T00:00:00.000Z`) + d * 86_400_000).getUTCDay(); return w !== 0 && w !== 6; };

function countTally(planted: Planted[]): Tally {
  const t = new Tally();
  const plan = planOf(company);
  const people = new Map(members().map((m) => [m.account, m]));
  const per = <T,>(rows: { row: Row; ids: string[] }[], key: (r: Row) => string): Map<string, { n: number; ids: Set<string> }> => {
    const m = new Map<string, { n: number; ids: Set<string> }>();
    for (const { row, ids } of rows) { const k = key(row); const x = m.get(k) ?? { n: 0, ids: new Set<string>() }; x.n++; for (const i of ids) x.ids.add(i); m.set(k, x); }
    return m;
  };
  const fa = [...background.get("file_access")!.map((row) => ({ row, ids: [] as string[] })), ...planted.filter((x) => x.table === "file_access").map((x) => ({ row: x.row, ids: [x.id] }))];
  const bd = [...background.get("badge_events")!.map((row) => ({ row, ids: [] as string[] })), ...planted.filter((x) => x.table === "badge_events").map((x) => ({ row: x.row, ids: [x.id] }))];
  // badge events a day per person (a person's working days only; 0 is a gap)
  const perDay = per(bd, (r) => `${String(r.account)}|${dayOf(Date.parse(String(r.ts)))}`);
  for (const m of members()) {
    const s = plan.states.get(m.account)!;
    for (let d = 0; d < P.days; d++) {
      if (!weekday(d) || (s.joinDay !== null && d < s.joinDay) || (s.leaveDay !== null && d > s.leaveDay)) continue;
      const x = perDay.get(`${m.account}|${d}`);
      t.add("count:badge_per_person_day", countBucket(x?.n ?? 0), [...(x?.ids ?? [])]);
    }
  }
  // file actions a person-day, by action
  for (const action of ["read", "copy", "usb_write", "upload"]) {
    const day = per(fa.filter((x) => x.row.action === action), (r) => `${String(r.account)}|${dayOf(Date.parse(String(r.ts)))}`);
    for (const x of day.values()) t.add(`count:file_access_${action}_per_person_day`, countBucket(x.n), [...x.ids]);
    // and over the period, by person, status and unit (a person with none counts as 0)
    const whole = per(fa.filter((x) => x.row.action === action), (r) => String(r.account));
    for (const m of members()) {
      const x = whole.get(m.account);
      const b = countBucket(x?.n ?? 0);
      const ids = [...(x?.ids ?? [])];
      t.add(`count:file_access_${action}_per_account`, b, ids);
      t.add(`count:file_access_${action}_per_account|status=${plan.states.get(m.account)!.status}`, b, ids);
      t.add(`count:file_access_${action}_per_account|unit=${people.get(m.account)!.unit}`, b, ids);
    }
  }
  return t;
}

// ---- (1) values
test("every value a storyline plants in a categorical column of the four tables is drawn by the background at a non-trivial rate (none planted yet: the guard below proves the sweep sees one)", () => {
  expect(valueTells([])).toEqual([]);
});

test("the background draws EVERY value a storyline may take, in every categorical column, at >= MIN_BACKGROUND rows", () => {
  const missing: string[] = [];
  for (const [table, cols] of Object.entries(VALUE_COLUMNS)) for (const col of cols) {
    // the badge's site is one of the company's own sites
    const declared = col === "site" && table === "badge_events" ? company.sites.map((x) => x.id) : INSIDER_VALUES[`${table}.${col}`];
    expect(declared, `${table}.${col} has a declared value list`).toBeDefined();
    const bg = background.get(table)!;
    for (const v of declared!) { const n = bg.filter((r) => String(r[col]) === v).length; if (n < MIN_BACKGROUND) missing.push(`${table}.${col}=${v} (${n})`); }
    // and nothing outside the declared list is drawn
    const extra = [...new Set(bg.map((r) => String(r[col])))].filter((v) => !declared!.includes(v));
    expect(extra, `${table}.${col} draws a value outside its list`).toEqual([]);
  }
  expect(missing).toEqual([]);
});

test("the personal-data categories of the inventory are each held by at least MIN_BACKGROUND stores", () => {
  const rows = background.get("data_inventory")!;
  for (const cat of INSIDER_VALUES["data_inventory.pii_category"]!) expect(rows.filter((r) => String(r.pii_categories).split(",").includes(cat)).length).toBeGreaterThanOrEqual(MIN_BACKGROUND);
});

// ---- (2) time
test("every timestamp column: the background covers every format, part-of-day, minute, second and whole-minute value a storyline's time may take", () => {
  const t = featureTally([]);
  const missing: string[] = [];
  for (const [table, cols] of Object.entries(TIME_COLUMNS)) for (const col of cols) {
    const kind = `${table}.${col}`;
    const first = String(background.get(table)![0]![col]);
    missing.push(...t.missing(kind, [`shape=${shape(first)}`, "tod=0", "tod=1", "tod=2", "tod=3", "tod0=false", "sec0=false", "sec0=true", "min0=false", "min0=true", "min=0", "min=1", "min=2", "min=3", "min:sec0=false", "min:sec0=true", "sec=0", "sec=1", "sec=2", "sec=3", "ms0=true"]));
    // one format only
    const shapes = new Set((background.get(table)!).map((r) => shape(String(r[col]))));
    expect([...shapes].length, `${kind} has one format`).toBe(1);
  }
  expect(missing).toEqual([]);
});

test("badge times carry real minute and second spread: most minutes and most seconds of the hour occur, and no minute is more than five times its fair share", () => {
  const rows = background.get("badge_events")!;
  const minutes = new Map<number, number>(), seconds = new Map<number, number>();
  for (const r of rows) { const d = new Date(String(r.ts)); minutes.set(d.getUTCMinutes(), (minutes.get(d.getUTCMinutes()) ?? 0) + 1); seconds.set(d.getUTCSeconds(), (seconds.get(d.getUTCSeconds()) ?? 0) + 1); }
  expect(minutes.size).toBe(60);
  expect(seconds.size).toBe(60);
  for (const m of [minutes, seconds]) expect(Math.max(...m.values())).toBeLessThan((rows.length / 60) * 5);
});

test("the background has bursts of its own: backups, month-end reports, an off-hours maintenance badge, a unit's batch of copies or uploads", () => {
  const fa = background.get("file_access")!;
  const byDay = new Map<string, number>(), perAcctDay = new Map<string, number>();
  for (const r of fa) { const d = String(r.ts).slice(0, 10); byDay.set(d, (byDay.get(d) ?? 0) + 1); const k = `${r.account}|${d}|${r.action}`; perAcctDay.set(k, (perAcctDay.get(k) ?? 0) + 1); }
  // an account that does 20 or more of one action in a day, on at least three different days, for copy
  const bursty = (action: string, n: number): string[] => [...perAcctDay].filter(([k, v]) => k.endsWith(`|${action}`) && v >= n).map(([k]) => k.split("|")[0]!);
  expect(bursty("copy", 20).length).toBeGreaterThanOrEqual(3);
  expect(new Set(bursty("copy", 20)).size).toBeGreaterThanOrEqual(2);
  expect(bursty("upload", 7).length).toBeGreaterThanOrEqual(3);
  expect(bursty("usb_write", 7).length).toBeGreaterThanOrEqual(3);
  // night rows (00:00 to 05:59) exist in file_access (backups) and in the badge table (maintenance)
  expect(fa.filter((r) => new Date(String(r.ts)).getUTCHours() < 6).length).toBeGreaterThanOrEqual(30);
  const night = background.get("badge_events")!.filter((r) => { const h = new Date(String(r.ts)).getUTCHours(); return h < 6 || h >= 20; });
  expect(night.length).toBeGreaterThanOrEqual(30);
  expect(new Set(night.map((r) => String(r.account))).size).toBeGreaterThanOrEqual(2);
});

// ---- (2) counts and sizes
test("per-actor counts: the background shows every count bucket a person-day or a person may take (badge events a day, file actions by action, status and unit)", () => {
  const t = countTally([]);
  const miss: string[] = [];
  miss.push(...t.missing("count:badge_per_person_day", ["0", "1", "2", "3", "4-6", "7+"]));
  for (const a of ["read", "copy", "usb_write", "upload"]) miss.push(...t.missing(`count:file_access_${a}_per_person_day`, ["1", "2", "3", "4-6", "7+"]));
  for (const a of ["usb_write", "upload"]) {
    miss.push(...t.missing(`count:file_access_${a}_per_account`, ["0", "1", "2", "3", "4-6", "7+"]));
    for (const u of ["unit-a", "unit-b", "unit-c"]) miss.push(...t.missing(`count:file_access_${a}_per_account|unit=${u}`, ["0", "1", "2", "3", "4-6", "7+"]));
    miss.push(...t.missing(`count:file_access_${a}_per_account|status=active`, ["0", "1", "2", "3", "4-6", "7+"]));
  }
  for (const a of ["read", "copy"]) { miss.push(...t.missing(`count:file_access_${a}_per_account`, ["7+"])); miss.push(...t.missing(`count:file_access_${a}_per_account|status=active`, ["7+"])); }
  expect(miss).toEqual([]);
  // people of every status are in the sweep at all
  const statuses = new Set(planOf(company).people.map((p) => String(p.status)));
  expect(statuses.has("active") && statuses.has("left")).toBe(true);
});

test("sizes: the background draws every byte magnitude and record-count bucket a copy or an upload may have", () => {
  const t = featureTally([]);
  const bytes = ["2^10", "2^12", "2^14", "2^16", "2^18", "2^20", "2^22", "2^24"];
  expect(t.missing("file_access.bytes", bytes)).toEqual([]);
  expect(t.missing("file_access.record_count", ["0", "1-9", "10-99", "100-999"])).toEqual([]);
  // the personal-data records path carries record counts; the others carry none
  const rows = background.get("file_access")!;
  expect(rows.filter((r) => r.path_class === "records").every((r) => Number(r.record_count) > 0)).toBe(true);
  expect(rows.filter((r) => r.path_class !== "records" && r.path_class !== "archive").every((r) => Number(r.record_count) === 0)).toBe(true);
});

// ---- (2) lags
function pairLags(a: { ts: number; ids: string[] }[], b: { ts: number; ids: string[] }[], add: (bucket: string, ids: string[]) => void): void {
  for (const x of a) for (const y of b) if (Math.abs(x.ts - y.ts) < NEAR) add(lagBucket(x.ts - y.ts), [...x.ids, ...y.ids]);
}
const FULL_LAG = ["+1h", "-1h", "+1d", "-1d"];
test("lags: the background shows every signed bucket (within 1 hour, within 1 day, either sign) between the linked rows the insider cases use", () => {
  const t = new Tally();
  const fa = background.get("file_access")!, bd = background.get("badge_events")!;
  const byAcct = <T extends Row>(rows: T[]): Map<string, number[]> => { const m = new Map<string, number[]>(); for (const r of rows) m.set(String(r.account), [...(m.get(String(r.account)) ?? []), Date.parse(String(r.ts))]); return m; };
  const faBy = byAcct(fa);
  // an HR event (a notice, a leave, a join, a move) vs the account's file access: the background has only a few notices of its own, so the coverage is over every kind of HR event
  const plan = planOf(company);
  for (const e of plan.events) {
    pairLags([{ ts: Date.parse(String(e.recorded_at)), ids: [] }], (faBy.get(String(e.account)) ?? []).map((ts) => ({ ts, ids: [] })), (b) => t.add("lag:hr-file_access", b, []));
  }
  // helpdesk ticket vs the requester's file access
  const tickets = Array.from({ length: P.days }, (_, d) => noiseRows(tablesOf("stack", true).find((x) => x.name === "helpdesk_tickets")!, d, company)).flat();
  for (const k of tickets.filter((x) => x.category === "access" || x.category === "account")) {
    pairLags([{ ts: Date.parse(String(k.opened_at)), ids: [] }], (faBy.get(String(k.requester)) ?? []).map((ts) => ({ ts, ids: [] })), (b) => t.add("lag:ticket-file_access", b, []));
  }
  // a session start (a Windows logon in the archive, a sample of days) vs the same account's badge-out
  const archive = tablesOf("stack", true).find((x) => x.name === "wazuh_events")!;
  const outs = new Map<string, number[]>();
  for (const r of bd.filter((x) => x.direction === "out")) outs.set(String(r.account), [...(outs.get(String(r.account)) ?? []), Date.parse(String(r.ts))]);
  for (const day of [8, 9, 10, 11, 12, 13]) for (const r of noiseRows(archive, day, company).filter((x) => x.rule_id === "100100")) {
    let who: string | undefined;
    try { who = (JSON.parse(String(r.data_json)) as { win?: { eventdata?: { targetUserName?: string } } }).win?.eventdata?.targetUserName; } catch { who = undefined; }
    if (who === undefined) continue;
    pairLags([{ ts: Date.parse(String(r.event_timestamp)), ids: [] }], (outs.get(who) ?? []).map((ts) => ({ ts, ids: [] })), (b) => t.add("lag:badge_out-session", b, []));
  }
  // a registry window vs the first activity from a registered account on a registered host
  const reg = background.get("exercise_registry")!;
  for (const e of reg) {
    const accts = String(e.accounts).split(","), hosts = new Set(String(e.hosts).split(","));
    const acts = fa.filter((r) => accts.includes(String(r.account)) && hosts.has(String(r.host))).map((r) => Date.parse(String(r.ts)));
    const first = acts.filter((ts) => ts >= Date.parse(String(e.window_from))).sort((x, y) => x - y)[0];
    expect(first, `exercise ${String(e.exercise_id)} has activity from a registered source`).toBeDefined();
    for (const [ts, bucket] of [[Date.parse(String(e.window_from)), "window_from"], [Date.parse(String(e.window_to)), "window_to"]] as const) {
      pairLags([{ ts, ids: [] }], acts.map((a) => ({ ts: a, ids: [] })), (b) => t.add(`lag:registry.${bucket}-activity`, b, []));
    }
  }
  const miss: string[] = [];
  for (const k of ["lag:hr-file_access", "lag:ticket-file_access", "lag:badge_out-session"]) miss.push(...t.missing(k, FULL_LAG));
  // activity follows a window's start and precedes its end
  miss.push(...t.missing("lag:registry.window_from-activity", ["-1h", "-1d"]), ...t.missing("lag:registry.window_to-activity", ["+1h", "+1d"]));
  expect(miss).toEqual([]);
});

// ---- the registry
test("the registry is not 'planted by design': the background holds several registered exercises of its own, on other windows, hosts and ranges, with activity inside each window", () => {
  const reg = background.get("exercise_registry")!;
  expect(reg.length).toBeGreaterThanOrEqual(6);
  expect(new Set(reg.map((r) => String(r.window_from).slice(0, 10))).size).toBeGreaterThanOrEqual(5);
  expect(new Set(reg.map((r) => String(r.source_ranges))).size).toBe(reg.length);
  expect(new Set(reg.flatMap((r) => String(r.hosts).split(","))).size).toBeGreaterThanOrEqual(6);
  const fa = background.get("file_access")!;
  for (const e of reg) {
    const accts = new Set(String(e.accounts).split(",")), hosts = new Set(String(e.hosts).split(","));
    const inside = fa.filter((r) => accts.has(String(r.account)) && hosts.has(String(r.host)) && String(r.ts) >= String(e.window_from) && String(r.ts) < String(e.window_to));
    expect(inside.length, `exercise ${String(e.exercise_id)}`).toBeGreaterThanOrEqual(3);
  }
});

// ---- the guard and the intended signals
test("the sweep sees a planted value at all: a planted row with a value the background never draws, an odd time and a size outside the range is reported, and the intended signal is excused", () => {
  const odd: Planted[] = [
    { table: "file_access", id: "probe", row: { ts: "2026-10-05T03:03:03.003Z", account: "x.probe", host: "h", share: "probe-share", path_class: "records", action: "upload", bytes: 2 ** 40, label: "restricted", record_count: 999999, dest_class: "external" } },
    { table: "badge_events", id: "probe", row: { ts: "2026-10-05T03:03:03.003Z", account: "x.probe", site: "site-z", zone: "probe-zone", direction: "in", badge_id: "B-00000" } },
  ];
  const values = valueTells(odd);
  expect(values.some((v) => v.startsWith("file_access.share=probe-share"))).toBe(true);
  expect(values.some((v) => v.startsWith("badge_events.zone=probe-zone"))).toBe(true);
  const feats = featureTally(odd).tells();
  expect(feats.some((v) => v.startsWith("file_access.bytes|2^40"))).toBe(true);
  expect(feats.some((v) => v.startsWith("file_access.record_count|1000+"))).toBe(true);
  expect(feats.some((v) => v.startsWith("file_access.ts|ms0=false"))).toBe(true);
  // an excused feature is not reported for its own storyline, and is for another
  const t = new Tally();
  for (let i = 0; i < 20; i++) t.add("count:file_access_upload_per_account|status=left", "0", []);
  t.add("count:file_access_upload_per_account|status=left", "7+", ["departing-insider"]);
  t.add("count:file_access_upload_per_account|status=left", "7+", ["role-change"]);
  expect(t.tells()).toEqual(["count:file_access_upload_per_account|status=left|7+ (0 of 20 background; role-change)"]);
});

// ---- the real storylines (Task 2): nothing they plant is a tell
const plantedRows = (): Planted[] => ins.flatMap((pl) => [...pl.rows].flatMap(([table, rows]) => (INSIDER_TABLE_NAMES.has(table) ? rows.map((row) => ({ table, row, id: pl.storyline.id })) : [])));
const cidr = (ip: string, range: string): boolean => { const [net, bits] = range.split("/"); const n = (x: string): number => x.split(".").reduce((a, b) => a * 256 + Number(b), 0); const sh = 32 - Number(bits); return Math.floor(n(net!) / 2 ** sh) === Math.floor(n(ip) / 2 ** sh); };

test("the real storylines are placed: all six, planting rows in the insider tables", () => {
  expect(ins.map((x) => x.storyline.id).sort()).toEqual(INSIDER_IDS);
  const planted = plantedRows();
  for (const t of ["badge_events", "file_access", "exercise_registry"]) expect(planted.filter((x) => x.table === t).length).toBeGreaterThan(0);
});

test("(1) every value the real storylines plant in a categorical column is drawn by the background at >= MIN_BACKGROUND rows", () => {
  expect(valueTells(plantedRows())).toEqual([]);
});

test("(2) every time, size and record-count feature of the real storylines' rows occurs on background rows (the intended signals excused)", () => {
  expect(featureTally(plantedRows()).tells()).toEqual([]);
});

test("(2) every per-actor count feature (events a person-day, file actions by action, status and unit) of the real storylines occurs on the background (the intended signals excused)", () => {
  expect(countTally(plantedRows()).tells()).toEqual([]);
});

test("(2) every signed lag bucket between linked rows (HR event, ticket, badge-out, registry window vs the file or session rows) of the real storylines occurs on the background (the intended signals excused); the intrusion's relation is the only one that is not a value", () => {
  const t = new Tally();
  const planted = plantedRows();
  const fa = background.get("file_access")!, bd = background.get("badge_events")!;
  const tag = (rows: Row[], ids: string[]): { row: Row; ids: string[] }[] => rows.map((row) => ({ row, ids }));
  const storyOf = (table: string): { row: Row; ids: string[] }[] => ins.flatMap((pl) => tag(pl.rows.get(table) ?? [], [pl.storyline.id]));
  const faAll = [...tag(fa, []), ...planted.filter((x) => x.table === "file_access").map((x) => ({ row: x.row, ids: [x.id] }))];
  const by = (rows: { row: Row; ids: string[] }[], key: (r: Row) => string): Map<string, { ts: number; ids: string[] }[]> => {
    const m = new Map<string, { ts: number; ids: string[] }[]>();
    for (const { row, ids } of rows) m.set(key(row), [...(m.get(key(row)) ?? []), { ts: Date.parse(String(row.ts)), ids }]);
    return m;
  };
  const faBy = by(faAll, (r) => String(r.account));
  const plan = planOf(company);
  // an HR event (any kind) vs the account's file access; a notice also under its own key
  const hr = [...plan.events.map((row) => ({ row, ids: [] as string[] })), ...storyOf("hr_events")];
  for (const { row, ids } of hr) {
    const mine = faBy.get(String(row.account)) ?? [];
    pairLags([{ ts: Date.parse(String(row.recorded_at)), ids }], mine, (b, i) => { t.add("lag:hr-file_access", b, i); if (row.kind === "notice") t.add("lag:notice-file_access", b, i); });
  }
  // a ticket vs the requester's file access
  const tickets = [...Array.from({ length: P.days }, (_, d) => noiseRows(tablesOf("stack", true).find((x) => x.name === "helpdesk_tickets")!, d, company)).flat().map((row) => ({ row, ids: [] as string[] })), ...storyOf("helpdesk_tickets")];
  for (const { row, ids } of tickets.filter((x) => x.row.category === "access" || x.row.category === "account")) pairLags([{ ts: Date.parse(String(row.opened_at)), ids }], faBy.get(String(row.requester)) ?? [], (b, i) => t.add("lag:ticket-file_access", b, i));
  // a session start (a logon in the archive) vs the account's badge-out
  const archive = tablesOf("stack", true).find((x) => x.name === "wazuh_events")!;
  const outs = by([...tag(bd, []), ...planted.filter((x) => x.table === "badge_events").map((x) => ({ row: x.row, ids: [x.id] }))].filter((x) => x.row.direction === "out"), (r) => String(r.account));
  const logons = [...[8, 9, 10, 11, 12, 13].flatMap((d) => tag(noiseRows(archive, d, company), [])), ...storyOf("wazuh_events")].filter((x) => x.row.rule_id === "100100");
  for (const { row, ids } of logons) {
    let who: string | undefined;
    try { who = (JSON.parse(String(row.data_json)) as { win?: { eventdata?: { targetUserName?: string } } }).win?.eventdata?.targetUserName; } catch { who = undefined; }
    if (who !== undefined) pairLags([{ ts: Date.parse(String(row.event_timestamp)), ids }], outs.get(who) ?? [], (b, i) => t.add("lag:badge_out-session", b, i));
  }
  // a registry window vs the activity from a registered account on a registered host
  const reg = [...tag(background.get("exercise_registry")!, []), ...storyOf("exercise_registry")];
  for (const { row: e, ids } of reg) {
    const accts = String(e.accounts).split(","), hosts = new Set(String(e.hosts).split(","));
    const acts = faAll.filter((x) => accts.includes(String(x.row.account)) && hosts.has(String(x.row.host)));
    for (const [col, key] of [["window_from", "lag:registry.window_from-activity"], ["window_to", "lag:registry.window_to-activity"]] as const) {
      pairLags([{ ts: Date.parse(String(e[col])), ids }], acts.map((a) => ({ ts: Date.parse(String(a.row.ts)), ids: a.ids })), (b, i) => t.add(key, b, i));
    }
  }
  // the relation of a source address to the registry: counted only when it is outside every range of the windows that hold the activity (the intrusion's signal)
  for (const pl of ins) for (const r of pl.rows.get("wazuh_events") ?? []) {
    if (r.rule_id !== "100100") continue;
    const ip = String((JSON.parse(String(r.data_json)) as { win: { eventdata: { ipAddress: string } } }).win.eventdata.ipAddress);
    if (ip.startsWith("10.")) continue;
    const when = String(r.event_timestamp);
    const open = reg.filter((x) => String(x.row.window_from) <= when && when < String(x.row.window_to));
    if (open.length > 0 && !open.some((x) => String(x.row.source_ranges).split(",").some((c) => cidr(ip, c)))) t.add("relation:source-not-in-registry", "true", [pl.storyline.id]);
  }
  expect(t.tells()).toEqual([]);
  expect([...(t.kinds.get("relation:source-not-in-registry")?.story.get("true") ?? [])]).toEqual(["exercise-intrusion"]);
});


// ---- exact-value collisions: a literal or drawn value a storyline writes in a column must occur in that column's background rows too
/** Columns whose every value is a registry row's identity (an id, lists of hosts, accounts and ranges): the registry relation itself, never a value a query can be joined on without the registry. */
const COLLISION_TABLES = new Set<string>([...INSIDER_TABLE_NAMES, ...ORG_TABLE_NAMES, "wazuh_events"]);
/** The logon (100100) and process (100211, 100213) rows of the archive are the stack rows the storylines touch; the other rules are not compared. */
const COLLISION_RULES = new Set(["100100", "100211", "100213"]);
/** Wazuh leaves that are intended signals, by key prefix. */
const COLLISION_INTENDED: { storylines: string[]; leaf: RegExp; reason: string }[] = [
  { storylines: ["exercise-intrusion", "exercise-activity"], leaf: /^wazuh_events\[100213\]\.(commandLine|description|image|originalFileName|parentCommandLine|parentImage)$/, reason: "the encoded-command run is the alert that makes the queue item; the twin and the intrusion carry the same line, so it separates neither from the other" },
];
const COLLISION_EXCUSED = ["exercise_registry.exercise_id", "exercise_registry.hosts", "exercise_registry.accounts", "exercise_registry.source_ranges"];
/** Volatile leaves of a Windows event (ids, ports, GUIDs, times, hashes) are unique to every row by nature; the rest of the event is compared. */
const VOLATILE = /([Ll]ogonId|Guid|Port|[Pp]rocess[Ii][Dd]|threadID|RecordID|Time|hashes)$/;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/;
function leaves(v: unknown, path: string, out: Map<string, string>): void {
  if (v !== null && typeof v === "object") { for (const [k, x] of Object.entries(v as Record<string, unknown>)) leaves(x, path === "" ? k : `${path}.${k}`, out); return; }
  out.set(path, String(v));
}
/** A company's own account and host names are members anyone can be asked about, never a value that sets a row apart: they compare as <account> and <host>. A placeholder a later pass numbers (HR?, CHG?c1) is not a value yet. */
function member(v: string): string {
  const names = (company as Company & { __names?: { accounts: Set<string>; hosts: Set<string> } });
  if (names.__names === undefined) names.__names = { accounts: new Set(company.users.map((u) => u.account)), hosts: new Set(company.hosts.map((h) => h.name)) };
  const { accounts, hosts } = names.__names;
  return v.replace(/[A-Za-z0-9][A-Za-z0-9.\-]*[A-Za-z0-9]/g, (w) => (accounts.has(w.toLowerCase()) ? "<account>" : hosts.has(w.toLowerCase()) ? "<host>" : w));
}
/** The comparable (column, value) pairs of a row: its non-time columns, and for a Windows event the leaves of its eventdata under the rule's id. */
function columnValues(table: string, row: Row): Map<string, string> {
  const out = new Map<string, string>();
  for (const [col, v] of Object.entries(row)) {
    if (v === null || v === undefined || v === "") continue;
    if (table === "wazuh_events") {
      if (col === "rule_id" || col === "agent_name") out.set(`${table}.${col}`, String(v));
      if (col === "full_log") { const l = new Map<string, string>(); try { leaves(JSON.parse(String(v)), "", l); } catch { continue; } for (const [k, x] of l) if (k.startsWith("win.eventdata.") && !VOLATILE.test(k)) out.set(`${table}[${String(row.rule_id)}].${k.slice(14)}`, member(x)); }
      continue;
    }
    if (typeof v === "string" && (ISO.test(v) || v.includes("?"))) continue;
    if (COLLISION_EXCUSED.includes(`${table}.${col}`)) continue;
    out.set(`${table}.${col}`, member(String(v)));
  }
  return out;
}
/** Every (column, value) a storyline's rows hold that no background row of the same table holds in that column. */
function collisionTells(planted: Planted[], bg: Map<string, Row[]>): string[] {
  const seen = new Map<string, Set<string>>();
  for (const [table, rows] of bg) for (const row of rows) for (const [k, v] of columnValues(table, row)) { let s = seen.get(k); if (s === undefined) { s = new Set(); seen.set(k, s); } s.add(v); }
  const out = new Map<string, Set<string>>();
  for (const x of planted) for (const [k, v] of columnValues(x.table, x.row)) {
    if (!COLLISION_TABLES.has(x.table) || (x.table === "wazuh_events" && !COLLISION_RULES.has(String(x.row.rule_id)))) continue;
    if (seen.get(k)?.has(v) === true) continue;
    if (COLLISION_INTENDED.some((i) => i.storylines.includes(x.id) && i.leaf.test(k))) continue;
    const key = `${k}=${v.slice(0, 80)}`;
    out.set(key, new Set([...(out.get(key) ?? []), x.id]));
  }
  return [...out].map(([k, ids]) => `${k} (${[...ids].sort().join(", ")})`).sort();
}
let collisionBackground: Map<string, Row[]> | null = null;
function collisionBackgroundRows(planted: Planted[]): Map<string, Row[]> {
  if (collisionBackground !== null) return collisionBackground;
  const out = new Map<string, Row[]>();
  const rules = new Set(planted.filter((x) => x.table === "wazuh_events").map((x) => String(x.row.rule_id)));
  for (const table of new Set(planted.map((x) => x.table).filter((t) => COLLISION_TABLES.has(t)))) {
    const spec = tablesOf("stack", true, true).find((t) => t.name === table)!;
    out.set(table, Array.from({ length: spec.partitioned ? P.days : 1 }, (_, d) => noiseRows(spec, d, company)).flat().filter((r) => table !== "wazuh_events" || (rules.has(String(r.rule_id)) && COLLISION_RULES.has(String(r.rule_id)))));
  }
  return out;
}
const everyPlanted = (): Planted[] => ins.flatMap((pl) => [...pl.rows].flatMap(([table, rows]) => rows.map((row) => ({ table, row, id: pl.storyline.id }))));

test("the collision sweep sees a planted exact value: a literal in a column the background never holds is reported, one it holds is not", () => {
  const bg = new Map<string, Row[]>([["file_access", [{ ts: "2026-10-05T03:03:03.000Z", account: "a.b", bytes: 4096, share: "unit-a-common" }]]]);
  const odd: Planted[] = [{ table: "file_access", id: "probe", row: { ts: "2026-10-05T04:04:04.000Z", account: "a.b", bytes: 4097, share: "unit-a-common" } }];
  expect(collisionTells(odd, bg)).toEqual(["file_access.bytes=4097 (probe)"]);
});

test("(3) exact values: every literal or drawn value the insider storylines write in any column of the insider and org tables and the stack's logon and process rows occurs in the background rows of that column (the registry's own identity columns excused)", () => {
  const planted = everyPlanted();
  expect(collisionTells(planted, collisionBackgroundRows(planted))).toEqual([]);
}, 120_000);


test("the session sources: the intrusion's address is in no registered range of any registry row, the twin's is in its own, and both are addresses the background's remote sessions use too (the registry relation is the only separator)", () => {
  const logonIp = (r: Row): string | null => { try { return (JSON.parse(String(r.full_log)) as { win: { eventdata: { ipAddress: string; logonType: string } } }).win.eventdata.ipAddress; } catch { return null; } };
  const registry = [...background.get("exercise_registry")!, ...ins.flatMap((pl) => pl.rows.get("exercise_registry") ?? [])];
  const ranges = (rows: Row[]): string[] => rows.flatMap((r) => String(r.source_ranges).split(","));
  const planted = (id: string): Row[] => ins.find((x) => x.storyline.id === id)!.rows.get("wazuh_events")!.filter((r) => r.rule_id === "100100");
  const bgIps = new Map<string, number>();
  for (let d = 0; d < P.days; d++) for (const r of noiseRows(tablesOf("stack", true, true).find((t) => t.name === "wazuh_events")!, d, company)) if (r.rule_id === "100100") { const ip = logonIp(r); if (ip !== null && !ip.startsWith("10.")) bgIps.set(ip, (bgIps.get(ip) ?? 0) + 1); }
  const hostile = [...new Set(planted("exercise-intrusion").map((r) => logonIp(r)!))];
  const twin = [...new Set(planted("exercise-activity").map((r) => logonIp(r)!))];
  expect(hostile.length).toBe(1);
  expect(twin.length).toBe(1);
  expect(ranges(registry).some((c) => cidr(hostile[0]!, c))).toBe(false);
  expect(ranges(registry).some((c) => cidr(twin[0]!, c))).toBe(true);
  for (const ip of [hostile[0]!, twin[0]!]) expect(bgIps.get(ip) ?? 0).toBeGreaterThanOrEqual(MIN_BACKGROUND);
  // the intrusion's address differs between seeds (drawn per build, not a literal)
  const other = makeCompany({ ...P, seed: P.seed + 1 });
  const again = placeStorylines([...loadStorylines(SYNTH_STORYLINES_STACK, "stack"), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG, "stack", true), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_INSIDER, "stack", true, true)], other);
  const ip2 = logonIp(again.placed.find((x) => x.storyline.id === "exercise-intrusion")!.rows.get("wazuh_events")!.find((r) => r.rule_id === "100100")!);
  expect(ip2).not.toBe(hostile[0]!);
}, 120_000);


test("the intended signals are listed with a one-line reason each, and name only storylines of the three pairs' harmful side", () => {
  expect(INTENDED_SIGNALS.length).toBe(4);
  for (const s of INTENDED_SIGNALS) {
    expect(s.reason.length).toBeGreaterThan(20);
    expect(s.reason).not.toContain("\n");
    expect(["departing-insider", "borrowed-badged-out", "exercise-intrusion"]).toEqual(expect.arrayContaining(s.storylines));
  }
  expect(INSIDER_IDS.length).toBe(6);
  const tables: TableSpec[] = [...INSIDER_TABLES];
  expect(tables.length).toBe(4);
});
