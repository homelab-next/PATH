// SPDX-License-Identifier: Apache-2.0
// One renderer per event kind: a semantic event (who, where, what) becomes the Wazuh archive row(s) the stack would hold,
// with the decoder's fields under the tools' own names in data_json and the original line in full_log. The noise and the
// storylines both render through here, so a storyline's row cannot be told apart from the background by its shape.
// Every value is invented (paths under C:\Programs or /opt/example, signatures prefixed SYNTH, the company's own hosts);
// the only draws are from the Rng the caller hands in.
import { canonical, type Json } from "../../base/canonical";
import { sha256Hex } from "../../base/hash";
import type { Company, Host, Site } from "../company";
import { iso } from "../params";
import type { Rng } from "../rng";
import type { Row } from "../tables";
import { communityId } from "./community-id";
import { DNS_DOMAIN, NETBIOS, type Agent, type Gateway, type Sensor, type StackWorld } from "./world";

export interface KindContext { world: StackWorld; company: Company; rng: Rng }
export type Fields = Record<string, string | number>;
export interface Rule { id: string; level: number; description: string; mitre: string[]; tactics: string[] }

/** The longest a cell may be, so extract rules (which read 4096 characters) see all of it. */
export const MAX_CELL = 4000;
export const ARCHIVE_COLUMNS = ["event_timestamp", "agent_id", "agent_name", "agent_ip", "rule_id", "rule_level", "rule_description", "decoder_name", "location", "full_log", "data_json", "ingested_at", "rule_mitre_ids", "rule_mitre_tactics"] as const;

const TACTICS: Record<string, string[]> = {
  T1110: ["Credential Access"], "T1110.003": ["Credential Access"], T1078: ["Defense Evasion", "Initial Access", "Persistence", "Privilege Escalation"],
  T1098: ["Persistence"], "T1204.002": ["Execution"], T1036: ["Defense Evasion"], T1003: ["Credential Access"], T1565: ["Impact"], "T1059.004": ["Execution"],
  T1027: ["Defense Evasion"], T1048: ["Exfiltration"],
};
const RULE_TABLE: [number, number, string, string?][] = [
  [100100, 2, "Windows: successful logon"], [100101, 5, "Windows: logon failure", "T1110"], [100102, 0, "Windows: logoff"],
  [100103, 3, "Windows: special privileges assigned to new logon", "T1078"], [100104, 8, "Windows: member added to a security-enabled local group", "T1098"],
  [100200, 2, "Sysmon: process created"], [100201, 0, "Sysmon: network connection"], [100202, 0, "Sysmon: file created"], [100203, 0, "Sysmon: registry value set"], [100204, 0, "Sysmon: DNS query"],
  [100210, 12, "Sysmon: an office application started a script host", "T1204.002"], [100211, 10, "Sysmon: a process started from a temporary folder", "T1036"], [100212, 10, "Sysmon: a credential tool name or flags", "T1003"],
  [100213, 10, "Sysmon: an encoded command line", "T1027"],
  [100300, 0, "Audit: command executed"], [100301, 7, "Audit: watched file written", "T1565"], [100310, 10, "Audit: command run from /tmp", "T1059.004"],
  [100400, 3, "sshd: authentication success"], [100401, 5, "sshd: authentication failure", "T1110"], [100402, 10, "sshd: many authentication failures from one address", "T1110.003"], [100403, 3, "sudo: command run"],
  [100404, 10, "sshd: authentication success from an outside address", "T1078"],
  [100500, 7, "Integrity: file modified", "T1565"], [100501, 5, "Integrity: file added"],
  [100600, 0, "Suricata: flow"], [100601, 0, "Suricata: dns"], [100602, 0, "Suricata: tls"], [100603, 0, "Suricata: http"], [100610, 6, "Suricata: alert"],
  [100700, 0, "Zeek: connection"], [100701, 0, "Zeek: dns query"], [100702, 10, "Zeek: a large outbound transfer", "T1048"], [100800, 0, "Caddy: access"], [100801, 3, "Caddy: server error"],
  [100900, 3, "UniFi Network: Blocked by Firewall"], [100901, 2, "UniFi Network: WiFi Client Connected"], [100902, 2, "UniFi Network: WiFi Client Disconnected"], [100903, 2, "UniFi Network: WiFi Client Roamed"],
  [100904, 2, "UniFi Network: Wired Client Connected"], [100905, 2, "UniFi Network: Wired Client Disconnected"], [100906, 5, "UniFi Network: Internet Down"], [100907, 3, "UniFi Network: Internet Restored"],
  [100908, 3, "UniFi admin login: Network Accessed"], [100909, 5, "UniFi CONFIG CHANGE: Config Modified Firewall Policy"],
];
/** The synthetic ruleset, in the custom range: id, level on Wazuh's scale, description, ATT&CK technique and tactics. */
export const RULES: Readonly<Record<string, Rule>> = Object.freeze(Object.fromEntries(RULE_TABLE.map(([id, level, description, t]) =>
  [String(id), { id: String(id), level, description, mitre: t === undefined ? [] : [t], tactics: t === undefined ? [] : TACTICS[t]! }])));
/** Suricata's alert severity (1 the worst) to the rule level of 100610. */
export const SURICATA_LEVELS: Readonly<Record<number, number>> = { 1: 12, 2: 9, 3: 6 };
/**
 * The content rules' threshold: a Zeek connection that sends this many bytes or more out to an outside address is a large
 * outbound transfer (100702). 100 MB: the least round figure under insider-exfil's 180 MB uploads (backup-job's are 48 GB),
 * and far above the background's connections, which send at most 20,000 bytes.
 */
export const LARGE_TRANSFER_BYTES = 100_000_000;
/** An encoded PowerShell-style command line: -EncodedCommand or one of its accepted short forms (-e, -ec, -enc), any case. */
const ENCODED = / -(e|ec|enc|encodedcommand) /i;

/** The alert index's rule_groups: one fixed list a decoder. */
export const DECODER_GROUPS: Readonly<Record<string, string[]>> = {
  windows_eventchannel: ["windows", "windows_eventchannel"], auditd: ["audit", "audit_command"], sshd: ["syslog", "sshd", "authentication"],
  pam: ["syslog", "pam", "authentication"], sudo: ["syslog", "sudo"], syscheck_integrity_changed: ["ossec", "syscheck", "syscheck_entry_modified"],
  syscheck_new_entry: ["ossec", "syscheck", "syscheck_entry_added"], json: ["json"], "zeek-conn": ["zeek", "conn"], "zeek-dns": ["zeek", "dns"],
  "unifi-cef": ["unifi", "firewall"],
};

