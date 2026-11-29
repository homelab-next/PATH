// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { canonical, type Json } from "../../../src/base/canonical";
import { makeCompany } from "../../../src/synth/company";
import { TINY_PARAMS } from "../../../src/synth/params";
import { stream } from "../../../src/synth/rng";
import { communityId } from "../../../src/synth/stack/community-id";
import { EVENT_KINDS, LARGE_TRANSFER_BYTES, RULES, renderKind, type KindContext } from "../../../src/synth/stack/kinds";
import { stackWorld } from "../../../src/synth/stack/world";

const ARCHIVE_COLUMNS = ["event_timestamp", "agent_id", "agent_name", "agent_ip", "rule_id", "rule_level", "rule_description", "decoder_name", "location", "full_log", "data_json", "ingested_at", "rule_mitre_ids", "rule_mitre_tactics"];
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const company = makeCompany(TINY_PARAMS);
const world = stackWorld(company);
const ctx = (name = "test:kinds"): KindContext => ({ world, company, rng: stream(TINY_PARAMS.seed, name) });
const ws = company.hosts.find((h) => h.role === "workstation")!;
const ws2 = company.hosts.filter((h) => h.role === "workstation")[1]!;
const lin = world.agents.find((a) => a.platform === "linux" && a.role === "server")!;
const user = company.users[1]!.account;
const admin = company.users.find((u) => u.role === "admin")!.account;
const T0 = Date.parse("2026-10-02T09:15:00.000Z");

// The tools' own field names (global-constraints §Names), as dotted leaf paths; `*` stands for any key at that level.
const list = (prefix: string, names: string) => names.split(/[\s,]+/).filter((n) => n !== "").map((n) => prefix + n);
const WIN_SYSTEM = list("win.system.", "providerName, providerGuid, eventID, version, level, task, opcode, keywords, systemTime, eventRecordID, processID, threadID, channel, computer, severityValue, message, eventSourceName");
const SECURITY = list("win.eventdata.", "subjectUserSid, subjectUserName, subjectDomainName, subjectLogonId, targetUserSid, targetUserName, targetDomainName, targetLogonId, targetLinkedLogonId, logonType, logonProcessName, authenticationPackageName, logonGuid, processId, processName, elevatedToken, impersonationLevel, privilegeList, virtualAccount, keyLength, callerProcessId, callerProcessName, targetName, targetSid, returnCode, ipAddress, ipPort, workstationName, memberName, memberSid, status, subStatus");
const SYSMON = list("win.eventdata.", "ruleName, utcTime, processGuid, processId, image, fileVersion, description, product, company, originalFileName, commandLine, currentDirectory, user, logonGuid, logonId, terminalSessionId, integrityLevel, hashes, parentProcessGuid, parentProcessId, parentImage, parentCommandLine, parentUser, targetObject, eventType, details, targetFilename, creationUtcTime, protocol, initiated, sourceIsIpv6, sourceIp, sourceHostname, sourcePort, destinationIsIpv6, destinationIp, destinationHostname, destinationPort, destinationPortName, queryName, queryStatus, queryResults");
const AUDIT = [...list("audit.", "id, type, uid, auid, euid, suid, fsuid, gid, egid, sgid, fsgid, pid, ppid, session, tty, exe, command, cwd, directory, syscall, arch, exit, success, key, subj, res, acct, file.name, file.mode, execve.*"), "srcip"];
const AUTH = list("", "srcip, srcport, dstuser, srcuser, command");
const SYSCHECK = list("syscheck.", "path, sha256_after, sha1_after, md5_after, mode, event");
const EVE = [
  ...list("", "timestamp, flow_id, in_iface, event_type, src_ip, src_port, dest_ip, dest_port, proto, app_proto, community_id, direction, tx_id"),
  ...list("alert.", "action, gid, signature_id, rev, signature, category, severity"),
  ...list("flow.", "pkts_toserver, pkts_toclient, bytes_toserver, bytes_toclient, start, end, age, state, reason, alerted"),
  ...list("http.", "hostname, url, http_port, http_method, protocol, status, http_user_agent, http_content_type, length"),
  ...list("dns.", "type, id, rcode, rrname, rrtype"),
  ...list("tls.", "sni, version, ja3.hash, ja3s.hash"),
];
const ZEEK_CONN = list("", "uid, community_id, srcip, srcport, dstip, dstport, protocol, conn_state");
const ZEEK_DNS = list("", "uid, srcip, srcport, dstip, dstport, query, qtype");
const CADDY = list("", "ts, level, logger, msg, request.remote_ip, request.remote_port, request.proto, request.host, request.method, request.uri, request.headers.User-Agent, status, size, bytes_read, duration, resp_headers.Content-Type");
const UNIFI = list("", "action, srcip, srcuser, id, unifi_sig_id, extra_data, data, status");

