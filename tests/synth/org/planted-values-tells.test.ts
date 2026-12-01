// SPDX-License-Identifier: Apache-2.0
// Slice 22, tells: a value a storyline plants in an org table must be a value the background draws too, at a non-trivial rate, or the value alone separates
// storyline rows from background rows (the independent review's finding: `mfa-exempt` was planted by both MFA storylines and drawn by no background grant).
// One generic test: for every org table and every categorical column, every distinct value a storyline plants appears in at least MIN_BACKGROUND background rows.
// Ticket texts and resolutions are compared by pool template ({host}, {app}, {ent} filled in); account columns by their shape.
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

const P: SynthParams = { ...TINY_PARAMS, days: 30, users: 200, hosts: 150, sites: 3, volume: 0.25, layout: "stack", org: true };
/** A planted value must be in at least this many background rows. */
const MIN_BACKGROUND = 3;
/** The HR kinds follow the plan's stated monthly rates (a few of each), so one background row is the rate; every other column needs MIN_BACKGROUND. */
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

test("the sweep sees the planted values at all (a guard against an empty enumeration)", () => {
  expect(planted("org_entitlements", "entitlement").size).toBeGreaterThanOrEqual(2);
  expect(planted("helpdesk_tickets", "text").size).toBeGreaterThanOrEqual(10);
  expect(planted("hr_events", "kind").size).toBeGreaterThanOrEqual(3);
});
