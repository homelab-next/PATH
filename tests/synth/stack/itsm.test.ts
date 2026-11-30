// SPDX-License-Identifier: Apache-2.0
// The modelled ITSM source of the stack (slice 18): change requests (a night's server patching every day, and a change covering
// every row of a queue line that a change authorises) and a CMDB of every host and infrastructure agent with its criticality.
// The two tables' shapes; background changes a day by the formula; numbers by time over the period; the covering changes;
// the CMDB by role; the same rows on two builds; a build without the queue has no covering change. TINY is built once.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, type Json } from "../../../src/base/canonical";
import { buildSynth } from "../../../src/synth/build";
import { makeCompany, type Company } from "../../../src/synth/company";
import { buildLake } from "../../../src/synth/lake";
import { dayStart, iso, TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK } from "../../../src/synth/paths";
import { loadStorylines, placeStorylines } from "../../../src/synth/storyline";
import { tablesOf, type Row } from "../../../src/synth/tables";
import {
  backgroundChanges, backgroundChangesADay, changeNumbering, changeRows, CHANGE_PENDING, cmdbRows, coveringChanges, CRITICALITY, firstChangeNumber,
} from "../../../src/synth/stack/itsm";
import { worldOf } from "../../../src/synth/stack/noise";
import { leaveOutQueue, QUEUE_LINES, queueLineRows } from "../../../src/synth/stack/queue-noise";
import { serverRole } from "../../../src/synth/stack/world";

const TINY: SynthParams = { ...TINY_PARAMS, layout: "stack" };
const SIX: SynthParams = { ...TINY_PARAMS, layout: "stack", days: 6, hosts: 40, volume: 0.1 };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const STACK = tablesOf("stack");
const CHANGE = STACK.find((t) => t.name === "itsm_change_request")!;
const CMDB = STACK.find((t) => t.name === "itsm_cmdb_ci")!;

let dir: string;
let db: Database;
let company: Company;
let renamed: { old_name: string; new_name: string };
const all = (sql: string): Record<string, Json>[] => db.query(sql).all() as Record<string, Json>[];
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pivot-itsm-"));
  const b = buildSynth(join(dir, "synth"), TINY);
  db = new Database(b.lake, { readonly: true });
  company = makeCompany(TINY);
  const mess = JSON.parse(readFileSync(join(b.truth, "mess.json"), "utf8")) as { record: { rule: string; detail: Record<string, Json> }[] };
  const r = mess.record.find((x) => x.rule === "rename")!.detail;
  renamed = { old_name: String(r.old_name), new_name: String(r.new_name) };
});
afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const cols = (s: string) => s.split(",").map((x) => x.trim()).map((x) => {
  const [name, w] = x.split(" ") as [string, string];
  return { name, sql: w.startsWith("I") ? "INTEGER" : "TEXT", width: Number(w.slice(1)) };
});

test("tablesOf(stack) has fifteen tables in name order; the two ITSM tables have the global constraints' columns, keys and time", () => {
  expect(STACK.length).toBe(15);
  expect(STACK.map((t) => t.name)).toEqual([...STACK.map((t) => t.name)].sort());
  expect(CHANGE).toMatchObject({ source: "itsm", partitioned: true, time: "opened_at", dt: false, keys: ["number", "cmdb_ci", "requested_by"] });
  expect(CHANGE.columns).toEqual(cols("opened_at T24, number T10, type T9, state T12, approval T12, short_description T80, requested_by T16, assigned_to T16, cmdb_ci T14, start_date T24, end_date T24, closed_at T24") as never);
  expect(CHANGE.derive).toBeUndefined();
  expect(CMDB).toMatchObject({ source: "itsm", partitioned: false, dt: false, keys: ["name", "ip_address", "mac_address"] });
  expect(CMDB.time).toBeUndefined();
  expect(CMDB.columns).toEqual(cols("name T14, ip_address T15, mac_address T17, sys_class_name T24, business_criticality T20, used_for T12, support_group T24, owned_by T16, install_status T12, u_internet_facing I1, u_data_class T12") as never);
  expect(CHANGE.per_day(TINY)).toBeGreaterThanOrEqual(1);
  expect(CMDB.per_day(TINY)).toBe(worldOf(company).agents.length);
});

