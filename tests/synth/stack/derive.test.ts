// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { canonical, type Json } from "../../../src/base/canonical";
import { makeCompany } from "../../../src/synth/company";
import { TINY_PARAMS } from "../../../src/synth/params";
import { stream } from "../../../src/synth/rng";
import type { Row } from "../../../src/synth/tables";
import { ALERT_COLUMNS, deriveAlert, deriveOcsf, OCSF_COLUMNS, OCSF_DERIVED } from "../../../src/synth/stack/derive";
import { renderKind, type KindContext } from "../../../src/synth/stack/kinds";
import { stackWorld } from "../../../src/synth/stack/world";

const company = makeCompany(TINY_PARAMS);
const world = stackWorld(company);
const ctx = (): KindContext => ({ world, company, rng: stream(TINY_PARAMS.seed, "test:derive") });
const ws = company.hosts.find((h) => h.role === "workstation")!;
const lin = world.agents.find((a) => a.platform === "linux" && a.role === "server")!;
const user = company.users[1]!.account;
const T0 = Date.parse("2026-10-02T22:40:00.000Z");
const one = (kind: string, agent: string, fields: Record<string, string | number>): Row[] => renderKind(kind, T0, agent, fields, ctx());

const SPLIT = (s: string) => s.split(/[\s,]+/).filter((x) => x !== "");
const HEAD = SPLIT("time, class_uid, category_uid, activity_id, type_uid, severity_id");
const EXPECTED_COLUMNS: Record<string, string[]> = {
  ocsf_authentication: SPLIT("time, class_uid, category_uid, activity_id, type_uid, severity_id, user_name, src_endpoint_ip, src_endpoint_port, status, auth_protocol, source_decoder, metadata_product_name, metadata_log_provider, agent_name, agent_ip, ocsf_json, ingested_at"),
  ocsf_network_activity: SPLIT("time, start_time, end_time, class_uid, category_uid, activity_id, type_uid, severity_id, src_endpoint_ip, src_endpoint_port, dst_endpoint_ip, dst_endpoint_port, connection_info_protocol_name, app_name, traffic_bytes_in, traffic_bytes_out, traffic_packets_in, traffic_packets_out, status_code, metadata_product_name, metadata_log_provider, metadata_uid, agent_name, agent_ip, unmapped_json, ocsf_json, ingested_at"),
  ocsf_dns_activity: [...HEAD, ...SPLIT("src_endpoint_ip, src_endpoint_port, dst_endpoint_ip, dst_endpoint_port, query_hostname, query_type, connection_uid, metadata_product_name, agent_name, agent_ip, ocsf_json, ingested_at")],
  ocsf_http_activity: [...HEAD, ...SPLIT("src_endpoint_ip, src_endpoint_port, dst_endpoint_ip, dst_endpoint_port, http_request_method, http_request_host, http_request_uri, http_request_user_agent, http_response_code, duration_ms, metadata_product_name, agent_name, agent_ip, ocsf_json, ingested_at")],
  ocsf_file_activity: [...HEAD, ...SPLIT("file_path, file_type, actor_process_name, source_decoder, metadata_product_name, agent_name, agent_ip, file_hash_md5, file_hash_sha1, file_hash_sha256, ocsf_json, ingested_at")],
  ocsf_detection_finding: [...HEAD, ...SPLIT("finding_title, finding_desc, src_endpoint_ip, dst_endpoint_ip, rule_id, rule_level, source_decoder, metadata_product_name, agent_name, agent_ip, rule_mitre_ids, rule_mitre_tactics, ocsf_json, ingested_at")],
};
const CLASS: Record<string, [number, number]> = {
  ocsf_authentication: [3002, 3], ocsf_network_activity: [4001, 4], ocsf_dns_activity: [4003, 4], ocsf_http_activity: [4002, 4],
  ocsf_file_activity: [1001, 1], ocsf_detection_finding: [2004, 2],
};

