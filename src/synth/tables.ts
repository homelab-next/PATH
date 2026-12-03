// SPDX-License-Identifier: Apache-2.0
// The thirteen tables of the synthetic lake: one a source, their columns with the simulated width of each,
// the columns a query looks a row up by, and how many background rows a day each holds.
import type { Company } from "./company";
import { layoutOf, type Layout, type SynthParams } from "./params";
import { CTI_TABLES } from "./cti/tables";
import { RESPONSE_ACTIONS } from "./effects/tables";
import { EVIDENCE_TABLES, evidenceProjectedBytes } from "./evidence/tables";
import { INSIDER_TABLES, insiderProjectedBytes } from "./insider/tables";
import { ORG_TABLES, orgProjectedBytes } from "./org/tables";
import { STACK_TABLES, stackProjectedBytes } from "./stack/tables";

export interface ColumnSpec { name: string; sql: "TEXT" | "INTEGER"; width: number }
export type Row = Record<string, string | number | null>;
export interface TableSpec {
  source: string; name: string; partitioned: boolean; columns: ColumnSpec[]; keys: string[]; per_day: (p: SynthParams) => number;
  /** The time column; absent means `ts` (the generic tables). */
  time?: string;
  /** Whether the table has a `dt` column; absent means it has one when partitioned (the generic tables). Stack tables say false. */
  dt?: boolean;
  /** A derived table: its rows of a day are `map` of each of the base table's final rows of that day (after the sources and the transforms); `index` is the row's place in its day. */
  derive?: { from: string; map: (row: Row, company: Company, index?: number) => Row[] };
  /** The table numbers its rows per day (an id by the day and the rank): a row left out of it would leave a hole an analyst can see, so an effects storyline may not tag a row of it. */
  sequenced?: true;
}

/** The time column of a table. */
export const timeOf = (t: TableSpec): string => t.time ?? "ts";
/** Whether a table has a `dt` column. */
export const hasDt = (t: TableSpec): boolean => t.dt ?? t.partitioned;

/** The share of workstations that are wireless, as the company is made; used only to project the WiFi table's rows. */
const WIRELESS_SHARE = 0.35;
/** How much larger the file is than its rows: the indexes and the pages' slack. */
const FILE_OVERHEAD = 1.8;

const T = (name: string, width: number): ColumnSpec => ({ name, sql: "TEXT", width });
const I = (name: string, width: number): ColumnSpec => ({ name, sql: "INTEGER", width });
const TS = T("ts", 24);
const DT = T("dt", 10);

/** `Math.max(1, Math.round(count * volume))`: the background rows of an event table a day. */
const scaled = (count: (p: SynthParams) => number) => (p: SynthParams): number => Math.max(1, Math.round(count(p) * p.volume));
/** An inventory table holds what the company has, once, whatever the volume of its events. */
const inventory = (count: (p: SynthParams) => number) => (p: SynthParams): number => Math.max(1, count(p));

const event = (source: string, name: string, columns: ColumnSpec[], keys: string[], per_day: (p: SynthParams) => number): TableSpec =>
  ({ source, name, partitioned: true, columns: [TS, ...columns, DT], keys, per_day });
const once = (source: string, name: string, columns: ColumnSpec[], keys: string[], per_day: (p: SynthParams) => number): TableSpec =>
  ({ source, name, partitioned: false, columns, keys, per_day });

const ALL: TableSpec[] = [
  once("assets", "assets",
    [T("host", 12), T("ip", 15), T("mac", 17), T("owner", 16), T("site", 6), T("role", 11), T("os", 18), T("vendor", 20)],
    ["host", "ip", "mac", "owner"], inventory((p) => p.hosts)),
  event("cloud", "cloud_audit",
    [T("principal", 24), T("action", 20), T("resource", 40), T("src_ip", 15), T("user_agent", 40), T("outcome", 8)],
    ["principal", "src_ip"], scaled((p) => 4 * p.users)),
  event("dhcp", "dhcp_leases",
    [T("mac", 17), T("ip", 15), T("hostname", 12), T("vendor_class", 20), T("lease_end", 24), T("network", 5), T("site", 6)],
    ["mac", "ip", "hostname"], scaled((p) => 2 * p.hosts)),
  event("dns", "dns",
    [T("client_ip", 15), T("query", 40), T("qtype", 5), T("answer", 15), T("network", 5), T("site", 6)],
    ["client_ip", "query", "answer"], scaled((p) => 150 * p.hosts)),
  event("email", "email",
    [T("sender", 32), T("recipient", 32), T("subject", 48), T("url", 64), T("attachment_name", 24), T("attachment_sha256", 64), T("verdict", 11)],
    ["recipient", "sender", "attachment_sha256"], scaled((p) => 12 * p.users)),
  event("flows", "flows",
    [T("src_ip", 15), T("dst_ip", 15), I("dst_port", 4), T("proto", 4), I("bytes", 8), I("packets", 4), T("action", 5), T("site", 6)],
    ["src_ip", "dst_ip"], scaled((p) => 120 * p.hosts)),
  once("groups", "group_members",
    [T("group_name", 16), T("user", 16), T("added_ts", 24)],
    ["user", "group_name"], inventory((p) => 2 * p.users)),
  event("process", "process_start",
    [T("host", 12), T("user", 16), T("process", 24), T("command_line", 80), T("parent", 24), T("sha256", 64), I("pid", 4)],
    ["host", "user", "sha256"], scaled((p) => 60 * p.hosts)),
  event("proxy", "proxy",
    [T("client_ip", 15), T("user", 16), T("method", 6), T("url", 64), T("domain", 32), I("status", 2), I("bytes_out", 8), I("bytes_in", 8), T("user_agent", 40)],
    ["client_ip", "user", "domain"], scaled((p) => 80 * p.hosts)),
  once("reputation", "reputation",
    [T("indicator", 64), T("kind", 7), T("verdict", 10), T("first_seen", 24), T("feed", 20)],
    ["indicator"], inventory(() => 2 * 120)),
  event("signins", "signins",
    [T("user", 16), T("src_ip", 15), T("user_agent", 40), T("mfa", 12), T("outcome", 7), T("country", 12), T("city", 12), T("app", 12)],
    ["user", "src_ip"], scaled((p) => 6 * p.users)),
  event("vulns", "vuln_findings",
    [T("host", 12), T("ip", 15), T("cve", 14), T("severity", 8), T("product", 24), T("status", 8)],
    ["host", "ip"], scaled((p) => 3 * p.hosts)),
  event("wifi", "wifi_events",
    [T("ip", 15), T("message", 80), T("controller", 12)],
    ["ip"], scaled((p) => 6 * Math.round(p.hosts * WIRELESS_SHARE))),
];

