// SPDX-License-Identifier: Apache-2.0
// The three tables a cti build adds to the stack lake (docs/cti.md): published open-source reporting, one row a claim of a report, an indicator feed, and the record of who held each address and domain when. Both are
// MODELLED and invented: no vendor, operator, vulnerability or indicator in them is real. None holds an internal value of the company.
import type { ColumnSpec, TableSpec } from "../tables";

const T = (name: string, width: number): ColumnSpec => ({ name, sql: "TEXT", width });

const once = (source: string, name: string, columns: ColumnSpec[], keys: string[]): TableSpec =>
  ({ source, name, partitioned: false, dt: false, columns, keys, per_day: () => 0 });

export const INTEL_REPORTS: TableSpec = once("intel-reports", "intel_reports", [
  T("published", 24), T("report_id", 8), T("vendor", 32), T("claim_id", 9), T("subject_actor", 24), T("relation", 20), T("nation", 16), T("cve", 14),
  T("indicator", 64), T("indicator_type", 8), T("likelihood", 20), T("rests_on", 8), T("period_from", 24), T("period_to", 24), T("statement", 160),
], ["report_id", "claim_id", "subject_actor", "nation", "cve", "indicator", "rests_on"]);

export const IOC_FEED: TableSpec = once("ioc-feed", "ioc_feed", [
  T("indicator", 64), T("type", 8), T("first_seen", 24), T("last_seen", 24), T("confidence", 8), T("reliability", 1), T("source", 32), T("family", 24), T("tag", 16),
], ["indicator"]);

export const IOC_HISTORY: TableSpec = once("ioc-history", "ioc_history", [
  T("indicator", 64), T("type", 8), T("held_from", 24), T("held_to", 24), T("state", 12), { name: "tenants", sql: "INTEGER", width: 4 },
], ["indicator"]);

export const CTI_TABLES: readonly TableSpec[] = Object.freeze([INTEL_REPORTS, IOC_FEED, IOC_HISTORY]);
export const CTI_TABLE_NAMES: ReadonlySet<string> = new Set(CTI_TABLES.map((t) => t.name));
