// SPDX-License-Identifier: Apache-2.0
// The background of the stack-shaped company: the dull events every source holds whether or not anything happens.
// Archive rows come from the event-kind renderers (the same ones the storylines use), so a background row and a
// storyline row have one shape. Each table's day draws from stream(seed, "stack:noise:<table>:<day>"); the derived
// tables (the alert index and six OCSF tables) are never given noise: they follow the archive.
// Every value is invented: commands under C:\Programs or /opt/example, signatures prefixed SYNTH, payloads
// <synthetic-payload-NNN>, honeypot passwords synthpw-<4 hex>, CVEs CVE-2099-NNNN, the scanner "Sample Vuln Scanner".
import { canonical } from "../../base/canonical";
import type { Company, External, Host } from "../company";
import { internalAddress } from "../company";
import { dayStart, iso } from "../params";
import { stream, type Rng } from "../rng";
import type { Row, TableSpec } from "../tables";
import { remoteSources } from "../insider/noise";
import { backgroundSessions } from "../evidence/noise";
import { renderKind, RULES, type Fields, type KindContext } from "./kinds";
import { changeRows, cmdbRows } from "./itsm";
import { queueLineRows } from "./queue-noise";
import { isWindowsHost, stackWorld, type Agent, type StackWorld } from "./world";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// ---- the rates: background rows a day at volume 1 (global-constraints §Background rows) ----------------------------

/** Who a line of the background is counted over. */
type Group = "workstation" | "windows_server" | "linux" | "network" | "host" | "wireless" | "wired" | "site" | "once";
interface Line { name: string; group: Group; rate: number; rule: string; table: "wazuh_events" | "honeypot_events" | "safeline_attack_events" | "ocsf_vulnerability_finding" }

/**
 * Every line of the background, its group and rate a member a day, and the rule its archive rows carry (for the alert
 * and OCSF projections). A line's count a day is `max(1, round(rate * members * volume))`, none when its group is empty.
 * `net.flow` and `net.suricata_dns` are the share of `net.conn` and `net.zeek_dns` events whose Suricata row is kept
 * (Zeek and Suricata see the same connection; Suricata logs fewer of them). WiFi's four a wireless host are split over
 * its three kinds; FIM's 0.5 a Linux host over modified and added. The Sysmon custom-rule false positives are a share of
 * the Sysmon 1 rows (FALSE_POSITIVE_SHARE) and are among them, not added to them.
 */
export const LINES: readonly Line[] = Object.freeze([
  { name: "ws.4624", group: "workstation", rate: 4, rule: "100100" },
  { name: "ws.4634", group: "workstation", rate: 3, rule: "100102" },
  { name: "ws.4625", group: "workstation", rate: 0.2, rule: "100101" },
  { name: "ws.4672", group: "workstation", rate: 0.3, rule: "100103" },
  { name: "ws.sysmon1", group: "workstation", rate: 6, rule: "100200" },
  { name: "ws.sysmon3", group: "workstation", rate: 5, rule: "100201" },
  { name: "ws.sysmon22", group: "workstation", rate: 4, rule: "100204" },
  { name: "ws.sysmon11", group: "workstation", rate: 1, rule: "100202" },
  { name: "ws.sysmon13", group: "workstation", rate: 0.5, rule: "100203" },
  { name: "srv.4624", group: "windows_server", rate: 20, rule: "100100" },
  { name: "srv.4634", group: "windows_server", rate: 15, rule: "100102" },
  { name: "srv.4672", group: "windows_server", rate: 3, rule: "100103" },
  { name: "srv.4625", group: "windows_server", rate: 1, rule: "100101" },
  { name: "srv.rdp", group: "windows_server", rate: 0.5, rule: "100100" },
  { name: "srv.sysmon1", group: "windows_server", rate: 6, rule: "100200" },
  { name: "srv.sysmon3", group: "windows_server", rate: 4, rule: "100201" },
  { name: "lx.execve", group: "linux", rate: 20, rule: "100300" },
  { name: "lx.watch", group: "linux", rate: 1, rule: "100301" },
  { name: "lx.ssh_ok", group: "linux", rate: 2, rule: "100400" },
  { name: "lx.ssh_fail", group: "linux", rate: 0.3, rule: "100401" },
  { name: "lx.sudo", group: "linux", rate: 1, rule: "100403" },
  { name: "lx.fim_modified", group: "linux", rate: 0.3, rule: "100500" },
  { name: "lx.fim_added", group: "linux", rate: 0.2, rule: "100501" },
  { name: "net.conn", group: "network", rate: 6, rule: "100700" },
  { name: "net.flow", group: "network", rate: 2, rule: "100600" },
  { name: "net.zeek_dns", group: "network", rate: 4, rule: "100701" },
  { name: "net.suricata_dns", group: "network", rate: 1, rule: "100601" },
  { name: "net.tls", group: "network", rate: 0.8, rule: "100602" },
  { name: "net.http", group: "network", rate: 0.2, rule: "100603" },
  { name: "net.alert", group: "network", rate: 0.02, rule: "100610" },
  { name: "uf.blocked", group: "host", rate: 1, rule: "100900" },
  { name: "uf.wifi_connected", group: "wireless", rate: 1.6, rule: "100901" },
  { name: "uf.wifi_disconnected", group: "wireless", rate: 1.6, rule: "100902" },
  { name: "uf.wifi_roamed", group: "wireless", rate: 0.8, rule: "100903" },
  { name: "uf.wired_connected", group: "wired", rate: 0.1, rule: "100904" },
  { name: "uf.wired_disconnected", group: "wired", rate: 0.1, rule: "100905" },
  { name: "uf.admin_login", group: "site", rate: 1, rule: "100908" },
  { name: "uf.config_change", group: "site", rate: 0.2, rule: "100909" },
  { name: "uf.internet_down", group: "site", rate: 0.05, rule: "100906" },
  { name: "uf.internet_restored", group: "site", rate: 0.05, rule: "100907" },
  { name: "caddy.access", group: "host", rate: 3, rule: "100800" },
].map((l): Line => ({ ...l, group: l.group as Group, table: "wazuh_events" })).concat([
  { name: "honeypot", group: "once", rate: 40, rule: "", table: "honeypot_events" },
  { name: "safeline", group: "once", rate: 5, rule: "", table: "safeline_attack_events" },
  { name: "vulnerability", group: "host", rate: 3, rule: "", table: "ocsf_vulnerability_finding" },
] as Line[]));
/** The Sysmon custom rules' false positives: this share of the Sysmon 1 rows of a day (at least one). */
export const FALSE_POSITIVE_SHARE = 0.002;
/** The weekly scan: findings only on days whose number is a multiple of this. */
export const SCAN_EVERY = 7;
/** Requests a SafeLine attack event holds. */
const REQUESTS = [1, 20] as const;