/** Rows of every decoder: the archive images to derive from. */
function sample(): Row[] {
  return [
    ...one("winsec.logon", ws.name, { target_user: user, logon_type: 3, ip: "192.0.2.5" }),
    ...one("winsec.logon_failed", ws.name, { target_user: user }),
    ...one("sysmon.process_create", ws.name, { image: "C:\\Programs\\scripthost.exe", rule: 100210 }),
    ...one("sysmon.network_connect", ws.name, { image: "C:\\Programs\\x.exe", dst_ip: "198.51.100.9" }),
    ...one("auditd.execve", lin.name, { user: "s.deploy", exe: "/tmp/x", rule: 100310 }),
    ...one("auditd.execve", lin.name, { user: "s.deploy", exe: "/usr/bin/ls" }),
    ...one("auditd.file_write", lin.name, { user: "s.deploy", exe: "/usr/bin/vi", file: "/etc/example/app.conf" }),
    ...one("sshd.accepted", lin.name, { user, ip: "203.0.113.9", port: 51122, method: "publickey" }),
    ...one("sshd.failed", lin.name, { user, ip: "203.0.113.9", rule: 100402 }),
    ...one("sudo.command", lin.name, { user, command: "/usr/bin/id" }),
    ...one("syscheck.modified", lin.name, { file: "/etc/example/app.conf" }),
    ...one("syscheck.added", lin.name, { file: "/opt/example/bin/helper" }),
    ...one("sensor.connection", ws.name, { src_ip: ws.ip, src_port: 50000, dst_ip: "198.51.100.20", dst_port: 443, bytes_out: 1200, bytes_in: 54000, pkts_out: 10, pkts_in: 40, duration_s: 2.5 }),
    ...one("sensor.connection", ws.name, { src_ip: ws.ip, dst_ip: "198.51.100.21", dst_port: 8443, conn_state: "REJ" }),
    ...one("sensor.dns", ws.name, { src_ip: ws.ip, dst_ip: "192.0.2.53", query: "files.birch.example", qtype: "A", answer: "198.51.100.20" }),
    ...one("sensor.tls", ws.name, { src_ip: ws.ip, dst_ip: "198.51.100.20", sni: "files.birch.example" }),
    ...one("suricata.alert", ws.name, { src_ip: ws.ip, dst_ip: "198.51.100.66", signature: "SYNTH TEST", severity: 1 }),
    ...one("caddy.access", "dmz-web01", { remote_ip: "203.0.113.9", host: "portal.corp.example", method: "POST", uri: "/login", status: 503, duration_s: 0.25 }),
    ...one("unifi.blocked", ws.name, { src_ip: ws.ip, dst_ip: "198.51.100.66", dst_port: 8443 }),
    ...one("unifi.wifi_connected", ws.name, { client_host: ws.name }),
  ];
}
const data = (r: Row) => JSON.parse(String(r.data_json)) as Record<string, Json>;

test("the derived tables and their columns are those of global-constraints", () => {
  expect([...OCSF_DERIVED]).toEqual(["ocsf_authentication", "ocsf_detection_finding", "ocsf_dns_activity", "ocsf_file_activity", "ocsf_http_activity", "ocsf_network_activity"]);
  for (const t of OCSF_DERIVED) expect([...OCSF_COLUMNS[t]!]).toEqual(EXPECTED_COLUMNS[t]!);
  expect([...ALERT_COLUMNS] as string[]).toEqual(SPLIT("timestamp, id, rule_id, rule_level, rule_description, rule_groups, rule_mitre_id, rule_mitre_tactic, agent_id, agent_name, agent_ip, manager_name, decoder_name, location, full_log, data_json"));
});

