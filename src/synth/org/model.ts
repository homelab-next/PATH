// SPDX-License-Identifier: Apache-2.0
// The org model of a synthetic stack company (slice 22): three business units (the third holds an OT segment), two teams a unit, a manager chain
// of at most four people to the unit's head, and every person, host and application in exactly one unit. A pure function of the company, drawn
// from stream(seed, "stack:org:<part>"); it never changes the company, and OT hosts are rows of the unit-assets table only (`ot-<nn>`, in no other
// table, plus one of unit-c's own servers when it has two). The role matrix, role to entitlements, is a constant here: the entitlements the
// background grants follow it, and a declared baseline in a case setup must equal it. Every name is invented; people are people of the company only
// (service accounts are not people and hold no entitlement).
import type { Company } from "../company";
import { stream } from "../rng";
import { worldOf } from "../stack/noise";

export const UNITS = ["unit-a", "unit-b", "unit-c"] as const;
export type UnitId = (typeof UNITS)[number];
/** The unit that holds the operational-technology segment. */
export const OT_UNIT: UnitId = "unit-c";
export const TEAMS_PER_UNIT = 2;
/** A manager chain, the person and the managers above them to the head, is at most this many deep. */
export const MANAGER_CHAIN_MAX = 4;
/** The applications of the company, each in one unit and served by a server of that unit. */
export const ORG_APPS: readonly string[] = Object.freeze(["mail", "files", "payroll", "crm", "wiki", "vpn"]);
export const ENTITLEMENTS: readonly string[] = Object.freeze([
  "mail", "files:read", "files:write", "wiki", "vpn", "crm", "payroll:read", "repo:write", "ci:deploy", "ticketing", "ot:console", "domain-admin", "backup-admin",
]);
/** Role to the entitlements it holds. */
export const ROLE_MATRIX: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "finance-analyst": Object.freeze(["mail", "files:read", "files:write", "wiki", "vpn", "payroll:read"]),
  engineer: Object.freeze(["mail", "files:read", "files:write", "wiki", "vpn", "repo:write", "ci:deploy"]),
  "sales-rep": Object.freeze(["mail", "files:read", "wiki", "vpn", "crm"]),
  "ops-technician": Object.freeze(["mail", "files:read", "wiki", "vpn", "ticketing", "ot:console"]),
  "support-agent": Object.freeze(["mail", "files:read", "wiki", "vpn", "ticketing", "crm"]),
  administrator: Object.freeze(["mail", "files:read", "files:write", "wiki", "vpn", "ticketing", "domain-admin", "backup-admin"]),
  contractor: Object.freeze(["mail", "files:read", "wiki", "vpn"]),
});
const DEPT_ROLE: Readonly<Record<string, string>> = { finance: "finance-analyst", engineering: "engineer", sales: "sales-rep", operations: "ops-technician", support: "support-agent" };
const ROLE_TITLE: Readonly<Record<string, string>> = {
  "finance-analyst": "Finance Analyst", engineer: "Software Engineer", "sales-rep": "Sales Representative", "ops-technician": "Operations Technician",
  "support-agent": "Support Agent", administrator: "Systems Administrator", contractor: "Contractor",
};
/** The share of employees who are contractors (never an administrator or a head). */
const CONTRACTOR_SHARE = 0.1;
/** The units' shares of the people (the last takes the rest). */
const UNIT_SHARE = [0.4, 0.35] as const;
/** A unit of at least this many people has team leads under its head; a smaller one reports to its head directly. */
const LEADS_FROM = 7;
/** A unit of at least this many people also has seniors under its leads (the chain is head, lead, senior, person: three hops). */
const SENIORS_FROM = 12;
const SENIOR_SHARE = 0.15;
const MAX_OT_INVENTED = 6;

export interface OrgMember { account: string; name: string; unit: string; team: string; manager: string | null; role: string; title: string; site: string; kind: "employee" | "contractor" }
export interface OrgAsset { host: string; app: string | null; unit: string; owner_team: string; owner_account: string; kind: "workstation" | "server" | "ot" }
export interface OrgUnit { id: string; teams: { id: string; lead: string }[]; head: string }
export interface Org { units: OrgUnit[]; members: OrgMember[]; assets: OrgAsset[] }

const ORGS = new WeakMap<Company, Org>();
const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The org of a company: made once and kept. */
export function orgOf(c: Company): Org {
  let o = ORGS.get(c);
  if (o === undefined) { o = makeOrg(c); ORGS.set(c, o); }
  return o;
}