const scaled = (rate: number, members: number, volume: number): number => (members === 0 ? 0 : Math.max(1, Math.round(rate * members * volume)));

const WORLDS = new WeakMap<Company, StackWorld>();
/** The stack world of a company, made once. */
export function worldOf(c: Company): StackWorld {
  let w = WORLDS.get(c);
  if (w === undefined) { w = stackWorld(c); WORLDS.set(c, w); }
  return w;
}

interface Groups { workstation: Host[]; windows_server: Host[]; linux: Agent[]; network: Host[]; host: Host[]; wireless: Host[]; wired: Host[] }
/** The groups the background is counted over, from the stack's hosts (the company's and a stack-only server, if any). */
function groupsOf(_c: Company, w: StackWorld): Groups {
  const sensed = new Set(w.sensors.map((s) => s.site));
  return {
    workstation: w.hosts.filter((h) => h.role === "workstation"),
    windows_server: w.hosts.filter((h) => h.role === "server" && isWindowsHost(h)),
    linux: w.agents.filter((a) => a.platform === "linux"),
    network: w.hosts.filter((h) => sensed.has(h.site)),
    host: w.hosts, wireless: w.hosts.filter((h) => h.wireless), wired: w.hosts.filter((h) => !h.wireless),
  };
}

/** How many events of each line a day the company's background holds (the vulnerability line on a scan day), and the false positives. */
export function noisePlan(c: Company): { counts: Record<string, number>; false_positives: number } {
  const w = worldOf(c);
  const g = groupsOf(c, w);
  const v = c.params.volume;
  const size = (grp: Group): number => (grp === "site" ? c.sites.length : grp === "once" ? 1 : g[grp].length);
  const counts: Record<string, number> = {};
  for (const l of LINES) counts[l.name] = scaled(l.rate, size(l.group), v);
  // Suricata keeps a share of what Zeek sees, never more
  counts["net.flow"] = Math.min(counts["net.flow"]!, counts["net.conn"]!);
  counts["net.suricata_dns"] = Math.min(counts["net.suricata_dns"]!, counts["net.zeek_dns"]!);
  counts["uf.internet_restored"] = counts["uf.internet_down"]!;
  const sysmon1 = counts["ws.sysmon1"]! + counts["srv.sysmon1"]!;
  return { counts, false_positives: Math.min(sysmon1, Math.max(1, Math.round(FALSE_POSITIVE_SHARE * sysmon1))) };
}

// ---- fixed invented lists --------------------------------------------------------------------------------------------

