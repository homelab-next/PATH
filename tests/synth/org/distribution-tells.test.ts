// SPDX-License-Identifier: Apache-2.0
// Slice 22, tells: nothing an analyst can compute over the org tables may separate a storyline's rows from the background's. Two sweeps.
// (1) Values: every distinct value a storyline plants in a categorical column appears in at least MIN_BACKGROUND background rows; ticket texts and
//     resolutions are compared by pool template ({host}, {app}, {ent} filled in); account columns by their shape.
// (2) Distributions: for every timestamp column (format, six-hour part of the day, whole minute / second), every time difference between linked rows (ticket and
//     entitlement by account, entitlement and HR event by person, ticket and HR event by person: a signed lag bucket), every per-actor count
//     (tickets, entitlements, HR events a person holds) and every attribute of the person a row belongs to (unit, team, kind, status), a feature
//     value seen on a storyline row must also occur on background rows: at least FLOOR_ROWS of them or FLOOR_SHARE of the background's rows of that kind.
//     Only the features in INTENDED_SIGNALS are excused, each with its reason: they are the thing the analyst is meant to find.
import { beforeAll, expect, test } from "bun:test";
import { makeCompany, type Company } from "../../../src/synth/company";
import { noiseRows } from "../../../src/synth/noise";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK, SYNTH_STORYLINES_STACK_ORG } from "../../../src/synth/paths";
import { loadStorylines, placeStorylines, type Placed } from "../../../src/synth/storyline";
import { TICKET_POOL } from "../../../src/synth/org/noise";
import { ORG_TABLES } from "../../../src/synth/org/tables";
import { ORG_IDS } from "../../helpers/org-ids";
import type { Row } from "../../../src/synth/tables";

const P: SynthParams = { ...TINY_PARAMS, days: 60, users: 200, hosts: 150, sites: 3, volume: 1, layout: "stack", org: true };
/** A planted value must be in at least this many background rows. */
const MIN_BACKGROUND = 3;
/** The HR kinds follow the plan's stated monthly rates (a few of each), so one background row is the rate; every other column needs MIN_BACKGROUND. */
const FLOOR_ROWS = 3;
const FLOOR_SHARE = 0.01;
/**
 * Features a storyline is MEANT to show (the signal its case asks the analyst to find), by feature key prefix. Anything else a storyline shows that
 * the background does not is a tell. Keep this short: each entry needs a one-line reason. (mfa-gap's uncovered exemption, an mfa-exempt holder with no
 * ticket granting it, is the other intended signal; it is a relation between rows, not a value of any feature above, so it needs no entry.)
 */
export const INTENDED_SIGNALS: { storylines: string[]; feature: string; reason: string }[] = [
  { storylines: ["leaver-access", "contractor-extended"], feature: "count:ent_per_account|status=left", reason: "a leaver (or lapsed contractor) who still holds grants after the end date is the finding of the leaver case" },
];
const MIN_OVERRIDE: Record<string, number> = { "hr_events.kind": 1 };
/** Categorical columns compared by value, per table. */
const VALUE_COLUMNS: Record<string, string[]> = {
  org_entitlements: ["entitlement"],
  helpdesk_tickets: ["category", "state", "assigned_group"],
  hr_events: ["kind", "from_unit", "to_unit"],
  org_unit_assets: ["kind", "unit", "app"],
  org_people: ["kind", "status", "unit", "team", "site", "title"],
};
const ACCOUNT_COLUMNS: Record<string, string[]> = { org_entitlements: ["account", "granted_by"], helpdesk_tickets: ["requester"], hr_events: ["account", "manager"], org_people: ["account", "manager"] };

let org: Placed[];
const background = new Map<string, Row[]>();
const shape = (s: string): string => s.replace(/[a-z]+/gi, "a").replace(/[0-9]+/g, "9");
const rx = (t: string): RegExp => new RegExp(`^${t.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{(host|app|ent)\}/g, ".+")}$`);
/** The pool templates a text is an instance of (a resolution is its own template). */
const POOL_RX = TICKET_POOL.map((t) => rx(t.text));