// ---- small helpers -------------------------------------------------------------------------------------------------

const hex = (alg: "md5" | "sha1", s: string): string => new Bun.CryptoHasher(alg).update(s).digest("hex");
export const md5Hex = (s: string): string => hex("md5", s);
export const sha1Hex = (s: string): string => hex("sha1", s);
const pad = (n: number, w: number): string => String(n).padStart(w, "0");
/** Sysmon's `YYYY-MM-DD HH:MM:SS.mmm`. */
const sysmonTime = (ms: number): string => iso(ms).replace("T", " ").slice(0, 23);
/** Windows' systemTime, to 100 ns. */
const winTime = (ms: number): string => iso(ms).slice(0, 23) + "0000Z";
/** Suricata's `YYYY-MM-DDTHH:MM:SS.ffffff+0000`. */
export const suricataTime = (ms: number): string => iso(ms).slice(0, 23) + "000+0000";
/** The time of a Suricata timestamp, in milliseconds. */
export const suricataMs = (t: string): number => Date.parse(t.replace(/(\.\d{3})\d{3}\+0000$/, "$1Z"));
const winBase = (path: string): string => path.split("\\").pop()!;
const unixBase = (path: string): string => path.split("/").pop()!;
const guid = (r: Rng): string => `{${r.hex(8)}-${r.hex(4)}-${r.hex(4)}-${r.hex(4)}-${r.hex(12)}}`.toUpperCase();
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const zeekUid = (r: Rng): string => "C" + Array.from({ length: 17 }, () => BASE62[r.int(0, 61)]).join("");
const ephemeral = (r: Rng): number => r.int(49152, 65535);
/** A JSON value as Wazuh decodes it: every scalar a string. */
function strings(v: Json): Json {
  if (v === null) return null;
  if (Array.isArray(v)) return v.map(strings);
  if (typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strings(x)]));
  return String(v);
}

const USER_AGENTS = ["ExampleBrowser/4.2 (Examplix 12)", "ExampleBrowser/4.1 (Examplix 11)", "SampleFox/118 (Demo OS 14)"];
const DOMAIN_SID = "S-1-5-21-1111111111-2222222222-3333333333";
const SECURITY_GUID = "{54849625-5478-4994-A5BA-3E3B0328C30D}";
const SYSMON_GUID = "{5770385F-C22A-43E0-BF4C-06F5698FFBD9}";
const LOC = {
  windows: "EventChannel", audit: "/var/log/audit/audit.log", auth: "/var/log/auth.log", syscheck: "syscheck",
  eve: "/opt/example/suricata/eve.json", conn: "/opt/example/zeek/logs/current/conn.log", dns: "/opt/example/zeek/logs/current/dns.log",
  caddy: "/opt/example/caddy/access.log",
};

// ---- the world's indexes -------------------------------------------------------------------------------------------

interface Index { agent: Map<string, Agent>; host: Map<string, Host>; hostByIp: Map<string, Host>; site: Map<string, Site>; sensor: Map<string, Sensor>; gateway: Map<string, Gateway>; gatewayBySite: Map<string, Gateway>; known: Set<string>; admin: string }
const INDEXES = new WeakMap<StackWorld, Index>();
function indexOf(ctx: KindContext): Index {
  let ix = INDEXES.get(ctx.world);
  if (ix === undefined) {
    const c = ctx.company;
    ix = {
      agent: new Map(ctx.world.agents.map((a) => [a.name, a])), host: new Map(ctx.world.hosts.map((h) => [h.name, h])), hostByIp: new Map(ctx.world.hosts.map((h) => [h.ip, h])),
      site: new Map(c.sites.map((s) => [s.id, s])), sensor: new Map(ctx.world.sensors.map((s) => [s.site, s])),
      gateway: new Map(ctx.world.gateways.map((g) => [g.name, g])), gatewayBySite: new Map(ctx.world.gateways.map((g) => [g.site, g])),
      known: new Set(c.users.map((u) => u.account)), admin: (c.users.find((u) => u.role === "admin") ?? c.users[0]!).account,
    };
    INDEXES.set(ctx.world, ix);
  }
  return ix;
}

/** The company's own addresses start 10; the second octet is the site's index + 1, the third the network. */
const isInternal = (ip: string): boolean => ip.startsWith("10.");
function siteOfIp(ctx: KindContext, ip: string): Site | undefined {
  if (!isInternal(ip)) return undefined;
  return ctx.company.sites[Number(ip.split(".")[1]) - 1];
}
function zoneOf(ip: string): string {
  if (!isInternal(ip)) return "External";
  const net = Number(ip.split(".")[2]);
  return net >= 200 ? "Guest" : net >= 100 ? "DMZ" : "Internal";
}

// ---- the event being rendered ----------------------------------------------------------------------------------------

class Ev {
  constructor(readonly kind: string, readonly at: number, readonly f: Fields, readonly ctx: KindContext) {}
  get r(): Rng { return this.ctx.rng; }
  has(k: string): boolean { return this.f[k] !== undefined && this.f[k] !== ""; }
  str(k: string, dflt: () => string): string { return this.has(k) ? String(this.f[k]) : dflt(); }
  num(k: string, dflt: () => number): number {
    if (!this.has(k)) return dflt();
    const n = Number(this.f[k]);
    if (!Number.isFinite(n)) throw new Error(`${this.kind}: field ${k} is not a number: ${String(this.f[k])}`);
    return n;
  }
  req(k: string): string {
    if (!this.has(k)) throw new Error(`${this.kind}: field ${k} is required`);
    return String(this.f[k]);
  }
  fail(msg: string): never { throw new Error(`${this.kind}: ${msg}`); }
}

function ruleOf(ev: Ev, own: number, allowed: readonly number[] = []): Rule {
  if (!ev.has("rule")) return RULES[String(own)]!;
  const id = ev.num("rule", () => own);
  if (!allowed.includes(id)) ev.fail(`rule ${id} is not one this kind may carry (${allowed.length === 0 ? "none" : allowed.join(", ")})`);
  return RULES[String(id)]!;
}

function row(ev: Ev, agent: Agent, rule: Rule, decoder: string, location: string, full_log: string, data: Json, level = rule.level): Row {
  const out: Row = {
    event_timestamp: iso(ev.at), agent_id: agent.id, agent_name: agent.name, agent_ip: agent.ip,
    rule_id: rule.id, rule_level: level, rule_description: rule.description, decoder_name: decoder, location,
    full_log, data_json: canonical(data), ingested_at: iso(ev.at + ev.r.int(1000, 30000)),
    rule_mitre_ids: canonical(rule.mitre), rule_mitre_tactics: canonical(rule.tactics),
  };
  for (const [col, v] of Object.entries(out)) if (typeof v === "string" && v.length > MAX_CELL) ev.fail(`${col} is over ${MAX_CELL} characters`);
  return out;
}