interface WinBinary { image: string; command_line: string; parent_image: string }
const WS_BINARIES: WinBinary[] = [
  { image: "C:\\Programs\\ExampleBrowser\\examplebrowser.exe", command_line: "\"C:\\Programs\\ExampleBrowser\\examplebrowser.exe\" --profile default", parent_image: "C:\\System\\shell.exe" },
  { image: "C:\\Programs\\ExampleOffice\\writer.exe", command_line: "\"C:\\Programs\\ExampleOffice\\writer.exe\" /n", parent_image: "C:\\System\\shell.exe" },
  { image: "C:\\Programs\\ExampleOffice\\sheets.exe", command_line: "\"C:\\Programs\\ExampleOffice\\sheets.exe\"", parent_image: "C:\\System\\shell.exe" },
  { image: "C:\\Programs\\DemoMail\\demomail.exe", command_line: "\"C:\\Programs\\DemoMail\\demomail.exe\"", parent_image: "C:\\System\\shell.exe" },
  { image: "C:\\Programs\\Example\\updater.exe", command_line: "\"C:\\Programs\\Example\\updater.exe\" --check", parent_image: "C:\\System\\services.exe" },
];
const SRV_BINARIES: WinBinary[] = [
  { image: "C:\\Programs\\ExampleFileService\\filesvc.exe", command_line: "\"C:\\Programs\\ExampleFileService\\filesvc.exe\" --serve", parent_image: "C:\\System\\services.exe" },
  { image: "C:\\Programs\\ExampleDirectory\\dirsync.exe", command_line: "\"C:\\Programs\\ExampleDirectory\\dirsync.exe\" --interval 300", parent_image: "C:\\System\\services.exe" },
  { image: "C:\\Programs\\ExamplePrint\\spoolhelper.exe", command_line: "\"C:\\Programs\\ExamplePrint\\spoolhelper.exe\"", parent_image: "C:\\System\\services.exe" },
  { image: "C:\\Programs\\Example\\updater.exe", command_line: "\"C:\\Programs\\Example\\updater.exe\" --check", parent_image: "C:\\System\\services.exe" },
];
/** Ordinary-looking commands that the custom rules still flag: an admin script, a temp-folder installer, a backup tool's --dump flag. */
export const FALSE_POSITIVES: { rule: number; bin: (user: string) => WinBinary }[] = [
  { rule: 100210, bin: () => ({ image: "C:\\System\\scripthost.exe", command_line: "scripthost.exe C:\\Programs\\ExampleOffice\\macros\\format-report.vbs", parent_image: "C:\\Programs\\ExampleOffice\\writer.exe" }) },
  { rule: 100211, bin: (u) => ({ image: `C:\\Users\\${u}\\AppData\\Local\\Temp\\example-setup.exe`, command_line: `"C:\\Users\\${u}\\AppData\\Local\\Temp\\example-setup.exe" /quiet`, parent_image: "C:\\Programs\\Example\\updater.exe" }) },
  { rule: 100212, bin: () => ({ image: "C:\\Programs\\ExampleBackup\\backuptool.exe", command_line: "backuptool.exe --dump C:\\Backups\\daily", parent_image: "C:\\System\\services.exe" }) },
];
const LINUX_COMMANDS: { exe: string; argv: string }[] = [
  { exe: "/usr/bin/ls", argv: "ls -la /var/log" },
  { exe: "/usr/bin/df", argv: "df -h" },
  { exe: "/usr/bin/systemctl", argv: "systemctl status sampled" },
  { exe: "/opt/example/bin/healthcheck", argv: "/opt/example/bin/healthcheck --quiet" },
  { exe: "/usr/bin/logship", argv: "/usr/bin/logship --once" },
  { exe: "/usr/sbin/crond", argv: "/usr/sbin/crond -n" },
  { exe: "/usr/bin/gzip", argv: "gzip -9 /var/log/example/app.log.1" },
];
const WATCHED = ["/etc/example/app.conf", "/etc/example/hosts.allow", "/etc/example/sampled.conf"];
const FIM_FILES = ["/etc/example/app.conf", "/opt/example/bin/healthcheck", "/etc/example/cron.d/rotate", "/opt/example/lib/libsample.so"];
const SUDO = ["/usr/bin/systemctl restart sampled", "/usr/bin/journalctl -u sampled", "/usr/bin/apt-get update", "/usr/bin/id"];
const DOCS = ["report", "minutes", "budget", "slides", "invoice"];
const REG = ["HKLM\\SOFTWARE\\Example\\Updater\\LastCheck", "HKU\\S-1-5-21-1111111111-2222222222-3333333333\\Software\\ExampleOffice\\Recent", "HKLM\\SOFTWARE\\Example\\Browser\\Version"];
export const FALSE_ALERTS: { signature: string; category: string; severity: number }[] = [
  { signature: "SYNTH POLICY outdated browser version string", category: "Potential Corporate Privacy Violation", severity: 3 },
  { signature: "SYNTH INFO dynamic dns name looked up", category: "Misc activity", severity: 3 },
  { signature: "SYNTH SCAN generic port sweep", category: "Attempted Information Leak", severity: 2 },
  { signature: "SYNTH POLICY unencrypted login form", category: "Potentially Bad Traffic", severity: 3 },
];
const URI = ["/", "/index.html", "/login", "/api/v2/items", "/static/app.js", "/assets/logo.png", "/cart", "/account/orders", "/help"];
const WEB_AGENTS = ["ExampleBrowser/4.2 (Examplix 12)", "SampleFox/118 (Demo OS 14)", "example-monitor/1.0", "SampleBot/2.1 (+https://bot.example)"];
/** The paths the WAF sees (each written with a number after it), the scanners' and the passed ones alike. */
export const WAF_URIS: readonly string[] = [
  "/search?q=", "/login", "/api/v1/items?id=", "/admin/console", "/cart/add?item=", "/products/view?ref=", "/upload", "/account/reset?token=",
  "/files/view?path=", "/catalog/item?id=", "/help/search?q=", "/static/app.js?v=",
];
/** The share of Caddy's requests that are ones the WAF passed with a query (a path of WAF_URIS and a number), answered 200, 404 or 400. */
const PASSED_SHARE = 0.1;
const ATTACKS: { type: string; risk: string }[] = [
  { type: "sqli", risk: "high" }, { type: "xss", risk: "medium" }, { type: "path_traversal", risk: "high" }, { type: "scanner", risk: "low" }, { type: "backdoor_probe", risk: "medium" },
];
const CITIES = ["Northvale", "Eastmere", "Southby", "Westholt", "Farworth"];
const SCANNER = "Sample Vuln Scanner";
const PACKAGES = [["example-ssl", "1.1.4"], ["sample-httpd", "2.4.9"], ["demo-kernel", "6.1.20"], ["placeholder-agent", "5.0.2"], ["example-office", "3.2.0"]] as const;
const VULN_SEVERITY = [["Low", "3.1", 2], ["Medium", "5.3", 3], ["High", "7.5", 4], ["Critical", "9.8", 5]] as const;
const NVT = ["outdated library detected", "weak cipher suite offered", "default page exposed", "missing security update"];