test("background changes: max(1, round(0.004 x hosts x volume)) a day, a night's server patching, standard and approved, an administrator requesting and another assigned", () => {
  for (const p of [TINY, SIX, { ...SIX, hosts: 400, volume: 1 }]) {
    const c = makeCompany(p);
    const w = worldOf(c);
    const n = Math.max(1, Math.round(0.004 * w.hosts.length * p.volume));
    expect(backgroundChangesADay(c)).toBe(n);
    const admins = new Set(c.users.filter((u) => u.role === "admin").map((u) => u.account));
    const servers = new Set(w.hosts.filter((h) => h.role === "server").map((h) => h.name));
    for (let d = 0; d < p.days; d++) {
      const changes = backgroundChanges(c, d);
      expect(changes.length).toBe(n);
      for (const ch of changes) {
        expect(ch.rows.length).toBeGreaterThanOrEqual(1);
        const one = ch.rows[0]!;
        // the rows of one change differ only in the CI
        for (const r of ch.rows) expect({ ...r, cmdb_ci: "" }).toEqual({ ...one, cmdb_ci: "" });
        expect(new Set(ch.rows.map((r) => r.cmdb_ci)).size).toBe(ch.rows.length);
        for (const r of ch.rows) expect(servers.has(String(r.cmdb_ci))).toBe(true);
        expect(String(one.number).startsWith(CHANGE_PENDING)).toBe(true);
        expect(String(one.opened_at).slice(0, 10)).toBe(iso(dayStart(p, d)).slice(0, 10));
        expect(one.approval).toBe("approved");
        expect(admins.has(String(one.requested_by))).toBe(true);
        expect(one.assigned_to).not.toBe(one.requested_by);
        const start = Date.parse(String(one.start_date)), end = Date.parse(String(one.end_date)), opened = Date.parse(String(one.opened_at));
        expect(start).toBeLessThan(end);
        // the window is a night's, 01:00 to 05:00 UTC
        const night = Math.floor(start / DAY) * DAY;
        expect(start).toBeGreaterThanOrEqual(night + 1 * HOUR);
        expect(end).toBeLessThanOrEqual(night + 5 * HOUR);
        if (one.type === "emergency") {
          // an emergency change is raised after the work began
          expect(opened).toBeGreaterThan(start);
        } else {
          expect(one.type).toBe("standard");
          expect(opened).toBeLessThan(start);
          // the next night
          expect(night).toBe(Math.floor(opened / DAY) * DAY + DAY);
        }
        const periodEnd = dayStart(p, p.days);
        if (one.closed_at === null) expect(["scheduled", "implement", "review"]).toContain(String(one.state));
        else { expect(one.state).toBe("closed"); expect(Date.parse(String(one.closed_at))).toBeGreaterThan(end); expect(Date.parse(String(one.closed_at))).toBeLessThan(periodEnd); }
      }
    }
  }
});

test("about 5 in 100 background changes are emergency changes", () => {
  const c = makeCompany({ ...TINY, days: 90, hosts: 400, volume: 1 });
  const changes = Array.from({ length: 90 }, (_, d) => backgroundChanges(c, d)).flat();
  const emergency = changes.filter((ch) => ch.rows[0]!.type === "emergency").length;
  expect(changes.length).toBe(180);
  expect(emergency).toBeGreaterThanOrEqual(2);
  expect(emergency).toBeLessThanOrEqual(21);
});