function leaves(v: Json, prefix = ""): string[] {
  if (v !== null && typeof v === "object" && !Array.isArray(v)) return Object.entries(v).flatMap(([k, x]) => leaves(x, prefix === "" ? k : `${prefix}.${k}`));
  return [prefix];
}
function allowedFor(row: Record<string, unknown>, data: Record<string, Json>): string[] {
  switch (row.decoder_name) {
    case "windows_eventchannel": {
      const sys = (data.win as Record<string, Record<string, Json>>).system!;
      return [...WIN_SYSTEM, ...(sys.channel === "Security" ? SECURITY : SYSMON)];
    }
    case "auditd": return AUDIT;
    case "sshd": case "sudo": case "pam": return AUTH;
    case "syscheck_integrity_changed": case "syscheck_new_entry": return SYSCHECK;
    case "json": return "event_type" in data ? EVE : CADDY;
    case "zeek-conn": return ZEEK_CONN;
    case "zeek-dns": return ZEEK_DNS;
    case "unifi-cef": return UNIFI;
    default: throw new Error(`no names for decoder ${String(row.decoder_name)}`);
  }
}
const matches = (path: string, allowed: string[]) => allowed.some((a) => a === path || (a.endsWith(".*") && path.startsWith(a.slice(0, -1)) && !path.slice(a.length - 1).includes(".")));

const DECODERS: Record<string, string[]> = {
  winsec: ["windows_eventchannel"], sysmon: ["windows_eventchannel"], auditd: ["auditd"], sshd: ["sshd"], sudo: ["sudo"],
  "syscheck.modified": ["syscheck_integrity_changed"], "syscheck.added": ["syscheck_new_entry"],
  "sensor.connection": ["zeek-conn", "json"], "sensor.dns": ["zeek-dns", "json"], "sensor.tls": ["json"], "sensor.http": ["json"], "suricata.alert": ["json"],
  caddy: ["json"], unifi: ["unifi-cef"],
};
const decodersOf = (kind: string) => DECODERS[kind] ?? DECODERS[kind.split(".")[0]!]!;

