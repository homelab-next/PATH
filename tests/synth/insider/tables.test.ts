// SPDX-License-Identifier: Apache-2.0
// Slice 23, Task 1: the four modelled tables of an insider build (badge_events, file_access, data_inventory, exercise_registry), background only.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../../src/synth/build";
import { makeCompany } from "../../../src/synth/company";
import { noiseRows } from "../../../src/synth/noise";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK, SYNTH_STORYLINES_STACK_ORG } from "../../../src/synth/paths";
import { loadStorylines } from "../../../src/synth/storyline";
import { INSIDER_TABLE_NAMES, INSIDER_TABLES, INSIDER_VALUES, insiderProjectedBytes } from "../../../src/synth/insider/tables";
import { orgOf } from "../../../src/synth/org/model";
import { projectedBytes, tablesOf, type Row } from "../../../src/synth/tables";

const P: SynthParams = { ...TINY_PARAMS, days: 12, users: 60, hosts: 40, sites: 3, volume: 0.1, layout: "stack", org: true };
const NAMES = ["badge_events", "data_inventory", "exercise_registry", "file_access"];
const DOC = /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}\/\d{1,2}$/;

let base = "";
let plain: SynthBuild, ins: SynthBuild | undefined;
let err: string | null = null;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-insider-tables-"));
  plain = buildSynth(join(base, "org"), P);
  try { ins = buildSynth(join(base, "ins"), { ...P, insider: true }); } catch (e) { err = (e as Error).message; }
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

/** The insider build; its absence is the failure under test. */
const built = (): SynthBuild => { expect(err).toBeNull(); return ins!; };
const all = (db: Database, t: string): Row[] => db.query(`SELECT * FROM "${t}" ORDER BY rowid`).all() as Row[];

test("the four tables exist only under insider, in name order among the others", () => {
  expect(INSIDER_TABLES.map((t) => t.name)).toEqual(NAMES);
  expect([...INSIDER_TABLE_NAMES].sort()).toEqual(NAMES);
  expect(tablesOf("stack", true).map((t) => t.name)).not.toContain("badge_events");
  expect(tablesOf("stack", false, false).map((t) => t.name)).not.toContain("file_access");
  const withIt = tablesOf("stack", true, true).map((t) => t.name);
  for (const n of NAMES) expect(withIt).toContain(n);
  expect(withIt).toEqual([...withIt].sort());
  expect(plain.tables.map((t) => t.name)).not.toContain("badge_events");
  expect(built().tables.map((t) => t.name)).toEqual(expect.arrayContaining(NAMES));
});

test("every column the spec says is in the lake, and every spec has its source, keys and widths", () => {
  const db = new Database(built().lake, { readonly: true });
  try {
    for (const t of INSIDER_TABLES) {
      const cols = (db.query(`PRAGMA table_info("${t.name}")`).all() as { name: string }[]).map((c) => c.name);
      expect(cols).toEqual(t.columns.map((c) => c.name));
      expect(t.columns.every((c) => c.width > 0)).toBe(true);
      expect(t.keys.length).toBeGreaterThan(0);
      for (const k of t.keys) expect(cols).toContain(k);
      expect(t.dt).toBe(false);
    }
    expect(Object.fromEntries(INSIDER_TABLES.map((t) => [t.name, t.source]))).toEqual({ badge_events: "badge", data_inventory: "data-inventory", exercise_registry: "exercise-register", file_access: "file-audit" });
    expect(INSIDER_TABLES.map((t) => [t.name, t.partitioned])).toEqual([["badge_events", true], ["data_inventory", false], ["exercise_registry", false], ["file_access", true]]);
  } finally { db.close(); }
});

test("with insider on (and its storylines left out), every table an org build has holds exactly the rows it held without it (the new tables are added, nothing moves)", () => {
  // the insider storylines write rows of the org tables too (a notice, a ticket, archive lines), so the comparison is of the background: the original storylines only
  const originals = [...loadStorylines(SYNTH_STORYLINES_STACK, "stack"), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG, "stack", true)].map((x) => x.id);
  const only = buildSynth(join(base, "only"), { ...P, insider: true }, { only: originals });
  const a = new Database(plain.lake, { readonly: true }), b = new Database(only.lake, { readonly: true });
  try {
    // the archive gains the background's remote sessions from outside addresses (insider only: the sources a storyline's session may share); with those taken out, and the
    // archive's own line numbers (renumbered over the day) set aside, it is the plain build's
    const external = (r: Record<string, unknown>): boolean => Object.values(r).some((v) => typeof v === "string" && /"ipAddress":"(?!10\.)[0-9.]+"/.test(v) && v.includes('"logonType":"10"'));
    const bare = (rows: Record<string, unknown>[]): Record<string, unknown>[] => rows.map(({ id: _id, ...r }) => r);
    for (const t of tablesOf("stack", true)) {
      if (t.name === "wazuh_events" || t.derive?.from === "wazuh_events") { expect(all(b, t.name).filter((r) => external(r as Record<string, unknown>)).length).toBeGreaterThan(t.name === "wazuh_events" ? 0 : -1); expect(bare(all(b, t.name).filter((r) => !external(r as Record<string, unknown>)) as Record<string, unknown>[])).toEqual(bare(all(a, t.name) as Record<string, unknown>[])); }
      else expect(all(b, t.name)).toEqual(all(a, t.name));
    }
    for (const n of NAMES) expect(all(b, n).length).toBeGreaterThan(0);
  } finally { a.close(); b.close(); }
});