/** The thirteen tables, in name order. */
export const TABLES: readonly TableSpec[] = [...ALL].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

const BY_NAME = new Map(TABLES.map((t) => [t.name, t]));

/** The table of that name; throws for an unknown one. */
export const tableOf = (name: string): TableSpec => {
  const t = BY_NAME.get(name);
  if (t === undefined) throw new Error(`${name} is not a table of the synthetic lake`);
  return t;
};

/** The simulated width of one row: the sum of its columns' widths. */
export const rowBytes = (t: TableSpec): number => t.columns.reduce((s, c) => s + c.width, 0);

const BY_NAME_ORDER = (a: TableSpec, b: TableSpec): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const STACK_ORG_TABLES: readonly TableSpec[] = Object.freeze([...STACK_TABLES, ...ORG_TABLES].sort(BY_NAME_ORDER));
const STACK_ORG_INSIDER_TABLES: readonly TableSpec[] = Object.freeze([...STACK_TABLES, ...ORG_TABLES, ...INSIDER_TABLES].sort(BY_NAME_ORDER));

const STACK_ORG_EVIDENCE_TABLES: readonly TableSpec[] = Object.freeze([...STACK_TABLES, ...ORG_TABLES, ...EVIDENCE_TABLES].sort(BY_NAME_ORDER));
const STACK_ORG_INSIDER_EVIDENCE_TABLES: readonly TableSpec[] = Object.freeze([...STACK_TABLES, ...ORG_TABLES, ...INSIDER_TABLES, ...EVIDENCE_TABLES].sort(BY_NAME_ORDER));

/** The tables of a layout, in name order: TABLES for the generic layout, STACK_TABLES (src/synth/stack/tables.ts) for the stack, with `org` (stack only) the org tables too (src/synth/org/tables.ts), with `insider` (org only) the four insider tables (src/synth/insider/tables.ts), and with `evidence` (org only) the three evidence tables (src/synth/evidence/tables.ts); with `effects` (stack only) the empty response_actions table (src/synth/effects/tables.ts); with `cti` (stack only) the two open-source tables (src/synth/cti/tables.ts). */
export function tablesOf(layout: Layout, org = false, insider = false, evidence = false, effects = false, cti = false): readonly TableSpec[] {
  const world = worldTablesOf(layout, org, insider, evidence, effects);
  if (!cti || layout === "generic") return world;
  let withCti = CTI_CACHE.get(world);
  if (withCti === undefined) { withCti = Object.freeze([...world, ...CTI_TABLES].sort(BY_NAME_ORDER)); CTI_CACHE.set(world, withCti); }
  return withCti;
}
const CTI_CACHE = new Map<readonly TableSpec[], readonly TableSpec[]>();

function worldTablesOf(layout: Layout, org: boolean, insider: boolean, evidence: boolean, effects: boolean): readonly TableSpec[] {
  const base = baseTablesOf(layout, org, insider, evidence);
  if (!effects || layout === "generic") return base;
  let withEffects = EFFECTS_CACHE.get(base);
  if (withEffects === undefined) { withEffects = Object.freeze([...base, RESPONSE_ACTIONS].sort(BY_NAME_ORDER)); EFFECTS_CACHE.set(base, withEffects); }
  return withEffects;
}
const EFFECTS_CACHE = new Map<readonly TableSpec[], readonly TableSpec[]>();

function baseTablesOf(layout: Layout, org: boolean, insider: boolean, evidence: boolean): readonly TableSpec[] {
  if (layout === "generic") return TABLES;
  if (!org) return STACK_TABLES;
  if (evidence) return insider ? STACK_ORG_INSIDER_EVIDENCE_TABLES : STACK_ORG_EVIDENCE_TABLES;
  return insider ? STACK_ORG_INSIDER_TABLES : STACK_ORG_TABLES;
}

/** What the lake file is projected to weigh on disk: an event table's rows a day for every day, an inventory's rows once, each row at its width, with the indexes' overhead. */
export function projectedBytes(p: SynthParams): number {
  if (layoutOf(p) === "stack") return stackProjectedBytes(p) + orgProjectedBytes(p) + insiderProjectedBytes(p) + evidenceProjectedBytes(p);
  let total = 0;
  for (const t of tablesOf(layoutOf(p))) total += t.per_day(p) * (t.partitioned ? p.days : 1) * rowBytes(t) * FILE_OVERHEAD;
  return Math.ceil(total);
}
