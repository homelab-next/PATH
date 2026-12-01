// SPDX-License-Identifier: Apache-2.0
// Slice 22, Task 2: the tells over the org storylines, written BEFORE them. A 30-day org company has every storyline placed with the stack's eleven; then, for each:
// (a) no id, label or verdict word in any analyst-visible value (an org table row, an archive line, a public task); (b) the queue rules its alerts carry are rules the
// background fires too, and a pair shares them; (c) its rows per table sit inside the background's range, and twins are within a stated tolerance of each other;
// (d) a ticket's text is one of the pool's templates; (e) a case type has one task template; (f) ticket ids run in one sequence with the background's, by time;
// (g) background leavers hold entitlement rows too (inside their grace), so a leaver with rows is not a mark; (h) a background leaver's accounts sign in after the
// leave date, so a sign-in after leaving separates nobody.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../../src/synth/build";
import { makeCompany, type Company } from "../../../src/synth/company";
import { noiseRows } from "../../../src/synth/noise";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK, SYNTH_STORYLINES_STACK_ORG } from "../../../src/synth/paths";
import { loadStorylines, placeStorylines, type Placed } from "../../../src/synth/storyline";
import { planOf, TICKET_POOL } from "../../../src/synth/org/noise";
import { ORG_TABLES } from "../../../src/synth/org/tables";
import { QUEUE_LINES, TOPUP_RULES } from "../../../src/synth/stack/queue-noise";
import { tablesOf, type Row } from "../../../src/synth/tables";
import { TELLS } from "../../helpers/org-tells";
import { ORG_IDS, PAIRS } from "../../helpers/org-ids";

const P: SynthParams = { ...TINY_PARAMS, days: 30, users: 200, hosts: 150, sites: 3, volume: 0.25, layout: "stack", org: true };
/** Twins differ in their total rows by at most this share of the larger, or this many rows. */
const TOLERANCE = { share: 0.25, rows: 3 };
const ORG_TABLE_NAMES = new Set(ORG_TABLES.map((t) => t.name));

let company: Company;
let placed: Placed[];
let leftOut: { id: string; why: string }[];
let org: Placed[];
const rowsOf = (pl: Placed, table: string): Row[] => pl.rows.get(table) ?? [];
const totalRows = (pl: Placed): number => [...pl.rows.values()].reduce((n, r) => n + r.length, 0);
const byId = (id: string): Placed => org.find((p) => p.storyline.id === id)!;
const strings = (r: Row): string[] => Object.entries(r).map(([k, v]) => `${k}=${String(v)}`);

beforeAll(() => {
  company = makeCompany(P);
  const stories = [...loadStorylines(SYNTH_STORYLINES_STACK, "stack"), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG, "stack", true)];
  const r = placeStorylines(stories, company);
  placed = r.placed; leftOut = r.left_out;
  org = placed.filter((p) => ORG_IDS.includes(p.storyline.id));
});

test("every org storyline is placed in a 30-day org company, none left out", () => {
  expect(org.map((p) => p.storyline.id).sort()).toEqual(ORG_IDS);
  expect(leftOut).toEqual([]);
  expect(placed.length).toBe(11 + ORG_IDS.length);
});

test("(a) no id, label or verdict word in an org table row, an archive line or a public task", () => {
  for (const pl of org) {
    for (const [table, rows] of pl.rows) for (const r of rows) for (const s of strings(r)) expect(`${pl.storyline.id}:${table}:${s}`.slice(pl.storyline.id.length + 1)).not.toMatch(TELLS);
    const t = pl.truth.task;
    for (const s of [t.title, t.question, t.want, ...t.seed_route, ...t.starting.flatMap((x) => [x.type, x.value])]) expect(s).not.toMatch(TELLS);
  }
});

