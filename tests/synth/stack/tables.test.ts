// SPDX-License-Identifier: Apache-2.0
// The fifteen tables of the stack layout: names, sources, time columns, columns with their widths, keys, the derived
// tables with their base, and the projected size that guards a stack build before anything is written.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, SynthRefused } from "../../../src/synth/build";
import { DEFAULT_PARAMS, MAX_LAKE_BYTES, type SynthParams } from "../../../src/synth/params";
import { projectedBytes, rowBytes, TABLES, tablesOf } from "../../../src/synth/tables";
import { ALERT_COLUMNS, OCSF_COLUMNS } from "../../../src/synth/stack/derive";
import { ARCHIVE_COLUMNS } from "../../../src/synth/stack/kinds";

const STACK: SynthParams = { ...DEFAULT_PARAMS, layout: "stack" };
const HEAD = "time T24, class_uid I4, category_uid I1, activity_id I1, type_uid I6, severity_id I1";

// global-constraints §Tables, as written there: [source, table, time, columns, keys, derived from]
const SPEC: [string, string, string | null, string, string, string | null][] = [
  ["wazuh-archive", "wazuh_events", "event_timestamp", "event_timestamp T24, agent_id T4, agent_name T14, agent_ip T15, rule_id T6, rule_level I2, rule_description T64, decoder_name T24, location T48, full_log T600, data_json T700, ingested_at T24, rule_mitre_ids T32, rule_mitre_tactics T48", "agent_name, agent_ip, decoder_name, rule_id", null],
  ["wazuh-alerts", "wazuh_alerts", "timestamp", "timestamp T24, id T24, rule_id T6, rule_level I2, rule_description T64, rule_groups T48, rule_mitre_id T32, rule_mitre_tactic T48, agent_id T4, agent_name T14, agent_ip T15, manager_name T10, decoder_name T24, location T48, full_log T600, data_json T700", "agent_name, rule_id", "wazuh_events"],
  ["ocsf", "ocsf_authentication", "time", "time T24, class_uid I4, category_uid I1, activity_id I1, type_uid I6, severity_id I1, user_name T16, src_endpoint_ip T15, src_endpoint_port I5, status T8, auth_protocol T12, source_decoder T8, metadata_product_name T16, metadata_log_provider T16, agent_name T14, agent_ip T15, ocsf_json T400, ingested_at T24", "user_name, src_endpoint_ip, agent_name", "wazuh_events"],
  ["ocsf", "ocsf_network_activity", "time", "time T24, start_time T24, end_time T24, class_uid I4, category_uid I1, activity_id I1, type_uid I6, severity_id I1, src_endpoint_ip T15, src_endpoint_port I5, dst_endpoint_ip T15, dst_endpoint_port I5, connection_info_protocol_name T4, app_name T8, traffic_bytes_in I8, traffic_bytes_out I8, traffic_packets_in I5, traffic_packets_out I5, status_code T4, metadata_product_name T10, metadata_log_provider T16, metadata_uid T20, agent_name T14, agent_ip T15, unmapped_json T160, ocsf_json T500, ingested_at T24", "src_endpoint_ip, dst_endpoint_ip", "wazuh_events"],
  ["ocsf", "ocsf_dns_activity", "time", `${HEAD}, src_endpoint_ip T15, src_endpoint_port I5, dst_endpoint_ip T15, dst_endpoint_port I5, query_hostname T40, query_type T5, connection_uid T18, metadata_product_name T10, agent_name T14, agent_ip T15, ocsf_json T400, ingested_at T24`, "src_endpoint_ip, query_hostname", "wazuh_events"],
  ["ocsf", "ocsf_http_activity", "time", `${HEAD}, src_endpoint_ip T15, src_endpoint_port I5, dst_endpoint_ip T15, dst_endpoint_port I5, http_request_method T6, http_request_host T32, http_request_uri T80, http_request_user_agent T60, http_response_code I3, duration_ms I6, metadata_product_name T10, agent_name T14, agent_ip T15, ocsf_json T500, ingested_at T24`, "src_endpoint_ip, http_request_host", "wazuh_events"],
  ["ocsf", "ocsf_file_activity", "time", `${HEAD}, file_path T80, file_type T8, actor_process_name T32, source_decoder T16, metadata_product_name T10, agent_name T14, agent_ip T15, file_hash_md5 T32, file_hash_sha1 T40, file_hash_sha256 T64, ocsf_json T400, ingested_at T24`, "agent_name, file_hash_sha256", "wazuh_events"],
  ["ocsf", "ocsf_detection_finding", "time", `${HEAD}, finding_title T64, finding_desc T120, src_endpoint_ip T15, dst_endpoint_ip T15, rule_id T6, rule_level I2, source_decoder T24, metadata_product_name T20, agent_name T14, agent_ip T15, rule_mitre_ids T32, rule_mitre_tactics T48, ocsf_json T400, ingested_at T24`, "agent_name, rule_id", "wazuh_events"],
  ["ocsf", "ocsf_vulnerability_finding", "time", `${HEAD}, finding_title T64, finding_desc T120, finding_uid T36, vuln_cve T16, vuln_severity T8, vuln_cvss T4, affected_package T24, affected_package_version T16, resource_type T8, resource_name T14, resource_ip T15, resource_port I5, nvt_name T64, qod I3, task_name T24, reference_url T64, source T12, rule_id T6, rule_level I2, source_decoder T16, metadata_product_name T20, ingested_at T24`, "resource_name, resource_ip, vuln_cve", null],
  ["honeypot", "honeypot_events", "event_time", "event_time T24, ingested_at T24, source T10, honeypot_host T14, peer_ip T15, event_type T16, src_ip T15, dest_ip T15, src_port I5, dest_port I5, proto T4, alert_signature T64, alert_category T32, alert_severity I1, http_hostname T32, http_url T64, http_method T6, http_status I3, http_user_agent T60, dns_query T40, raw T200, http_content_type T24, payload T32, payload_len I5, cred_username T16, cred_password T16", "src_ip, peer_ip", null],
  ["safeline", "safeline_attack_events", "event_time", "event_time T24, id I8, ip T15, protocol I2, host T32, dst_port I5, updated_at I10, start_at I10, end_at I10, deny_count I6, pass_count I6, finished I1, country T12, province T12, city T12", "ip, host", null],
  ["safeline", "waf_requests", "event_time", "event_time T24, request_id T32, event_id I8, client_ip T15, host T32, dst_port I5, method T6, uri T120, rule_id T12, attack_type T20, risk_level T8, action T6, payload T32, user_agent T60", "client_ip, event_id", null],
  ["itsm", "itsm_change_request", "opened_at", "opened_at T24, number T10, type T9, state T12, approval T12, short_description T80, requested_by T16, assigned_to T16, cmdb_ci T14, start_date T24, end_date T24, closed_at T24", "number, cmdb_ci, requested_by", null],
  ["itsm", "itsm_cmdb_ci", null, "name T14, ip_address T15, mac_address T17, sys_class_name T24, business_criticality T20, used_for T12, support_group T24, owned_by T16, install_status T12, u_internet_facing I1, u_data_class T12", "name, ip_address, mac_address", null],
  ["wazuh-agents", "wazuh_agents", null, "agent_id T4, agent_name T14, agent_ip T15, mac T17, os_name T20, os_platform T8, agent_group T16, site T6, status T16", "agent_name, agent_ip, mac", null],
];
const cols = (s: string) => s.split(",").map((x) => x.trim()).map((x) => {
  const [name, w] = x.split(" ") as [string, string];
  return { name, sql: w.startsWith("I") ? "INTEGER" : "TEXT", width: Number(w.slice(1)) };
});
const list = (s: string) => s.split(",").map((x) => x.trim());

