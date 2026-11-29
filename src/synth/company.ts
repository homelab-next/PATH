// SPDX-License-Identifier: Apache-2.0
// The synthetic company: its sites, people, hosts and the outside world it talks to. Every name in it is invented,
// every outside address is in a documentation range, and its own addresses are computed by internalAddress alone.
import { stream } from "./rng";
import type { SynthParams } from "./params";

export interface Site { id: string; index: number; corp_net: number; guest_net: number; access_points: string[] }
export interface User { account: string; name: string; mailbox: string; role: "staff" | "admin" | "service"; site: string; groups: string[]; host: string | null }
export interface Host { name: string; ip: string; mac: string; site: string; role: "workstation" | "server"; owner: string; os: string; vendor: string; wireless: boolean }
export interface External { address: string; domain: string; kind: "saas" | "cdn" | "storage" | "mail" | "unknown"; verdict: "benign" | "suspicious" | "unknown" }
export interface Company { params: SynthParams; domain: string; sites: Site[]; users: User[]; hosts: Host[]; externals: External[]; groups: string[]; vendors: string[] }

const DOMAIN = "corp.example";
const VENDORS = ["Example Devices", "Sample Networks", "Demo Displays", "Placeholder Systems", "Testline Printers"];
const GIVEN = ["Ada", "Bram", "Cleo", "Dax", "Edda", "Fenn", "Gita", "Hale", "Ines", "Joss", "Kiri", "Lark", "Mira", "Nell", "Orin", "Pia", "Quill", "Rhea", "Sol", "Tamsin", "Uma", "Vale", "Wren", "Xan", "Yara", "Zeb"];
const SURNAME_HEADS = ["ash", "bram", "cor", "dun", "elm", "fen", "gal", "hollin", "ivo", "jask", "kel", "lorn"];
const SURNAME_TAILS = ["ford", "wick", "mere", "stone", "dale", "holt", "by", "worth", "combe", "ley"];
const SERVICE = ["s.backup", "s.deploy", "s.scanner", "s.mailer"];
const SERVER_ROLES = ["db", "bak", "app", "file", "web", "mail", "dc", "log", "print", "build"];
/** A company has at least this many servers, so every storyline that needs one (and the backup host) has it. */
const MIN_SERVERS = 3;
const DEPARTMENTS = ["finance", "engineering", "sales", "operations", "support"];
const GROUPS = ["all-staff", "admins", ...DEPARTMENTS, "service-accounts"];
const WORKSTATION_OS = ["Examplix 11", "Examplix 12", "Demo OS 14"];
const SERVER_OS = ["Samplux Server 9", "Samplux Server 10"];
const DOC_RANGES = [[192, 0, 2], [198, 51, 100], [203, 0, 113]];
const EXTERNALS_PER_RANGE = 40;
const WORDS = ["acorn", "birch", "cobalt", "delta", "ember", "fjord", "garnet", "harbor", "indigo", "juniper", "kestrel", "lumen", "meadow", "nimbus", "onyx", "pebble", "quartz", "ripple", "saffron", "tundra", "umber", "velvet", "willow", "zephyr"];
const SERVICE_WORDS = ["files", "mail", "cdn", "api", "portal", "sync", "login", "static"];
const KINDS: External["kind"][] = ["saas", "cdn", "storage", "mail", "unknown"];
const CORP_NET = 20;
const GUEST_NET = 200;
/** The stack layout's DMZ network (site 0 only, by the stack world's use of it). */
const DMZ_NET = 100;
const PER_NET = 250;

/**
 * An address of the company's own: `[10, site.index + 1, net, n].join(".")`. The only place a 10.x address is made.
 * A network holds numbers 1 to 250; a larger `n` goes on into the next network up, so a site of many hosts still has
 * an address for each.
 */