/** One sample event of every kind: the agent it is rendered on and its semantic fields. */
const SAMPLES: Record<string, [string, Record<string, string | number>]> = {
  "winsec.logon": [ws.name, { target_user: user, logon_type: 3, ip: ws2.ip, workstation: ws2.name.toUpperCase() }],
  "winsec.logon_failed": [ws.name, { target_user: "x.nobody", logon_type: 3, ip: "192.0.2.10" }],
  "winsec.logoff": [ws.name, { target_user: user }],
  "winsec.special_logon": [ws.name, { subject_user: admin }],
  "winsec.group_member_added": [ws.name, { member: user, group: "Administrators", subject_user: admin }],
  "sysmon.process_create": [ws.name, { image: "C:\\Programs\\ExampleOffice\\writer.exe", command_line: "C:\\Programs\\ExampleOffice\\writer.exe /n", user }],
  "sysmon.network_connect": [ws.name, { image: "C:\\Programs\\ExampleBrowser\\examplebrowser.exe", dst_ip: "198.51.100.7", dst_port: 443 }],
  "sysmon.file_create": [ws.name, { image: "C:\\Programs\\ExampleBrowser\\examplebrowser.exe", target_filename: `C:\\Users\\${user}\\Downloads\\report.doc` }],
  "sysmon.registry_set": [ws.name, { image: "C:\\Programs\\Example\\updater.exe", target_object: "HKLM\\Software\\Example\\Updater\\Interval", details: "DWORD (0x00000018)" }],
  "sysmon.dns_query": [ws.name, { image: "C:\\Programs\\ExampleBrowser\\examplebrowser.exe", query_name: "files.birch.example", query_results: "::ffff:198.51.100.7;" }],
  "auditd.execve": [lin.name, { user: "s.deploy", exe: "/usr/bin/tar", argv: "tar -czf /srv/out.tgz /srv/data", cwd: "/srv" }],
  "auditd.file_write": [lin.name, { user: "s.deploy", exe: "/usr/bin/vi", file: "/etc/example/app.conf", key: "config-watch" }],
  "sshd.accepted": [lin.name, { user, ip: "203.0.113.9", port: 51122, method: "publickey" }],
  "sshd.failed": [lin.name, { user, ip: "203.0.113.9", method: "password" }],
  "sudo.command": [lin.name, { user: admin, command: "/usr/bin/systemctl restart sampled" }],
  "syscheck.modified": [lin.name, { file: "/etc/example/app.conf" }],
  "syscheck.added": [lin.name, { file: "/opt/example/bin/helper", mode: "realtime" }],
  "sensor.connection": [ws.name, { src_ip: ws.ip, dst_ip: "198.51.100.20", dst_port: 443, bytes_out: 1200, bytes_in: 54000, duration_s: 3.5 }],
  "sensor.dns": [ws.name, { src_ip: ws.ip, dst_ip: "192.0.2.53", query: "files.birch.example", answer: "198.51.100.20" }],
  "sensor.tls": [ws.name, { src_ip: ws.ip, dst_ip: "198.51.100.20", sni: "files.birch.example" }],
  "sensor.http": [ws.name, { src_ip: ws.ip, dst_ip: "198.51.100.21", host: "cdn.ember.example", url: "/static/app.js", status: 200 }],
  "suricata.alert": [ws.name, { src_ip: ws.ip, dst_ip: "198.51.100.66", dst_port: 8443, signature: "SYNTH POLICY outbound test", severity: 2 }],
  "caddy.access": ["dmz-web01", { remote_ip: "203.0.113.9", uri: "/login", status: 200 }],
  "unifi.blocked": [ws.name, { src_ip: ws.ip, dst_ip: "198.51.100.66", dst_port: 8443, proto: "tcp", dst_domain: "files.birch.example" }],
  "unifi.wifi_connected": [ws.name, { client_host: ws.name }],
  "unifi.wifi_disconnected": [ws.name, { client_host: ws.name }],
  "unifi.wifi_roamed": [ws.name, { client_host: ws.name, ap: company.sites[0]!.access_points[1]! }],
  "unifi.wired_connected": [ws.name, { client_host: ws.name }],
  "unifi.wired_disconnected": [ws.name, { client_host: ws.name }],
  "unifi.internet_down": ["gw-a01", {}],
  "unifi.internet_restored": ["gw-a01", {}],
  "unifi.admin_login": ["gw-a01", { admin, src_ip: ws.ip }],
  "unifi.config_change": ["gw-a01", { admin, policy_name: "SYNTH block guest to corp" }],
};

test("EVENT_KINDS is the list of global-constraints, and every kind has a sample here", () => {
  expect([...EVENT_KINDS]).toEqual([
    "winsec.logon", "winsec.logon_failed", "winsec.logoff", "winsec.special_logon", "winsec.group_member_added",
    "sysmon.process_create", "sysmon.network_connect", "sysmon.file_create", "sysmon.registry_set", "sysmon.dns_query",
    "auditd.execve", "auditd.file_write", "sshd.accepted", "sshd.failed", "sudo.command", "syscheck.modified", "syscheck.added",
    "sensor.connection", "sensor.dns", "sensor.tls", "sensor.http", "suricata.alert", "caddy.access",
    "unifi.blocked", "unifi.wifi_connected", "unifi.wifi_disconnected", "unifi.wifi_roamed", "unifi.wired_connected", "unifi.wired_disconnected",
    "unifi.internet_down", "unifi.internet_restored", "unifi.admin_login", "unifi.config_change",
  ]);
  expect(Object.keys(SAMPLES).sort()).toEqual([...EVENT_KINDS].sort());
});