function agentNamed(ev: Ev, name: string): Agent {
  const a = indexOf(ev.ctx).agent.get(name);
  if (a === undefined) ev.fail(`agent ${name} is not an agent of the stack`);
  return a;
}
function onPlatform(ev: Ev, name: string, platform: "windows" | "linux"): Agent {
  const a = agentNamed(ev, name);
  if (a.platform !== platform) ev.fail(`agent ${name} is not a ${platform === "windows" ? "Windows" : "Linux"} host`);
  return a;
}

// ---- Windows Security ------------------------------------------------------------------------------------------------

function sidOf(ev: Ev, account: string): string {
  const uid = ev.ctx.world.uid.get(account);
  return uid === undefined ? "S-1-0-0" : `${DOMAIN_SID}-${uid}`;
}
function winSystem(ev: Ev, agent: Agent, o: { provider: string; guid: string; id: number; version: number; level: number; task: number; keywords: string; channel: string; severity: string; message: string }): Record<string, Json> {
  return {
    providerName: o.provider, providerGuid: o.guid, eventID: String(o.id), version: String(o.version), level: String(o.level), task: String(o.task), opcode: "0",
    keywords: o.keywords, systemTime: winTime(ev.at), eventRecordID: String(ev.r.int(100000, 99999999)), processID: String(ev.r.int(4, 9999)), threadID: String(ev.r.int(4, 9999)),
    channel: o.channel, computer: `${agent.name}.${DNS_DOMAIN}`, severityValue: o.severity, message: o.message,
  };
}
const LOGON_PROCESS: Record<string, [string, string]> = { "2": ["User32", "Negotiate"], "3": ["NtLmSsp", "NTLM"], "10": ["User32", "Negotiate"] };

function winsec(id: 4624 | 4625 | 4634 | 4672 | 4732, own: number) {
  return (ev: Ev, agentName: string): Row[] => {
    const agent = onPlatform(ev, agentName, "windows");
    const rule = ruleOf(ev, own);
    const failed = id === 4625;
    const machine = `${agent.name.toUpperCase()}$`;
    const subject = ev.str("subject_user", () => machine);
    const subjectData = { subjectUserSid: subject === machine ? "S-1-5-18" : sidOf(ev, subject), subjectUserName: subject, subjectDomainName: NETBIOS, subjectLogonId: `0x${ev.r.hex(6)}` };
    let eventdata: Record<string, Json>;
    let task = 12544, message: string;
    if (id === 4624 || id === 4625) {
      const target = ev.req("target_user");
      const type = ev.str("logon_type", () => "2");
      const [proc, pkg] = LOGON_PROCESS[type] ?? ["Advapi", "Negotiate"];
      eventdata = {
        ...subjectData, targetUserSid: failed ? "S-1-0-0" : sidOf(ev, target), targetUserName: target, targetDomainName: NETBIOS,
        logonType: type, logonProcessName: proc, authenticationPackageName: pkg, workstationName: ev.str("workstation", () => agent.name.toUpperCase()),
        ipAddress: ev.str("ip", () => "127.0.0.1"), ipPort: ev.has("ip") ? String(ephemeral(ev.r)) : "0",
        processName: ev.str("process", () => "C:\\System\\logon.exe"), processId: `0x${ev.r.hex(3)}`, keyLength: "0",
      };
      if (failed) Object.assign(eventdata, { status: "0xc000006d", subStatus: "0xc000006a" });
      else Object.assign(eventdata, { targetLogonId: `0x${ev.r.hex(6)}`, logonGuid: guid(ev.r), elevatedToken: "%%1842", impersonationLevel: "%%1833", virtualAccount: "%%1843" });
      message = failed ? "An account failed to log on." : "An account was successfully logged on.";
    } else if (id === 4634) {
      const target = ev.req("target_user");
      eventdata = { targetUserSid: sidOf(ev, target), targetUserName: target, targetDomainName: NETBIOS, targetLogonId: `0x${ev.r.hex(6)}`, logonType: ev.str("logon_type", () => "2") };
      task = 12545; message = "An account was logged off.";
    } else if (id === 4672) {
      ev.req("subject_user");
      eventdata = { ...subjectData, privilegeList: "SeSecurityPrivilege SeBackupPrivilege SeRestorePrivilege SeDebugPrivilege" };
      task = 12548; message = "Special privileges assigned to new logon.";
    } else {
      const member = ev.req("member"), group = ev.req("group");
      const u = ev.ctx.company.users.find((x) => x.account === member);
      eventdata = {
        ...subjectData, memberName: `CN=${u?.name ?? member},OU=Staff,DC=corp,DC=example`, memberSid: sidOf(ev, member),
        targetUserName: group, targetDomainName: "Builtin", targetSid: `S-1-5-32-${ev.r.int(544, 580)}`, privilegeList: "-",
      };
      task = 13826; message = "A member was added to a security-enabled local group.";
    }
    const system = winSystem(ev, agent, {
      provider: "Microsoft-Windows-Security-Auditing", guid: SECURITY_GUID, id, version: id === 4624 ? 2 : 0, level: 0, task,
      keywords: failed ? "0x8010000000000000" : "0x8020000000000000", channel: "Security", severity: failed ? "AUDIT_FAILURE" : "AUDIT_SUCCESS", message,
    });
    const data = { win: { system, eventdata } };
    return [row(ev, agent, rule, "windows_eventchannel", LOC.windows, canonical(data), data)];
  };
}

// ---- Sysmon -----------------------------------------------------------------------------------------------------------

