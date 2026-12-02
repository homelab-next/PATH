// SPDX-License-Identifier: Apache-2.0
// The fifteen tables of the stack layout, in seven sources, as the owner's lake names them (Trino's `<schema>.<table>`
// written `<schema>_<table>`; the ITSM's two are modelled, named as an ITSM exports them): their columns with the simulated
// width of each, their keys, their own time columns (no `dt`), the seven tables derived from the archive, and the rows a day each holds.
import { makeCompany, type Company } from "../company";
import type { SynthParams } from "../params";
import type { ColumnSpec, TableSpec } from "../tables";
import { deriveAlert, deriveOcsf } from "./derive";
import { LINES, lineLevel, noisePlan, SCAN_EVERY, worldOf } from "./noise";
import { itsmRowsADay } from "./itsm";
import { QUEUE_LINES, queueLineAlerts } from "./queue-noise";

const T = (name: string, width: number): ColumnSpec => ({ name, sql: "TEXT", width });
const I = (name: string, width: number): ColumnSpec => ({ name, sql: "INTEGER", width });
const HEAD = [T("time", 24), I("class_uid", 4), I("category_uid", 1), I("activity_id", 1), I("type_uid", 6), I("severity_id", 1)];

/**
 * How much larger the stack file is than its rows at their widths: the indexes and the pages' slack, less what the
 * widths overstate (most cells are shorter than their simulated width; a Windows row's full_log, which repeats its
 * event's JSON, is longer). Measured: TINY's file is 1.52 times its rows at their widths, a 60-host lake's 1.36.
 */
export const STACK_FILE_OVERHEAD = 1.5;

/**
 * Which lines of the background feed each derived table, one row an event: the alert index takes every line whose rule
 * is at the alert threshold, the OCSF tables the decoders they map. These are the shares the projection uses; they are
 * exact for the background (each line's rows all map, or none do), so a derived table projects at its base's lines.
 */
export const DERIVED_LINES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  wazuh_alerts: LINES.filter((l) => l.table === "wazuh_events" && lineLevel(l) >= 3).map((l) => l.name),
  ocsf_authentication: ["lx.ssh_ok", "lx.ssh_fail", "lx.sudo"],
  ocsf_network_activity: ["net.conn", "net.flow"],
  ocsf_dns_activity: ["net.zeek_dns"],
  ocsf_http_activity: ["caddy.access"],
  ocsf_file_activity: ["lx.watch", "lx.fim_modified", "lx.fim_added"],
  ocsf_detection_finding: ["lx.fim_modified", "lx.fim_added"],
});

// the company a set of parameters makes, for the projection (pure, so the last one made is kept)
let lastKey = "";
let lastCompany: Company | undefined;
function companyOf(p: SynthParams): Company {
  const key = JSON.stringify(p);
  if (lastCompany === undefined || key !== lastKey) { lastCompany = makeCompany(p); lastKey = key; }
  return lastCompany;
}

/** The background's rows a day of each stack table (on a scan day for the vulnerability table; once for the agent list). */
export function stackRowsADay(p: SynthParams): Record<string, number> {
  const c = companyOf(p);
  const { counts, false_positives } = noisePlan(c);
  const sum = (lines: readonly string[]): number => lines.reduce((s, l) => s + counts[l]!, 0);
  const archive = sum(LINES.filter((l) => l.table === "wazuh_events").map((l) => l.name));
  const out: Record<string, number> = {
    wazuh_events: archive,
    honeypot_events: counts.honeypot!,
    safeline_attack_events: counts.safeline!,
    // 1 to 20 requests an event, 10.5 on average
    waf_requests: Math.round(counts.safeline! * 10.5),
    ocsf_vulnerability_finding: counts.vulnerability!,
    wazuh_agents: worldOf(c).agents.length,
    itsm_change_request: itsmRowsADay(c).changes,
    itsm_cmdb_ci: itsmRowsADay(c).cmdb,
  };
  for (const [t, lines] of Object.entries(DERIVED_LINES)) out[t] = sum(lines);
  // the false positives are Sysmon 1 rows that carry a custom rule: alerts and findings
  out.wazuh_alerts! += false_positives;
  out.ocsf_detection_finding! += false_positives;
  return out;
}