test("deterministic: the same parameters give the same lake", () => {
  const first = built();
  const again = buildSynth(join(base, "again"), { ...P, insider: true });
  expect(again.digest).toBe(first.digest);
  expect(first.digest).not.toBe(plain.digest);
});

test("the projected size covers the four tables, and is nothing without insider", () => {
  expect(insiderProjectedBytes({ ...P })).toBe(0);
  expect(insiderProjectedBytes({ ...P, insider: true })).toBeGreaterThan(0);
  expect(projectedBytes({ ...P, insider: true })).toBe(projectedBytes(P) + insiderProjectedBytes({ ...P, insider: true }));
});

test("badge_events: invented people and badges, in and out, honest gaps, no badge for a person who has left or is on leave", () => {
  const db = new Database(built().lake, { readonly: true });
  try {
    const rows = all(db, "badge_events");
    const company = makeCompany({ ...P, insider: true });
    const accounts = new Set(company.users.map((u) => u.account));
    expect(new Set(rows.map((r) => r.direction))).toEqual(new Set(["in", "out"]));
    expect(rows.every((r) => /^B-\d{5}$/.test(String(r.badge_id)))).toBe(true);
    // one badge per account, one account per badge
    const byAcct = new Map<string, Set<string>>(), byBadge = new Map<string, Set<string>>();
    for (const r of rows) { (byAcct.get(String(r.account)) ?? byAcct.set(String(r.account), new Set()).get(String(r.account))!).add(String(r.badge_id)); (byBadge.get(String(r.badge_id)) ?? byBadge.set(String(r.badge_id), new Set()).get(String(r.badge_id))!).add(String(r.account)); }
    expect([...byAcct.values()].every((s) => s.size === 1)).toBe(true);
    expect([...byBadge.values()].every((s) => s.size === 1)).toBe(true);
    // people are the company's; the rest are facilities accounts, never an HR row
    const people = new Set(orgOf(company).members.map((m) => m.account));
    const others = [...byAcct.keys()].filter((a) => !people.has(a));
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((a) => !accounts.has(a))).toBe(true);
    // every site is a real site
    expect(new Set(rows.map((r) => r.site))).toEqual(new Set(company.sites.map((s) => s.id)));
    // honest gaps: some working day of some person has no badge at all
    const seen = new Set(rows.map((r) => `${r.account}|${String(r.ts).slice(0, 10)}`));
    let weekdayGaps = 0;
    for (const m of orgOf(company).members) for (let d = 0; d < P.days; d++) {
      const day = new Date(Date.parse(`${P.start}T00:00:00.000Z`) + d * 86_400_000);
      if (day.getUTCDay() % 6 !== 0 && !seen.has(`${m.account}|${day.toISOString().slice(0, 10)}`)) weekdayGaps++;
    }
    expect(weekdayGaps).toBeGreaterThan(0);
    // a person who left has no badge after their last day (their end date), a person on leave none in the leave: read from the lake's own HR tables
    const hrPeople = all(db, "org_people"), events = all(db, "hr_events");
    const left = hrPeople.filter((x) => x.status === "left" && x.end_date !== null);
    expect(left.length).toBeGreaterThan(0);
    for (const x of left) expect(rows.filter((r) => r.account === x.account && String(r.ts).slice(0, 10) > String(x.end_date)).length).toBe(0);
    const away = events.filter((e) => e.kind === "leave-of-absence");
    expect(away.length).toBeGreaterThan(0);
    for (const e of away) {
      const back = events.find((x) => x.account === e.account && x.kind === "return" && String(x.effective_at) > String(e.effective_at));
      const from = String(e.effective_at).slice(0, 10), to = back === undefined ? "9999" : String(back.effective_at).slice(0, 10);
      expect(rows.filter((r) => r.account === e.account && String(r.ts).slice(0, 10) >= from && String(r.ts).slice(0, 10) < to).length).toBe(0);
    }
  } finally { db.close(); }
});