function makeOrg(c: Company): Org {
  const p = c.params;
  const people = c.users.filter((u) => u.role !== "service");
  const rUnits = stream(p.seed, "stack:org:units");
  const rTeams = stream(p.seed, "stack:org:teams");
  const rKind = stream(p.seed, "stack:org:kinds");

  // units: a shuffle of the people cut by share, each unit at least two people (the smallest company has eight)
  const order = rUnits.shuffle([...people].sort((a, b) => byString(a.account, b.account)));
  const n0 = Math.round(order.length * UNIT_SHARE[0]), n1 = Math.round(order.length * UNIT_SHARE[1]);
  const cuts = [order.slice(0, n0), order.slice(n0, n0 + n1), order.slice(n0 + n1)];

  const members: OrgMember[] = [];
  const units: OrgUnit[] = [];
  UNITS.forEach((id, ui) => {
    const group = cuts[ui]!;
    // the head: an administrator when the unit has one, else the first person
    const admin = group.find((u) => u.role === "admin");
    const head = admin ?? group[0]!;
    const rest = group.filter((u) => u !== head);
    const teams = [`team-${id}-1`, `team-${id}-2`];
    const leadCount = group.length >= LEADS_FROM ? 2 : 0;
    const leads = rest.slice(0, leadCount);
    const others = rest.slice(leadCount);
    const seniorCount = group.length >= SENIORS_FROM ? Math.max(1, Math.round(others.length * SENIOR_SHARE)) : 0;
    const seniors = others.slice(0, seniorCount);
    const plain = others.slice(seniorCount);
    const teamOf = new Map<string, string>();
    const leadOf = (t: number): string => (leads.length === 0 ? head.account : leads[t]!.account);
    [head, ...leads, ...seniors, ...plain].forEach((u, i) => teamOf.set(u.account, teams[i % 2]!));
    // leads lead their own team
    leads.forEach((u, i) => teamOf.set(u.account, teams[i]!));
    const managerOf = new Map<string, string | null>([[head.account, null]]);
    leads.forEach((u) => managerOf.set(u.account, head.account));
    const seniorsOfTeam = (t: number): string[] => seniors.filter((s) => teamOf.get(s.account) === teams[t]).map((s) => s.account);
    seniors.forEach((u) => managerOf.set(u.account, leadOf(teams.indexOf(teamOf.get(u.account)!))));
    for (const u of plain) {
      const t = teams.indexOf(teamOf.get(u.account)!);
      const mine = seniorsOfTeam(t);
      managerOf.set(u.account, mine.length > 0 && rTeams.chance(0.6) ? rTeams.pick(mine) : leadOf(t));
    }
    units.push({ id, teams: teams.map((t, i) => ({ id: t, lead: leadOf(i) })), head: head.account });
    for (const u of group) {
      const isHead = u === head;
      const contractor = !isHead && u.role !== "admin" && rKind.chance(CONTRACTOR_SHARE);
      const dept = u.groups.find((g) => g in DEPT_ROLE) ?? "support";
      const role = contractor ? "contractor" : u.role === "admin" ? "administrator" : DEPT_ROLE[dept]!;
      const lead = leads.includes(u);
      const title = isHead ? `Head of ${id}` : lead ? `Team Lead, ${ROLE_TITLE[role]}` : contractor ? `Contractor, ${ROLE_TITLE[DEPT_ROLE[dept]!]}` : ROLE_TITLE[role]!;
      members.push({ account: u.account, name: u.name, unit: id, team: teamOf.get(u.account)!, manager: managerOf.get(u.account) ?? null, role, title, site: u.site, kind: contractor ? "contractor" : "employee" });
    }
  });
  members.sort((a, b) => byString(a.account, b.account));
  return { units, members, assets: assetsOf(c, units, members) };
}

function assetsOf(c: Company, units: OrgUnit[], members: OrgMember[]): OrgAsset[] {
  const p = c.params;
  const r = stream(p.seed, "stack:org:assets");
  const rOt = stream(p.seed, "stack:org:ot");
  const w = worldOf(c);
  const unitOf = new Map(members.map((m) => [m.account, m]));
  const out: OrgAsset[] = [];
  const unitInfo = (id: string): OrgUnit => units.find((u) => u.id === id)!;
  const servers = w.hosts.filter((h) => h.role === "server");
  // every unit gets a server first, then the rest are drawn
  const shuffled = r.shuffle(servers.map((h) => h.name));
  const serverUnit = new Map<string, string>();
  shuffled.forEach((name, i) => serverUnit.set(name, i < UNITS.length ? UNITS[i]! : r.pick(UNITS)));
  const ownerOfServer = (unit: string): { team: string; account: string } => { const t = r.pick(unitInfo(unit).teams); return { team: t.id, account: t.lead }; };
  const unitServers = (unit: string): string[] => servers.map((h) => h.name).filter((n) => serverUnit.get(n) === unit);
  // one of unit-c's servers, when it has two, is part of its OT segment
  const unitC = unitServers(OT_UNIT);
  const otReal = unitC.length >= 2 ? unitC[unitC.length - 1]! : null;
  for (const h of w.hosts) {
    if (h.role === "workstation") {
      const m = unitOf.get(h.owner)!;
      out.push({ host: h.name, app: null, unit: m.unit, owner_team: m.team, owner_account: m.account, kind: "workstation" });
    } else {
      const unit = serverUnit.get(h.name)!;
      const own = ownerOfServer(unit);
      out.push({ host: h.name, app: null, unit, owner_team: own.team, owner_account: own.account, kind: h.name === otReal ? "ot" : "server" });
    }
  }
  // the applications: each in a unit, served by one of that unit's (non-OT) servers
  for (const app of ORG_APPS) {
    const unit = r.pick(UNITS);
    const pool = unitServers(unit).filter((n) => n !== otReal);
    const host = pool.length > 0 ? r.pick(pool) : unitServers(unit)[0]!;
    const own = ownerOfServer(unit);
    out.push({ host, app, unit, owner_team: own.team, owner_account: own.account, kind: "server" });
  }
  // unit-c's OT hosts: invented names that exist in no other table
  const invented = Math.min(MAX_OT_INVENTED, 2 + Math.floor(p.hosts / 100));
  for (let i = 1; i <= invented; i++) {
    const t = rOt.pick(unitInfo(OT_UNIT).teams);
    out.push({ host: `ot-${String(i).padStart(2, "0")}`, app: null, unit: OT_UNIT, owner_team: t.id, owner_account: t.lead, kind: "ot" });
  }
  return out;
}