const payload = (r: Rng): string => `<synthetic-payload-${String(r.int(0, 999)).padStart(3, "0")}>`;
const workHours = (r: Rng, base: number): number => base + r.int(7 * HOUR, 19 * HOUR - 1);
const anyTime = (r: Rng, base: number): number => base + r.int(0, DAY - 1);
const popular = (r: Rng, xs: readonly External[]): External => xs[Math.min(xs.length - 1, Math.floor(xs.length * r.next() ** 3))]!;
/** The outside addresses that probe the company: those not known benign (all of them if every one is). */
const probersOf = (c: Company): External[] => { const x = c.externals.filter((e) => e.verdict !== "benign"); return x.length > 0 ? x : c.externals; };
const times = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));

// ---- the archive ---------------------------------------------------------------------------------------------------------

/** The archive's day as v0.6.2 wrote it: every line of LINES, before the queue's (queue-noise.ts). */
export function baseArchive(c: Company, day: number): Row[] {
  const w = worldOf(c);
  const g = groupsOf(c, w);
  const { counts, false_positives } = noisePlan(c);
  const r = stream(c.params.seed, `stack:noise:wazuh_events:${day}`);
  const ctx: KindContext = { world: w, company: c, rng: r };
  const base = dayStart(c.params, day);
  const out: Row[] = [];
  const emit = (kind: string, at: number, agent: string, f: Fields): void => { out.push(...renderKind(kind, at, agent, f, ctx)); };
  const n = (line: string): number => counts[line]!;
  const people = c.users.filter((u) => u.role !== "service");
  const admins = c.users.filter((u) => u.role === "admin");
  const admin = (): string => r.pick(admins.length > 0 ? admins : people).account;
  const servers = w.hosts.filter((h) => h.role === "server");
  const gwOf = new Map(w.gateways.map((gw) => [gw.site, gw]));
  const siteOf = new Map(c.sites.map((s) => [s.id, s]));
  const userOf = (h: Host): string => h.owner;
  const linuxUser = (a: Agent): string => (a.role === "server" ? c.hosts.find((h) => h.name === a.name)!.owner : "root");

  // Windows: workstations in work hours, servers at any time
  const winLines = (prefix: "ws" | "srv", hosts: Host[], at: (r: Rng) => number): void => {
    if (hosts.length === 0) return;
    const bins = prefix === "ws" ? WS_BINARIES : SRV_BINARIES;
    for (let i = 0; i < n(`${prefix}.4624`); i++) {
      const h = r.pick(hosts);
      if (prefix === "srv" || r.chance(0.2)) {
        const from = prefix === "srv" ? r.pick(g.workstation.length > 0 ? g.workstation : c.hosts) : r.pick(servers);
        emit("winsec.logon", at(r), h.name, { target_user: prefix === "srv" ? from.owner : userOf(h), logon_type: "3", ip: from.ip, workstation: from.name.toUpperCase() });
      } else emit("winsec.logon", at(r), h.name, { target_user: userOf(h), logon_type: "2" });
    }
    // an administrator's remote desktop session to a server (4624, logon type 10) from a workstation
    if (prefix === "srv") {
      for (let i = 0; i < n("srv.rdp"); i++) {
        const h = r.pick(hosts);
        const from = r.pick(g.workstation.length > 0 ? g.workstation : c.hosts);
        emit("winsec.logon", at(r), h.name, { target_user: admin(), logon_type: "10", ip: from.ip, workstation: from.name.toUpperCase() });
      }
    }
    for (let i = 0; i < n(`${prefix}.4634`); i++) { const h = r.pick(hosts); emit("winsec.logoff", at(r), h.name, { target_user: prefix === "srv" ? r.pick(people).account : userOf(h), logon_type: prefix === "srv" ? "3" : "2" }); }
    for (let i = 0; i < n(`${prefix}.4625`); i++) { const h = r.pick(hosts); emit("winsec.logon_failed", at(r), h.name, { target_user: prefix === "srv" ? r.pick(people).account : userOf(h), logon_type: "2" }); }
    for (let i = 0; i < n(`${prefix}.4672`); i++) { const h = r.pick(hosts); emit("winsec.special_logon", at(r), h.name, { subject_user: prefix === "srv" ? admin() : userOf(h) }); }
    for (let i = 0; i < n(`${prefix}.sysmon1`); i++) {
      const h = r.pick(hosts);
      const b = r.pick(bins);
      emit("sysmon.process_create", at(r), h.name, { image: b.image, command_line: b.command_line, parent_image: b.parent_image, ...(prefix === "ws" ? { user: userOf(h) } : {}) });
    }
    for (let i = 0; i < n(`${prefix}.sysmon3`); i++) {
      const h = r.pick(hosts);
      const e = popular(r, c.externals);
      emit("sysmon.network_connect", at(r), h.name, { image: prefix === "ws" ? WS_BINARIES[0]!.image : SRV_BINARIES[3]!.image, dst_ip: e.address, dst_port: 443, dst_hostname: e.domain, ...(prefix === "ws" ? { user: userOf(h) } : {}) });
    }
    if (prefix === "srv") return;
    for (let i = 0; i < n("ws.sysmon22"); i++) {
      const h = r.pick(hosts);
      const e = popular(r, c.externals);
      emit("sysmon.dns_query", at(r), h.name, { image: WS_BINARIES[0]!.image, user: userOf(h), query_name: e.domain, query_results: `::ffff:${e.address};` });
    }
    for (let i = 0; i < n("ws.sysmon11"); i++) {
      const h = r.pick(hosts);
      emit("sysmon.file_create", at(r), h.name, { image: WS_BINARIES[0]!.image, user: userOf(h), target_filename: `C:\\Users\\${userOf(h)}\\Downloads\\${r.pick(DOCS)}-${r.int(1000, 9999)}.pdf` });
    }
    for (let i = 0; i < n("ws.sysmon13"); i++) {
      const h = r.pick(hosts);
      emit("sysmon.registry_set", at(r), h.name, { image: WS_BINARIES[4]!.image, target_object: r.pick(REG), details: `DWORD (0x${r.hex(8)})` });
    }
  };
  winLines("ws", g.workstation, (x) => workHours(x, base));
  winLines("srv", g.windows_server, (x) => anyTime(x, base));

  // the Sysmon custom rules' false positives, on Windows hosts, among the day's Sysmon 1 rows
  const windows = [...g.workstation, ...g.windows_server];
  for (let i = 0; i < false_positives; i++) {
    const h = r.pick(windows);
    const fp = r.pick(FALSE_POSITIVES);
    const b = fp.bin(h.owner);
    emit("sysmon.process_create", h.role === "workstation" ? workHours(r, base) : anyTime(r, base), h.name,
      { image: b.image, command_line: b.command_line, parent_image: b.parent_image, rule: fp.rule, ...(h.role === "workstation" ? { user: h.owner } : {}) });
  }
  // the false positives are among the Sysmon 1 rows: as many ordinary ones are dropped (the last of them)
  for (let k = 0, i = out.length - 1 - false_positives; k < false_positives && i >= 0; i--) {
    if (out[i]!.rule_id === "100200") { out.splice(i, 1); k++; }
  }

  // Linux: servers, sensors, the manager and the DMZ hosts, at any time
  const lx = g.linux;
  for (let i = 0; i < n("lx.execve"); i++) { const a = r.pick(lx); const cmd = r.pick(LINUX_COMMANDS); emit("auditd.execve", anyTime(r, base), a.name, { user: linuxUser(a), exe: cmd.exe, argv: cmd.argv }); }
  for (let i = 0; i < n("lx.watch"); i++) { const a = r.pick(lx); emit("auditd.file_write", anyTime(r, base), a.name, { user: admin(), exe: "/usr/bin/vi", file: r.pick(WATCHED), cwd: "/etc/example" }); }
  const adminHost = (): Host => r.pick(g.workstation.length > 0 ? g.workstation : c.hosts);
  for (let i = 0; i < n("lx.ssh_ok"); i++) { const a = r.pick(lx); emit("sshd.accepted", anyTime(r, base), a.name, { user: admin(), ip: adminHost().ip, method: "publickey" }); }
  for (let i = 0; i < n("lx.ssh_fail"); i++) { const a = r.pick(lx); emit("sshd.failed", anyTime(r, base), a.name, { user: admin(), ip: adminHost().ip, method: "password" }); }
  for (let i = 0; i < n("lx.sudo"); i++) { const a = r.pick(lx); emit("sudo.command", anyTime(r, base), a.name, { user: admin(), command: r.pick(SUDO) }); }
  for (let i = 0; i < n("lx.fim_modified"); i++) { const a = r.pick(lx); emit("syscheck.modified", anyTime(r, base), a.name, { file: r.pick(FIM_FILES) }); }
  for (let i = 0; i < n("lx.fim_added"); i++) { const a = r.pick(lx); emit("syscheck.added", anyTime(r, base), a.name, { file: `/opt/example/cache/item-${r.int(1000, 9999)}.dat` }); }

  // the sensors: Zeek and Suricata see the traffic of the company's hosts (and the guest network's DNS)
  const hostTime = (h: Host): number => (h.role === "server" ? anyTime(r, base) : workHours(r, base));
  const net = g.network;
  if (net.length > 0) {
    for (let i = 0; i < n("net.conn"); i++) {
      const h = r.pick(net);
      const peers = servers.filter((s) => s.name !== h.name);
      const inside = peers.length > 0 && r.chance(h.role === "server" ? 0.5 : 0.2);
      const roll = r.next();
      const state = roll < 0.9 ? "SF" : roll < 0.95 ? "S0" : roll < 0.98 ? "REJ" : "RSTO";
      const f: Fields = inside
        ? { src_ip: h.ip, dst_ip: r.pick(peers).ip, dst_port: r.pick([445, 5432, 22, 88]), conn_state: state }
        : { src_ip: h.ip, dst_ip: popular(r, c.externals).address, dst_port: r.pick([443, 443, 443, 80]), conn_state: state };
      emit("sensor.connection", hostTime(h), h.name, f);
      // Suricata's flow row (the last rendered) is kept for the first net.flow connections only
      if (i >= n("net.flow")) out.pop();
    }
    for (let i = 0; i < n("net.zeek_dns"); i++) {
      const guest = r.chance(0.1);
      const e = popular(r, c.externals);
      let src: string, site: string, at: number;
      if (guest) {
        const s = r.pick(c.sites);
        src = internalAddress(s, "guest", r.int(1, 60)); site = s.id; at = anyTime(r, base);
      } else {
        const h = r.pick(net);
        src = h.ip; site = h.site; at = hostTime(h);
      }
      emit("sensor.dns", at, gwOf.get(site)!.name, { src_ip: src, dst_ip: gwOf.get(site)!.ip, query: e.domain, qtype: "A", answer: e.address });
      if (i >= n("net.suricata_dns")) out.pop();
    }
    for (let i = 0; i < n("net.tls"); i++) { const h = r.pick(net); const e = popular(r, c.externals); emit("sensor.tls", hostTime(h), h.name, { src_ip: h.ip, dst_ip: e.address, sni: e.domain }); }
    for (let i = 0; i < n("net.http"); i++) {
      const h = r.pick(net); const e = popular(r, c.externals);
      emit("sensor.http", hostTime(h), h.name, { src_ip: h.ip, dst_ip: e.address, host: e.domain, url: r.pick(URI), status: r.pick([200, 200, 304, 404]) });
    }
    for (let i = 0; i < n("net.alert"); i++) {
      const h = r.pick(net); const e = popular(r, c.externals); const a = r.pick(FALSE_ALERTS);
      emit("suricata.alert", hostTime(h), h.name, { src_ip: h.ip, dst_ip: e.address, dst_port: 80, signature: a.signature, category: a.category, severity: a.severity });
    }
  }

  // UniFi: the gateways' CEF lines, written by the manager
  const probers = probersOf(c);
  for (let i = 0; i < n("uf.blocked"); i++) {
    const h = r.pick(g.host);
    const gw = gwOf.get(h.site)!;
    if (r.chance(0.6)) {
      const e = popular(r, probers);
      emit("unifi.blocked", hostTime(h), gw.name, { src_ip: h.ip, client_host: h.name, dst_ip: e.address, dst_port: r.pick([8443, 6881, 25, 1900]), dst_domain: e.domain, dst_region: "XX" });
    } else {
      const e = r.pick(probers);
      emit("unifi.blocked", anyTime(r, base), gw.name, { src_ip: e.address, dst_ip: h.ip, dst_port: r.pick([22, 23, 3389, 445]), risk: "medium" });
    }
  }
  const wifi = (kind: string, line: string): void => {
    for (let i = 0; i < n(line); i++) {
      const h = r.pick(g.wireless);
      const site = siteOf.get(h.site)!;
      emit(kind, workHours(r, base), gwOf.get(h.site)!.name, { client_host: h.name, ap: r.pick(site.access_points), ssid: "Example-Corp", channel: r.pick([1, 6, 11, 36, 44, 149]) });
    }
  };
  if (g.wireless.length > 0) { wifi("unifi.wifi_connected", "uf.wifi_connected"); wifi("unifi.wifi_disconnected", "uf.wifi_disconnected"); wifi("unifi.wifi_roamed", "uf.wifi_roamed"); }
  for (const [kind, line] of [["unifi.wired_connected", "uf.wired_connected"], ["unifi.wired_disconnected", "uf.wired_disconnected"]] as const) {
    for (let i = 0; i < n(line); i++) { const h = r.pick(g.wired); emit(kind, hostTime(h), gwOf.get(h.site)!.name, { client_host: h.name }); }
  }
  const adminUsers = admins.length > 0 ? admins : people;
  for (let i = 0; i < n("uf.admin_login"); i++) {
    const gw = w.gateways[i % w.gateways.length]!;
    const u = r.pick(adminUsers);
    const from = c.hosts.find((h) => h.name === u.host) ?? r.pick(c.hosts);
    emit("unifi.admin_login", workHours(r, base), gw.name, { admin: u.account, src_ip: from.ip });
  }
  for (let i = 0; i < n("uf.config_change"); i++) {
    const gw = r.pick(w.gateways);
    const u = r.pick(adminUsers);
    const from = c.hosts.find((h) => h.name === u.host) ?? r.pick(c.hosts);
    emit("unifi.config_change", workHours(r, base), gw.name, { admin: u.account, src_ip: from.ip, policy_name: r.pick(["synthetic-guest-internal", "synthetic-internal-external", "synthetic-iot-block"]) });
  }
  for (let i = 0; i < n("uf.internet_down"); i++) {
    const gw = r.pick(w.gateways);
    const down = base + r.int(0, DAY - HOUR - 1);
    emit("unifi.internet_down", down, gw.name, {});
    emit("unifi.internet_restored", down + r.int(2 * 60_000, 40 * 60_000), gw.name, {});
  }

  // Caddy: the web front's requests from outside
  for (let i = 0; i < n("caddy.access"); i++) {
    const e = popular(r, c.externals);
    const passed = r.chance(PASSED_SHARE);
    emit("caddy.access", anyTime(r, base), w.dmz.web.name, {
      remote_ip: e.address, host: r.pick(w.apps), method: r.chance(0.15) ? "POST" : "GET",
      uri: passed ? `${r.pick(WAF_URIS)}${String(r.int(1, 999))}` : r.pick(URI), status: passed ? r.pick([200, 404, 400]) : r.pick([200, 200, 200, 304, 404]), user_agent: r.pick(WEB_AGENTS),
    });
  }
  return out;
}

