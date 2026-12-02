// SPDX-License-Identifier: Apache-2.0
// The four tables an insider build adds to the org lake (slice 23), in four sources. All are MODELLED: the owner's stack has no badge system, no
// file-activity audit, no data inventory and no exercise register, so their names are ours and every person in them is invented. They exist only
// under `insider` (which needs `org`); the badge, file and inventory sources are TLP:AMBER with the compartment `insider`, the exercise register is
// TLP:RED with the compartment `exercise` (provisional: labels for a later layer to read, never refused on here).
import type { SynthParams } from "../params";
import type { ColumnSpec, TableSpec } from "../tables";
import { BACKGROUND_EXERCISES, INSIDER_LIMITS, INVENTORY_ROWS, insiderCounts, STORY_EXERCISES } from "./limits";

const T = (name: string, width: number): ColumnSpec => ({ name, sql: "TEXT", width });
const I = (name: string, width: number): ColumnSpec => ({ name, sql: "INTEGER", width });
/** How much larger the file is than its rows at their widths (the stack's figure). */
const OVERHEAD = 1.5;

const ALL: TableSpec[] = [
  { source: "badge", name: "badge_events", partitioned: true, dt: false,
    columns: [T("ts", 24), T("account", 16), T("site", 6), T("zone", 12), T("direction", 3), T("badge_id", 7)],
    keys: ["account", "badge_id"], per_day: (p) => Math.ceil(insiderCounts(p).badge_events / p.days) },
  { source: "file-audit", name: "file_access", partitioned: true, dt: false,
    columns: [T("ts", 24), T("account", 16), T("host", 12), T("share", 18), T("path_class", 10), T("action", 9), I("bytes", 8), T("label", 12), I("record_count", 4), T("dest_class", 9)],
    keys: ["account", "host", "share"], per_day: (p) => Math.ceil(insiderCounts(p).file_access / p.days) },
  { source: "data-inventory", name: "data_inventory", partitioned: false, dt: false,
    columns: [T("store", 12), T("share", 18), T("data_class", 12), T("pii_categories", 48), I("record_count", 8), T("owner_team", 14)],
    keys: ["store", "share"], per_day: () => INVENTORY_ROWS },
  { sequenced: true, source: "exercise-register", name: "exercise_registry", partitioned: false, dt: false,
    columns: [T("exercise_id", 10), T("window_from", 24), T("window_to", 24), T("hosts", 48), T("accounts", 48), T("source_ranges", 40), T("kind", 8)],
    keys: ["exercise_id", "kind"], per_day: (p) => BACKGROUND_EXERCISES(p.days) + STORY_EXERCISES },
];

/** The four insider tables, in name order. */
export const INSIDER_TABLES: readonly TableSpec[] = Object.freeze([...ALL].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)));
export const INSIDER_TABLE_NAMES: ReadonlySet<string> = new Set(INSIDER_TABLES.map((t) => t.name));
/** The most rows each table may hold (the caps of src/synth/insider/limits.ts), for a reader of the tables that is not building one. */
export const INSIDER_TABLE_CAPS = INSIDER_LIMITS;

const width = (t: TableSpec): number => t.columns.reduce((s, c) => s + c.width, 0);

/** What the insider tables add to a lake file's projected size: nothing for a build without insider. */
export function insiderProjectedBytes(p: SynthParams): number {
  if (p.insider !== true) return 0;
  let total = 0;
  for (const t of INSIDER_TABLES) total += t.per_day(p) * (t.partitioned ? p.days : 1) * width(t) * OVERHEAD;
  return Math.ceil(total);
}

/** The units' shares are `<unit>-common`, `<unit>-projects` and `<unit>-records`; the company's three are these. */
export const COMPANY_SHARES = ["company-docs", "public-portal", "backup-store"] as const;
export const UNIT_SHARE_KINDS = ["common", "projects", "records"] as const;
export const SHARES: readonly string[] = Object.freeze([...["unit-a", "unit-b", "unit-c"].flatMap((u) => UNIT_SHARE_KINDS.map((k) => `${u}-${k}`)), ...COMPANY_SHARES]);
export const PII_CATEGORIES = ["identity", "contact", "financial", "health", "employment"] as const;

/**
 * Every value each categorical column may take, by `table.column`: what a storyline may plant (a planted value is one of these) and what the background draws
 * (each at least three times in a build of a month or more). The badge's `site` is the company's own sites, so it is not listed.
 */
export const INSIDER_VALUES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "badge_events.zone": ["lobby", "floor", "lab", "server-room", "loading-bay"],
  "badge_events.direction": ["in", "out"],
  "file_access.share": SHARES,
  "file_access.path_class": ["documents", "projects", "records", "reports", "archive"],
  "file_access.action": ["read", "copy", "usb_write", "upload"],
  "file_access.label": ["public", "internal", "confidential", "restricted"],
  "file_access.dest_class": ["internal", "removable", "external"],
  "data_inventory.data_class": ["public", "internal", "confidential", "personal"],
  "data_inventory.pii_category": PII_CATEGORIES,
  "exercise_registry.kind": ["drill", "pen-test"],
});
