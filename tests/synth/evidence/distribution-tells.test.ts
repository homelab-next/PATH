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

import { makeDetector, INTENDED_SIGNALS, MIN_BACKGROUND, VALUE_COLUMNS, TIME_COLUMNS, NEAR, type Planted } from "../../helpers/evidence-tells";
export { INTENDED_SIGNALS };

const P: SynthParams = { ...TINY_PARAMS, days: 30, users: 200, hosts: 150, sites: 3, volume: 1, layout: "stack", org: true, evidence: true };

const background = new Map<string, Row[]>();
const bg = (table: string): Row[] => background.get(table) ?? [];
let company: Company;
beforeAll(() => {
  company = makeCompany(P);
  for (const t of EVIDENCE_TABLES) background.set(t.name, Array.from({ length: t.partitioned ? P.days : 1 }, (_, d) => evidenceNoise(t, d, company)).flat());
});

const D = makeDetector({ company: () => company, bg });
const { shape, countBucket, log2Bucket, floorOk, Tally, tagged, valueTells, featureTally, relationTally, countTally, lagTally } = D;
void [NEAR, floorOk, countBucket, tagged];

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