const SYSMON_RULES = [100210, 100211, 100212];
const SYSMON_NAMES: Record<number, string> = { 1: "Process Create", 3: "Network connection detected", 11: "File created", 13: "Registry value set", 22: "Dns query" };
function sysmon(id: 1 | 3 | 11 | 13 | 22, own: number) {
  return (ev: Ev, agentName: string): Row[] => {
    const agent = onPlatform(ev, agentName, "windows");
    // the content rule: an encoded command line, when the caller names no rule
    // (Wazuh's, on the decoded row: Sysmon's own ruleName stays that of the rule the event was tagged with)
    const tagged = ruleOf(ev, own, SYSMON_RULES);
    const encoded = id === 1 && !ev.has("rule") && ENCODED.test(`${ev.str("command_line", () => "")} `);
    const rule = encoded ? RULES["100213"]! : tagged;
    const image = ev.req("image");
    const owner = indexOf(ev.ctx).host.get(agent.name)?.owner;
    const user = ev.str("user", () => owner ?? "SYSTEM");
    const head: Record<string, Json> = {
      ruleName: tagged.mitre.length > 0 ? `technique_id=${tagged.mitre[0]}` : "-", utcTime: sysmonTime(ev.at),
      processGuid: ev.str("guid", () => guid(ev.r)), processId: String(ev.num("pid", () => ev.r.int(1000, 30000))), image,
      user: user === "SYSTEM" ? "NT AUTHORITY\\SYSTEM" : `${NETBIOS}\\${user}`,
    };
    let eventdata: Record<string, Json>;
    if (id === 1) {
      const sha = ev.str("sha256", () => sha256Hex(`pivot-synthetic-binary:${winBase(image).toLowerCase()}`)).toLowerCase();
      const parent = ev.str("parent_image", () => "C:\\System\\shell.exe");
      eventdata = {
        ...head, fileVersion: "1.0.0", description: winBase(image), product: "Example Product", company: "Example Software", originalFileName: winBase(image),
        commandLine: ev.str("command_line", () => image), currentDirectory: ev.str("current_directory", () => `C:\\Users\\${user}\\`),
        logonGuid: guid(ev.r), logonId: `0x${ev.r.hex(6)}`, terminalSessionId: "1", integrityLevel: ev.str("integrity_level", () => "Medium"),
        hashes: `SHA256=${sha.toUpperCase()},MD5=${md5Hex("synthetic-md5:" + sha).toUpperCase()},IMPHASH=${md5Hex("synthetic-imphash:" + sha).toUpperCase()}`,
        parentProcessGuid: ev.str("parent_guid", () => guid(ev.r)), parentProcessId: String(ev.num("ppid", () => ev.r.int(500, 30000))),
        parentImage: parent, parentCommandLine: ev.str("parent_command_line", () => parent), parentUser: head.user as string,
      };
    } else if (id === 3) {
      const dst = ev.req("dst_ip");
      const src = ev.str("src_ip", () => agent.ip);
      eventdata = {
        ...head, protocol: ev.str("protocol", () => "tcp"), initiated: "true", sourceIsIpv6: "false", sourceIp: src, sourceHostname: `${agent.name}.${DNS_DOMAIN}`,
        sourcePort: String(ev.num("src_port", () => ephemeral(ev.r))), destinationIsIpv6: "false", destinationIp: dst,
        destinationHostname: ev.str("dst_hostname", () => "-"), destinationPort: String(ev.num("dst_port", () => 443)), destinationPortName: "-",
      };
    } else if (id === 11) {
      eventdata = { ...head, targetFilename: ev.req("target_filename"), creationUtcTime: sysmonTime(ev.at) };
    } else if (id === 13) {
      eventdata = { ...head, eventType: "SetValue", targetObject: ev.req("target_object"), details: ev.str("details", () => "DWORD (0x00000001)") };
    } else {
      eventdata = { ...head, queryName: ev.req("query_name"), queryStatus: "0", queryResults: ev.str("query_results", () => "-") };
    }
    const system = winSystem(ev, agent, {
      provider: "Microsoft-Windows-Sysmon", guid: SYSMON_GUID, id, version: 5, level: 4, task: id, keywords: "0x8000000000000000",
      channel: "Microsoft-Windows-Sysmon/Operational", severity: "INFORMATION", message: SYSMON_NAMES[id]!,
    });
    const data = { win: { system, eventdata } };
    return [row(ev, agent, rule, "windows_eventchannel", LOC.windows, canonical(data), data)];
  };
}

// ---- auditd, sshd, sudo, FIM ---------------------------------------------------------------------------------------------

function uidOf(ev: Ev, user: string): number {
  if (user === "root") return 0;
  const uid = ev.ctx.world.uid.get(user);
  if (uid === undefined) ev.fail(`user ${user} has no uid`);
  return uid;
}
const auditStamp = (ms: number, id: number): string => `audit(${Math.floor(ms / 1000)}.${pad(ms % 1000, 3)}:${id})`;

function auditd(write: boolean) {
  return (ev: Ev, agentName: string): Row[] => {
    const agent = onPlatform(ev, agentName, "linux");
    const rule = write ? RULES["100301"]! : ruleOf(ev, 100300, [100310]);
    const user = ev.req("user"), exe = ev.req("exe");
    const uid = String(uidOf(ev, user));
    const id = ev.r.int(10000, 9999999), pid = ev.r.int(1000, 60000), ppid = ev.r.int(1, 999), ses = ev.r.int(1, 500);
    const cwd = ev.str("cwd", () => "/"), key = ev.str("key", () => (write ? "watch" : "exec")), success = ev.str("success", () => "yes");
    const syscall = write ? "257" : "59", comm = unixBase(exe).slice(0, 15), stamp = auditStamp(ev.at, id);
    const ids = { uid, auid: uid, euid: uid, suid: uid, fsuid: uid, gid: uid, egid: uid, sgid: uid, fsgid: uid };
    const audit: Record<string, Json> = {
      id: String(id), type: "SYSCALL", syscall, arch: "c000003e", success, exit: success === "yes" ? "0" : "-13", pid: String(pid), ppid: String(ppid),
      ...ids, session: String(ses), tty: "(none)", command: comm, exe, key, cwd,
    };
    const lines = [`type=SYSCALL msg=${stamp}: arch=c000003e syscall=${syscall} success=${success} exit=${audit.exit} ppid=${ppid} pid=${pid} auid=${uid} uid=${uid} gid=${uid} euid=${uid} suid=${uid} fsuid=${uid} egid=${uid} sgid=${uid} fsgid=${uid} tty=(none) ses=${ses} comm="${comm}" exe="${exe}" key="${key}"`];
    if (write) {
      const file = ev.req("file");
      audit.file = { name: file, mode: "0100644" };
      lines.push(`type=CWD msg=${stamp}: cwd="${cwd}"`, `type=PATH msg=${stamp}: item=0 name="${file}" nametype=NORMAL`);
    } else {
      const argv = ev.str("argv", () => exe).split(" ").filter((a) => a !== "");
      audit.execve = Object.fromEntries(argv.map((a, i) => [`a${i}`, a]));
      lines.push(`type=EXECVE msg=${stamp}: argc=${argv.length} ${argv.map((a, i) => `a${i}="${a}"`).join(" ")}`, `type=CWD msg=${stamp}: cwd="${cwd}"`);
    }
    return [row(ev, agent, rule, "auditd", LOC.audit, lines.join(" "), { audit })];
  };
}