/** The rows each event of a queue line writes to each table: its archive rows and their images. */
const QUEUE_ROWS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  "q.tmp_exec": { wazuh_events: 1, wazuh_alerts: 1, ocsf_detection_finding: 1 },
  "q.ssh_burst": { wazuh_events: 9, wazuh_alerts: 9, ocsf_authentication: 9, ocsf_detection_finding: 1 },
  "q.group_add": { wazuh_events: 1, wazuh_alerts: 1 },
  "q.encoded": { wazuh_events: 1, wazuh_alerts: 1, ocsf_detection_finding: 1 },
  "q.ssh_outside": { wazuh_events: 1, wazuh_alerts: 1, ocsf_authentication: 1, ocsf_detection_finding: 1 },
  "q.encoded_fp": { wazuh_events: 1, wazuh_alerts: 1, ocsf_detection_finding: 1 },
  "q.big_upload": { wazuh_events: 2, wazuh_alerts: 1, ocsf_network_activity: 2, ocsf_detection_finding: 1 },
};

/** The queue lines' rows of each stack table over the whole period (the top-up's few rows, at most eight, are left out; a burst's alerts counted). */
export function stackQueueRows(p: SynthParams): Record<string, number> {
  const c = companyOf(p);
  const out: Record<string, number> = {};
  for (const l of QUEUE_LINES) {
    const n = queueLineAlerts(c, l);
    for (const [t, k] of Object.entries(QUEUE_ROWS[l.name]!)) out[t] = (out[t] ?? 0) + n * k;
    // a covered line's changes: one a burst, at most one an alert
    if (l.covered && n > 0) out.itsm_change_request = (out.itsm_change_request ?? 0) + n;
  }
  return out;
}

const perDay = (name: string) => (p: SynthParams): number => stackRowsADay(p)[name]!;

const table = (source: string, name: string, time: string, columns: ColumnSpec[], keys: string[], derive?: TableSpec["derive"]): TableSpec =>
  ({ source, name, partitioned: true, time, dt: false, columns, keys, per_day: perDay(name), ...(derive === undefined ? {} : { derive }) });
/** A table whose rows are numbered per day (an id by the day and the rank): an effects storyline may not tag a row of it. */
const seq = (t: TableSpec): TableSpec => ({ ...t, sequenced: true });
const fromArchive = (name: string): TableSpec["derive"] => ({ from: "wazuh_events", map: (row) => deriveOcsf(name, row) });

