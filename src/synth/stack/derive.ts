// SPDX-License-Identifier: Apache-2.0
// The images of one archive row in the alert index and in OCSF, as the stack's pipeline makes them: an alert for every
// row at the alert threshold or above, and an OCSF row for the decoders each class takes. Pure functions of the row, so
// the derived tables follow the archive (its storylines and its defects) and are never generated on their own.
import { canonical, type Json } from "../../base/canonical";
import type { Row } from "../tables";
import { DECODER_GROUPS, suricataMs } from "./kinds";

/** The alert threshold: the alert index holds exactly the archive rows at this level or above. */
export const ALERT_LEVEL = 3;
export const MANAGER_NAME = "sec-mgr01";

export const ALERT_COLUMNS = ["timestamp", "id", "rule_id", "rule_level", "rule_description", "rule_groups", "rule_mitre_id", "rule_mitre_tactic", "agent_id", "agent_name", "agent_ip", "manager_name", "decoder_name", "location", "full_log", "data_json"] as const;

const HEAD = ["time", "class_uid", "category_uid", "activity_id", "type_uid", "severity_id"] as const;
export const OCSF_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  ocsf_authentication: [...HEAD, "user_name", "src_endpoint_ip", "src_endpoint_port", "status", "auth_protocol", "source_decoder", "metadata_product_name", "metadata_log_provider", "agent_name", "agent_ip", "ocsf_json", "ingested_at"],
  ocsf_detection_finding: [...HEAD, "finding_title", "finding_desc", "src_endpoint_ip", "dst_endpoint_ip", "rule_id", "rule_level", "source_decoder", "metadata_product_name", "agent_name", "agent_ip", "rule_mitre_ids", "rule_mitre_tactics", "ocsf_json", "ingested_at"],
  ocsf_dns_activity: [...HEAD, "src_endpoint_ip", "src_endpoint_port", "dst_endpoint_ip", "dst_endpoint_port", "query_hostname", "query_type", "connection_uid", "metadata_product_name", "agent_name", "agent_ip", "ocsf_json", "ingested_at"],
  ocsf_file_activity: [...HEAD, "file_path", "file_type", "actor_process_name", "source_decoder", "metadata_product_name", "agent_name", "agent_ip", "file_hash_md5", "file_hash_sha1", "file_hash_sha256", "ocsf_json", "ingested_at"],
  ocsf_http_activity: [...HEAD, "src_endpoint_ip", "src_endpoint_port", "dst_endpoint_ip", "dst_endpoint_port", "http_request_method", "http_request_host", "http_request_uri", "http_request_user_agent", "http_response_code", "duration_ms", "metadata_product_name", "agent_name", "agent_ip", "ocsf_json", "ingested_at"],
  ocsf_network_activity: ["time", "start_time", "end_time", "class_uid", "category_uid", "activity_id", "type_uid", "severity_id", "src_endpoint_ip", "src_endpoint_port", "dst_endpoint_ip", "dst_endpoint_port", "connection_info_protocol_name", "app_name", "traffic_bytes_in", "traffic_bytes_out", "traffic_packets_in", "traffic_packets_out", "status_code", "metadata_product_name", "metadata_log_provider", "metadata_uid", "agent_name", "agent_ip", "unmapped_json", "ocsf_json", "ingested_at"],
};
/** The six OCSF tables made from the archive, in name order. */
export const OCSF_DERIVED: readonly string[] = Object.freeze(Object.keys(OCSF_COLUMNS).sort());

const CLASSES: Record<string, [number, number]> = {
  ocsf_authentication: [3002, 3], ocsf_network_activity: [4001, 4], ocsf_dns_activity: [4003, 4], ocsf_http_activity: [4002, 4],
  ocsf_file_activity: [1001, 1], ocsf_detection_finding: [2004, 2],
};
/** sshd's success rules: from inside (100400) and from an outside address (100404). */
const SSH_SUCCESS = new Set(["100400", "100404"]);
/** The custom rules whose alerts become OCSF detection findings: the Sysmon, auditd and sshd rules, and the three content rules (ruling K4). */
const CUSTOM_FINDINGS = new Set(["100210", "100211", "100212", "100213", "100310", "100402", "100404", "100702"]);
const LOG_PROVIDER = "wazuh";
const HTTP_ACTIVITY: Record<string, number> = { CONNECT: 1, DELETE: 2, GET: 3, HEAD: 4, OPTIONS: 5, POST: 6, PUT: 7, TRACE: 8 };
const CONN_ACTIVITY: Record<string, number> = { REJ: 5, S0: 4, RSTO: 3, RSTR: 3 };