// ---- the plain-row sources ----------------------------------------------------------------------------------------------

const HONEYPOT_EVENTS = ["connect", "login.failed", "login.success", "command", "http.request", "alert", "dns.query"] as const;
const TRAP_USERS = ["root", "admin", "test", "oracle", "pi", "ubuntu", "guest"];

function honeypot(c: Company, day: number): Row[] {
  const w = worldOf(c);
  const r = stream(c.params.seed, `stack:noise:honeypot_events:${day}`);
  const base = dayStart(c.params, day);
  const probers = probersOf(c);
  const { counts } = noisePlan(c);
  return times(counts.honeypot!, () => {
    const e = r.pick(probers);
    const at = anyTime(r, base);
    const type = r.pick(HONEYPOT_EVENTS);
    const web = type === "http.request";
    const dns = type === "dns.query";
    const ssh = !web && !dns && type !== "alert";
    const port = web ? 80 : dns ? 53 : type === "alert" ? r.pick([22, 80, 445]) : 22;
    const row: Row = {
      event_time: iso(at), ingested_at: iso(at + r.int(1000, 30000)), source: web ? "web-trap" : dns ? "dns-trap" : type === "alert" ? "ids" : "ssh-trap",
      honeypot_host: w.dmz.honeypot.name, peer_ip: e.address, event_type: type, src_ip: e.address, dest_ip: w.edge[1]!, src_port: r.int(1024, 65535), dest_port: port,
      proto: dns ? "udp" : "tcp", alert_signature: null, alert_category: null, alert_severity: null, http_hostname: null, http_url: null, http_method: null, http_status: null,
      http_user_agent: null, dns_query: null, raw: null, http_content_type: null, payload: null, payload_len: null, cred_username: null, cred_password: null,
    };
    if (type === "login.failed" || type === "login.success") { row.cred_username = r.pick(TRAP_USERS); row.cred_password = `synthpw-${r.hex(4)}`; }
    if (type === "command" || web) { row.payload = payload(r); row.payload_len = r.int(8, 400); }
    if (web) {
      Object.assign(row, { http_hostname: w.edge[1]!, http_url: r.pick(WAF_URIS), http_method: r.pick(["GET", "POST"]), http_status: r.pick([200, 404]), http_user_agent: r.pick(WEB_AGENTS), http_content_type: "text/html" });
    }
    if (dns) row.dns_query = `${r.pick(["version", "any", "status"])}.trap.example`;
    if (type === "alert") { const a = r.pick(FALSE_ALERTS); Object.assign(row, { alert_signature: a.signature, alert_category: a.category, alert_severity: a.severity }); }
    const raw: Record<string, string | number> = { eventid: type, src_ip: e.address, dest_port: port };
    if (row.cred_username !== null) raw.username = row.cred_username;
    row.raw = canonical(raw);
    return row;
  });
}