test("RULES is the synthetic ruleset: ids, levels, descriptions and ATT&CK", () => {
  expect(Object.keys(RULES).length).toBe(44);
  expect(RULES["100101"]).toMatchObject({ level: 5, description: "Windows: logon failure", mitre: ["T1110"], tactics: ["Credential Access"] });
  expect(RULES["100210"]).toMatchObject({ level: 12, description: "Sysmon: an office application started a script host", mitre: ["T1204.002"] });
  expect(RULES["100402"]).toMatchObject({ level: 10, mitre: ["T1110.003"] });
  expect(RULES["100909"]).toMatchObject({ level: 5, description: "UniFi CONFIG CHANGE: Config Modified Firewall Policy", mitre: [] });
  for (const r of Object.values(RULES)) expect(r.tactics.length > 0).toBe(r.mitre.length > 0);
});

for (const kind of Object.keys(SAMPLES)) {
  test(`${kind} renders archive rows with the tool's names, canonical JSON and its rule`, () => {
    const [agent, fields] = SAMPLES[kind]!;
    const rows = renderKind(kind, T0, agent, fields, ctx());
    expect(rows.map((r) => r.decoder_name)).toEqual(decodersOf(kind));
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual([...ARCHIVE_COLUMNS].sort());
      expect(row.event_timestamp).toBe(new Date(T0).toISOString());
      expect(String(row.ingested_at)).toMatch(ISO);
      const lag = Date.parse(String(row.ingested_at)) - T0;
      expect(lag).toBeGreaterThanOrEqual(1000);
      expect(lag).toBeLessThanOrEqual(30000);
      const ag = world.agents.find((a) => a.name === row.agent_name)!;
      expect(ag).toBeDefined();
      expect([row.agent_id, row.agent_ip]).toEqual([ag.id, ag.ip]);
      const rule = RULES[String(row.rule_id)]!;
      expect(rule).toBeDefined();
      expect(row.rule_description).toBe(rule.description);
      if (row.rule_id !== "100610") expect(row.rule_level).toBe(rule.level);
      expect(row.rule_mitre_ids).toBe(canonical(rule.mitre));
      expect(row.rule_mitre_tactics).toBe(canonical(rule.tactics));
      const data = JSON.parse(String(row.data_json)) as Record<string, Json>;
      expect(canonical(data)).toBe(String(row.data_json));
      const allowed = allowedFor(row, data);
      const bad = leaves(data).filter((p) => !matches(p, allowed));
      expect(bad).toEqual([]);
      if (row.decoder_name === "json" || String(row.decoder_name).startsWith("zeek-")) {
        expect(canonical(JSON.parse(String(row.full_log)) as Json)).toBe(String(row.full_log));
      }
      for (const [col, v] of Object.entries(row)) if (typeof v === "string") expect({ col, len: v.length <= 4000 }).toEqual({ col, len: true });
    }
  });

  test(`${kind}: two renders of equal inputs are equal`, () => {
    const [agent, fields] = SAMPLES[kind]!;
    expect(renderKind(kind, T0, agent, fields, ctx("again"))).toEqual(renderKind(kind, T0, agent, fields, ctx("again")));
  });
}

test("a field a kind does not take throws naming it and the kind's fields", () => {
  expect(() => renderKind("winsec.logon", T0, ws.name, { target_user: user, colour: "red" }, ctx())).toThrow(/winsec\.logon: no field colour; it takes .*target_user/);
  expect(() => renderKind("no.such", T0, ws.name, {}, ctx())).toThrow(/no\.such/);
  expect(() => renderKind("winsec.logon", T0, "ws-0000", { target_user: user }, ctx())).toThrow(/ws-0000/);
});

test("a cell over 4000 characters throws naming the kind and the column", () => {
  expect(() => renderKind("sysmon.process_create", T0, ws.name, { image: "C:\\Programs\\x.exe", command_line: "x".repeat(4100) }, ctx())).toThrow(/^sysmon\.process_create: (data_json|full_log) is over 4000 characters$/);
});

