// SPDX-License-Identifier: Apache-2.0
// The five tables an org build adds to the stack lake (slice 22), in four sources. All are MODELLED: the owner's stack has no HR system, helpdesk,
// entitlement export or unit register, so their names are ours. They exist only under `org`; the people in them are invented and three of the four
// sources are marked TLP:AMBER in their catalogue manifests (provisional: the owner's open question on person-level data).
import type { SynthParams } from "../params";
import type { ColumnSpec, TableSpec } from "../tables";
import { orgCounts } from "./limits";

const T = (name: string, width: number): ColumnSpec => ({ name, sql: "TEXT", width });
/** How much larger the file is than its rows at their widths (the stack's figure). */
const OVERHEAD = 1.5;

const ALL: TableSpec[] = [
  { source: "org-hr", name: "org_people", partitioned: false, dt: false,
    columns: [T("account", 16), T("name", 20), T("manager", 16), T("team", 14), T("unit", 6), T("title", 36), T("site", 6), T("kind", 10), T("status", 6), T("start_date", 10), T("end_date", 10)],
    keys: ["account", "manager"], per_day: (p) => peopleCount(p) },
  { source: "org-hr", name: "hr_events", partitioned: true, time: "recorded_at", dt: false,
    columns: [T("id", 9), T("recorded_at", 24), T("effective_at", 24), T("account", 16), T("kind", 16), T("from_unit", 6), T("to_unit", 6), T("manager", 16), T("ticket", 8)],
    keys: ["account", "ticket"], per_day: (p) => Math.ceil(orgCounts(p).hr_events / p.days) },
  { source: "helpdesk", name: "helpdesk_tickets", partitioned: true, time: "opened_at", dt: false,
    columns: [T("id", 8), T("opened_at", 24), T("requester", 16), T("host", 12), T("category", 8), T("text", 120), T("state", 11), T("resolution", 60), T("resolved_at", 24), T("assigned_group", 20)],
    keys: ["requester", "host", "id"], per_day: (p) => orgCounts(p).tickets_a_day },
  { source: "entitlements", name: "org_entitlements", partitioned: false, dt: false,
    columns: [T("account", 16), T("entitlement", 14), T("granted_at", 24), T("granted_by", 16), T("last_used_at", 24)],
    keys: ["account", "entitlement"], per_day: (p) => peopleCount(p) * ROLE_ENTITLEMENTS_AVERAGE + orgCounts(p).excess + orgCounts(p).mfa_exempt },
  { source: "org-assets", name: "org_unit_assets", partitioned: false, dt: false,
    columns: [T("host", 12), T("app", 8), T("unit", 6), T("owner_team", 14), T("owner_account", 16), T("kind", 11)],
    keys: ["host", "owner_account"], per_day: (p) => p.hosts + 1 + 6 + 6 },
];
/** The people of a company: its users less the four service accounts. */
const peopleCount = (p: SynthParams): number => p.users;
const ROLE_ENTITLEMENTS_AVERAGE = 5;

/** The five org tables, in name order. */
export const ORG_TABLES: readonly TableSpec[] = Object.freeze([...ALL].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)));
export const ORG_TABLE_NAMES: ReadonlySet<string> = new Set(ORG_TABLES.map((t) => t.name));

const width = (t: TableSpec): number => t.columns.reduce((s, c) => s + c.width, 0);

/** What the org tables add to a lake file's projected size: nothing for a build without org. */
export function orgProjectedBytes(p: SynthParams): number {
  if (p.org !== true) return 0;
  let total = 0;
  for (const t of ORG_TABLES) total += t.per_day(p) * (t.partitioned ? p.days : 1) * width(t) * OVERHEAD;
  return Math.ceil(total);
}