export function internalAddress(site: Site, net: "corp" | "guest" | "dmz", n: number): string {
  const base = net === "corp" ? site.corp_net : net === "guest" ? site.guest_net : DMZ_NET;
  return [10, site.index + 1, base + Math.floor((n - 1) / PER_NET), ((n - 1) % PER_NET) + 1].join(".");
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

function makeSites(p: SynthParams): Site[] {
  return Array.from({ length: p.sites }, (_, index) => {
    const letter = String.fromCharCode(97 + index);
    return {
      id: `site-${letter}`, index, corp_net: CORP_NET, guest_net: GUEST_NET,
      access_points: [1, 2, 3].map((n) => `ap-${letter}-${String(n).padStart(2, "0")}`),
    };
  });
}

function makePeople(p: SynthParams, sites: Site[]): User[] {
  const r = stream(p.seed, "company:users");
  const surnames = SURNAME_HEADS.flatMap((h) => SURNAME_TAILS.map((t) => h + t));
  const combos = GIVEN.flatMap((g) => surnames.map((s) => ({ given: g, surname: s })));
  const chosen = r.shuffle(combos).slice(0, p.users);
  return chosen.map(({ given, surname }, i) => {
    const account = `${given.charAt(0).toLowerCase()}.${surname}`;
    const admin = i % 20 === 0;
    const dept = r.pick(DEPARTMENTS);
    return {
      account, name: `${given} ${cap(surname)}`, mailbox: `${account}@${DOMAIN}`, role: admin ? "admin" : "staff",
      site: sites[i % sites.length]!.id, groups: admin ? ["all-staff", "admins", dept] : ["all-staff", dept], host: null,
    };
  });
}

function makeHosts(p: SynthParams, sites: Site[], people: User[]): Host[] {
  const r = stream(p.seed, "company:hosts");
  const servers = Math.max(MIN_SERVERS, Math.floor(p.hosts / 10));
  const numbers = new Map<string, number>(sites.map((s) => [s.id, 10]));
  const nextIp = (site: Site): string => { const n = numbers.get(site.id)! + 1; numbers.set(site.id, n); return internalAddress(site, "corp", n); };
  const macs = new Set<string>();
  const mac = (): string => {
    for (;;) {
      const m = ["02", ...Array.from({ length: 5 }, () => r.hex(2))].join(":");
      if (!macs.has(m)) { macs.add(m); return m; }
    }
  };
  const hosts: Host[] = [];
  const perRole = new Map<string, number>();
  for (let i = 0; i < servers; i++) {
    const role = SERVER_ROLES[i % SERVER_ROLES.length]!;
    const k = (perRole.get(role) ?? 0) + 1;
    perRole.set(role, k);
    const site = sites[0]!;
    hosts.push({
      name: `srv-${role}${String(k).padStart(2, "0")}`, ip: nextIp(site), mac: mac(), site: site.id, role: "server",
      owner: role === "bak" ? "s.backup" : "s.deploy", os: r.pick(SERVER_OS), vendor: r.pick(VENDORS), wireless: false,
    });
  }
  const wsNumbers = r.shuffle(Array.from({ length: 9000 }, (_, i) => 1000 + i)).slice(0, p.hosts - servers);
  wsNumbers.forEach((num, i) => {
    const owner = people[i % people.length]!;
    const site = sites.find((s) => s.id === owner.site)!;
    hosts.push({
      name: `ws-${num}`, ip: nextIp(site), mac: mac(), site: site.id, role: "workstation",
      owner: owner.account, os: r.pick(WORKSTATION_OS), vendor: r.pick(VENDORS), wireless: r.chance(0.35),
    });
    if (owner.host === null) owner.host = `ws-${num}`;
  });
  return hosts;
}

function makeExternals(p: SynthParams): External[] {
  const r = stream(p.seed, "company:externals");
  const domains = new Set<string>();
  const domain = (): string => {
    for (;;) {
      const a = r.pick(SERVICE_WORDS), b = r.pick(WORDS);
      const d = r.pick([`${a}.${b}.example`, `${b}.example.com`, `${a}-${b}.example.net`, `${a}.${b}.example.org`]);
      if (!domains.has(d)) { domains.add(d); return d; }
    }
  };
  const out: External[] = [];
  for (const range of DOC_RANGES) {
    const lasts = r.shuffle(Array.from({ length: 254 }, (_, i) => i + 1)).slice(0, EXTERNALS_PER_RANGE);
    for (const last of lasts) {
      const kind = r.pick(KINDS);
      const roll = r.next();
      const verdict: External["verdict"] = kind === "unknown" ? (roll < 0.4 ? "suspicious" : "unknown") : roll < 0.9 ? "benign" : "unknown";
      out.push({ address: [...range, last].join("."), domain: domain(), kind, verdict });
    }
  }
  return out;
}

/** The company the parameters make. A pure function of them. */
export function makeCompany(p: SynthParams): Company {
  const sites = makeSites(p);
  const people = makePeople(p, sites);
  const services: User[] = SERVICE.map((account) => ({
    account, name: `Service ${cap(account.slice(2))}`, mailbox: `${account}@${DOMAIN}`, role: "service",
    site: sites[0]!.id, groups: ["service-accounts"], host: null,
  }));
  const hosts = makeHosts(p, sites, people);
  return { params: { ...p }, domain: DOMAIN, sites, users: [...people, ...services], hosts, externals: makeExternals(p), groups: [...GROUPS], vendors: [...VENDORS] };
}