function sshd(accepted: boolean) {
  return (ev: Ev, agentName: string): Row[] => {
    const agent = onPlatform(ev, agentName, "linux");
    const user = ev.req("user"), ip = ev.req("ip");
    // the content rule: a success from an address that is not the company's own
    const rule = accepted ? RULES[isInternal(ip) ? "100400" : "100404"]! : ruleOf(ev, 100401, [100402]);
    const port = ev.num("port", () => ephemeral(ev.r));
    const method = ev.str("method", () => (accepted ? "publickey" : "password"));
    const invalid = !accepted && !indexOf(ev.ctx).known.has(user) ? "invalid user " : "";
    const log = `${iso(ev.at)} ${agent.name} sshd[${ev.r.int(1000, 60000)}]: ${accepted ? "Accepted" : "Failed"} ${method} for ${invalid}${user} from ${ip} port ${port} ssh2`;
    return [row(ev, agent, rule, "sshd", LOC.auth, log, { srcip: ip, srcport: String(port), dstuser: user })];
  };
}

function sudo(ev: Ev, agentName: string): Row[] {
  const agent = onPlatform(ev, agentName, "linux");
  const user = ev.req("user"), command = ev.req("command"), tty = ev.str("tty", () => "pts/0");
  const log = `${iso(ev.at)} ${agent.name} sudo[${ev.r.int(1000, 60000)}]: ${user} : TTY=${tty} ; PWD=/home/${user} ; USER=root ; COMMAND=${command}`;
  return [row(ev, agent, RULES["100403"]!, "sudo", LOC.auth, log, { srcuser: user, dstuser: "root", command })];
}

function syscheck(added: boolean) {
  return (ev: Ev, agentName: string): Row[] => {
    const agent = agentNamed(ev, agentName);
    const path = ev.req("file");
    const sha = ev.str("sha256", () => sha256Hex(`pivot-synthetic-file:${agent.name}:${path}:${ev.at}`)).toLowerCase();
    const mode = ev.str("mode", () => "scheduled");
    const event = added ? "added" : "modified";
    const sys = { path, sha256_after: sha, sha1_after: sha1Hex("synthetic-sha1:" + sha), md5_after: md5Hex("synthetic-md5:" + sha), mode, event };
    const log = added ? `File '${path}' added\nMode: ${mode}` : `File '${path}' modified\nMode: ${mode}\nChanged attributes: sha256\nNew sha256sum is: '${sha}'`;
    return [row(ev, agent, RULES[added ? "100501" : "100500"]!, added ? "syscheck_new_entry" : "syscheck_integrity_changed", LOC.syscheck, log, { syscheck: sys })];
  };
}

// ---- the sensors: Zeek and Suricata ------------------------------------------------------------------------------------

const APP_BY_PORT: Record<number, string> = { 22: "ssh", 53: "dns", 80: "http", 443: "tls", 8443: "tls" };
interface Flow { src: string; sport: number; dst: string; dport: number; proto: string; cid: string; sensor: Sensor; flowId: number }
function flowOf(ev: Ev, dport: number, proto: string): Flow {
  const src = ev.req("src_ip"), dst = ev.req("dst_ip");
  const site = siteOfIp(ev.ctx, src) ?? siteOfIp(ev.ctx, dst);
  if (site === undefined) ev.fail(`neither ${src} nor ${dst} is internal; a sensor sees only its own site's traffic`);
  const sensor = indexOf(ev.ctx).sensor.get(site.id)!;
  const sport = ev.num("src_port", () => ephemeral(ev.r)), dp = ev.num("dst_port", () => dport);
  const p = ev.str("proto", () => proto).toLowerCase();
  return { src, sport, dst, dport: dp, proto: p, cid: communityId(p, src, sport, dst, dp), sensor, flowId: ev.r.int(1, 2 ** 31 - 1) * 1000 + ev.r.int(0, 999) };
}
function eve(ev: Ev, fl: Flow, type: string, extra: Record<string, Json>): Record<string, Json> {
  return {
    timestamp: suricataTime(ev.at), flow_id: fl.flowId, in_iface: "eth1", event_type: type, src_ip: fl.src, src_port: fl.sport,
    dest_ip: fl.dst, dest_port: fl.dport, proto: fl.proto.toUpperCase(), community_id: fl.cid, ...extra,
  };
}
const eveRow = (ev: Ev, fl: Flow, rule: Rule, obj: Record<string, Json>, level?: number): Row =>
  row(ev, fl.sensor, rule, "json", LOC.eve, canonical(obj), strings(obj), level);

function sensorConnection(ev: Ev): Row[] {
  const fl = flowOf(ev, 443, "tcp");
  const state = ev.str("conn_state", () => "SF");
  const quiet = state === "REJ" || state === "S0";
  const out = ev.num("bytes_out", () => (quiet ? 0 : ev.r.int(200, 20000))), inn = ev.num("bytes_in", () => (quiet ? 0 : ev.r.int(500, 200000)));
  const po = ev.num("pkts_out", () => (quiet ? 1 : Math.ceil(out / 1000) + 2)), pi = ev.num("pkts_in", () => (state === "S0" ? 0 : quiet ? 1 : Math.ceil(inn / 1000) + 2));
  const dur = ev.num("duration_s", () => (quiet ? ev.r.int(1, 50) / 1000 : ev.r.int(10, 60000) / 1000));
  const app = ev.str("app_proto", () => APP_BY_PORT[fl.dport] ?? "");
  const uid = zeekUid(ev.r);
  const zeekLog: Record<string, Json> = {
    ts: ev.at / 1000, uid, "id.orig_h": fl.src, "id.orig_p": fl.sport, "id.resp_h": fl.dst, "id.resp_p": fl.dport, proto: fl.proto,
    duration: dur, orig_bytes: out, resp_bytes: inn, conn_state: state, orig_pkts: po, resp_pkts: pi, community_id: fl.cid,
  };
  if (app !== "") zeekLog.service = app;
  const zeekData = { uid, community_id: fl.cid, srcip: fl.src, srcport: String(fl.sport), dstip: fl.dst, dstport: String(fl.dport), protocol: fl.proto, conn_state: state };
  const flowState = state === "S0" ? "new" : state === "SF" || state === "REJ" ? "closed" : "established";
  const durMs = Math.round(dur * 1000);
  const obj = eve(ev, fl, "flow", {
    ...(app !== "" ? { app_proto: app } : {}),
    flow: { pkts_toserver: po, pkts_toclient: pi, bytes_toserver: out, bytes_toclient: inn, start: suricataTime(ev.at), end: suricataTime(ev.at + durMs), age: Math.round(dur), state: flowState, reason: "timeout", alerted: false },
  });
  // the content rule: a large transfer out to an outside address (Zeek's row only; Suricata's flow row keeps its own rule)
  const large = out >= LARGE_TRANSFER_BYTES && !isInternal(fl.dst);
  return [
    row(ev, fl.sensor, RULES[large ? "100702" : "100700"]!, "zeek-conn", LOC.conn, canonical(zeekLog), zeekData),
    eveRow(ev, fl, RULES["100600"]!, obj),
  ];
}