beforeAll(() => {
  const company: Company = makeCompany(P);
  const r = placeStorylines([...loadStorylines(SYNTH_STORYLINES_STACK, "stack"), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG, "stack", true)], company);
  org = r.placed.filter((p) => ORG_IDS.includes(p.storyline.id));
  for (const t of ORG_TABLES) background.set(t.name, Array.from({ length: t.partitioned ? P.days : 1 }, (_, d) => noiseRows(t, d, company)).flat());
});

const planted = (table: string, col: string): Map<string, string[]> => {
  const m = new Map<string, string[]>();
  for (const pl of org) for (const row of pl.rows.get(table) ?? []) { const v = row[col]; if (v === null || v === undefined) continue; const k = String(v); m.set(k, [...(m.get(k) ?? []), pl.storyline.id]); }
  return m;
};

test("every value a storyline plants in a categorical org column is drawn by the background at a non-trivial rate", () => {
  const tells: string[] = [];
  for (const [table, cols] of Object.entries(VALUE_COLUMNS)) for (const col of cols) {
    const bg = background.get(table)!;
    for (const [v, ids] of planted(table, col)) {
      const n = bg.filter((r) => String(r[col]) === v).length;
      if (n < (MIN_OVERRIDE[`${table}.${col}`] ?? MIN_BACKGROUND)) tells.push(`${table}.${col}=${v} (${n} background rows; planted by ${[...new Set(ids)].join(", ")})`);
    }
  }
  expect(tells).toEqual([]);
});

test("every free text a storyline plants is a text the background draws, and every account format is one the background has", () => {
  const tells: string[] = [];
  const bgText = background.get("helpdesk_tickets")!.map((r) => String(r.text));
  for (const [v, ids] of planted("helpdesk_tickets", "text")) {
    const hits = POOL_RX.filter((re) => re.test(v));
    if (hits.length === 0) { tells.push(`helpdesk_tickets.text="${v}" (not a pool template; ${[...new Set(ids)].join(", ")})`); continue; }
    if (!bgText.some((t) => hits.some((re) => re.test(t)))) tells.push(`helpdesk_tickets.text="${v}" (template never drawn by the background; ${[...new Set(ids)].join(", ")})`);
  }
  const bgRes = new Set(background.get("helpdesk_tickets")!.map((r) => String(r.resolution)));
  for (const [v, ids] of planted("helpdesk_tickets", "resolution")) if (!bgRes.has(v) && !/^granted /.test(v)) tells.push(`helpdesk_tickets.resolution="${v}" (not in background; ${[...new Set(ids)].join(", ")})`);
  for (const [table, cols] of Object.entries(ACCOUNT_COLUMNS)) for (const col of cols) {
    const bg = new Set(background.get(table)!.map((r) => shape(String(r[col]))));
    for (const [v, ids] of planted(table, col)) if (!bg.has(shape(v))) tells.push(`${table}.${col}=${v} (format not in background; ${[...new Set(ids)].join(", ")})`);
  }
  expect(tells).toEqual([]);
});


// ---- (2) the distributions
const TABLE_TIME: Record<string, string[]> = {
  hr_events: ["recorded_at", "effective_at"], helpdesk_tickets: ["opened_at", "resolved_at"], org_entitlements: ["granted_at", "last_used_at"], org_people: ["start_date", "end_date"],
};
/** A signed lag bucket: 0 exactly, within 1 hour, within 1 day (each of either sign). */
/** Pairs a day or more apart are unrelated rows and are not features. */
const NEAR = 86_400_000;
const lagBucket = (ms: number): string => {
  if (ms === 0) return "0";
  const a = Math.abs(ms);
  return `${ms < 0 ? "-" : "+"}${a < 3_600_000 ? "1h" : "1d"}`;
};
const countBucket = (n: number): string => (n <= 3 ? String(n) : n <= 6 ? "4-6" : "7+");
interface Obs { feature: string; ids: string[] }
interface Kinded { story: Map<string, Set<string>>; bg: Map<string, number>; bgTotal: number }