test("the lake's change numbers run from CHG0010001 by (opened_at, canonical row) over the period; one change's rows share its number", () => {
  expect(firstChangeNumber).toBe("CHG0010001");
  const rows = all("SELECT * FROM itsm_change_request ORDER BY opened_at, rowid");
  expect(rows.length).toBeGreaterThan(0);
  const byNumber = new Map<string, Record<string, Json>[]>();
  for (const r of rows) {
    expect(String(r.number)).toMatch(/^CHG\d{7}$/);
    byNumber.set(String(r.number), [...(byNumber.get(String(r.number)) ?? []), r]);
  }
  const numbers = [...byNumber.keys()].sort();
  expect(numbers).toEqual(numbers.map((_, i) => `CHG${String(10001 + i).padStart(7, "0")}`));
  // ordered by each change's first (opened_at, canonical row without its number)
  const keyOf = (xs: Record<string, Json>[]): string => xs.map((r) => `${String(r.opened_at)}|${canonical({ ...r, number: null })}`).sort()[0]!;
  const keys = numbers.map((n) => keyOf(byNumber.get(n)!));
  expect(keys).toEqual([...keys].sort());
  for (const xs of byNumber.values()) for (const r of xs) expect({ ...r, cmdb_ci: "" }).toEqual({ ...xs[0]!, cmdb_ci: "" });
});

test("the numbering transform renumbers the rows a source adds with the background's, by time, and leaves the background alone when nothing is added", () => {
  const c = makeCompany(TINY);
  const days = Array.from({ length: TINY.days }, (_, d) => changeRows(c, d));
  const none = changeNumbering(c, [], []);
  for (let d = 0; d < TINY.days; d++) expect(none.apply(CHANGE, d, days[d]!, c)).toEqual(days[d]!);
  // a source adds one change of two rows on day 1, before every other change of that day
  const opened = iso(dayStart(TINY, 1));
  const extra: Row[] = ["srv-a01", "srv-b01"].map((ci) => ({
    opened_at: opened, number: `${CHANGE_PENDING}test`, type: "standard", state: "closed", approval: "approved", short_description: "A test change",
    requested_by: "a.test", assigned_to: "b.test", cmdb_ci: ci, start_date: opened, end_date: opened, closed_at: opened,
  }));
  const source = { name: "test", rows: (t: { name: string }, d: number): Row[] => (t.name === CHANGE.name && d === 1 ? extra.map((r) => ({ ...r })) : []) };
  const t = changeNumbering(c, [source], []);
  const day0 = t.apply(CHANGE, 0, days[0]!, c);
  expect(day0).toEqual(days[0]!);
  const before = new Set(days[0]!.map((r) => r.number)).size;
  const day1 = t.apply(CHANGE, 1, [...days[1]!, ...extra.map((r) => ({ ...r }))], c);
  const added = day1.filter((r) => r.short_description === "A test change");
  expect(added.map((r) => r.number)).toEqual([`CHG${String(10001 + before).padStart(7, "0")}`, `CHG${String(10001 + before).padStart(7, "0")}`]);
  // every later change moves up by one
  const day2 = t.apply(CHANGE, 2, days[2]!, c);
  const shift = (n: Json): string => `CHG${String(Number(String(n).slice(3)) + 1).padStart(7, "0")}`;
  expect(day2.map((r) => r.number)).toEqual(days[2]!.map((r) => shift(r.number)));
  // another table passes through
  const other = STACK.find((x) => x.name === "honeypot_events")!;
  const rows = [{ a: 1 } as Row];
  expect(t.apply(other, 0, rows, c)).toBe(rows);
});

/** The host a queue line's row is about: its agent, or for a sensor's row the company host of its source address. */
function hostOf(c: Company, row: Row): string {
  const w = worldOf(c);
  if (!w.sensors.some((s) => s.name === row.agent_name)) return String(row.agent_name);
  const data = JSON.parse(String(row.data_json)) as Record<string, Json>;
  const ip = String(data.srcip ?? data.src_ip);
  return w.hosts.find((h) => h.ip === ip)!.name;
}

