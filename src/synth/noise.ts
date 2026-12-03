// SPDX-License-Identifier: Apache-2.0
// The background of the synthetic company: the plausible, dull rows every table holds whether or not anything happens.
// Every draw for one table's day comes from stream(seed, "noise:<table>:<day>"), so a day never moves another.
import { sha256Hex } from "../base/hash";
import type { Company, External, Host, Site, User } from "./company";
import { internalAddress } from "./company";
import { dayStart, iso, layoutOf } from "./params";
import { stream, type Rng } from "./rng";
import { orgNoise } from "./org/noise";
import { ORG_TABLE_NAMES } from "./org/tables";
import { EFFECTS_TABLE_NAMES } from "./effects/tables";
import { CTI_TABLE_NAMES } from "./cti/tables";
import { evidenceNoise } from "./evidence/noise";
import { EVIDENCE_TABLE_NAMES } from "./evidence/tables";
import { insiderNoise } from "./insider/noise";
import { INSIDER_TABLE_NAMES } from "./insider/tables";
import { stackNoise } from "./stack/noise";
import type { Row, TableSpec } from "./tables";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CITIES = ["Northvale", "Eastmere", "Southby", "Westholt", "Midcombe", "Highley", "Lowdale", "Farworth"];
const COUNTRY = "Exampleland";
const APPS = ["mail", "files", "payroll", "crm", "wiki", "vpn"];
const AGENTS = ["ExampleBrowser/4.2 (Examplix 12)", "ExampleBrowser/4.1 (Examplix 11)", "SampleFox/118 (Demo OS 14)", "DemoMail/7 (Examplix 12)"];
const CLOUD_AGENT = "example-cloud-cli/2.4";
const CLOUD_ACTIONS = ["GetObject", "ListBuckets", "PutObject", "DescribeInstances", "AssumeRole", "ListUsers"];
const BUCKETS = ["finance-reports", "eng-artifacts", "sales-decks", "ops-logs", "shared-docs"];
const PATHS = ["", "index.html", "api/v2/items", "static/app.js", "login", "assets/logo.png", "feed", "docs/help"];
const SUBJECTS = ["Weekly update", "Meeting notes", "Invoice attached", "Quarterly figures", "Lunch on Friday", "Re: your request", "Project timeline", "Holiday rota"];
const SENDERS = ["news", "billing", "team", "noreply", "support"];
const ATTACHMENTS = ["report", "invoice", "minutes", "budget", "slides"];
const CHANNELS = [1, 6, 11, 36, 40, 44, 48];
const FEEDS = ["example-intel", "sample-feed", "demo-threatlist"];
const SEVERITIES = ["low", "medium", "high", "critical"];
const PRODUCTS = ["Example Office 3", "Sample PDF Reader 9", "Demo VPN Client 2", "Placeholder Agent 5", "Samplux Kernel 6"];
const GUEST_DEVICES = 60;

interface Binary { process: string; parent: string; command_line: string }
const WORKSTATION_BINARIES: Binary[] = [
  { process: "examplebrowser.exe", parent: "shell.exe", command_line: "C:\\Programs\\ExampleBrowser\\examplebrowser.exe --profile default" },
  { process: "writer.exe", parent: "shell.exe", command_line: "C:\\Programs\\ExampleOffice\\writer.exe /n" },
  { process: "demomail.exe", parent: "shell.exe", command_line: "C:\\Programs\\DemoMail\\demomail.exe" },
  { process: "updater.exe", parent: "services.exe", command_line: "C:\\Programs\\Example\\updater.exe --check" },
  { process: "shell.exe", parent: "logon.exe", command_line: "C:\\System\\shell.exe" },
  { process: "sheets.exe", parent: "shell.exe", command_line: "C:\\Programs\\ExampleOffice\\sheets.exe" },
];
const SERVER_BINARIES: Binary[] = [
  { process: "sampled", parent: "init", command_line: "/usr/sbin/sampled -c /etc/sampled.conf" },
  { process: "backupd", parent: "init", command_line: "/usr/sbin/backupd --nightly" },
  { process: "crond", parent: "init", command_line: "/usr/sbin/crond -n" },
  { process: "dbserver", parent: "init", command_line: "/opt/sampledb/bin/dbserver --data /srv/data" },
  { process: "logship", parent: "crond", command_line: "/usr/bin/logship --once" },
];

/** A binary's hash: a pure function of its name, so the same program has the same hash on every host and day. */
const binaryHash = (b: Binary): string => sha256Hex(`pivot-synthetic-binary:${b.process}`);

const workHours = (r: Rng, base: number): number => base + r.int(7 * HOUR, 19 * HOUR - 1);
const anyTime = (r: Rng, base: number): number => base + r.int(0, DAY - 1);
/** Externals by a fixed popularity: the first in the list are visited far more often than the last. */
const popular = (r: Rng, xs: readonly External[]): External => xs[Math.min(xs.length - 1, Math.floor(xs.length * r.next() ** 3))]!;
const tail = (mac: string): string => mac.slice(-5);

interface World { c: Company; site: Map<string, Site>; host: Map<string, Host>; people: User[]; workstations: Host[]; servers: Host[]; wireless: Host[] }