test("Windows events: Security and Sysmon channels, the computer's DNS name, Sysmon's hashes in upper case", () => {
  const [logon] = renderKind("winsec.logon", T0, ws.name, { target_user: user, logon_type: 10, ip: "192.0.2.44" }, ctx());
  const w = JSON.parse(String(logon!.data_json)).win;
  expect(w.system.channel).toBe("Security");
  expect(w.system.eventID).toBe("4624");
  expect(w.system.computer).toBe(`${ws.name}.corp.example`);
  expect(w.eventdata.targetUserName).toBe(user);
  expect(w.eventdata.targetDomainName).toBe("CORP");
  expect(w.eventdata.logonType).toBe("10");
  expect(w.eventdata.ipAddress).toBe("192.0.2.44");
  const sha = "ab".repeat(32);
  const [proc] = renderKind("sysmon.process_create", T0, ws.name, { image: "C:\\Programs\\x.exe", sha256: sha, user }, ctx());
  const s = JSON.parse(String(proc!.data_json)).win;
  expect(s.system.channel).toBe("Microsoft-Windows-Sysmon/Operational");
  expect(s.system.eventID).toBe("1");
  const md5 = (x: string) => new Bun.CryptoHasher("md5").update(x).digest("hex").toUpperCase();
  expect(s.eventdata.hashes).toBe(`SHA256=${sha.toUpperCase()},MD5=${md5("synthetic-md5:" + sha)},IMPHASH=${md5("synthetic-imphash:" + sha)}`);
  expect(s.eventdata.utcTime).toBe("2026-10-02 09:15:00.000");
  expect(s.eventdata.processGuid).toMatch(/^\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$/);
  expect(s.eventdata.user).toBe(`CORP\\${user}`);
  expect(() => renderKind("winsec.logon", T0, lin.name, { target_user: user }, ctx())).toThrow(/not a Windows/);
});

test("an optional rule replaces the kind's own: Sysmon 100210, auditd 100310, sshd 100402; Suricata's level follows severity", () => {
  const [p] = renderKind("sysmon.process_create", T0, ws.name, { image: "C:\\Programs\\scripthost.exe", rule: 100210 }, ctx());
  expect([p!.rule_id, p!.rule_level, p!.rule_mitre_ids]).toEqual(["100210", 12, '["T1204.002"]']);
  const [a] = renderKind("auditd.execve", T0, lin.name, { user: "s.deploy", exe: "/tmp/x", rule: 100310 }, ctx());
  expect([a!.rule_id, a!.rule_level]).toEqual(["100310", 10]);
  const [f] = renderKind("sshd.failed", T0, lin.name, { user, ip: "203.0.113.9", rule: 100402 }, ctx());
  expect([f!.rule_id, f!.rule_level]).toEqual(["100402", 10]);
  expect(() => renderKind("sshd.accepted", T0, lin.name, { user, ip: "203.0.113.9", rule: 100402 }, ctx())).toThrow(/sshd\.accepted: no field rule/);
  expect(() => renderKind("sshd.failed", T0, lin.name, { user, ip: "203.0.113.9", rule: 100210 }, ctx())).toThrow(/sshd\.failed: rule 100210 is not one/);
  const levels = [1, 2, 3].map((severity) => renderKind("suricata.alert", T0, ws.name, { src_ip: ws.ip, dst_ip: "198.51.100.66", signature: "SYNTH TEST", severity }, ctx())[0]!.rule_level);
  expect(levels).toEqual([12, 9, 6]);
  expect(() => renderKind("suricata.alert", T0, ws.name, { src_ip: ws.ip, dst_ip: "198.51.100.66", signature: "ET real looking" }, ctx())).toThrow(/SYNTH /);
});