/** SafeLine's attack event ids: a day's events are numbered 10,000,000 + day * 1000 + i, the background's from i = 0. */
export const safelineEventId = (day: number, i: number): number => 10_000_000 + day * 1000 + i;
/** How many of a day's numbers the background uses (0 to this, exclusive); a storyline's events take numbers above them. */
export const safelineNoiseCount = (c: Company): number => noisePlan(c).counts.safeline!;

interface Attack { event: Row; requests: Row[] }
/** A day's SafeLine attack events (from their stream) and each one's requests (from the requests' stream), counted into the event. */
function safeline(c: Company, day: number): Attack[] {
  const w = worldOf(c);
  const r = stream(c.params.seed, `stack:noise:safeline_attack_events:${day}`);
  const q = stream(c.params.seed, `stack:noise:waf_requests:${day}`);
  const base = dayStart(c.params, day);
  const probers = probersOf(c);
  const { counts } = noisePlan(c);
  return times(counts.safeline!, (i) => {
    const e = r.pick(probers);
    const host = r.pick(w.apps);
    const start = Math.floor((base + r.int(0, DAY - 2 * HOUR)) / 1000);
    const end = start + r.int(5, 1800);
    const id = safelineEventId(day, i);
    const attack = r.pick(ATTACKS);
    const ua = r.pick(WEB_AGENTS);
    const requests = times(q.int(REQUESTS[0], REQUESTS[1]), () => {
      const at = start * 1000 + q.int(0, (end - start) * 1000);
      const deny = q.chance(0.8);
      const a = q.chance(0.7) ? attack : q.pick(ATTACKS);
      return {
        event_time: iso(at), request_id: q.hex(32), event_id: id, client_ip: e.address, host, dst_port: 443, method: q.pick(["GET", "POST"]),
        uri: `${q.pick(WAF_URIS)}${String(q.int(1, 999))}`, rule_id: `synth-${q.int(1000, 9999)}`, attack_type: a.type, risk_level: a.risk,
        action: deny ? "deny" : "pass", payload: payload(q), user_agent: ua,
      } as Row;
    });
    const deny = requests.filter((x) => x.action === "deny").length;
    const event: Row = {
      event_time: iso(start * 1000), id, ip: e.address, protocol: 2, host, dst_port: 443, updated_at: end + r.int(1, 60), start_at: start, end_at: end,
      deny_count: deny, pass_count: requests.length - deny, finished: 1, country: "Exampleland", province: "Northshire", city: r.pick(CITIES),
    };
    return { event, requests };
  });
}

