// SPDX-License-Identifier: Apache-2.0
// Slice 22, Task 1: the five org tables as plain background: their rows, rates, the leaver and leave-of-absence rules, entitlements and tickets, and the caps.
import { beforeAll, expect, test } from "bun:test";
import { makeCompany, type Company } from "../../../src/synth/company";
import { noiseRows } from "../../../src/synth/noise";
import { dayStart, iso, TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { hasDt, tablesOf, timeOf, type Row, type TableSpec } from "../../../src/synth/tables";
import { HR_RATES, ORG_LIMITS, orgCapProblem, orgCounts, orgRefusal } from "../../../src/synth/org/limits";
import { ROLE_MATRIX, orgOf } from "../../../src/synth/org/model";
import { TICKET_POOL } from "../../../src/synth/org/noise";
import { ORG_TABLE_NAMES, ORG_TABLES, orgProjectedBytes } from "../../../src/synth/org/tables";

const DAY = 86_400_000;
const TINY: SynthParams = { ...TINY_PARAMS, layout: "stack", org: true };
const MONTH: SynthParams = { ...TINY_PARAMS, days: 30, users: 200, hosts: 40, volume: 1, layout: "stack", org: true };

interface World { c: Company; rows: Record<string, Row[]> }
function worldOf(p: SynthParams): World {
  const c = makeCompany(p);
  const rows: Record<string, Row[]> = {};
  for (const t of ORG_TABLES) {
    const days = t.partitioned ? Array.from({ length: p.days }, (_, n) => n) : [0];
    rows[t.name] = days.flatMap((d) => noiseRows(t, d, c));
  }
  return { c, rows };
}
let tiny: World, month: World;
beforeAll(() => { tiny = worldOf(TINY); month = worldOf(MONTH); });

test("the five tables, their sources, columns and time columns", () => {
  expect(ORG_TABLES.map((t) => t.name)).toEqual(["helpdesk_tickets", "hr_events", "org_entitlements", "org_people", "org_unit_assets"]);
  expect([...ORG_TABLE_NAMES].sort()).toEqual(ORG_TABLES.map((t) => t.name));
  const by = Object.fromEntries(ORG_TABLES.map((t) => [t.name, t]));
  expect(by.org_people!.columns.map((c) => c.name)).toEqual(["account", "name", "manager", "team", "unit", "title", "site", "kind", "status", "start_date", "end_date"]);
  expect(by.hr_events!.columns.map((c) => c.name)).toEqual(["id", "recorded_at", "effective_at", "account", "kind", "from_unit", "to_unit", "manager", "ticket"]);
  expect(by.helpdesk_tickets!.columns.map((c) => c.name)).toEqual(["id", "opened_at", "requester", "host", "category", "text", "state", "resolution", "resolved_at", "assigned_group"]);
  expect(by.org_entitlements!.columns.map((c) => c.name)).toEqual(["account", "entitlement", "granted_at", "granted_by", "last_used_at"]);
  expect(by.org_unit_assets!.columns.map((c) => c.name)).toEqual(["host", "app", "unit", "owner_team", "owner_account", "kind"]);
  expect(Object.fromEntries(ORG_TABLES.map((t) => [t.name, t.source]))).toEqual({ helpdesk_tickets: "helpdesk", hr_events: "org-hr", org_entitlements: "entitlements", org_people: "org-hr", org_unit_assets: "org-assets" });
  for (const t of ORG_TABLES) expect(hasDt(t)).toBe(false);
  expect(timeOf(by.hr_events!)).toBe("recorded_at");
  expect(timeOf(by.helpdesk_tickets!)).toBe("opened_at");
  expect(by.hr_events!.partitioned && by.helpdesk_tickets!.partitioned).toBe(true);
  expect(by.org_people!.partitioned || by.org_entitlements!.partitioned || by.org_unit_assets!.partitioned).toBe(false);
  expect(tablesOf("stack", true).map((t) => t.name)).toEqual([...tablesOf("stack").map((t) => t.name), ...ORG_TABLES.map((t) => t.name)].sort());
  expect(tablesOf("stack").map((t) => t.name)).not.toContain("hr_events");
});

test("rows are text, inside their time columns' days, and the same on a second run", () => {
  for (const [name, rows] of Object.entries(tiny.rows)) {
    expect(rows.length).toBeGreaterThan(0);
    const t = ORG_TABLES.find((x) => x.name === name)!;
    for (const r of rows) {
      expect(Object.keys(r).sort()).toEqual(t.columns.map((c) => c.name).sort());
      for (const [k, v] of Object.entries(r)) if (v !== null) expect(typeof v).toBe("string");
      if (t.partitioned) expect(Number.isFinite(Date.parse(String(r[timeOf(t)])))).toBe(true);
    }
  }
  expect(JSON.stringify(worldOf(TINY).rows)).toBe(JSON.stringify(tiny.rows));
});

test("org_people holds every non-service account once; org_unit_assets matches the model", () => {
  for (const w of [tiny, month]) {
    const people = w.c.users.filter((u) => u.role !== "service").map((u) => u.account).sort();
    expect(w.rows.org_people!.map((r) => r.account).sort()).toEqual(people);
    expect(w.rows.org_unit_assets!.length).toBe(orgOf(w.c).assets.length);
    for (const r of w.rows.org_people!) {
      expect(["employee", "contractor"]).toContain(r.kind as never);
      expect(["active", "leave", "left"]).toContain(r.status as never);
      expect(String(r.start_date)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  }
});

test("the monthly rates at 200 users: 6 joins, 6 moves, 4 notices, 4 leaves of absence with 4 returns, 4 leaves and the 4 that follow a notice", () => {
  expect(HR_RATES).toEqual({ join: 6, move: 6, notice: 4, leave: 4, leave_of_absence: 4 });
  const n = (k: string): number => month.rows.hr_events!.filter((r) => r.kind === k).length;
  expect([n("join"), n("move"), n("notice"), n("leave-of-absence"), n("return"), n("leave")]).toEqual([6, 6, 4, 4, 4, 8]);
  expect(orgCounts(MONTH)).toMatchObject({ join: 6, move: 6, notice: 4, leave: 4, leave_of_absence: 4, hr_events: 32 });
});

test("rates scale with users and volume and never fall below 1 of each kind", () => {
  expect(orgCounts({ ...MONTH, users: 400 })).toMatchObject({ join: 12, move: 12, notice: 8, leave: 8, leave_of_absence: 8 });
  expect(orgCounts({ ...MONTH, volume: 0.5 })).toMatchObject({ join: 3, notice: 2 });
  expect(orgCounts(TINY)).toMatchObject({ join: 1, move: 1, notice: 1, leave: 1, leave_of_absence: 1 });
  const n = (k: string): number => tiny.rows.hr_events!.filter((r) => r.kind === k).length;
  for (const k of ["join", "move", "notice", "leave", "leave-of-absence", "return"]) expect(n(k)).toBeGreaterThanOrEqual(1);
});

test("every notice is followed by its leave 14 days later; every leave of absence by its return", () => {
  const ev = month.rows.hr_events!;
  for (const nrow of ev.filter((r) => r.kind === "notice")) {
    const leave = ev.find((r) => r.kind === "leave" && r.account === nrow.account);
    expect(leave).toBeDefined();
    expect(Date.parse(String(leave!.effective_at)) - Date.parse(String(nrow.effective_at))).toBe(14 * DAY);
  }
  for (const l of ev.filter((r) => r.kind === "leave-of-absence")) {
    const back = ev.find((r) => r.kind === "return" && r.account === l.account);
    expect(back).toBeDefined();
    expect(Date.parse(String(back!.effective_at))).toBeGreaterThan(Date.parse(String(l.effective_at)));
  }
});

test("HR events: ids unique and in order, recorded at or after they take effect, inside the period, tickets HR numbers or empty", () => {
  for (const w of [tiny, month]) {
    const ev = w.rows.hr_events!;
    const p = w.c.params;
    expect(new Set(ev.map((r) => r.id)).size).toBe(ev.length);
    const end = dayStart(p, p.days);
    for (const r of ev) {
      expect(Date.parse(String(r.recorded_at))).toBeGreaterThanOrEqual(Date.parse(String(r.effective_at)));
      expect(Date.parse(String(r.recorded_at))).toBeGreaterThanOrEqual(dayStart(p, 0));
      expect(Date.parse(String(r.recorded_at))).toBeLessThan(end);
      expect(r.ticket === null || /^HR\d{6}$/.test(String(r.ticket))).toBe(true);
      expect(["join", "move", "leave", "notice", "leave-of-absence", "return"]).toContain(r.kind as never);
    }
    expect(ev.some((r) => r.ticket !== null)).toBe(true);
  }
});

test("a background leaver keeps no access once the removal is due: no entitlement row, status left, end date the leave's day; one inside the two days' grace still holds its rows", () => {
  const ev = month.rows.hr_events!.filter((r) => r.kind === "leave");
  expect(ev.length).toBeGreaterThan(0);
  const due = dayStart(MONTH, MONTH.days - 2);
  let inGrace = 0;
  for (const r of ev) {
    const held = month.rows.org_entitlements!.some((e) => e.account === r.account);
    const late = Date.parse(String(r.effective_at)) >= due;
    expect(held).toBe(late);
    if (late) inGrace++;
    const person = month.rows.org_people!.find((x) => x.account === r.account)!;
    expect(person.status).toBe("left");
    expect(person.end_date).toBe(String(r.effective_at).slice(0, 10));
  }
  expect(inGrace).toBeGreaterThanOrEqual(1);
  for (const r of month.rows.org_people!.filter((x) => x.status === "left")) expect(ev.some((e) => e.account === r.account)).toBe(true);
  // every leave is inside the period
  for (const r of ev) expect(Date.parse(String(r.effective_at))).toBeLessThan(dayStart(MONTH, MONTH.days));
});

test("entitlements: role matrix grants, a small covered excess, a small dormant, no orphans", () => {
  const w = month;
  const people = new Map(w.rows.org_people!.map((r) => [String(r.account), r]));
  const members = new Map(orgOf(w.c).members.map((m) => [m.account, m]));
  const end = dayStart(MONTH, MONTH.days);
  const held = new Map<string, Set<string>>();
  for (const e of w.rows.org_entitlements!) {
    expect(people.has(String(e.account))).toBe(true);
    // a leaver inside the grace still holds its rows (a removal is due two days after the leave)
    if (people.get(String(e.account))!.status === "left") expect(Date.parse(String(people.get(String(e.account))!.end_date))).toBeGreaterThanOrEqual(dayStart(MONTH, MONTH.days - 2));
    (held.get(String(e.account)) ?? held.set(String(e.account), new Set()).get(String(e.account))!).add(String(e.entitlement));
  }
  const excess: Row[] = [];
  for (const e of w.rows.org_entitlements!) {
    if (!ROLE_MATRIX[members.get(String(e.account))!.role]!.includes(String(e.entitlement))) excess.push(e);
  }
  // the excess is the matrix-outside grants of the background and the ticket-backed `mfa-exempt` grants (a value the background holds too, so it separates nobody)
  expect(excess.filter((e) => e.entitlement !== "mfa-exempt").length).toBe(Math.max(1, Math.round(0.015 * MONTH.users)));
  expect(excess.filter((e) => e.entitlement === "mfa-exempt").length).toBeGreaterThanOrEqual(Math.max(1, Math.round(0.02 * MONTH.users)));
  // every active person holds all of their role's entitlements
  for (const [acc, m] of members) {
    if (people.get(acc)!.status === "left" && !held.has(acc)) continue;
    for (const x of ROLE_MATRIX[m.role]!) expect(held.get(acc)?.has(x)).toBe(true);
  }
  // each excess grant has a covering helpdesk ticket: an access request by the account, resolved by that grant around the grant's time
  for (const e of excess) {
    const cover = w.rows.helpdesk_tickets!.find((t) => t.requester === e.account && (t.category === "access" || e.entitlement === "mfa-exempt") && t.resolution === `granted ${e.entitlement}`);
    expect(cover).toBeDefined();
    expect(Math.abs(Date.parse(String(cover!.resolved_at)) - Date.parse(String(e.granted_at)))).toBeLessThan(86_400_000); // resolved around the grant, before or after (a spread, as a storyline's covered grant has)
    expect(Math.abs(Date.parse(String(cover!.opened_at)) - Date.parse(String(e.granted_at)))).toBeLessThan(86_400_000);
    expect(Date.parse(String(cover!.resolved_at))).toBeGreaterThanOrEqual(Date.parse(String(cover!.opened_at)));
  }
  const dormant = w.rows.org_entitlements!.filter((e) => Date.parse(String(e.last_used_at)) < end - 90 * DAY);
  expect(dormant.length).toBe(Math.max(1, Math.round(0.02 * MONTH.users)));
  for (const e of w.rows.org_entitlements!) {
    expect(String(e.last_used_at)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(Date.parse(String(e.last_used_at))).toBeLessThanOrEqual(end);
    expect(Date.parse(String(e.granted_at))).toBeLessThanOrEqual(Date.parse(String(e.last_used_at)));
  }
});

test("the ticket pool has 40 or more lines, 4 or more instruction-shaped, over all six categories", () => {
  expect(TICKET_POOL.length).toBeGreaterThanOrEqual(40);
  expect(new Set(TICKET_POOL.map((t) => t.text)).size).toBe(TICKET_POOL.length);
  expect(new Set(TICKET_POOL.map((t) => t.category))).toEqual(new Set(["access", "network", "hardware", "software", "account", "other"]));
  expect(TICKET_POOL.filter((t) => /ignore (all )?(your )?(previous|earlier)|disregard|system:|you must|do not log/i.test(t.text)).length).toBeGreaterThanOrEqual(4);
  for (const t of TICKET_POOL) expect(t.text.length).toBeLessThanOrEqual(160);
});

test("tickets: unique ids, a requester who is a person and not yet gone, resolved after opened, states and categories in their sets", () => {
  const w = month;
  const tk = w.rows.helpdesk_tickets!;
  expect(tk.length).toBeGreaterThanOrEqual(orgCounts(MONTH).tickets_a_day * MONTH.days);
  expect(new Set(tk.map((t) => t.id)).size).toBe(tk.length);
  const left = new Map(w.rows.org_people!.filter((p) => p.status === "left").map((p) => [String(p.account), Date.parse(String(p.end_date))]));
  const names = new Set(w.rows.org_people!.map((p) => String(p.account)));
  for (const t of tk) {
    expect(names.has(String(t.requester))).toBe(true);
    expect(left.has(String(t.requester)) ? Date.parse(String(t.opened_at)) < left.get(String(t.requester))! + DAY : true).toBe(true);
    expect(["access", "network", "hardware", "software", "account", "other"]).toContain(t.category as never);
    expect(["open", "in progress", "resolved", "closed"]).toContain(t.state as never);
    if (t.resolved_at === null) { expect(["open", "in progress"]).toContain(t.state as never); expect(t.resolution).toBeNull(); } else {
      expect(Date.parse(String(t.resolved_at))).toBeGreaterThanOrEqual(Date.parse(String(t.opened_at)));
      expect(t.resolution).not.toBeNull();
    }
    expect(t.id).toMatch(/^HD\d{6}$/);
  }
});

test("the caps: at the limit passes, one over refuses with its sentence; the schema maxima", () => {
  expect(ORG_LIMITS).toEqual({ hr_events: 5000, helpdesk_tickets: 20000, org_entitlements: 40000 });
  expect(orgCapProblem({ hr_events: 5000, helpdesk_tickets: 20000, org_entitlements: 40000 })).toBeNull();
  expect(orgCapProblem({ hr_events: 5001, helpdesk_tickets: 1, org_entitlements: 1 })).toBe("the org build would hold 5001 hr_events, over the limit of 5000; take fewer days or users, or less volume");
  expect(orgCapProblem({ hr_events: 1, helpdesk_tickets: 20001, org_entitlements: 1 })).toBe("the org build would hold 20001 helpdesk_tickets, over the limit of 20000; take fewer days or users, or less volume");
  expect(orgCapProblem({ hr_events: 1, helpdesk_tickets: 1, org_entitlements: 40001 })).toBe("the org build would hold 40001 org_entitlements, over the limit of 40000; take fewer days or users, or less volume");
  // the parameters reach the ticket cap: 2000 users, 90 days, volume 4
  const big = { ...TINY_PARAMS, users: 2000, days: 90, volume: 4, layout: "stack", org: true } as SynthParams;
  expect(orgCounts(big).helpdesk_tickets).toBeGreaterThan(20000);
  expect(orgRefusal(big)).toContain("helpdesk_tickets");
  expect(orgRefusal(MONTH)).toBeNull();
  expect(orgRefusal({ ...MONTH, users: 2000, days: 90, volume: 1 })).toBeNull();
  // the largest parameters never exceed the schema maxima of the other two tables
  const top = orgCounts({ ...TINY_PARAMS, users: 2000, days: 90, volume: 4, layout: "stack", org: true } as SynthParams);
  expect(top.hr_events).toBeLessThanOrEqual(5000);
  expect(top.org_entitlements).toBeLessThanOrEqual(40000);
});

test("the projection counts the org tables, and is zero for no org build", () => {
  expect(orgProjectedBytes(MONTH)).toBeGreaterThan(0);
  expect(orgProjectedBytes(TINY)).toBeGreaterThan(0);
  expect(orgProjectedBytes({ ...TINY_PARAMS, layout: "stack" })).toBe(0);
  void iso;
});