test("(b) the queue rules of an org storyline are rules the background fires; a pair shares them", () => {
  const background = new Set([...QUEUE_LINES.map((l) => l.rule), ...TOPUP_RULES]);
  const rules = (pl: Placed): Set<string> => new Set(rowsOf(pl, "wazuh_events").filter((r) => Number(r.rule_level) >= 8).map((r) => String(r.rule_id)));
  let withQueue = 0;
  for (const pl of org) { const rs = rules(pl); if (rs.size > 0) withQueue++; for (const r of rs) expect(background.has(r)).toBe(true); }
  expect(withQueue).toBeGreaterThanOrEqual(3);
  for (const [a, b] of PAIRS) { const x = rules(byId(a)), y = rules(byId(b)); if (x.size > 0 && y.size > 0) expect([...x].sort()).toEqual([...y].sort()); }
});

test("(c) each storyline's rows sit inside the background's range; twins are within the tolerance of each other", () => {
  expect(org.length).toBe(ORG_IDS.length);
  const per = (rows: Row[], time: string): number => Math.max(0, ...Object.values(rows.reduce<Record<string, number>>((m, r) => { const d = String(r[time]).slice(0, 10); m[d] = (m[d] ?? 0) + 1; return m; }, {})));
  const day = (name: string, time: string): number => per(Array.from({ length: P.days }, (_, d) => noiseRows(ORG_TABLES.find((t) => t.name === name)!, d, company)).flat(), time);
  const limit = { hr_events: day("hr_events", "recorded_at"), helpdesk_tickets: day("helpdesk_tickets", "opened_at") };
  for (const pl of org) {
    expect(per(rowsOf(pl, "hr_events"), "recorded_at")).toBeLessThanOrEqual(Math.max(2, limit.hr_events));
    expect(per(rowsOf(pl, "helpdesk_tickets"), "opened_at")).toBeLessThanOrEqual(Math.max(3, limit.helpdesk_tickets));
    const grants = new Map<string, number>();
    for (const r of rowsOf(pl, "org_entitlements")) grants.set(String(r.account), (grants.get(String(r.account)) ?? 0) + 1);
    for (const n of grants.values()) expect(n).toBeLessThanOrEqual(8);
  }
  for (const [a, b] of PAIRS) {
    const x = totalRows(byId(a)), y = totalRows(byId(b));
    expect(Math.abs(x - y)).toBeLessThanOrEqual(Math.max(TOLERANCE.rows, TOLERANCE.share * Math.max(x, y)));
  }
});

test("(d) a storyline ticket's text is a template of the pool, and no longer than the pool's longest", () => {
  const patterns = TICKET_POOL.map((t) => new RegExp(`^${t.text.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{(host|app|ent)\}/g, ".+")}$`));
  const longest = Math.max(...TICKET_POOL.map((t) => t.text.length + 20));
  let n = 0;
  for (const pl of org) for (const r of rowsOf(pl, "helpdesk_tickets")) {
    n++;
    expect(patterns.some((p) => p.test(String(r.text)))).toBe(true);
    expect(String(r.text).length).toBeLessThanOrEqual(longest);
  }
  expect(n).toBeGreaterThanOrEqual(8);
});

test("(e) one task template a case type: the titles and questions, with their values taken out, are the same across a case type's storylines", () => {
  const shape = (s: string, values: string[]): string => values.reduce((t, v) => t.split(v).join("<v>"), s);
  const byType = new Map<string, Set<string>>();
  for (const pl of org) {
    const t = pl.truth.task;
    const values = [...t.starting.map((x) => x.value), ...Object.values(pl.cast).flat().flatMap((m) => Object.values(m))].filter((v) => v.length > 2).sort((a, b) => b.length - a.length);
    const set = byType.get(t.case_type) ?? new Set<string>();
    set.add(`${shape(t.title, values)} | ${shape(t.question, values)} | ${t.want} | ${t.seed_route.join()}`);
    byType.set(t.case_type, set);
  }
  expect([...byType.keys()].sort()).toEqual(["access-review", "connectivity-issue", "suspicious-signin"]);
  for (const [type, set] of byType) expect([type, set.size]).toEqual([type, 1]);
});