function world(c: Company): World {
  const servers = c.hosts.filter((h) => h.role === "server");
  const workstations = c.hosts.filter((h) => h.role === "workstation");
  return {
    c, site: new Map(c.sites.map((s) => [s.id, s])), host: new Map(c.hosts.map((h) => [h.name, h])),
    people: c.users.filter((u) => u.role !== "service"), workstations: workstations.length > 0 ? workstations : servers, servers, wireless: workstations.filter((h) => h.wireless),
  };
}

/** The host a person works from: their own, or one at their site, or a server for a service account. */
function hostOf(w: World, r: Rng, u: User): Host {
  if (u.host !== null) return w.host.get(u.host)!;
  if (u.role === "service") return r.pick(w.servers.length > 0 ? w.servers : w.c.hosts);
  const local = w.workstations.filter((h) => h.site === u.site);
  return r.pick(local.length > 0 ? local : w.c.hosts);
}

const guestAddress = (w: World, r: Rng): { ip: string; site: Site } => {
  const site = r.pick(w.c.sites);
  return { ip: internalAddress(site, "guest", r.int(1, GUEST_DEVICES)), site };
};

type Maker = (w: World, r: Rng, n: number, base: number, day: number) => Row[];

const times = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));

const MAKERS: Record<string, Maker> = {
  assets: (w) => w.c.hosts.map((h) => ({ host: h.name, ip: h.ip, mac: h.mac, owner: h.owner, site: h.site, role: h.role, os: h.os, vendor: h.vendor })),

  group_members: (w, r, _n, base) => w.c.users.flatMap((u) => u.groups.map((g) => ({ group_name: g, user: u.account, added_ts: iso(base - r.int(30, 900) * DAY + r.int(9 * HOUR, 17 * HOUR)) }))),

  reputation: (w, r, _n, base) => w.c.externals.flatMap((e) => {
    const seen = (): string => iso(base - r.int(10, 2000) * DAY + r.int(0, DAY - 1));
    return [
      { indicator: e.address, kind: "address", verdict: e.verdict, first_seen: seen(), feed: r.pick(FEEDS) },
      { indicator: e.domain, kind: "domain", verdict: e.verdict, first_seen: seen(), feed: r.pick(FEEDS) },
    ];
  }),

  signins: (w, r, n, base) => times(n, () => {
    const u = r.pick(w.c.users);
    const service = u.role === "service";
    const failed = !service && r.chance(0.02);
    return {
      ts: iso(service ? anyTime(r, base) : workHours(r, base)), user: u.account, src_ip: hostOf(w, r, u).ip,
      user_agent: service ? CLOUD_AGENT : r.pick(AGENTS), mfa: service ? "not_required" : failed ? "failed" : "passed",
      outcome: failed || r.chance(0.02) ? "failure" : "success", country: COUNTRY,
      city: CITIES[w.site.get(u.site)!.index % CITIES.length]!, app: r.pick(APPS),
    };
  }),

  process_start: (w, r, n, base) => times(n, () => {
    const h = r.pick(w.c.hosts);
    const b = r.pick(h.role === "server" ? SERVER_BINARIES : WORKSTATION_BINARIES);
    return {
      ts: iso(h.role === "server" ? anyTime(r, base) : workHours(r, base)), host: h.name, user: h.owner, process: b.process,
      command_line: b.command_line, parent: b.parent, sha256: binaryHash(b), pid: r.int(200, 65000),
    };
  }),

  dns: (w, r, n, base) => times(n, () => {
    if (r.chance(0.1)) {
      const g = guestAddress(w, r);
      const e = popular(r, w.c.externals);
      return { ts: iso(anyTime(r, base)), client_ip: g.ip, query: e.domain, qtype: "A", answer: e.address, network: "guest", site: g.site.id };
    }
    const h = r.pick(w.c.hosts);
    if (h.role === "server" && r.chance(0.5)) {
      const peer = r.pick(w.servers);
      return { ts: iso(anyTime(r, base)), client_ip: h.ip, query: `${peer.name}.${w.c.domain}`, qtype: "A", answer: peer.ip, network: "corp", site: h.site };
    }
    const e = popular(r, w.c.externals);
    const aaaa = r.chance(0.15);
    return {
      ts: iso(h.role === "server" ? anyTime(r, base) : workHours(r, base)), client_ip: h.ip, query: e.domain,
      qtype: aaaa ? "AAAA" : "A", answer: aaaa ? null : e.address, network: "corp", site: h.site,
    };
  }),

  proxy: (w, r, n, base) => times(n, () => {
    const h = r.pick(w.workstations);
    const e = popular(r, w.c.externals);
    const post = r.chance(0.15);
    return {
      ts: iso(workHours(r, base)), client_ip: h.ip, user: h.owner, method: post ? "POST" : "GET", url: `https://${e.domain}/${r.pick(PATHS)}`,
      domain: e.domain, status: r.pick([200, 200, 200, 200, 204, 304, 404]), bytes_out: r.int(200, post ? 50_000 : 4_000),
      bytes_in: r.int(500, 500_000), user_agent: r.pick(AGENTS),
    };
  }),

  flows: (w, r, n, base) => times(n, () => {
    const h = r.pick(w.c.hosts);
    const peers = w.servers.filter((s) => s.name !== h.name);
    const inside = peers.length > 0 && (h.role === "server" || r.chance(0.5));
    const port = inside ? r.pick([445, 443, 88, 53, 5432]) : r.pick([443, 443, 443, 80, 123]);
    const bytes = r.int(60, 2_000_000);
    return {
      ts: iso(h.role === "server" ? anyTime(r, base) : workHours(r, base)), src_ip: h.ip,
      dst_ip: inside ? r.pick(peers).ip : popular(r, w.c.externals).address, dst_port: port, proto: port === 53 || port === 123 ? "udp" : "tcp",
      bytes, packets: Math.max(1, Math.ceil(bytes / 1200)), action: r.chance(0.02) ? "deny" : "allow", site: h.site,
    };
  }),

  dhcp_leases: (w, r, n, base) => times(n, () => {
    const h = r.pick(w.c.hosts);
    const t = anyTime(r, base);
    return { ts: iso(t), mac: h.mac, ip: h.ip, hostname: h.name, vendor_class: `dhcp-client ${h.os}`, lease_end: iso(t + 8 * HOUR), network: "corp", site: h.site };
  }),

  wifi_events: (w, r, n, base) => (w.wireless.length === 0 ? [] : times(n, () => {
    const h = r.pick(w.wireless);
    const site = w.site.get(h.site)!;
    const message = r.chance(0.6)
      ? `${h.name} ${tail(h.mac)} connected to ${r.pick(site.access_points)}. Connection Info: channel ${r.pick(CHANNELS)}`
      : `client ${tail(h.mac)} disconnected`;
    return { ts: iso(workHours(r, base)), ip: h.ip, message, controller: `wlc-${site.id.slice(5)}` };
  })),

  email: (w, r, n, base) => times(n, () => {
    const to = r.pick(w.people);
    const outside = r.chance(0.6);
    const from = outside ? `${r.pick(SENDERS)}@${popular(r, w.c.externals).domain}` : r.pick(w.people).mailbox;
    const link = r.chance(0.3) ? `https://${popular(r, w.c.externals).domain}/${r.pick(PATHS)}` : null;
    const attach = r.chance(0.2);
    const roll = r.next();
    return {
      ts: iso(anyTime(r, base)), sender: from, recipient: to.mailbox, subject: r.pick(SUBJECTS), url: link,
      attachment_name: attach ? `${r.pick(ATTACHMENTS)}-${r.int(1000, 9999)}.pdf` : null, attachment_sha256: attach ? r.hex(64) : null,
      verdict: roll < 0.94 ? "delivered" : roll < 0.98 ? "quarantined" : "blocked",
    };
  }),

  cloud_audit: (w, r, n, base) => times(n, () => {
    const u = r.pick(w.c.users);
    return {
      ts: iso(u.role === "service" ? anyTime(r, base) : workHours(r, base)), principal: u.account, action: r.pick(CLOUD_ACTIONS),
      resource: `bucket/${r.pick(BUCKETS)}`, src_ip: hostOf(w, r, u).ip, user_agent: CLOUD_AGENT, outcome: r.chance(0.03) ? "failure" : "success",
    };
  }),

  vuln_findings: (w, r, n, base, day) => (day % 7 !== 0 ? [] : times(n, (i) => {
    const h = w.c.hosts[i % w.c.hosts.length]!;
    return {
      ts: iso(base + 2 * HOUR + r.int(0, 3 * HOUR)), host: h.name, ip: h.ip, cve: `CVE-2099-${String(r.int(1000, 9999))}`,
      severity: r.pick(SEVERITIES), product: r.pick(PRODUCTS), status: r.chance(0.7) ? "open" : "fixed",
    };
  })),
};

/** The background rows of one table for one day, in time order. A pure function of its arguments. */
export function noiseRows(table: TableSpec, day: number, company: Company): Row[] {
  // an effects build's response_actions is built empty (the workbench writes it); a cti build's two tables are all the open-source source's rows
  if (layoutOf(company.params) === "stack") return EFFECTS_TABLE_NAMES.has(table.name) || CTI_TABLE_NAMES.has(table.name) ? [] : EVIDENCE_TABLE_NAMES.has(table.name) ? evidenceNoise(table, day, company) : INSIDER_TABLE_NAMES.has(table.name) ? insiderNoise(table, day, company) : ORG_TABLE_NAMES.has(table.name) ? orgNoise(table, day, company) : stackNoise(table, day, company);
  const make = MAKERS[table.name];
  if (make === undefined) throw new Error(`no noise is made for table ${table.name}`);
  const p = company.params;
  const r = stream(p.seed, `noise:${table.name}:${day}`);
  const rows = make(world(company), r, table.per_day(p), dayStart(p, day), day);
  if (!table.partitioned) return rows;
  return rows.sort((a, b) => ((a.ts as string) < (b.ts as string) ? -1 : (a.ts as string) > (b.ts as string) ? 1 : 0));
}