test("file_access: shares of the company's units, labels, bytes and counts in range, every action with its destination", () => {
  const db = new Database(built().lake, { readonly: true });
  try {
    const rows = all(db, "file_access");
    for (const [col, vals] of Object.entries(INSIDER_VALUES)) {
      const [table, c] = col.split(".");
      if (table !== "file_access") continue;
      expect(new Set(rows.map((r) => String(r[c!])))).toEqual(new Set(vals));
    }
    expect(rows.every((r) => Number.isSafeInteger(r.bytes) && (r.bytes as number) >= 0 && Number.isSafeInteger(r.record_count) && (r.record_count as number) >= 0)).toBe(true);
    const dest: Record<string, Set<string>> = {};
    for (const r of rows) (dest[String(r.action)] ??= new Set()).add(String(r.dest_class));
    expect([...dest.usb_write!]).toEqual(["removable"]);
    expect([...dest.upload!]).toEqual(["external"]);
    expect([...dest.read!]).toEqual(["internal"]);
    expect(dest.copy!.size).toBe(3);
    // every share a row names is in the inventory
    const inv = new Set(all(db, "data_inventory").map((r) => String(r.share)));
    expect([...new Set(rows.map((r) => String(r.share)))].filter((s) => !inv.has(s))).toEqual([]);
  } finally { db.close(); }
});

test("data_inventory: a few dozen stores at most, personal data marked with its categories and a record count", () => {
  const db = new Database(built().lake, { readonly: true });
  try {
    const rows = all(db, "data_inventory");
    expect(rows.length).toBeLessThanOrEqual(200);
    expect(new Set(rows.map((r) => r.data_class))).toEqual(new Set(INSIDER_VALUES["data_inventory.data_class"]));
    for (const r of rows) {
      expect(Number.isSafeInteger(r.record_count) && (r.record_count as number) >= 0).toBe(true);
      if (r.data_class === "personal") { expect(String(r.pii_categories).length).toBeGreaterThan(0); expect(r.record_count as number).toBeGreaterThan(0); }
    }
    expect(new Set(rows.map((r) => `${r.store}|${r.share}`)).size).toBe(rows.length);
    const owners = new Set(orgOf(makeCompany(P)).units.flatMap((u) => u.teams.map((t) => t.id)));
    expect(rows.every((r) => owners.has(String(r.owner_team)) || r.owner_team === "team-company")).toBe(true);
  } finally { db.close(); }
});

test("exercise_registry: several background exercises of its own, every address in a documentation range, windows ordered", () => {
  const db = new Database(built().lake, { readonly: true });
  try {
    const rows = all(db, "exercise_registry");
    expect(rows.length).toBeGreaterThanOrEqual(6);
    expect(rows.length).toBeLessThanOrEqual(8);
    expect(new Set(rows.map((r) => r.exercise_id)).size).toBe(rows.length);
    for (const r of rows) {
      expect(Date.parse(String(r.window_from))).toBeLessThan(Date.parse(String(r.window_to)));
      for (const s of String(r.source_ranges).split(",")) expect(s).toMatch(DOC);
      expect(String(r.hosts).split(",").length).toBeGreaterThan(0);
      expect(String(r.accounts).split(",").length).toBeGreaterThan(0);
    }
    // the windows differ, and the hosts they cover are not one host
    expect(new Set(rows.map((r) => r.window_from)).size).toBe(rows.length);
    expect(new Set(rows.flatMap((r) => String(r.hosts).split(","))).size).toBeGreaterThan(3);
    for (const k of INSIDER_VALUES["exercise_registry.kind"]!) expect(rows.filter((r) => r.kind === k).length).toBeGreaterThanOrEqual(3);
  } finally { db.close(); }
});

test("an invented person only: no name is a real one (every name and account is the company's or a facilities account)", () => {
  const company = makeCompany({ ...P, insider: true });
  const rows = Array.from({ length: P.days }, (_, d) => noiseRows(INSIDER_TABLES.find((t) => t.name === "badge_events")!, d, company)).flat();
  const known = new Set(company.users.map((u) => u.account));
  const facilities = [...new Set(rows.map((r) => String(r.account)))].filter((a) => !known.has(a));
  expect(facilities.every((a) => /^[a-z]\.[a-z]+$/.test(a) && (a.endsWith("cleaning") || a.endsWith("maintenance")))).toBe(true);
});

test("the listed share names are the org model's units' three shares and the company's three", async () => {
  const { UNITS } = await import("../../../src/synth/org/model");
  const { SHARES, UNIT_SHARE_KINDS, COMPANY_SHARES } = await import("../../../src/synth/insider/tables");
  expect([...SHARES]).toEqual([...UNITS.flatMap((u) => UNIT_SHARE_KINDS.map((k) => `${u}-${k}`)), ...COMPANY_SHARES]);
});

test("an insider build with variants builds, and its insider tables hold rows", () => {
  const b = buildSynth(join(base, "variants"), { ...P, variants: 2, insider: true });
  for (const n of NAMES) expect(b.tables.find((t) => t.name === n)!.rows).toBeGreaterThan(0);
});