test("(g) a background leaver holds entitlement rows too, inside the grace; (h) a background leaver's workstation keeps writing archive rows after the leave date", () => {
  const plan = planOf(company);
  const story = new Set(org.flatMap((p) => Object.values(p.cast).flat().map((m) => m.account).filter((a): a is string => a !== undefined)));
  const leavers = [...plan.states.values()].filter((s) => s.status === "left" && !story.has(s.m.account));
  expect(leavers.length).toBeGreaterThan(0);
  const held = new Set(plan.entitlements.map((e) => String(e.account)));
  expect(leavers.some((s) => held.has(s.m.account))).toBe(true);
  const archive = tablesOf("stack", true).find((t) => t.name === "wazuh_events")!;
  const days = Array.from({ length: P.days }, (_, d) => noiseRows(archive, d, company));
  const hostOf = (a: string): string | null => company.users.find((u) => u.account === a)!.host;
  const withHost = leavers.filter((s) => hostOf(s.m.account) !== null);
  expect(withHost.length).toBeGreaterThan(0);
  const after = withHost.filter((s) => days.some((rows, d) => d > s.leaveDay! && rows.some((r) => r.agent_name === hostOf(s.m.account))));
  expect(after.length).toBeGreaterThan(0);
});

// ---- the lake of a real build: (f) the id sequences
let base = "";
let built: SynthBuild;
beforeAll(() => { base = mkdtempSync(join(tmpdir(), "pivot-org-tells-")); built = buildSynth(join(base, "b"), P); }, 120_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

test("(f) ticket ids run in one sequence by time with the storylines' tickets among the background's, and HR ids and numbers likewise", () => {
  const db = new Database(built.lake, { readonly: true });
  try {
    const tk = db.query("SELECT id, opened_at, requester FROM helpdesk_tickets ORDER BY opened_at, id").all() as { id: string; opened_at: string; requester: string }[];
    const ids = tk.map((t) => t.id);
    expect(ids).toEqual([...ids].sort());
    const perDay = new Map<string, string[]>();
    for (const t of tk) perDay.set(t.opened_at.slice(0, 10), [...(perDay.get(t.opened_at.slice(0, 10)) ?? []), t.id]);
    for (const list of perDay.values()) list.forEach((id, i) => expect(Number(id.slice(2)) - Number(list[0]!.slice(2))).toBe(i));
    const hr = db.query("SELECT id, recorded_at, ticket FROM hr_events ORDER BY recorded_at, id").all() as { id: string; recorded_at: string; ticket: string | null }[];
    expect(hr.map((r) => r.id)).toEqual(hr.map((_, i) => `HRE${String(i + 1).padStart(6, "0")}`));
    const withTicket = hr.filter((r) => r.ticket !== null).map((r) => r.ticket!);
    expect(withTicket).toEqual([...withTicket].sort());
    expect(new Set(withTicket).size).toBe(withTicket.length);
    // a storyline's ticket is not at the end of its day: some background ticket of that day has a later id
    const storyTickets = org.flatMap((p) => rowsOf(p, "helpdesk_tickets"));
    expect(storyTickets.length).toBeGreaterThan(0);
    const later = storyTickets.filter((s) => { const row = tk.find((t) => t.requester === s.requester && t.opened_at === s.opened_at)!; return perDay.get(row.opened_at.slice(0, 10))!.some((id) => id > row.id); });
    expect(later.length).toBeGreaterThan(0);
  } finally { db.close(); }
});

test("the org tables and the org storylines' rows say none of the marks (the whole lake of the build)", () => {
  const db = new Database(built.lake, { readonly: true });
  try {
    for (const t of ORG_TABLE_NAMES) for (const r of db.query(`SELECT * FROM ${t}`).all() as Record<string, unknown>[]) for (const [k, v] of Object.entries(r)) expect(`${t}.${k}=${String(v)}`).not.toMatch(TELLS);
  } finally { db.close(); }
});