function vulnerabilities(c: Company, day: number): Row[] {
  if (day % SCAN_EVERY !== 0) return [];
  const r = stream(c.params.seed, `stack:noise:ocsf_vulnerability_finding:${day}`);
  const base = dayStart(c.params, day);
  const { counts } = noisePlan(c);
  const hosts = worldOf(c).hosts;
  return times(counts.vulnerability!, (i) => {
    const h = hosts[i % hosts.length]!;
    const t = base + 2 * HOUR + r.int(0, 3 * HOUR);
    const [sev, cvss, sid] = r.pick(VULN_SEVERITY);
    const [pkg, ver] = r.pick(PACKAGES);
    const cve = `CVE-2099-${String(r.int(1000, 9999))}`;
    const nvt = `${pkg}: ${r.pick(NVT)}`;
    return {
      time: iso(t), class_uid: 2002, category_uid: 2, activity_id: 1, type_uid: 200201, severity_id: sid,
      finding_title: `${cve} in ${pkg}`, finding_desc: `${nvt} on ${h.name}`, finding_uid: `${r.hex(8)}-${r.hex(4)}-${r.hex(4)}-${r.hex(4)}-${r.hex(12)}`,
      vuln_cve: cve, vuln_severity: sev, vuln_cvss: cvss, affected_package: pkg, affected_package_version: ver, resource_type: "Host",
      resource_name: h.name, resource_ip: h.ip, resource_port: r.pick([22, 80, 443, 445]), nvt_name: nvt, qod: r.int(70, 99),
      task_name: `weekly-scan-${h.site}`, reference_url: `https://vulns.example/${cve}`, source: "vuln-scanner", rule_id: null, rule_level: null,
      source_decoder: "vuln-scanner", metadata_product_name: SCANNER, ingested_at: iso(t + r.int(1000, 30000)),
    };
  });
}