function sensorDns(ev: Ev): Row[] {
  const fl = flowOf(ev, 53, "udp");
  const query = ev.req("query"), qtype = ev.str("qtype", () => "A"), answer = ev.str("answer", () => "");
  const uid = zeekUid(ev.r), trans = ev.r.int(1, 65535);
  const zeekLog: Record<string, Json> = {
    ts: ev.at / 1000, uid, "id.orig_h": fl.src, "id.orig_p": fl.sport, "id.resp_h": fl.dst, "id.resp_p": fl.dport, proto: fl.proto,
    trans_id: trans, query, qtype_name: qtype, rcode_name: "NOERROR",
  };
  if (answer !== "") zeekLog.answers = [answer];
  const zeekData = { uid, srcip: fl.src, srcport: String(fl.sport), dstip: fl.dst, dstport: String(fl.dport), query, qtype };
  const obj = eve(ev, fl, "dns", { dns: { type: "query", id: trans, rrname: query, rrtype: qtype } });
  return [row(ev, fl.sensor, RULES["100701"]!, "zeek-dns", LOC.dns, canonical(zeekLog), zeekData), eveRow(ev, fl, RULES["100601"]!, obj)];
}

function sensorTls(ev: Ev): Row[] {
  const fl = flowOf(ev, 443, "tcp");
  const sni = ev.req("sni");
  const ja3 = ev.str("ja3", () => md5Hex("synthetic-ja3:examplebrowser"));
  const obj = eve(ev, fl, "tls", { app_proto: "tls", tls: { sni, version: "TLS 1.3", ja3: { hash: ja3 }, ja3s: { hash: md5Hex("synthetic-ja3s:" + sni) } } });
  return [eveRow(ev, fl, RULES["100602"]!, obj)];
}

function sensorHttp(ev: Ev): Row[] {
  const fl = flowOf(ev, 80, "tcp");
  const obj = eve(ev, fl, "http", {
    app_proto: "http", tx_id: 0,
    http: {
      hostname: ev.str("host", () => fl.dst), url: ev.str("url", () => "/"), http_port: fl.dport, http_method: ev.str("method", () => "GET"), protocol: "HTTP/1.1",
      status: ev.num("status", () => 200), http_user_agent: ev.str("user_agent", () => ev.r.pick(USER_AGENTS)), http_content_type: "text/html", length: ev.r.int(200, 80000),
    },
  });
  return [eveRow(ev, fl, RULES["100603"]!, obj)];
}

function suricataAlert(ev: Ev): Row[] {
  const fl = flowOf(ev, 443, "tcp");
  const signature = ev.req("signature");
  if (!signature.startsWith("SYNTH ")) ev.fail(`signature ${signature} does not start with "SYNTH "; every signature here is a marker`);
  const severity = ev.num("severity", () => 3);
  const level = SURICATA_LEVELS[severity];
  if (level === undefined) ev.fail(`severity ${severity} is not 1, 2 or 3`);
  const app = ev.str("app_proto", () => APP_BY_PORT[fl.dport] ?? "");
  const obj = eve(ev, fl, "alert", {
    ...(app !== "" ? { app_proto: app } : {}), direction: "to_server", tx_id: 0,
    alert: {
      action: ev.str("action", () => "allowed"), gid: 1, signature_id: ev.num("signature_id", () => 9000000 + (Number.parseInt(sha256Hex(signature).slice(0, 8), 16) % 100000)),
      rev: 1, signature, category: ev.str("category", () => "Potentially Bad Traffic"), severity,
    },
  });
  return [eveRow(ev, fl, RULES["100610"]!, obj, level)];
}

// ---- Caddy --------------------------------------------------------------------------------------------------------------

function caddy(ev: Ev): Row[] {
  const web = ev.ctx.world.dmz.web;
  const status = ev.num("status", () => 200);
  const dur = ev.num("duration_s", () => ev.r.int(1, 900) / 1000);
  const obj = {
    ts: ev.at / 1000, level: status >= 500 ? "error" : "info", logger: "http.log.access", msg: "handled request",
    request: {
      remote_ip: ev.req("remote_ip"), remote_port: String(ephemeral(ev.r)), proto: "HTTP/2.0", host: ev.str("host", () => ev.ctx.world.apps[0]!),
      method: ev.str("method", () => "GET"), uri: ev.str("uri", () => "/"), headers: { "User-Agent": [ev.str("user_agent", () => ev.r.pick(USER_AGENTS))] },
    },
    status, size: ev.num("size", () => ev.r.int(200, 60000)), bytes_read: 0, duration: dur, resp_headers: { "Content-Type": ["text/html; charset=utf-8"] },
  };
  return [row(ev, web, RULES[status >= 500 ? "100801" : "100800"]!, "json", LOC.caddy, canonical(obj), strings(obj))];
}

// ---- UniFi (CEF via syslog to the manager) -----------------------------------------------------------------------------

interface UnifiKind { cef: number; name: string; sev: number; rule: number; action: string; sig: string }
const UNIFI: Record<string, UnifiKind> = {
  blocked: { cef: 203, name: "Blocked by Firewall", sev: 3, rule: 100900, action: "blocked", sig: "blocked" },
  wifi_connected: { cef: 400, name: "WiFi Client Connected", sev: 1, rule: 100901, action: "connected", sig: "wifi_connected" },
  wifi_disconnected: { cef: 401, name: "WiFi Client Disconnected", sev: 1, rule: 100902, action: "disconnected", sig: "wifi_disconnected" },
  wifi_roamed: { cef: 402, name: "WiFi Client Roamed", sev: 1, rule: 100903, action: "roamed", sig: "wifi_roamed" },
  wired_connected: { cef: 410, name: "Wired Client Connected", sev: 1, rule: 100904, action: "connected", sig: "wired_connected" },
  wired_disconnected: { cef: 411, name: "Wired Client Disconnected", sev: 1, rule: 100905, action: "disconnected", sig: "wired_disconnected" },
  internet_down: { cef: 500, name: "Internet Down", sev: 7, rule: 100906, action: "down", sig: "internet_down" },
  internet_restored: { cef: 501, name: "Internet Restored", sev: 3, rule: 100907, action: "restored", sig: "internet_restored" },
  admin_login: { cef: 600, name: "Network Accessed", sev: 2, rule: 100908, action: "login", sig: "admin_login" },
  config_change: { cef: 601, name: "Config Modified Firewall Policy", sev: 5, rule: 100909, action: "modified", sig: "config_change" },
};
const cefValue = (v: string | number): string => String(v).replace(/\\/g, "\\\\").replace(/=/g, "\\=").replace(/\r?\n/g, "\\n");
const extensions = (pairs: [string, string | number][]): string => pairs.map(([k, v]) => `${k}=${cefValue(v)}`).join(" ");