test("an alert for every archive row at level 3 or more, and none below; its fields are the row's", () => {
  const rows = sample();
  expect(rows.some((r) => Number(r.rule_level) < 3)).toBe(true);
  expect(rows.some((r) => Number(r.rule_level) >= 3)).toBe(true);
  rows.forEach((r, i) => {
    const a = deriveAlert(r, i);
    if (Number(r.rule_level) < 3) { expect(a).toBeNull(); return; }
    expect(a).not.toBeNull();
    expect(Object.keys(a!)).toEqual([...ALERT_COLUMNS]);
    expect(a!.id).toBe(`${Math.floor(Date.parse(String(r.event_timestamp)) / 1000)}.${String(i).padStart(6, "0")}`);
    expect(a!.manager_name).toBe("sec-mgr01");
    for (const [k, from] of [["timestamp", "event_timestamp"], ["rule_id", "rule_id"], ["rule_level", "rule_level"], ["rule_description", "rule_description"], ["rule_mitre_id", "rule_mitre_ids"], ["rule_mitre_tactic", "rule_mitre_tactics"], ["agent_id", "agent_id"], ["agent_name", "agent_name"], ["agent_ip", "agent_ip"], ["decoder_name", "decoder_name"], ["location", "location"], ["full_log", "full_log"], ["data_json", "data_json"]] as const) expect(a![k]).toBe(r[from]!);
    const groups = JSON.parse(String(a!.rule_groups));
    expect(Array.isArray(groups) && groups.length > 0).toBe(true);
    expect(canonical(groups)).toBe(String(a!.rule_groups));
  });
});

test("each OCSF table takes the decoders of global-constraints and no other; a Windows logon gives no authentication row", () => {
  const rows = sample();
  const takes = (t: string, r: Row): boolean => {
    const d = String(r.decoder_name), j = data(r);
    switch (t) {
      case "ocsf_authentication": return ["sshd", "pam", "sudo"].includes(d);
      case "ocsf_network_activity": return d === "zeek-conn" || (d === "json" && j.event_type === "flow");
      case "ocsf_dns_activity": return d === "zeek-dns";
      case "ocsf_http_activity": return d === "json" && "request" in j;
      case "ocsf_file_activity": return (d === "auditd" && "file" in (j.audit as Record<string, Json>)) || d.startsWith("syscheck_");
      case "ocsf_detection_finding": return (d.startsWith("syscheck_") && Number(r.rule_level) >= 5) || ["100210", "100211", "100212", "100213", "100310", "100402", "100404", "100702"].includes(String(r.rule_id));
      default: throw new Error(t);
    }
  };
  for (const t of OCSF_DERIVED) {
    let n = 0;
    for (const r of rows) {
      const out = deriveOcsf(t, r);
      expect({ t, decoder: r.decoder_name, rule: r.rule_id, n: out.length }).toEqual({ t, decoder: r.decoder_name, rule: r.rule_id, n: takes(t, r) ? 1 : 0 });
      for (const o of out) {
        n++;
        expect(Object.keys(o)).toEqual(EXPECTED_COLUMNS[t]!);
        const [cls, cat] = CLASS[t]!;
        expect([o.class_uid, o.category_uid]).toEqual([cls, cat]);
        expect(o.type_uid).toBe(cls * 100 + Number(o.activity_id));
        expect(o.time).toBe(r.event_timestamp);
        expect(o.agent_name).toBe(r.agent_name);
        expect(o.agent_ip).toBe(r.agent_ip);
        expect(o.ingested_at).toBe(r.ingested_at);
        const j = JSON.parse(String(o.ocsf_json)) as Record<string, Json>;
        expect(canonical(j)).toBe(String(o.ocsf_json));
        expect([j.class_uid, j.category_uid, j.activity_id, j.type_uid]).toEqual([o.class_uid, o.category_uid, o.activity_id, o.type_uid]);
        expect(String(o.ocsf_json).length).toBeLessThanOrEqual(4000);
      }
    }
    expect({ t, n: n > 0 }).toEqual({ t, n: true });
  }
  const winLogon = rows.find((r) => r.decoder_name === "windows_eventchannel")!;
  expect(deriveOcsf("ocsf_authentication", winLogon)).toEqual([]);
  expect(() => deriveOcsf("ocsf_vulnerability_finding", winLogon)).toThrow(/not derived/);
});

