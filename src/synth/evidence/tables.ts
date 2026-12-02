// SPDX-License-Identifier: Apache-2.0
// The three tables an evidence build adds to the org lake (slice 24), in three sources. All are MODELLED: the owner's stack has no remote-session audit, no host
// artifact inventory and no exhibit register, so their names are ours and every account in them is invented. They exist only under `evidence` (which needs
// `org`); the three sources are TLP:AMBER with the compartment `exhibit` (provisional: labels for a later layer to read, never refused on here).
import type { SynthParams } from "../params";
import type { ColumnSpec, TableSpec } from "../tables";
import { evidenceCounts, EVIDENCE_LIMITS } from "./limits";

const T = (name: string, width: number): ColumnSpec => ({ name, sql: "TEXT", width });
const I = (name: string, width: number): ColumnSpec => ({ name, sql: "INTEGER", width });
/** How much larger the file is than its rows at their widths (the stack's figure). */
const OVERHEAD = 1.5;

const ALL: TableSpec[] = [
  { source: "remote-sessions", name: "remote_sessions", partitioned: true, time: "start", dt: false,
    columns: [T("start", 24), T("end", 24), T("src_account", 16), T("dst_host", 12), T("src_address", 15), T("src_class", 10), T("protocol", 6), T("auth_result", 11)],
    keys: ["src_account", "dst_host"], per_day: (p) => Math.ceil(evidenceCounts(p).remote_sessions / p.days) },
  { source: "host-artifacts", name: "host_artifacts", partitioned: true, dt: false,
    columns: [T("ts", 24), T("host", 12), T("kind", 14), T("name", 24), T("location_class", 12), T("account", 16), T("detail", 10)],
    keys: ["host", "account"], per_day: (p) => Math.ceil(evidenceCounts(p).host_artifacts / p.days) },
  { sequenced: true, source: "exhibit-register", name: "exhibits", partitioned: false, dt: false,
    columns: [T("exhibit_id", 7), T("host", 12), T("acquired_at", 24), T("method", 16), T("condition", 11), I("copy_no", 1), T("claimed_hash", 64), I("bytes", 8), I("row_count", 4), T("custodian_account", 16)],
    keys: ["exhibit_id", "host"], per_day: (p) => evidenceCounts(p).exhibits },
];

/** The three evidence tables, in name order. */
export const EVIDENCE_TABLES: readonly TableSpec[] = Object.freeze([...ALL].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)));
export const EVIDENCE_TABLE_NAMES: ReadonlySet<string> = new Set(EVIDENCE_TABLES.map((t) => t.name));
/** The most rows each table may hold (the caps of src/synth/evidence/limits.ts), for a reader of the tables that is not building one. */
export const EVIDENCE_TABLE_CAPS = EVIDENCE_LIMITS;

const width = (t: TableSpec): number => t.columns.reduce((s, c) => s + c.width, 0);

/** What the evidence tables add to a lake file's projected size: nothing for a build without evidence. */
export function evidenceProjectedBytes(p: SynthParams): number {
  if (p.evidence !== true) return 0;
  let total = 0;
  for (const t of EVIDENCE_TABLES) total += t.per_day(p) * (t.partitioned ? p.days : 1) * width(t) * OVERHEAD;
  return Math.ceil(total);
}

/** The kinds of host artifact, in the order the tables list them. */
export const ARTIFACT_KINDS: readonly string[] = Object.freeze(["autorun", "scheduled_task", "service", "log_clear", "new_account", "file_drop"]);
export const SESSION_PROTOCOLS: readonly string[] = Object.freeze(["rdp", "ssh", "winrm", "vnc"]);
export const EXHIBIT_METHODS: readonly string[] = Object.freeze(["dd-image", "logical-copy", "memory-snapshot"]);

/**
 * Every value each categorical column may take, by `table.column`: what a storyline may plant (a planted value is one of these) and what the background draws
 * (each at least three times in a build of a month or more).
 */
export const EVIDENCE_VALUES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "remote_sessions.protocol": SESSION_PROTOCOLS,
  "remote_sessions.auth_result": ["success", "failure", "mfa-denied"],
  "remote_sessions.src_class": ["outside", "jump-host", "office"],
  "host_artifacts.kind": ARTIFACT_KINDS,
  "host_artifacts.location_class": ["startup", "system", "user-profile", "temp", "share"],
  "host_artifacts.detail": ["signed", "unsigned", "script", "standard", "admin", "rotation", "manual"],
  "exhibits.method": EXHIBIT_METHODS,
  "exhibits.condition": ["original", "re-imaged", "superseded"],
  "exhibits.copy_no": ["1", "2"],
});