function unifi(which: keyof typeof UNIFI) {
  const u = UNIFI[which]!;
  return (ev: Ev, agentName: string): Row[] => {
    const ix = indexOf(ev.ctx);
    const host = ev.has("client_host") ? ix.host.get(ev.req("client_host")) : ev.has("src_ip") ? ix.hostByIp.get(ev.req("src_ip")) : undefined;
    if (ev.has("client_host") && host === undefined) ev.fail(`client_host ${ev.req("client_host")} is not a host of the company`);
    const gw = ix.gateway.get(agentName)
      ?? (host !== undefined ? ix.gatewayBySite.get(host.site) : undefined)
      ?? (ev.has("src_ip") ? ix.gatewayBySite.get(siteOfIp(ev.ctx, ev.req("src_ip"))?.id ?? "") : undefined)
      ?? (ev.has("dst_ip") ? ix.gatewayBySite.get(siteOfIp(ev.ctx, ev.req("dst_ip"))?.id ?? "") : undefined)
      ?? ix.gatewayBySite.get(ix.agent.get(agentName)?.site ?? "");
    if (gw === undefined) ev.fail(`no gateway for agent ${agentName}: name a gateway, a client or an internal address`);
    const t = iso(ev.at);
    const clientIp = ev.str("src_ip", () => host?.ip ?? "");
    const client = { mac: ev.str("client_mac", () => host?.mac ?? ""), ip: clientIp, name: host?.name ?? "", alias: ev.str("client_alias", () => "") };
    const head: [string, string | number][] = [["msg", u.name]];
    let ext: [string, string | number][];
    if (which === "blocked") {
      const src = ev.req("src_ip"), dst = ev.req("dst_ip");
      const proto = ev.str("proto", () => "tcp").toUpperCase();
      const dpt = ev.num("dst_port", () => 443);
      const srcZone = ev.str("src_zone", () => zoneOf(src)), dstZone = ev.str("dst_zone", () => zoneOf(dst));
      const policy = ev.str("policy_name", () => `synthetic-${srcZone.toLowerCase()}-${dstZone.toLowerCase()}`);
      const srcClient = isInternal(src) ? client : { mac: ev.str("client_mac", () => ""), ip: "", name: "", alias: ev.str("client_alias", () => "") };
      ext = [
        ["act", "blocked"], ["app", APP_BY_PORT[dpt] ?? "unknown"], ["proto", proto], ["src", src], ["dst", dst], ["spt", ev.num("src_port", () => ephemeral(ev.r))], ["dpt", dpt], ...head,
        ["deviceInboundInterface", srcZone === "External" ? "wan0" : "lan0"], ["deviceOutboundInterface", dstZone === "External" ? "wan0" : "lan0"],
        ["UNIFIcategory", "Security"], ["UNIFIhost", gw.name], ["UNIFIutcTime", t], ["UNIFIfirewallPolicy", `fwp-${sha256Hex(policy).slice(0, 8)}`],
        ["UNIFIpolicyName", policy], ["UNIFIpolicyType", "Firewall"],
        ["UNIFIdirection", ev.str("direction", () => (srcZone === "External" ? "inbound" : dstZone === "External" ? "outbound" : "internal"))],
        ["UNIFIsrcZone", srcZone], ["UNIFIdstZone", dstZone], ["UNIFIrisk", ev.str("risk", () => "low")],
        ["UNIFIflowId", ev.r.int(1, 2 ** 31 - 1)], ["UNIFIflowCount", 1], ["UNIFIflowStartTime", t], ["UNIFIflowEndTime", t], ["UNIFIflowDuration", 0],
        ["UNIFIbytesReceived", ev.num("bytes", () => ev.r.int(60, 1500))], ["UNIFIpacketsReceived", ev.num("packets", () => 1)],
        ["UNIFIsrcClientMac", srcClient.mac], ["UNIFIsrcClientIp", srcClient.ip === "" ? "" : src], ["UNIFIsrcClientAlias", srcClient.alias],
        ["UNIFIsrcClientHostname", srcClient.name], ["UNIFIsrcClientModel", isInternal(src) ? host?.vendor ?? "" : ""],
        ["UNIFIsrcDeviceMac", gw.mac], ["UNIFIsrcDeviceIp", gw.ip], ["UNIFIsrcDeviceName", gw.name], ["UNIFIsrcDeviceModel", "Sample Gateway"], ["UNIFIsrcDeviceVersion", "9.0.0"],
        ["UNIFIdstDomain", ev.str("dst_domain", () => "")], ["UNIFIdstRegion", ev.str("dst_region", () => "")],
      ];
    } else if (which.startsWith("wifi_") || which.startsWith("wired_")) {
      if (client.mac === "") ev.fail("a client event needs client_host or client_mac");
      ext = [...head, ["UNIFIcategory", "Client"], ["UNIFIhost", gw.name], ["UNIFIutcTime", t],
        ["UNIFIclientMac", client.mac], ["UNIFIclientIp", client.ip], ["UNIFIclientHostname", client.name], ["UNIFIclientAlias", client.alias]];
      if (which.startsWith("wifi_")) {
        const site = ix.site.get(gw.site)!;
        ext.push(["UNIFIaccessPointName", ev.str("ap", () => site.access_points[0]!)], ["UNIFIwifiName", ev.str("ssid", () => "Example-Corp")], ["UNIFIchannel", ev.num("channel", () => 36)]);
      }
    } else if (which.startsWith("internet_")) {
      ext = [...head, ["UNIFIcategory", "System"], ["UNIFIhost", gw.name], ["UNIFIutcTime", t]];
    } else {
      ext = [...head, ["UNIFIcategory", "Admin"], ["UNIFIhost", gw.name], ["UNIFIutcTime", t], ["UNIFIadmin", ev.str("admin", () => ix.admin)]];
      if (ev.has("src_ip")) ext.push(["src", ev.req("src_ip")]);
      if (which === "config_change") ext.push(["UNIFIpolicyName", ev.str("policy_name", () => "synthetic-guest-internal")]);
    }
    const extText = extensions(ext);
    const log = `CEF:0|Ubiquiti|UniFi Network|9.0.0|${u.cef}|${u.name}|${u.sev}|${extText}`;
    const data: Record<string, Json> = { action: u.action, id: String(u.cef), unifi_sig_id: u.sig, extra_data: u.name, data: extText };
    const srcip = which === "blocked" ? ev.req("src_ip") : clientIp;
    if (srcip !== "") data.srcip = srcip;
    if (which === "admin_login" || which === "config_change") data.srcuser = ev.str("admin", () => ix.admin);
    if (which.startsWith("internet_")) data.status = which === "internet_down" ? "down" : "up";
    const manager = ev.ctx.world.manager;
    return [row(ev, manager, RULES[String(u.rule)]!, "unifi-cef", gw.ip, log, data)];
  };
}