const ALL: TableSpec[] = [
  table("wazuh-archive", "wazuh_events", "event_timestamp",
    [T("event_timestamp", 24), T("agent_id", 4), T("agent_name", 14), T("agent_ip", 15), T("rule_id", 6), I("rule_level", 2), T("rule_description", 64), T("decoder_name", 24),
      T("location", 48), T("full_log", 600), T("data_json", 700), T("ingested_at", 24), T("rule_mitre_ids", 32), T("rule_mitre_tactics", 48)],
    ["agent_name", "agent_ip", "decoder_name", "rule_id"]),
  seq(table("wazuh-alerts", "wazuh_alerts", "timestamp",
    [T("timestamp", 24), T("id", 24), T("rule_id", 6), I("rule_level", 2), T("rule_description", 64), T("rule_groups", 48), T("rule_mitre_id", 32), T("rule_mitre_tactic", 48),
      T("agent_id", 4), T("agent_name", 14), T("agent_ip", 15), T("manager_name", 10), T("decoder_name", 24), T("location", 48), T("full_log", 600), T("data_json", 700)],
    ["agent_name", "rule_id"],
    { from: "wazuh_events", map: (row, _c, index) => { const a = deriveAlert(row, index ?? 0); return a === null ? [] : [a]; } })),
  table("ocsf", "ocsf_authentication", "time",
    [...HEAD, T("user_name", 16), T("src_endpoint_ip", 15), I("src_endpoint_port", 5), T("status", 8), T("auth_protocol", 12), T("source_decoder", 8), T("metadata_product_name", 16),
      T("metadata_log_provider", 16), T("agent_name", 14), T("agent_ip", 15), T("ocsf_json", 400), T("ingested_at", 24)],
    ["user_name", "src_endpoint_ip", "agent_name"], fromArchive("ocsf_authentication")),
  table("ocsf", "ocsf_network_activity", "time",
    [T("time", 24), T("start_time", 24), T("end_time", 24), I("class_uid", 4), I("category_uid", 1), I("activity_id", 1), I("type_uid", 6), I("severity_id", 1),
      T("src_endpoint_ip", 15), I("src_endpoint_port", 5), T("dst_endpoint_ip", 15), I("dst_endpoint_port", 5), T("connection_info_protocol_name", 4), T("app_name", 8),
      I("traffic_bytes_in", 8), I("traffic_bytes_out", 8), I("traffic_packets_in", 5), I("traffic_packets_out", 5), T("status_code", 4), T("metadata_product_name", 10),
      T("metadata_log_provider", 16), T("metadata_uid", 20), T("agent_name", 14), T("agent_ip", 15), T("unmapped_json", 160), T("ocsf_json", 500), T("ingested_at", 24)],
    ["src_endpoint_ip", "dst_endpoint_ip"], fromArchive("ocsf_network_activity")),
  table("ocsf", "ocsf_dns_activity", "time",
    [...HEAD, T("src_endpoint_ip", 15), I("src_endpoint_port", 5), T("dst_endpoint_ip", 15), I("dst_endpoint_port", 5), T("query_hostname", 40), T("query_type", 5),
      T("connection_uid", 18), T("metadata_product_name", 10), T("agent_name", 14), T("agent_ip", 15), T("ocsf_json", 400), T("ingested_at", 24)],
    ["src_endpoint_ip", "query_hostname"], fromArchive("ocsf_dns_activity")),
  table("ocsf", "ocsf_http_activity", "time",
    [...HEAD, T("src_endpoint_ip", 15), I("src_endpoint_port", 5), T("dst_endpoint_ip", 15), I("dst_endpoint_port", 5), T("http_request_method", 6), T("http_request_host", 32),
      T("http_request_uri", 80), T("http_request_user_agent", 60), I("http_response_code", 3), I("duration_ms", 6), T("metadata_product_name", 10), T("agent_name", 14),
      T("agent_ip", 15), T("ocsf_json", 500), T("ingested_at", 24)],
    ["src_endpoint_ip", "http_request_host"], fromArchive("ocsf_http_activity")),
  table("ocsf", "ocsf_file_activity", "time",
    [...HEAD, T("file_path", 80), T("file_type", 8), T("actor_process_name", 32), T("source_decoder", 16), T("metadata_product_name", 10), T("agent_name", 14), T("agent_ip", 15),
      T("file_hash_md5", 32), T("file_hash_sha1", 40), T("file_hash_sha256", 64), T("ocsf_json", 400), T("ingested_at", 24)],
    ["agent_name", "file_hash_sha256"], fromArchive("ocsf_file_activity")),
  table("ocsf", "ocsf_detection_finding", "time",
    [...HEAD, T("finding_title", 64), T("finding_desc", 120), T("src_endpoint_ip", 15), T("dst_endpoint_ip", 15), T("rule_id", 6), I("rule_level", 2), T("source_decoder", 24),
      T("metadata_product_name", 20), T("agent_name", 14), T("agent_ip", 15), T("rule_mitre_ids", 32), T("rule_mitre_tactics", 48), T("ocsf_json", 400), T("ingested_at", 24)],
    ["agent_name", "rule_id"], fromArchive("ocsf_detection_finding")),
  table("ocsf", "ocsf_vulnerability_finding", "time",
    [...HEAD, T("finding_title", 64), T("finding_desc", 120), T("finding_uid", 36), T("vuln_cve", 16), T("vuln_severity", 8), T("vuln_cvss", 4), T("affected_package", 24),
      T("affected_package_version", 16), T("resource_type", 8), T("resource_name", 14), T("resource_ip", 15), I("resource_port", 5), T("nvt_name", 64), I("qod", 3), T("task_name", 24),
      T("reference_url", 64), T("source", 12), T("rule_id", 6), I("rule_level", 2), T("source_decoder", 16), T("metadata_product_name", 20), T("ingested_at", 24)],
    ["resource_name", "resource_ip", "vuln_cve"]),
  table("honeypot", "honeypot_events", "event_time",
    [T("event_time", 24), T("ingested_at", 24), T("source", 10), T("honeypot_host", 14), T("peer_ip", 15), T("event_type", 16), T("src_ip", 15), T("dest_ip", 15), I("src_port", 5),
      I("dest_port", 5), T("proto", 4), T("alert_signature", 64), T("alert_category", 32), I("alert_severity", 1), T("http_hostname", 32), T("http_url", 64), T("http_method", 6),
      I("http_status", 3), T("http_user_agent", 60), T("dns_query", 40), T("raw", 200), T("http_content_type", 24), T("payload", 32), I("payload_len", 5), T("cred_username", 16),
      T("cred_password", 16)],
    ["src_ip", "peer_ip"]),
  seq(table("safeline", "safeline_attack_events", "event_time",
    [T("event_time", 24), I("id", 8), T("ip", 15), I("protocol", 2), T("host", 32), I("dst_port", 5), I("updated_at", 10), I("start_at", 10), I("end_at", 10), I("deny_count", 6),
      I("pass_count", 6), I("finished", 1), T("country", 12), T("province", 12), T("city", 12)],
    ["ip", "host"])),
  table("safeline", "waf_requests", "event_time",
    [T("event_time", 24), T("request_id", 32), I("event_id", 8), T("client_ip", 15), T("host", 32), I("dst_port", 5), T("method", 6), T("uri", 120), T("rule_id", 12),
      T("attack_type", 20), T("risk_level", 8), T("action", 6), T("payload", 32), T("user_agent", 60)],
    ["client_ip", "event_id"]),
  seq(table("itsm", "itsm_change_request", "opened_at",
    [T("opened_at", 24), T("number", 10), T("type", 9), T("state", 12), T("approval", 12), T("short_description", 80), T("requested_by", 16), T("assigned_to", 16),
      T("cmdb_ci", 14), T("start_date", 24), T("end_date", 24), T("closed_at", 24)],
    ["number", "cmdb_ci", "requested_by"])),
  {
    source: "itsm", name: "itsm_cmdb_ci", partitioned: false, dt: false,
    columns: [T("name", 14), T("ip_address", 15), T("mac_address", 17), T("sys_class_name", 24), T("business_criticality", 20), T("used_for", 12), T("support_group", 24),
      T("owned_by", 16), T("install_status", 12), I("u_internet_facing", 1), T("u_data_class", 12)],
    keys: ["name", "ip_address", "mac_address"], per_day: perDay("itsm_cmdb_ci"),
  },
  {
    source: "wazuh-agents", name: "wazuh_agents", partitioned: false, dt: false,
    columns: [T("agent_id", 4), T("agent_name", 14), T("agent_ip", 15), T("mac", 17), T("os_name", 20), T("os_platform", 8), T("agent_group", 16), T("site", 6), T("status", 16)],
    keys: ["agent_name", "agent_ip", "mac"], per_day: perDay("wazuh_agents"),
  },
];

/** The fifteen stack tables, in name order. */
export const STACK_TABLES: readonly TableSpec[] = Object.freeze([...ALL].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)));

const width = (t: TableSpec): number => t.columns.reduce((s, c) => s + c.width, 0);

/** What a stack lake file is projected to weigh: every table, base and derived, its rows a day for each day (the scan's on scan days, the agent list once) and the queue lines' rows, at its width, with the overhead. */
export function stackProjectedBytes(p: SynthParams): number {
  const rows = stackRowsADay(p);
  const queue = stackQueueRows(p);
  const scanDays = Array.from({ length: p.days }, (_, n) => n).filter((n) => n % SCAN_EVERY === 0).length;
  let total = 0;
  for (const t of STACK_TABLES) {
    const days = !t.partitioned ? 1 : t.name === "ocsf_vulnerability_finding" ? scanDays : p.days;
    total += (rows[t.name]! * days + (queue[t.name] ?? 0)) * width(t) * STACK_FILE_OVERHEAD;
  }
  return Math.ceil(total);
}
