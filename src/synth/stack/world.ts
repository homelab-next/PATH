// SPDX-License-Identifier: Apache-2.0
// The invented company in the shape of a security stack: its gateways, the manager, a sensor a site, the DMZ hosts, the
// Wazuh agents of every host, the Windows and Linux split, the auditd uids and the public edge. A company with no Windows
// server gets one in the stack only (srv-file01), so the stack's Windows-server events exist at every size. A pure function of the
// company, which it never changes; its only draws (the infrastructure's MACs) come from stream(seed, "stack:world").
import { internalAddress, type Company, type Host, type Site } from "../company";
import { stream } from "../rng";

export type Platform = "windows" | "linux";
export type AgentRole = "workstation" | "server" | "manager" | "sensor" | "waf" | "web" | "honeypot";
export interface Agent { id: string; name: string; ip: string; mac: string; site: string; platform: Platform; os_name: string; group: string; status: "active" | "never_connected"; role: AgentRole }
export interface Sensor extends Agent { role: "sensor" }
export interface Gateway { name: string; site: string; ip: string; mac: string }
export interface StackWorld { agents: Agent[]; sensors: Sensor[]; gateways: Gateway[]; dmz: { waf: Agent; web: Agent; honeypot: Agent }; manager: Agent; edge: string[]; apps: string[]; uid: Map<string, number>;
  /** Every host of the stack: the company's, in its order, then the stack-only Windows server when the company has none (ruling C5). */
  hosts: Host[] }

/** The Windows domain of the company. */
export const NETBIOS = "CORP";
export const DNS_DOMAIN = "corp.example";
export const APPS = ["www.corp.example", "portal.corp.example", "shop.corp.example"];
const EDGE_CANDIDATES = [250, 251, 252, 253, 254].map((n) => `203.0.113.${n}`);
const WINDOWS_SERVER_ROLES = new Set(["dc", "file", "print"]);
const INFRA_OS = "Samplux Server 10";
const WINDOWS_SERVER_OS = "Examplix Server 2025";
/** The file server a stack world adds when the company has no Windows server, so the Windows-server events exist in every stack. */
export const STACK_ONLY_SERVER = "srv-file01";
/** Its number on site-a's corp network: among 1 to 10, which no company host holds; 1 to 3 are the gateway, manager and sensor. */
const STACK_ONLY_NUMBER = 4;

const letter = (s: Site): string => String.fromCharCode(97 + s.index);
const byName = (a: { name: string }, b: { name: string }): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** The role of a server from its name (`srv-<role>NN`), or null for a workstation. */
export function serverRole(h: Host): string | null {
  if (h.role !== "server") return null;
  return /^srv-([a-z]+)\d+$/.exec(h.name)?.[1] ?? null;
}

export function isWindowsHost(h: Host): boolean {
  return h.role === "workstation" || WINDOWS_SERVER_ROLES.has(serverRole(h) ?? "");
}

export function stackWorld(c: Company): StackWorld {
  const r = stream(c.params.seed, "stack:world");
  const macs = new Set(c.hosts.map((h) => h.mac));
  const mac = (): string => {
    for (;;) {
      const m = ["02", ...Array.from({ length: 5 }, () => r.hex(2))].join(":");
      if (!macs.has(m)) { macs.add(m); return m; }
    }
  };
  const siteA = c.sites[0]!;
  const last = c.sites[c.sites.length - 1]!;
  const gateways: Gateway[] = c.sites.map((s) => ({ name: `gw-${letter(s)}01`, site: s.id, ip: internalAddress(s, "corp", 1), mac: mac() }));
  const infra = (name: string, ip: string, site: string, role: AgentRole, group: string): Agent =>
    ({ id: "", name, ip, mac: mac(), site, platform: "linux", os_name: INFRA_OS, group, status: "active", role });
  const manager = infra("sec-mgr01", internalAddress(siteA, "corp", 2), siteA.id, "manager", "managers");
  const sensors = c.sites.map((s) => {
    const a = infra(`sensor-${letter(s)}01`, internalAddress(s, "corp", 3), s.id, "sensor", "sensors") as Sensor;
    if (s.id === last.id) a.status = "never_connected";
    return a;
  });
  const dmz = {
    waf: infra("dmz-waf01", internalAddress(siteA, "dmz", 1), siteA.id, "waf", "dmz"),
    web: infra("dmz-web01", internalAddress(siteA, "dmz", 2), siteA.id, "web", "dmz"),
    honeypot: infra("dmz-hp01", internalAddress(siteA, "dmz", 3), siteA.id, "honeypot", "dmz"),
  };
  // a stack-only Windows server, its MAC drawn after the infrastructure's so theirs do not move
  const extra: Host[] = c.hosts.some((h) => h.role === "server" && isWindowsHost(h)) ? [] : [{
    name: STACK_ONLY_SERVER, ip: internalAddress(siteA, "corp", STACK_ONLY_NUMBER), mac: mac(), site: siteA.id, role: "server",
    owner: "s.deploy", os: WINDOWS_SERVER_OS, vendor: c.vendors[0]!, wireless: false,
  }];
  const hosts = [...c.hosts, ...extra];
  const company: Agent[] = hosts.map((h) => {
    const windows = isWindowsHost(h);
    return {
      id: "", name: h.name, ip: h.ip, mac: h.mac, site: h.site, platform: windows ? "windows" : "linux",
      os_name: h.role === "workstation" ? h.os : windows ? WINDOWS_SERVER_OS : h.os,
      group: h.role === "workstation" ? "workstations" : windows ? "windows-servers" : "linux-servers",
      status: "active", role: h.role,
    };
  });
  const rest = [...company, ...sensors, dmz.waf, dmz.web, dmz.honeypot].sort(byName);
  const width = Math.max(3, String(rest.length).length);
  manager.id = "000";
  rest.forEach((a, i) => { a.id = String(i + 1).padStart(width, "0"); });
  const taken = new Set(c.externals.map((e) => e.address));
  return {
    agents: [manager, ...rest], sensors, gateways, dmz, manager,
    edge: EDGE_CANDIDATES.filter((a) => !taken.has(a)).slice(0, 2), apps: [...APPS],
    uid: new Map(c.users.map((u, i) => [u.account, 1000 + i])),
    hosts,
  };
}