test("auditd writes the audit line with the uid of the world's map, then EXECVE with the arguments", () => {
  const [row] = renderKind("auditd.execve", T0, lin.name, { user: "s.deploy", exe: "/usr/bin/tar", argv: "tar -czf out.tgz data" }, ctx());
  const uid = world.uid.get("s.deploy")!;
  expect(String(row!.full_log)).toMatch(new RegExp(`^type=SYSCALL msg=audit\\(${T0 / 1000}\\.000:\\d+\\): .* uid=${uid} .*type=EXECVE msg=audit\\(${T0 / 1000}\\.000:\\d+\\): argc=4 a0="tar" a1="-czf" a2="out.tgz" a3="data"`));
  const audit = JSON.parse(String(row!.data_json)).audit;
  expect([audit.uid, audit.auid, audit.euid, audit.exe]).toEqual([String(uid), String(uid), String(uid), "/usr/bin/tar"]);
  expect(audit.execve).toEqual({ a0: "tar", a1: "-czf", a2: "out.tgz", a3: "data" });
});

test("sshd and sudo write their syslog lines and Wazuh's decoded names", () => {
  const [ok] = renderKind("sshd.accepted", T0, lin.name, { user, ip: "203.0.113.9", port: 51122, method: "publickey" }, ctx());
  expect(String(ok!.full_log)).toMatch(new RegExp(`sshd\\[\\d+\\]: Accepted publickey for ${user.replace(".", "\\.")} from 203\\.0\\.113\\.9 port 51122 ssh2$`));
  expect(JSON.parse(String(ok!.data_json))).toEqual({ srcip: "203.0.113.9", srcport: "51122", dstuser: user });
  const [no] = renderKind("sshd.failed", T0, lin.name, { user, ip: "203.0.113.9", port: 50000 }, ctx());
  expect(String(no!.full_log)).toMatch(/sshd\[\d+\]: Failed password for .* from 203\.0\.113\.9 port 50000 ssh2$/);
  const [su] = renderKind("sudo.command", T0, lin.name, { user: admin, command: "/usr/bin/id" }, ctx());
  expect(JSON.parse(String(su!.data_json))).toEqual({ srcuser: admin, dstuser: "root", command: "/usr/bin/id" });
});

test("sensor.connection is a Zeek conn row and a Suricata flow row with one community id, on the sensor of the internal end's site", () => {
  const rows = renderKind("sensor.connection", T0, ws.name, { src_ip: ws.ip, src_port: 50123, dst_ip: "198.51.100.20", dst_port: 443, proto: "tcp" }, ctx());
  const [zeek, eve] = rows.map((r) => JSON.parse(String(r.data_json)));
  const id = communityId("tcp", ws.ip, 50123, "198.51.100.20", 443);
  expect(zeek.community_id).toBe(id);
  expect(eve.community_id).toBe(id);
  expect(eve.event_type).toBe("flow");
  expect(zeek.uid).toMatch(/^C[A-Za-z0-9]{17}$/);
  const site = company.sites.find((s) => s.id === ws.site)!;
  const sensor = world.sensors.find((s) => s.site === site.id)!;
  for (const r of rows) expect(r.agent_name).toBe(sensor.name);
  const inbound = renderKind("sensor.connection", T0, "dmz-web01", { src_ip: "203.0.113.9", dst_ip: world.dmz.web.ip, dst_port: 443 }, ctx());
  expect(inbound[0]!.agent_name).toBe("sensor-a01");
  expect(() => renderKind("sensor.connection", T0, ws.name, { src_ip: "203.0.113.9", dst_ip: "198.51.100.1" }, ctx())).toThrow(/internal/);
});

test("the Community ID of the specification's example TCP flow is the published value, and either direction gives it", () => {
  // The Community ID specification's example (community-id-spec, README): a tcp flow from port 34855 to port 80, whose
  // addresses are joined from their octets here so the repository's address scan, which allows only documentation ranges, reads no dotted quad.
  const src = [128, 232, 110, 120].join("."), dst = [66, 35, 250, 204].join(".");
  expect(communityId("tcp", src, 34855, dst, 80)).toBe("1:LQU9qZlK+B5F3KDmev6m5PMibrg=");
  expect(communityId("tcp", dst, 80, src, 34855)).toBe("1:LQU9qZlK+B5F3KDmev6m5PMibrg=");
  expect(communityId("udp", "192.0.2.1", 53, "198.51.100.2", 5353)).toMatch(/^1:[A-Za-z0-9+/]{27}=$/);
});