/** The alert index's image of an archive row, or null below the threshold. `index` is the row's place in its day. */
export function deriveAlert(row: Row, index: number): Row | null {
  if (Number(row.rule_level) < ALERT_LEVEL) return null;
  const secs = Math.floor(Date.parse(String(row.event_timestamp)) / 1000);
  return {
    timestamp: row.event_timestamp!, id: `${secs}.${String(index).padStart(6, "0")}`, rule_id: row.rule_id!, rule_level: row.rule_level!,
    rule_description: row.rule_description!, rule_groups: canonical(DECODER_GROUPS[String(row.decoder_name)] ?? ["wazuh"]),
    rule_mitre_id: row.rule_mitre_ids!, rule_mitre_tactic: row.rule_mitre_tactics!, agent_id: row.agent_id!, agent_name: row.agent_name!,
    agent_ip: row.agent_ip!, manager_name: MANAGER_NAME, decoder_name: row.decoder_name!, location: row.location!, full_log: row.full_log!, data_json: row.data_json!,
  };
}

type Obj = Record<string, Json>;
const obj = (x: Json | undefined): Obj => (x !== null && typeof x === "object" && !Array.isArray(x) ? x : {});
const parse = (s: unknown): Obj => obj(JSON.parse(String(s)) as Json);
const text = (x: Json | undefined): string | null => (x === undefined || x === null || x === "" ? null : String(x));
const int = (x: Json | undefined): number | null => (x === undefined || x === null || x === "" ? null : Number(x));
/** OCSF severity_id from a Wazuh rule level. */
const severityOf = (level: number): number => (level >= 12 ? 5 : level >= 10 ? 4 : level >= 6 ? 3 : level >= 3 ? 2 : 1);
/** A JSON object without its null and undefined members, at any depth. */
function compact(o: Obj): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === null || v === undefined) continue;
    out[k] = typeof v === "object" && !Array.isArray(v) ? compact(v) : v;
  }
  return out;
}

interface Head { cls: number; cat: number; activity: number; row: Row }
function head(table: string, row: Row, activity: number): Head {
  const [cls, cat] = CLASSES[table]!;
  return { cls, cat, activity, row };
}
function finish(table: string, h: Head, cols: Record<string, string | number | null>, ocsf: Obj): Row {
  const severity = severityOf(Number(h.row.rule_level));
  const base = { time: h.row.event_timestamp!, class_uid: h.cls, category_uid: h.cat, activity_id: h.activity, type_uid: h.cls * 100 + h.activity, severity_id: severity };
  const json = compact({
    class_uid: h.cls, category_uid: h.cat, activity_id: h.activity, type_uid: h.cls * 100 + h.activity, severity_id: severity,
    time: Date.parse(String(h.row.event_timestamp)), device: { hostname: String(h.row.agent_name), ip: String(h.row.agent_ip) }, ...ocsf,
  });
  const all: Record<string, string | number | null> = { ...base, ...cols, agent_name: h.row.agent_name!, agent_ip: h.row.agent_ip!, ocsf_json: canonical(json), ingested_at: h.row.ingested_at! };
  const out: Row = {};
  for (const c of OCSF_COLUMNS[table]!) {
    if (!(c in all)) throw new Error(`${table}: no value for ${c}`);
    out[c] = all[c]!;
  }
  if (String(out.ocsf_json).length > 4000) throw new Error(`${table}: ocsf_json is over 4000 characters`);
  return out;
}

function authentication(row: Row): Row[] {
  const d = String(row.decoder_name);
  if (d !== "sshd" && d !== "pam" && d !== "sudo") return [];
  const j = parse(row.data_json);
  const sudo = d === "sudo";
  const status = sudo || SSH_SUCCESS.has(String(row.rule_id)) ? "Success" : "Failure";
  const proto = sudo ? "sudo" : (/(?:Accepted|Failed) (\S+) for/.exec(String(row.full_log))?.[1] ?? null);
  const user = text(sudo ? j.srcuser : j.dstuser);
  const h = head("ocsf_authentication", row, sudo ? 99 : 1);
  return [finish("ocsf_authentication", h, {
    user_name: user, src_endpoint_ip: text(j.srcip), src_endpoint_port: int(j.srcport), status, auth_protocol: proto,
    source_decoder: d, metadata_product_name: "Linux PAM/SSH", metadata_log_provider: LOG_PROVIDER,
  }, { user: { name: user }, src_endpoint: { ip: text(j.srcip), port: int(j.srcport) }, status, auth_protocol: proto, metadata: { product: { name: "Linux PAM/SSH" }, log_provider: LOG_PROVIDER } })];
}