/** A feature value counted per kind (`kind|value`); `ids` are the storylines whose rows show it (empty for background rows). */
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
      const n = k.bg.get(value) ?? 0;
      if (n >= FLOOR_ROWS || n >= FLOOR_SHARE * k.bgTotal) continue;
      const key = `${kind}|${value}`;
      const left = [...ids].filter((id) => !INTENDED_SIGNALS.some((s) => s.storylines.includes(id) && key.startsWith(s.feature)));
      if (left.length > 0) out.push(`${key} (${n} of ${k.bgTotal} background; ${left.sort().join(", ")})`);
    }
    return out.sort();
  }
}

let people: Map<string, Row>;
let storyRows: Map<string, { row: Row; id: string }[]>;
beforeAll(() => {
  const company: Company = makeCompany(P);
  people = new Map(noiseRows(ORG_TABLES.find((t) => t.name === "org_people")!, 0, company).map((r) => [String(r.account), r]));
  storyRows = new Map();
  for (const t of ORG_TABLES) storyRows.set(t.name, org.flatMap((pl) => (pl.rows.get(t.name) ?? []).map((row) => ({ row, id: pl.storyline.id }))));
});
const tsOf = (v: unknown): number | null => (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? Date.parse(v) : null);
const accountOf = (table: string, r: Row): string => String(table === "helpdesk_tickets" ? r.requester : r.account);

interface Tagged { row: Row; ids: string[] }
const all = (table: string): Tagged[] => [
  ...background.get(table)!.map((row) => ({ row, ids: [] as string[] })),
  ...storyRows.get(table)!.map((x) => ({ row: x.row, ids: [x.id] })),
];