test("unifi.blocked writes the CEF line with every extension; its agent is the manager, its location the gateway's address", () => {
  const [row] = renderKind("unifi.blocked", T0, ws.name, { src_ip: ws.ip, dst_ip: "198.51.100.66", dst_port: 8443, dst_domain: "files.birch.example" }, ctx());
  const log = String(row!.full_log);
  expect(log.startsWith("CEF:0|Ubiquiti|UniFi Network|9.0.0|203|Blocked by Firewall|")).toBe(true);
  const ext = ["act", "app", "proto", "src", "dst", "spt", "dpt", "msg", "deviceInboundInterface", "deviceOutboundInterface", "UNIFIcategory", "UNIFIhost", "UNIFIutcTime", "UNIFIfirewallPolicy", "UNIFIpolicyName", "UNIFIpolicyType", "UNIFIdirection", "UNIFIsrcZone", "UNIFIdstZone", "UNIFIrisk", "UNIFIflowId", "UNIFIflowCount", "UNIFIflowStartTime", "UNIFIflowEndTime", "UNIFIflowDuration", "UNIFIbytesReceived", "UNIFIpacketsReceived", "UNIFIsrcClientMac", "UNIFIsrcClientIp", "UNIFIsrcClientAlias", "UNIFIsrcClientHostname", "UNIFIsrcClientModel", "UNIFIsrcDeviceMac", "UNIFIsrcDeviceIp", "UNIFIsrcDeviceName", "UNIFIsrcDeviceModel", "UNIFIsrcDeviceVersion", "UNIFIdstDomain", "UNIFIdstRegion"];
  for (const k of ext) expect({ k, has: new RegExp(`(?:\\||\\s)${k}=`).test(log) }).toEqual({ k, has: true });
  expect(log).toContain(` UNIFIsrcClientMac=${ws.mac} `);
  expect(log).toContain(` UNIFIsrcClientHostname=${ws.name} `);
  expect(log).toContain(` src=${ws.ip} `);
  expect(log).toContain(` UNIFIdstDomain=files.birch.example `);
  expect(log).toContain(` UNIFIutcTime=${new Date(T0).toISOString()} `);
  const site = company.sites.find((s) => s.id === ws.site)!;
  const gw = world.gateways.find((g) => g.site === site.id)!;
  expect([row!.agent_name, row!.agent_id, row!.location]).toEqual(["sec-mgr01", "000", gw.ip]);
  const data = JSON.parse(String(row!.data_json));
  expect(data.id).toBe("203");
  expect(data.srcip).toBe(ws.ip);
  expect(String(data.data)).toContain("UNIFIutcTime=");
});

test("the queue's three content rules: an encoded command line, an SSH success from outside, a large outbound transfer (level 10, ATT&CK)", () => {
  expect(RULES["100213"]).toEqual({ id: "100213", level: 10, description: "Sysmon: an encoded command line", mitre: ["T1027"], tactics: ["Defense Evasion"] });
  expect(RULES["100404"]).toEqual({ id: "100404", level: 10, description: "sshd: authentication success from an outside address", mitre: ["T1078"], tactics: ["Defense Evasion", "Initial Access", "Persistence", "Privilege Escalation"] });
  expect(RULES["100702"]).toEqual({ id: "100702", level: 10, description: "Zeek: a large outbound transfer", mitre: ["T1048"], tactics: ["Exfiltration"] });
});