function agents(c: Company): Row[] {
  return worldOf(c).agents.map((a) => ({
    agent_id: a.id, agent_name: a.name, agent_ip: a.ip, mac: a.mac, os_name: a.os_name, os_platform: a.platform, agent_group: a.group, site: a.site, status: a.status,
  }));
}

/** The background rows of one stack table for one day. A pure function of its arguments; a derived table has none. */
/**
 * An insider build's remote desktop sessions from outside (logon type 10, the source an outside address of remoteSources): a few a day on workstations, as
 * the people who work from home or a client's site open them. Their own stream; nothing else's draws move.
 */
function remoteLogons(c: Company, day: number): Row[] {
  const w = worldOf(c);
  const r = stream(c.params.seed, `stack:insider:remote-logons:${day}`);
  const pool = [...remoteSources(c).low, ...remoteSources(c).high];
  const hosts = c.hosts.filter((h) => h.role === "workstation" && isWindowsHost(h));
  if (hosts.length === 0) return [];
  const ctx: KindContext = { world: w, company: c, rng: r };
  const base = dayStart(c.params, day);
  const out: Row[] = [];
  const n = r.int(4, 14);
  for (let i = 0; i < n; i++) {
    const h = r.pick(hosts);
    const at = base + r.int(7 * 3600, 21 * 3600 - 1) * 1000 + r.int(0, 999);
    out.push(...renderKind("winsec.logon", at, h.name, { target_user: h.owner, logon_type: "10", ip: r.pick(pool) }, ctx));
  }
  return out;
}

/**
 * An evidence build's logons of its remote sessions: every remote desktop session that succeeded on a Windows host leaves its logon (4624, type 10, the source
 * address of the session) three seconds after its start, as a storyline's session does, so a join of the sessions to the archive finds one for each (own stream).
 */
const SESSION_LOGON_LAG_MS = 3000;
function sessionLogons(c: Company, day: number): Row[] {
  const w = worldOf(c);
  const windows = new Set(c.hosts.filter(isWindowsHost).map((h) => h.name));
  const ctx: KindContext = { world: w, company: c, rng: stream(c.params.seed, `stack:evidence:session-logons:${day}`) };
  return backgroundSessions(c, day).filter((s) => s.protocol === "rdp" && s.auth_result === "success" && windows.has(String(s.dst_host)))
    .flatMap((s) => renderKind("winsec.logon", Date.parse(String(s.start)) + SESSION_LOGON_LAG_MS, String(s.dst_host), { target_user: String(s.src_account), logon_type: "10", ip: String(s.src_address) }, ctx));
}

export function stackNoise(table: TableSpec, day: number, company: Company): Row[] {
  if (table.derive !== undefined) throw new Error(`${table.name} is derived from ${table.derive.from}; a derived table is never given noise`);
  switch (table.name) {
    // the v0.6.2 lines' rows, then the queue's rows of the day (the lake sorts them)
    case "wazuh_events": return [...baseArchive(company, day), ...queueLineRows(company, day).map((x) => x.row), ...(company.params.insider === true ? remoteLogons(company, day) : []), ...(company.params.evidence === true ? sessionLogons(company, day) : [])];
    case "honeypot_events": return honeypot(company, day);
    case "safeline_attack_events": return safeline(company, day).map((a) => a.event);
    case "waf_requests": return safeline(company, day).flatMap((a) => a.requests);
    case "ocsf_vulnerability_finding": return vulnerabilities(company, day);
    case "wazuh_agents": return agents(company);
    // the modelled ITSM: the background's changes of the day, numbered over the period, and the CMDB
    case "itsm_change_request": return changeRows(company, day);
    case "itsm_cmdb_ci": return cmdbRows(company);
    default: throw new Error(`no noise is made for stack table ${table.name}`);
  }
}

/** The rule level of a line's archive rows: its rule's, but Suricata's false alerts at their severity's (6 or more, always alerts). */
export function lineLevel(l: Line): number {
  return l.name === "net.alert" ? 6 : RULES[l.rule]?.level ?? 0;
}