// ---- the kinds ------------------------------------------------------------------------------------------------------------

type Render = (ev: Ev, agent: string) => Row[];
const WIN_LOGON = ["target_user", "subject_user", "logon_type", "ip", "workstation", "process"];
const SYSMON_HEAD = ["image", "user", "guid", "pid", "rule"];
const FLOW = ["src_ip", "src_port", "dst_ip", "dst_port"];
const CLIENT = ["client_mac", "client_host", "client_alias", "src_ip"];
const KINDS: [string, string[], Render][] = [
  ["winsec.logon", WIN_LOGON, winsec(4624, 100100)],
  ["winsec.logon_failed", WIN_LOGON, winsec(4625, 100101)],
  ["winsec.logoff", ["target_user", "logon_type"], winsec(4634, 100102)],
  ["winsec.special_logon", ["subject_user"], winsec(4672, 100103)],
  ["winsec.group_member_added", ["subject_user", "member", "group"], winsec(4732, 100104)],
  ["sysmon.process_create", [...SYSMON_HEAD, "command_line", "parent_image", "parent_command_line", "sha256", "parent_guid", "ppid", "integrity_level", "current_directory"], sysmon(1, 100200)],
  ["sysmon.network_connect", [...SYSMON_HEAD, "protocol", ...FLOW, "dst_hostname"], sysmon(3, 100201)],
  ["sysmon.file_create", [...SYSMON_HEAD, "target_filename"], sysmon(11, 100202)],
  ["sysmon.registry_set", [...SYSMON_HEAD, "target_object", "details"], sysmon(13, 100203)],
  ["sysmon.dns_query", [...SYSMON_HEAD, "query_name", "query_results"], sysmon(22, 100204)],
  ["auditd.execve", ["user", "exe", "argv", "cwd", "key", "success", "rule"], auditd(false)],
  ["auditd.file_write", ["user", "exe", "file", "cwd", "key", "success"], auditd(true)],
  ["sshd.accepted", ["user", "ip", "port", "method"], sshd(true)],
  ["sshd.failed", ["user", "ip", "port", "method", "rule"], sshd(false)],
  ["sudo.command", ["user", "command", "tty"], sudo],
  ["syscheck.modified", ["file", "sha256", "mode"], syscheck(false)],
  ["syscheck.added", ["file", "sha256", "mode"], syscheck(true)],
  ["sensor.connection", [...FLOW, "proto", "bytes_out", "bytes_in", "pkts_out", "pkts_in", "duration_s", "conn_state", "app_proto"], sensorConnection],
  ["sensor.dns", [...FLOW, "query", "qtype", "answer"], sensorDns],
  ["sensor.tls", [...FLOW, "sni", "ja3"], sensorTls],
  ["sensor.http", [...FLOW, "host", "url", "method", "status", "user_agent"], sensorHttp],
  ["suricata.alert", [...FLOW, "proto", "app_proto", "signature_id", "signature", "category", "severity", "action"], suricataAlert],
  ["caddy.access", ["remote_ip", "host", "method", "uri", "status", "size", "duration_s", "user_agent"], caddy],
  ["unifi.blocked", [...FLOW, "proto", "client_mac", "client_host", "client_alias", "src_zone", "dst_zone", "policy_name", "dst_domain", "dst_region", "direction", "bytes", "packets", "risk"], unifi("blocked")],
  ["unifi.wifi_connected", [...CLIENT, "ap", "ssid", "channel"], unifi("wifi_connected")],
  ["unifi.wifi_disconnected", [...CLIENT, "ap", "ssid", "channel"], unifi("wifi_disconnected")],
  ["unifi.wifi_roamed", [...CLIENT, "ap", "ssid", "channel"], unifi("wifi_roamed")],
  ["unifi.wired_connected", CLIENT, unifi("wired_connected")],
  ["unifi.wired_disconnected", CLIENT, unifi("wired_disconnected")],
  ["unifi.internet_down", [], unifi("internet_down")],
  ["unifi.internet_restored", [], unifi("internet_restored")],
  ["unifi.admin_login", ["admin", "src_ip"], unifi("admin_login")],
  ["unifi.config_change", ["admin", "policy_name", "src_ip"], unifi("config_change")],
];
const BY_KIND = new Map(KINDS.map(([k, fields, render]) => [k, { fields, render }]));

/** Every event kind, in one list for the noise and the storylines. */
export const EVENT_KINDS: readonly string[] = Object.freeze(KINDS.map(([k]) => k));
/** The semantic fields a kind takes. */
export function kindFields(kind: string): readonly string[] {
  const k = BY_KIND.get(kind);
  if (k === undefined) throw new Error(`no event kind ${kind}; the kinds are ${EVENT_KINDS.join(", ")}`);
  return k.fields;
}

/**
 * The archive row(s) of one event of `kind` at `at_ms` on `agent`, from its semantic fields. A sensor kind is written by
 * the sensor of the internal end's site, a Caddy access by dmz-web01 and a UniFi event by the manager (`agent` then names
 * the gateway, or a host whose site's gateway saw it); every other kind by `agent` itself.
 */
export function renderKind(kind: string, at_ms: number, agent: string, fields: Fields, ctx: KindContext): Row[] {
  const k = BY_KIND.get(kind);
  if (k === undefined) throw new Error(`no event kind ${kind}; the kinds are ${EVENT_KINDS.join(", ")}`);
  for (const f of Object.keys(fields)) if (!k.fields.includes(f)) throw new Error(`${kind}: no field ${f}; it takes ${k.fields.length === 0 ? "no fields" : k.fields.join(", ")}`);
  return k.render(new Ev(kind, at_ms, fields, ctx), agent);
}