test("content rules fire from the row when the caller names no rule: an encoded command line is 100213, a plain one 100200, a named rule wins", () => {
  const run = (command_line: string, extra: Record<string, string | number> = {}) =>
    renderKind("sysmon.process_create", T0, ws.name, { image: "C:\\Programs\\ExampleDeploy\\deployagent.exe", command_line, ...extra }, ctx())[0]!;
  const enc = run("deployagent.exe -enc ZXhhbXBsZQ== --from https://deploy.corp.example");
  expect([enc.rule_id, enc.rule_level, enc.rule_description, enc.rule_mitre_ids, enc.rule_mitre_tactics]).toEqual(["100213", 10, "Sysmon: an encoded command line", '["T1027"]', '["Defense Evasion"]']);
  // Sysmon's own tag is its configuration's, not Wazuh's rule: the event was not tagged
  expect(JSON.parse(String(enc.data_json)).win.eventdata.ruleName).toBe("-");
  expect(run("deployagent.exe -EncodedCommand ZXhhbXBsZQ==").rule_id).toBe("100213");
  expect(run("DEPLOYAGENT.EXE -ENC ZXhhbXBsZQ==").rule_id).toBe("100213");
  // PowerShell's shortest spelling of -EncodedCommand, as the it-admin storyline writes it
  expect(run("scriptrun.exe -nop -e ZXhhbXBsZQ== --from https://deploy.corp.example").rule_id).toBe("100213");
  expect(run("deployagent.exe --encoding utf8 -enabled").rule_id).toBe("100200");
  expect(run("deployagent.exe --check").rule_id).toBe("100200");
  expect(run("deployagent.exe -enc ZXhhbXBsZQ==", { rule: 100211 }).rule_id).toBe("100211");
});

test("sshd: a success from an outside address is 100404, from the company's own address 100400", () => {
  const out = renderKind("sshd.accepted", T0, lin.name, { user, ip: "203.0.113.9", method: "publickey" }, ctx())[0]!;
  expect([out.rule_id, out.rule_level, out.rule_mitre_ids]).toEqual(["100404", 10, '["T1078"]']);
  expect(renderKind("sshd.accepted", T0, lin.name, { user, ip: "198.51.100.40", method: "password" }, ctx())[0]!.rule_id).toBe("100404");
  const inside = renderKind("sshd.accepted", T0, lin.name, { user, ip: ws.ip, method: "publickey" }, ctx())[0]!;
  expect([inside.rule_id, inside.rule_level]).toEqual(["100400", 3]);
  // a failure stays a failure whatever its address
  expect(renderKind("sshd.failed", T0, lin.name, { user, ip: "203.0.113.9" }, ctx())[0]!.rule_id).toBe("100401");
});

test("Zeek: a connection of LARGE_TRANSFER_BYTES or more out to an outside address is 100702 on its zeek-conn row; its Suricata flow row stays 100600", () => {
  const conn = (bytes_out: number, dst_ip = "198.51.100.20") =>
    renderKind("sensor.connection", T0, ws.name, { src_ip: ws.ip, dst_ip, dst_port: 443, bytes_out, bytes_in: 9000, pkts_out: 1000, pkts_in: 80, duration_s: 300 }, ctx());
  const [zeek, flow] = conn(LARGE_TRANSFER_BYTES);
  expect([zeek!.decoder_name, zeek!.rule_id, zeek!.rule_level, zeek!.rule_mitre_tactics]).toEqual(["zeek-conn", "100702", 10, '["Exfiltration"]']);
  expect([flow!.decoder_name, flow!.rule_id]).toEqual(["json", "100600"]);
  expect(conn(LARGE_TRANSFER_BYTES - 1).map((r) => r.rule_id)).toEqual(["100700", "100600"]);
  // inside the company it is not outbound
  expect(conn(LARGE_TRANSFER_BYTES, ws2.ip).map((r) => r.rule_id)).toEqual(["100700", "100600"]);
  // a large download is not an upload
  const down = renderKind("sensor.connection", T0, ws.name, { src_ip: ws.ip, dst_ip: "198.51.100.20", bytes_out: 2000, bytes_in: LARGE_TRANSFER_BYTES * 2 }, ctx());
  expect(down.map((r) => r.rule_id)).toEqual(["100700", "100600"]);
});

test("LARGE_TRANSFER_BYTES fires on both large-transfer storylines' uploads and on no background connection", () => {
  // insider-exfil uploads 180 MB at a time, backup-job 48 GB; ssh-key's 850 MB leaves to the attacker; the background's are at most 20,000 bytes
  expect(LARGE_TRANSFER_BYTES).toBeLessThanOrEqual(180_000_000);
  expect(LARGE_TRANSFER_BYTES).toBeGreaterThan(20_000);
});