function network(row: Row): Row[] {
  const d = String(row.decoder_name);
  const log = d === "zeek-conn" || d === "json" ? parse(row.full_log) : {};
  const zeek = d === "zeek-conn";
  if (!zeek && !(d === "json" && log.event_type === "flow")) return [];
  const t = Date.parse(String(row.event_timestamp));
  let v: { src: string; sport: number; dst: string; dport: number; proto: string; app: string | null; bin: number; bout: number; pin: number; pout: number; start: number; end: number; status: string; product: string; uid: string; cid: string; state: string | null; activity: number };
  if (zeek) {
    const state = String(log.conn_state);
    v = {
      src: String(log["id.orig_h"]), sport: Number(log["id.orig_p"]), dst: String(log["id.resp_h"]), dport: Number(log["id.resp_p"]), proto: String(log.proto),
      app: text(log.service), bin: Number(log.resp_bytes), bout: Number(log.orig_bytes), pin: Number(log.resp_pkts), pout: Number(log.orig_pkts),
      start: t, end: t + Math.round(Number(log.duration) * 1000), status: state, product: "Zeek", uid: String(log.uid), cid: String(log.community_id), state,
      activity: CONN_ACTIVITY[state] ?? 6,
    };
  } else {
    const f = obj(log.flow);
    v = {
      src: String(log.src_ip), sport: Number(log.src_port), dst: String(log.dest_ip), dport: Number(log.dest_port), proto: String(log.proto).toLowerCase(),
      app: text(log.app_proto), bin: Number(f.bytes_toclient), bout: Number(f.bytes_toserver), pin: Number(f.pkts_toclient), pout: Number(f.pkts_toserver),
      start: suricataMs(String(f.start)), end: suricataMs(String(f.end)), status: String(f.state), product: "Suricata", uid: String(log.flow_id), cid: String(log.community_id), state: null,
      activity: 6,
    };
  }
  const h = head("ocsf_network_activity", row, v.activity);
  const unmapped = { community_id: v.cid, conn_state: v.state };
  return [finish("ocsf_network_activity", h, {
    start_time: new Date(v.start).toISOString(), end_time: new Date(v.end).toISOString(),
    src_endpoint_ip: v.src, src_endpoint_port: v.sport, dst_endpoint_ip: v.dst, dst_endpoint_port: v.dport, connection_info_protocol_name: v.proto, app_name: v.app,
    traffic_bytes_in: v.bin, traffic_bytes_out: v.bout, traffic_packets_in: v.pin, traffic_packets_out: v.pout, status_code: v.status,
    metadata_product_name: v.product, metadata_log_provider: LOG_PROVIDER, metadata_uid: v.uid, unmapped_json: canonical(unmapped),
  }, {
    start_time: v.start, end_time: v.end, src_endpoint: { ip: v.src, port: v.sport }, dst_endpoint: { ip: v.dst, port: v.dport },
    connection_info: { protocol_name: v.proto }, app_name: v.app, traffic: { bytes_in: v.bin, bytes_out: v.bout, packets_in: v.pin, packets_out: v.pout },
    status_code: v.status, metadata: { product: { name: v.product }, log_provider: LOG_PROVIDER, uid: v.uid }, unmapped,
  })];
}

function dns(row: Row): Row[] {
  if (row.decoder_name !== "zeek-dns") return [];
  const j = parse(row.data_json);
  const h = head("ocsf_dns_activity", row, 1);
  const q = { hostname: text(j.query), type: text(j.qtype) };
  return [finish("ocsf_dns_activity", h, {
    src_endpoint_ip: text(j.srcip), src_endpoint_port: int(j.srcport), dst_endpoint_ip: text(j.dstip), dst_endpoint_port: int(j.dstport),
    query_hostname: q.hostname, query_type: q.type, connection_uid: text(j.uid), metadata_product_name: "Zeek",
  }, { src_endpoint: { ip: text(j.srcip), port: int(j.srcport) }, dst_endpoint: { ip: text(j.dstip), port: int(j.dstport) }, query: q, connection_info: { uid: text(j.uid) }, metadata: { product: { name: "Zeek" } } })];
}