test("the distributions: every feature a storyline's rows show is one the background shows at a non-trivial rate", () => {
  const t = new Tally();
  for (const [table, cols] of Object.entries(TABLE_TIME)) for (const { row, ids } of all(table)) for (const col of cols) {
    const v = row[col];
    if (v === null || v === undefined) { t.add(`${table}.${col}`, "null", ids); continue; }
    t.add(`${table}.${col}`, `shape=${shape(String(v))}`, ids);
    const ms = tsOf(v);
    if (ms === null) continue;
    const d = new Date(ms);
    t.add(`${table}.${col}`, `tod=${Math.floor(d.getUTCHours() / 6)}`, ids);
    t.add(`${table}.${col}`, `tod0=${d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0}`, ids);
    t.add(`${table}.${col}`, `sec0=${d.getUTCSeconds() === 0}`, ids);
    t.add(`${table}.${col}`, `min0=${d.getUTCMinutes() === 0}`, ids);
    t.add(`${table}.${col}`, `min=${Math.floor(d.getUTCMinutes() / 15)}`, ids);
    t.add(`${table}.${col}`, `min:sec0=${d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0}`, ids);
    t.add(`${table}.${col}`, `sec=${Math.floor(d.getUTCSeconds() / 15)}`, ids);
    t.add(`${table}.${col}`, `ms0=${d.getUTCMilliseconds() === 0}`, ids);
  }
  // per-actor counts (over background and storylines together, as an analyst sees them), by the actor's person row's status
  const counts: [string, string][] = [["helpdesk_tickets", "tickets_per_requester"], ["org_entitlements", "ent_per_account"], ["hr_events", "hr_per_account"]];
  for (const [table, name] of counts) {
    const per = new Map<string, { n: number; ids: Set<string> }>();
    for (const { row, ids } of all(table)) { const a = accountOf(table, row); const x = per.get(a) ?? { n: 0, ids: new Set<string>() }; x.n++; for (const i of ids) x.ids.add(i); per.set(a, x); }
    for (const [a, x] of per) {
      const pr = people.get(a);
      t.add(`count:${name}`, countBucket(x.n), [...x.ids]);
      t.add(`count:${name}|status=${String(pr?.status)}`, countBucket(x.n), [...x.ids]);
    }
  }
  // the person a row belongs to: unit, team, kind, status
  for (const table of ["helpdesk_tickets", "org_entitlements", "hr_events"]) for (const { row, ids } of all(table)) {
    const pr = people.get(accountOf(table, row));
    if (pr === undefined) { t.add(`${table}.person`, "unknown", ids); continue; }
    for (const attr of ["unit", "team", "kind", "status"]) t.add(`${table}.person.${attr}`, String(pr[attr]), ids);
  }
  // linked rows: a signed lag bucket between their times
  const link = (a: string, ac: string, b: string, bc: string, kind: string): void => {
    const byAcct = new Map<string, Tagged[]>();
    for (const x of all(b)) { const k = accountOf(b, x.row); byAcct.set(k, [...(byAcct.get(k) ?? []), x]); }
    for (const x of all(a)) {
      const ta = tsOf(x.row[ac]);
      if (ta === null) continue;
      for (const y of byAcct.get(accountOf(a, x.row)) ?? []) {
        const tb = tsOf(y.row[bc]);
        if (tb === null) continue;
        if (Math.abs(ta - tb) < NEAR) t.add(`lag:${kind}`, lagBucket(ta - tb), [...x.ids, ...y.ids]);
      }
    }
  };
  // the join an analyst makes first: a ticket whose resolution names the grant (`granted <entitlement>`) and that grant
  for (const col of ["opened_at", "resolved_at"]) {
    const grants = new Map<string, Tagged[]>();
    for (const x of all("org_entitlements")) { const k = `${String(x.row.account)}|${String(x.row.entitlement)}`; grants.set(k, [...(grants.get(k) ?? []), x]); }
    for (const x of all("helpdesk_tickets")) {
      const m = /^granted (.+)$/.exec(String(x.row.resolution));
      const ta = tsOf(x.row[col]);
      if (m === null || ta === null) continue;
      for (const y of grants.get(`${String(x.row.requester)}|${m[1]}`) ?? []) t.add(`lag:named-grant.${col}-ent.granted`, lagBucket(ta - Date.parse(String(y.row.granted_at))), [...x.ids, ...y.ids]);
    }
  }
  link("helpdesk_tickets", "opened_at", "org_entitlements", "granted_at", "ticket.opened-ent.granted");
  link("helpdesk_tickets", "resolved_at", "org_entitlements", "granted_at", "ticket.resolved-ent.granted");
  link("org_entitlements", "granted_at", "hr_events", "effective_at", "ent.granted-hr.effective");
  link("org_entitlements", "granted_at", "hr_events", "recorded_at", "ent.granted-hr.recorded");
  link("helpdesk_tickets", "opened_at", "hr_events", "effective_at", "ticket.opened-hr.effective");
  link("helpdesk_tickets", "opened_at", "hr_events", "recorded_at", "ticket.opened-hr.recorded");
  link("helpdesk_tickets", "resolved_at", "hr_events", "effective_at", "ticket.resolved-hr.effective");
  expect(t.tells()).toEqual([]);
});

test("the sweep sees the planted values and linked rows at all (a guard against an empty enumeration)", () => {
  expect(planted("org_entitlements", "entitlement").size).toBeGreaterThanOrEqual(2);
  expect(planted("helpdesk_tickets", "text").size).toBeGreaterThanOrEqual(10);
  expect(planted("hr_events", "kind").size).toBeGreaterThanOrEqual(3);
  expect(storyRows.get("org_entitlements")!.length).toBeGreaterThan(0);
});