test("tablesOf(stack) is the fifteen tables of global-constraints, in name order, with their sources, time columns, widths, keys and bases", () => {
  const tables = tablesOf("stack");
  expect(tables.length).toBe(15);
  const names = tables.map((t) => t.name);
  expect(names).toEqual([...SPEC.map((s) => s[1])].sort());
  expect(new Set(tables.map((t) => t.source))).toEqual(new Set(["wazuh-archive", "wazuh-alerts", "ocsf", "honeypot", "safeline", "wazuh-agents", "itsm"]));
  for (const [source, name, time, columns, keys, from] of SPEC) {
    const t = tables.find((x) => x.name === name)!;
    expect({ name, source: t.source }).toEqual({ name, source });
    expect({ name, columns: t.columns }).toEqual({ name, columns: cols(columns) as never });
    expect({ name, keys: t.keys }).toEqual({ name, keys: list(keys) });
    expect({ name, dt: t.dt }).toEqual({ name, dt: false });
    expect({ name, partitioned: t.partitioned }).toEqual({ name, partitioned: time !== null });
    expect({ name, time: t.time ?? null }).toEqual({ name, time });
    expect({ name, from: t.derive?.from ?? null }).toEqual({ name, from });
    if (time !== null) expect(t.columns[0]!.name).toBe(time);
    expect(t.per_day(STACK)).toBeGreaterThanOrEqual(1);
    expect(rowBytes(t)).toBe(cols(columns).reduce((s, c) => s + c.width, 0));
  }
  // the renderers and derivations write exactly these columns
  const col = (n: string) => tables.find((t) => t.name === n)!.columns.map((c) => c.name);
  expect(col("wazuh_events")).toEqual([...ARCHIVE_COLUMNS]);
  expect(col("wazuh_alerts")).toEqual([...ALERT_COLUMNS]);
  for (const [n, c] of Object.entries(OCSF_COLUMNS)) expect({ n, c: col(n) }).toEqual({ n, c: [...c] });
  // the generic list is untouched
  expect(tablesOf("generic")).toBe(TABLES);
});

test("the stack projection covers every stack table: DEFAULT is above zero and at most 1.4 GB, the largest request is over the limit", () => {
  const def = projectedBytes(STACK);
  expect(def).toBeGreaterThan(0);
  expect(def).toBeLessThanOrEqual(1_400_000_000);
  expect(def).toBeLessThan(MAX_LAKE_BYTES);
  // every table adds to it: the archive alone is less than the whole, and the derived tables weigh something
  const big: SynthParams = { ...STACK, hosts: 3000, users: 2000, days: 90, volume: 4 };
  expect(projectedBytes(big)).toBeGreaterThan(MAX_LAKE_BYTES);
  expect(projectedBytes({ ...STACK, days: 60 })).toBeGreaterThan(def);
  expect(projectedBytes({ ...STACK, scale: 1 })).toBe(def);
  // a stack request is priced as a stack lake, not as the generic one
  expect(def).not.toBe(projectedBytes(DEFAULT_PARAMS));
});

test("an over-size stack request is refused before a file or folder is made", () => {
  const parent = mkdtempSync(join(tmpdir(), "pivot-stack-big-"));
  try {
    const dir = join(parent, "company");
    let err: unknown;
    try { buildSynth(dir, { hosts: 3000, users: 2000, days: 90, volume: 4, layout: "stack" } as never); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(SynthRefused);
    expect(String((err as Error).message)).toMatch(/^the lake is projected at \d+ bytes, over the limit of 2000000000/);
    expect(existsSync(dir)).toBe(false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