test("the OCSF images carry the event's own values", () => {
  const [ok] = one("sshd.accepted", lin.name, { user, ip: "203.0.113.9", port: 51122, method: "publickey" });
  const [auth] = deriveOcsf("ocsf_authentication", ok!);
  expect(auth).toMatchObject({ user_name: user, src_endpoint_ip: "203.0.113.9", src_endpoint_port: 51122, status: "Success", auth_protocol: "publickey", source_decoder: "sshd", metadata_product_name: "Linux PAM/SSH" });
  const [bad] = one("sshd.failed", lin.name, { user, ip: "203.0.113.9" });
  expect(deriveOcsf("ocsf_authentication", bad!)[0]!.status).toBe("Failure");

  const [zeek, eve] = one("sensor.connection", ws.name, { src_ip: ws.ip, src_port: 50000, dst_ip: "198.51.100.20", dst_port: 443, bytes_out: 1200, bytes_in: 54000, pkts_out: 10, pkts_in: 40, duration_s: 2.5 });
  const [nz] = deriveOcsf("ocsf_network_activity", zeek!), [ne] = deriveOcsf("ocsf_network_activity", eve!);
  for (const n of [nz!, ne!]) {
    expect(n).toMatchObject({ src_endpoint_ip: ws.ip, src_endpoint_port: 50000, dst_endpoint_ip: "198.51.100.20", dst_endpoint_port: 443, traffic_bytes_out: 1200, traffic_bytes_in: 54000, traffic_packets_out: 10, traffic_packets_in: 40, connection_info_protocol_name: "tcp" });
    expect(n.start_time).toBe(new Date(T0).toISOString());
    expect(n.end_time).toBe(new Date(T0 + 2500).toISOString());
    expect(JSON.parse(String(n.unmapped_json)).community_id).toBe(data(zeek!).community_id as string);
  }
  expect([nz!.metadata_product_name, nz!.metadata_uid]).toEqual(["Zeek", data(zeek!).uid as string]);
  expect([ne!.metadata_product_name, ne!.metadata_uid]).toEqual(["Suricata", String(data(eve!).flow_id)]);
  expect(JSON.parse(String(nz!.unmapped_json)).conn_state).toBe("SF");

  const [dz] = one("sensor.dns", ws.name, { src_ip: ws.ip, dst_ip: "192.0.2.53", query: "files.birch.example", qtype: "A" });
  expect(deriveOcsf("ocsf_dns_activity", dz!)[0]).toMatchObject({ query_hostname: "files.birch.example", query_type: "A", connection_uid: data(dz!).uid as string, metadata_product_name: "Zeek", src_endpoint_ip: ws.ip, dst_endpoint_ip: "192.0.2.53", dst_endpoint_port: 53 });

  const [web] = one("caddy.access", "dmz-web01", { remote_ip: "203.0.113.9", host: "portal.corp.example", method: "POST", uri: "/login", status: 404, duration_s: 0.25, user_agent: "SampleScanner/1.0" });
  expect(deriveOcsf("ocsf_http_activity", web!)[0]).toMatchObject({ src_endpoint_ip: "203.0.113.9", dst_endpoint_ip: world.dmz.web.ip, http_request_method: "POST", http_request_host: "portal.corp.example", http_request_uri: "/login", http_request_user_agent: "SampleScanner/1.0", http_response_code: 404, duration_ms: 250, metadata_product_name: "Caddy", activity_id: 6 });

  const [fim] = one("syscheck.modified", lin.name, { file: "/etc/example/app.conf", sha256: "cd".repeat(32) });
  const sys = data(fim!).syscheck as Record<string, string>;
  expect(deriveOcsf("ocsf_file_activity", fim!)[0]).toMatchObject({ file_path: "/etc/example/app.conf", file_hash_sha256: "cd".repeat(32), file_hash_sha1: sys.sha1_after, file_hash_md5: sys.md5_after, metadata_product_name: "Wazuh FIM", source_decoder: "syscheck_integrity_changed" });
  expect(deriveOcsf("ocsf_detection_finding", fim!)[0]).toMatchObject({ rule_id: "100500", rule_level: 7, metadata_product_name: "Wazuh FIM", finding_title: "Integrity: file modified" });
  const [spray] = one("sshd.failed", lin.name, { user, ip: "203.0.113.9", rule: 100402 });
  expect(deriveOcsf("ocsf_detection_finding", spray!)[0]).toMatchObject({ rule_id: "100402", metadata_product_name: "Wazuh Custom Rule", src_endpoint_ip: "203.0.113.9", rule_mitre_ids: '["T1110.003"]' });
});