test("every row of a covered queue line has a change on its host whose window holds it, opened 1 to 3 days before (never before the period)", () => {
  const changes = all("SELECT * FROM itsm_change_request");
  const start = dayStart(TINY, 0);
  let checked = 0;
  for (const l of QUEUE_LINES.filter((x) => x.covered && !x.standing)) {
    for (let d = 0; d < TINY.days; d++) {
      for (const { row } of queueLineRows(company, d).filter((x) => x.line === l.name)) {
        const t = Date.parse(String(row.event_timestamp));
        const host = hostOf(company, row);
        const cover = changes.filter((c) => c.cmdb_ci === host && Date.parse(String(c.start_date)) <= t && t < Date.parse(String(c.end_date)) && c.type === "standard" && c.approval === "approved");
        const fits = cover.filter((c) => {
          const o = Date.parse(String(c.opened_at));
          return o >= start && t - o <= 3 * DAY && (t - o >= DAY || o === start);
        });
        expect({ line: l.name, at: row.event_timestamp, covered: fits.length >= 1 }).toEqual({ line: l.name, at: row.event_timestamp, covered: true });
        checked++;
      }
    }
  }
  expect(checked).toBeGreaterThan(0);
});

test("each standing line has one change for the period, opened on day 0 before its first row, on every host it touches", () => {
  const changes = all("SELECT * FROM itsm_change_request");
  const start = dayStart(TINY, 0), end = dayStart(TINY, TINY.days);
  const found: string[] = [];
  for (const l of QUEUE_LINES.filter((x) => x.standing)) {
    const rows = Array.from({ length: TINY.days }, (_, d) => queueLineRows(company, d).filter((x) => x.line === l.name).map((x) => x.row)).flat();
    if (rows.length === 0) continue;
    const hosts = new Set(rows.map((r) => hostOf(company, r)));
    const first = Math.min(...rows.map((r) => Date.parse(String(r.event_timestamp))));
    const numbers = new Set(changes.filter((c) => Date.parse(String(c.start_date)) <= first && Date.parse(String(c.end_date)) >= end).map((c) => String(c.number)));
    const fit = [...numbers].filter((n) => {
      const xs = changes.filter((c) => c.number === n);
      const o = Date.parse(String(xs[0]!.opened_at));
      return o >= start && o < Math.min(first, start + DAY) && [...hosts].every((h) => xs.some((c) => c.cmdb_ci === h)) && xs.length === hosts.size;
    });
    expect({ line: l.name, changes: fit.length }).toEqual({ line: l.name, changes: 1 });
    found.push(fit[0]!);
  }
  expect(found.length).toBe(2);
  expect(new Set(found).size).toBe(2);
});

test("coveringChanges: one change per row of a covered line that is not standing, one per standing line; none without the queue", () => {
  const c = makeCompany(TINY);
  const covering = coveringChanges(c);
  const rows = (name: string): number => Array.from({ length: TINY.days }, (_, d) => queueLineRows(c, d).filter((x) => x.line === name).length).reduce((s, n) => s + n, 0);
  for (const l of QUEUE_LINES) {
    const n = covering.filter((ch) => ch.line === l.name).length;
    expect({ line: l.name, n }).toEqual({ line: l.name, n: !l.covered ? 0 : l.standing ? (rows(l.name) > 0 ? 1 : 0) : rows(l.name) });
  }
  const q = makeCompany(TINY);
  leaveOutQueue(q);
  expect(coveringChanges(q)).toEqual([]);
});