function http(row: Row): Row[] {
  if (row.decoder_name !== "json") return [];
  const log = parse(row.full_log);
  if (!("request" in log)) return [];
  const req = obj(log.request);
  const ua = obj(req.headers)["User-Agent"];
  const agent = Array.isArray(ua) ? text(ua[0]) : text(ua);
  const method = String(req.method);
  const h = head("ocsf_http_activity", row, HTTP_ACTIVITY[method.toUpperCase()] ?? 99);
  const v = { src: text(req.remote_ip), sport: int(req.remote_port), dst: String(row.agent_ip), dport: 443, host: text(req.host), uri: text(req.uri), code: Number(log.status), ms: Math.round(Number(log.duration) * 1000) };
  return [finish("ocsf_http_activity", h, {
    src_endpoint_ip: v.src, src_endpoint_port: v.sport, dst_endpoint_ip: v.dst, dst_endpoint_port: v.dport, http_request_method: method,
    http_request_host: v.host, http_request_uri: v.uri, http_request_user_agent: agent, http_response_code: v.code, duration_ms: v.ms, metadata_product_name: "Caddy",
  }, {
    src_endpoint: { ip: v.src, port: v.sport }, dst_endpoint: { ip: v.dst, port: v.dport },
    http_request: { http_method: method, url: { hostname: v.host, path: v.uri }, user_agent: agent }, http_response: { code: v.code }, duration: v.ms, metadata: { product: { name: "Caddy" } },
  })];
}

function file(row: Row): Row[] {
  const d = String(row.decoder_name);
  const j = parse(row.data_json);
  let v: { path: string | null; actor: string | null; product: string; md5: string | null; sha1: string | null; sha256: string | null; activity: number };
  if (d === "auditd") {
    const a = obj(j.audit);
    if (!("file" in a)) return [];
    v = { path: text(obj(a.file).name), actor: text(a.exe), product: "auditd", md5: null, sha1: null, sha256: null, activity: 3 };
  } else if (d.startsWith("syscheck_")) {
    const s = obj(j.syscheck);
    v = { path: text(s.path), actor: null, product: "Wazuh FIM", md5: text(s.md5_after), sha1: text(s.sha1_after), sha256: text(s.sha256_after), activity: s.event === "added" ? 1 : 3 };
  } else return [];
  const h = head("ocsf_file_activity", row, v.activity);
  return [finish("ocsf_file_activity", h, {
    file_path: v.path, file_type: "Regular", actor_process_name: v.actor, source_decoder: d, metadata_product_name: v.product,
    file_hash_md5: v.md5, file_hash_sha1: v.sha1, file_hash_sha256: v.sha256,
  }, {
    file: { path: v.path, type: "Regular", hashes: v.sha256 === null ? null : [{ algorithm: "MD5", value: v.md5 }, { algorithm: "SHA-1", value: v.sha1 }, { algorithm: "SHA-256", value: v.sha256 }] },
    actor: v.actor === null ? null : { process: { name: v.actor } }, metadata: { product: { name: v.product } },
  })];
}

function detection(row: Row): Row[] {
  const d = String(row.decoder_name);
  const fim = d.startsWith("syscheck_") && Number(row.rule_level) >= 5;
  if (!fim && !CUSTOM_FINDINGS.has(String(row.rule_id))) return [];
  const product = fim ? "Wazuh FIM" : "Wazuh Custom Rule";
  const j = parse(row.data_json);
  const ed = obj(obj(j.win).eventdata);
  const src = text(j.srcip ?? j.src_ip ?? ed.sourceIp), dst = text(j.dstip ?? j.dest_ip ?? ed.destinationIp);
  const title = String(row.rule_description), desc = `${title} on ${String(row.agent_name)}`;
  const h = head("ocsf_detection_finding", row, 1);
  return [finish("ocsf_detection_finding", h, {
    finding_title: title, finding_desc: desc, src_endpoint_ip: src, dst_endpoint_ip: dst, rule_id: row.rule_id!, rule_level: row.rule_level!,
    source_decoder: d, metadata_product_name: product, rule_mitre_ids: row.rule_mitre_ids!, rule_mitre_tactics: row.rule_mitre_tactics!,
  }, {
    finding_info: { title, desc, analytic: { uid: String(row.rule_id) } }, src_endpoint: src === null ? null : { ip: src }, dst_endpoint: dst === null ? null : { ip: dst },
    attacks: JSON.parse(String(row.rule_mitre_ids)) as Json, metadata: { product: { name: product } },
  })];
}

const DERIVE: Record<string, (row: Row) => Row[]> = {
  ocsf_authentication: authentication, ocsf_network_activity: network, ocsf_dns_activity: dns, ocsf_http_activity: http,
  ocsf_file_activity: file, ocsf_detection_finding: detection,
};

/** The rows `table` holds for one archive row: none when the table does not take the row's decoder, else one. */
export function deriveOcsf(table: string, row: Row): Row[] {
  const f = DERIVE[table];
  if (f === undefined) throw new Error(`${table} is not derived from the archive; the derived OCSF tables are ${OCSF_DERIVED.join(", ")}`);
  return f(row);
}