test("itsm_cmdb_ci: one row per host and infrastructure agent, criticality by role, the DMZ internet-facing, the renamed host under its old name", () => {
  const w = worldOf(company);
  const rows = all("SELECT * FROM itsm_cmdb_ci");
  expect(rows.map((r) => String(r.name)).sort()).toEqual(w.agents.map((a) => a.name).sort());
  expect(rows.some((r) => r.name === renamed.old_name)).toBe(true);
  expect(rows.some((r) => r.name === renamed.new_name)).toBe(false);
  const dmz = new Set([w.dmz.waf.name, w.dmz.web.name, w.dmz.honeypot.name]);
  const level = (r: Record<string, Json>): number => CRITICALITY.indexOf(String(r.business_criticality) as never) + 1;
  expect([...CRITICALITY]).toEqual(["1 - most critical", "2 - somewhat critical", "3 - less critical", "4 - not critical"]);
  for (const a of w.agents) {
    const r = rows.find((x) => x.name === a.name)!;
    expect({ name: a.name, ip: r.ip_address, mac: r.mac_address }).toEqual({ name: a.name, ip: a.ip, mac: a.mac });
    expect(r.install_status).toBe("Installed");
    expect(["restricted", "confidential", "internal", "public"]).toContain(String(r.u_data_class));
    expect(["cmdb_ci_win_server", "cmdb_ci_linux_server", "cmdb_ci_computer", "cmdb_ci_netgear"]).toContain(String(r.sys_class_name));
    expect({ name: a.name, facing: r.u_internet_facing }).toEqual({ name: a.name, facing: dmz.has(a.name) ? 1 : 0 });
    expect(String(r.owned_by)).not.toBe("");
    const host = w.hosts.find((h) => h.name === a.name);
    const role = host === undefined ? null : serverRole(host);
    const allowed = host === undefined ? [2] : host.role === "workstation" ? [3, 4] : ["dc", "db", "file", "bak"].includes(role ?? "") ? [1, 2] : [2, 3];
    expect({ name: a.name, level: allowed.includes(level(r)) }).toEqual({ name: a.name, level: true });
    if (host?.role === "workstation") expect(r.sys_class_name).toBe("cmdb_ci_computer");
    if (a.platform === "windows" && host?.role === "server") expect(r.sys_class_name).toBe("cmdb_ci_win_server");
  }
  expect(cmdbRows(company)).toEqual(cmdbRows(makeCompany(TINY)));
});

test("two builds give the same ITSM rows: the lake's are the pure functions' of a fresh company and the storylines' changes, numbered together", () => {
  const c = makeCompany(TINY);
  const unnumbered = (r: Record<string, Json>): string => canonical({ ...r, number: null });
  const lake = all("SELECT * FROM itsm_change_request ORDER BY rowid");
  const story = placeStorylines(loadStorylines(SYNTH_STORYLINES_STACK, "stack"), makeCompany(TINY)).placed.flatMap((pl) => pl.rows.get("itsm_change_request") ?? []);
  expect(story.length).toBeGreaterThan(0);
  const pure = Array.from({ length: TINY.days }, (_, d) => changeRows(c, d)).flat();
  expect(lake.map(unnumbered).sort()).toEqual([...pure, ...story].map((r) => unnumbered(r as Record<string, Json>)).sort());
  // with no storyline change, the background's numbers are the lake's; the storylines' changes take their places in the series
  expect(new Set(lake.map((r) => String(r.number))).size).toBe(new Set(pure.map((r) => String(r.number))).size + new Set(story.map((r) => String(r.number))).size);
  const cmdb = all("SELECT * FROM itsm_cmdb_ci").map((r) => canonical(r)).sort();
  expect(cmdb).toEqual(cmdbRows(c).map((r) => canonical(r as Record<string, Json>)).sort());
});

test("a lake built without the queue has the background changes and no covering change", () => {
  const d = mkdtempSync(join(tmpdir(), "pivot-itsm-noqueue-"));
  try {
    const c = makeCompany(TINY);
    leaveOutQueue(c);
    const file = join(d, "lake.sqlite");
    buildLake(file, c);
    const x = new Database(file, { readonly: true });
    try {
      const numbers = (x.query("SELECT DISTINCT number FROM itsm_change_request").all() as { number: string }[]).length;
      expect(numbers).toBe(backgroundChangesADay(c) * TINY.days);
    } finally { x.close(); }
  } finally { rmSync(d, { recursive: true, force: true }); }
});
