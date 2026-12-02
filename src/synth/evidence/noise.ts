// SPDX-License-Identifier: Apache-2.0
// The evidence tables' background (slice 24): the remote sessions people and administrators open (from outside, from a jump host, from the office), the artifacts
// hosts leave (scheduled tasks, services, autoruns, dropped files, new accounts, log clears by rotation or by hand) and the exhibits of a handful of examined hosts,
// each with two clean copies. Modelled, as a remote-session audit, a host artifact inventory and an exhibit register would hold them; every account is invented.
// Draws come from stream(seed, "stack:evidence:<part>"): the remote workers from "remote-workers", their outside addresses from "sources", a day's sessions from
// "sessions:<day>", a day's artifacts from "artifacts:<day>", the examined hosts and their exhibits from "exhibits", an exhibit's sizes from "sizes:<method>". Nothing
// here touches another table's streams, and nothing reads the insider tables or their streams. The background has maintenance windows at night, scripted runs on the
// hour, log clears by rotation, hosts re-imaged (an older exhibit left under another id) and many exhibits with two clean copies, so a storyline is never the only one of anything.
import type { Company } from "../company";
import { dayStart, iso } from "../params";
import { stream, type Rng } from "../rng";
import type { Row, TableSpec } from "../tables";
import { BACKGROUND_EXHIBIT_HOSTS, ADMIN_RATE, COPIES_PER_EXHIBIT, EXHIBIT_EXTRAS, REMOTE_MULTIPLIERS, REMOTE_RATE, REMOTE_WORKER_SHARE, SERVER_ARTIFACT_RATE, SERVER_MULTIPLIERS, WORKSTATION_ARTIFACT_RATE } from "./limits";
import { exhibitHash, exhibitRows } from "./exhibit";
import { EXHIBIT_METHODS } from "./tables";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface Plan {
  sessions: Map<number, Row[]>;
  artifacts: Map<number, Row[]>;
  exhibits: Row[];
  examined: string[];
  sources: string[];
}
const PLANS = new WeakMap<Company, Plan>();
const planOf = (c: Company): Plan => { let p = PLANS.get(c); if (p === undefined) { p = makePlan(c); PLANS.set(c, p); } return p; };

/** A time within a day: whole seconds drawn uniformly from [fromH, toH) hours. */
const within = (r: Rng, base: number, fromH: number, toH: number): number => base + r.int(fromH * 3600, toH * 3600 - 1) * SECOND;
/** A count from a rate: its whole part, and one more with the probability of its fraction (so never more than the rate rounded up). */
const counted = (r: Rng, rate: number): number => { const f = Math.floor(rate); return f + (r.next() < rate - f ? 1 : 0); };
/** The hour a maintenance window opens at (on the hour exactly, as a scheduler starts a run) or any hour of the small hours or the late evening. */
const WINDOW_HOURS = [0, 2, 3, 4, 22];
const night = (r: Rng, base: number): number => (r.chance(0.3) ? within(r, base, 22, 24) : within(r, base, 0, 5));
const windowStart = (r: Rng, base: number): number => base + r.pick(WINDOW_HOURS) * HOUR;

// ---- the outside addresses of remote sessions
/** The outside addresses remote sessions open from: twenty of the company's outside (documentation range) addresses, chosen once per company; a storyline picks its source from them. */
export const REMOTE_SOURCES = 20;
export function remoteSessionSources(c: Company): string[] { return planOf(c).sources; }
/** The hosts the background has examined (the hosts of its exhibits), in name order; a storyline's own exhibit is made of a host not among them. */
export function examinedHosts(c: Company): string[] { return planOf(c).examined; }

// ---- the lag from a session to a script run
/**
 * The lag (seconds) from a successful remote desktop logon to a script run that follows it, as ONE distribution the background's runs and the storylines' runs are both
 * drawn from: [from, to, weight] bands from a minute to six hours, so no lag is a storyline's alone.
 */
export const SESSION_LAGS: readonly (readonly [number, number, number])[] = Object.freeze([[60, 299, 0.15], [300, 899, 0.2], [900, 1799, 0.2], [1800, 3599, 0.2], [3600, 21600, 0.25]] as const);
/** A lag from SESSION_LAGS no longer than `maxS` seconds, or null when even the shortest does not fit. */
export function sessionLagS(r: Rng, maxS: number = Number.POSITIVE_INFINITY): number | null {
  const bands = SESSION_LAGS.filter((b) => b[0] <= maxS);
  if (bands.length === 0) return null;
  let x = r.next() * bands.reduce((s, b) => s + b[2], 0);
  for (const b of bands) { x -= b[2]; if (x < 0) return r.int(b[0], Math.min(b[1], Math.floor(maxS))); }
  const b = bands[bands.length - 1]!;
  return r.int(b[0], Math.min(b[1], Math.floor(maxS)));
}

// ---- sizes
const SIZE_POOLS = new Map<string, number[]>();
/** The byte sizes of an exhibit by method: a finite menu (two values for each exponent from 2^31 to 2^36, drawn once per seed), so a storyline's size is a value the background holds too. */
export function exhibitSizePool(seed: number, method: string): number[] {
  const key = `${seed}:${method}`;
  let pool = SIZE_POOLS.get(key);
  if (pool === undefined) {
    const r = stream(seed, `stack:evidence:sizes:${method}`);
    pool = [];
    for (let e = 31; e <= 36; e++) for (let k = 0; k < 2; k++) pool.push(Math.floor(2 ** e * (1 + r.next() * 0.9999)));
    SIZE_POOLS.set(key, pool);
  }
  return pool;
}

// ---- artifacts
type Role = "server" | "workstation";
const WEIGHTS: Record<Role, [string, number][]> = {
  server: [["scheduled_task", 0.35], ["service", 0.2], ["file_drop", 0.2], ["autorun", 0.08], ["new_account", 0.08], ["log_clear", 0.09]],
  workstation: [["autorun", 0.38], ["file_drop", 0.28], ["scheduled_task", 0.15], ["service", 0.1], ["new_account", 0.05], ["log_clear", 0.04]],
};
const weighted = (r: Rng, w: [string, number][]): string => { const x = r.next(); let s = 0; for (const [k, p] of w) { s += p; if (x < s) return k; } return w[w.length - 1]![0]; };
const NAMES: Record<string, string[]> = {
  autorun: ["updater", "syncagent", "printhelper", "vpnclient", "backupagent", "chatclient"],
  scheduled_task: ["nightly-backup", "av-scan", "patch-check", "log-archive", "cert-renew", "disk-cleanup"],
  service: ["metrics-agent", "indexer", "sync-svc", "inventory-agent", "spool-helper"],
  log_clear: ["security", "system", "application"],
  new_account: ["tmp.helpdesk", "k.visitor", "svc.trial", "tmp.contractor", "guest.demo", "svc.eval"],
  file_drop: ["installer.pkg", "update.bin", "report.xlsx", "patch.cab", "export.zip"],
};
const LOCATIONS: Record<string, [string, number][]> = {
  autorun: [["startup", 0.5], ["user-profile", 0.3], ["system", 0.2]],
  scheduled_task: [["system", 0.6], ["user-profile", 0.3], ["share", 0.1]],
  service: [["system", 0.8], ["share", 0.2]],
  log_clear: [["system", 1]],
  new_account: [["system", 1]],
  file_drop: [["temp", 0.4], ["user-profile", 0.3], ["share", 0.2], ["system", 0.1]],
};

interface Cast { admins: string[]; services: string[]; owner: Map<string, string>; hostIp: Map<string, string> }
function castOf(c: Company): Cast {
  const admins = c.users.filter((u) => u.role === "admin").map((u) => u.account).sort(byString);
  const services = c.users.filter((u) => u.role === "service").map((u) => u.account).sort(byString);
  return { admins: admins.length > 0 ? admins : [c.users[0]!.account], services, owner: new Map(c.hosts.map((h) => [h.name, h.owner])), hostIp: new Map(c.hosts.map((h) => [h.name, h.ip])) };
}

/** One artifact row at `ts` on `host`: the kind from the host role's menu (or `kind` when forced), the rest from the kind's own menus. */
function artifactRow(r: Rng, ts: number, host: { name: string; role: Role }, cast: Cast, forced?: { kind: string; detail?: string; account?: string }): Row {
  const kind = forced?.kind ?? weighted(r, WEIGHTS[host.role]);
  const owner = cast.owner.get(host.name) ?? cast.admins[0]!;
  let account: string;
  if (forced?.account !== undefined) account = forced.account;
  else if (host.role === "server") account = (kind === "scheduled_task" || kind === "service" || kind === "file_drop") && r.chance(0.55) ? r.pick(cast.services) : r.pick(cast.admins);
  else account = r.chance(0.6) ? owner : r.pick(cast.admins);
  const x = r.next();
  let detail: string;
  if (forced?.detail !== undefined) detail = forced.detail;
  else if (kind === "log_clear") detail = x < 0.5 ? "rotation" : "manual";
  else if (kind === "new_account") detail = x < 0.15 ? "admin" : "standard";
  else detail = x < 0.75 ? "signed" : x < 0.9 ? "script" : "unsigned";
  return { ts: iso(ts), host: host.name, kind, name: r.pick(NAMES[kind]!), location_class: weighted(r, LOCATIONS[kind] ?? [["system", 1]]), account, detail };
}

function makePlan(c: Company): Plan {
  const p = c.params;
  const t0 = dayStart(p, 0);
  const tEnd = dayStart(p, p.days);
  const cast = castOf(c);
  const hosts = [...c.hosts].sort((a, b) => byString(a.name, b.name));
  const dow = (day: number): number => new Date(t0 + day * DAY).getUTCDay();

  // ---- the outside addresses and the remote workers
  const rs = stream(p.seed, "stack:evidence:sources");
  const outside = rs.shuffle(c.externals.map((e) => e.address).sort(byString)).slice(0, REMOTE_SOURCES).sort(byString);
  const rw = stream(p.seed, "stack:evidence:remote-workers");
  const people = c.users.filter((u) => u.role !== "service").sort((a, b) => byString(a.account, b.account));
  const workers = rw.shuffle(people.filter((u) => u.host !== null)).slice(0, Math.ceil(REMOTE_WORKER_SHARE * people.length)).sort((a, b) => byString(a.account, b.account));
  const admins = c.users.filter((u) => u.role === "admin").sort((a, b) => byString(a.account, b.account));
  const servers = hosts.filter((h) => h.role === "server");
  const jump = servers[0]!;
  // a server's quiet or busy character: its multiplier of the artifact rate, and a (different) one for its share of the administrators' sessions
  const mult = new Map(servers.map((h, i) => [h.name, SERVER_MULTIPLIERS[i % SERVER_MULTIPLIERS.length]!]));
  const share = servers.map((h, i) => SERVER_MULTIPLIERS[(i * 5 + 1) % SERVER_MULTIPLIERS.length]!);
  const shareTotal = share.reduce((s, x) => s + x, 0);
  const pickServer = (r: Rng): string => { let x = r.next() * shareTotal; for (const [i, h] of servers.entries()) { x -= share[i]!; if (x < 0) return h.name; } return servers[servers.length - 1]!.name; };
  const workstations = hosts.filter((h) => h.role === "workstation");

  // ---- the sessions of each day
  const sessions = new Map<number, Row[]>();
  for (let day = 0; day < p.days; day++) {
    const r = stream(p.seed, `stack:evidence:sessions:${day}`);
    const base = dayStart(p, day);
    const weekday = dow(day) !== 0 && dow(day) !== 6;
    const out: Row[] = [];
    const add = (start: number, dur: number, who: string, dst: string, src: string, cls: string, proto: string): void => {
      const x = r.next();
      const auth = x < 0.04 ? "failure" : x < 0.06 ? "mfa-denied" : "success";
      const len = auth === "success" ? dur : r.int(1, 30) * SECOND;
      out.push({ start: iso(start), end: iso(start + len), src_account: who, dst_host: dst, src_address: src, src_class: cls, protocol: proto, auth_result: auth });
    };
    for (const [wi, u] of workers.entries()) {
      const n = counted(r, REMOTE_RATE * REMOTE_MULTIPLIERS[wi % REMOTE_MULTIPLIERS.length]! * p.volume * (weekday ? 1 : 0.2));
      for (let i = 0; i < n; i++) {
        const x = r.next();
        add(within(r, base, 7, 20), r.int(20 * 60, 540 * 60) * SECOND, u.account, u.host!, r.pick(outside), "outside", x < 0.7 ? "rdp" : x < 0.85 ? "vnc" : "ssh");
      }
    }
    for (const a of admins) {
      const n = weekday ? Math.max(1, counted(r, ADMIN_RATE * p.volume)) : counted(r, ADMIN_RATE * p.volume * 0.3);
      const own = a.host === null ? null : hosts.find((h) => h.name === a.host)!;
      for (let i = 0; i < n; i++) {
        const kind = r.next();
        const proto = ((): string => { const y = r.next(); return y < 0.45 ? "ssh" : y < 0.8 ? "rdp" : "winrm"; })();
        const from = own !== null && r.chance(0.4) ? { ip: own.ip, cls: "office" } : { ip: jump.ip, cls: "jump-host" };
        if (kind < 0.5) {
          // maintenance on a server: a quarter in the small hours or the late evening, a fifth started by a scheduler on the hour, the rest in working hours
          const dst = pickServer(r);
          const y = r.next();
          if (y < 0.2) add(windowStart(r, base), r.pick([30, 60, 90, 120]) * MINUTE, a.account, dst, from.ip, from.cls, proto);
          else if (y < 0.45) add(night(r, base), r.int(5 * 60, 180 * 60) * SECOND, a.account, dst, from.ip, from.cls, proto);
          else add(within(r, base, 8, 19), r.int(5 * 60, 180 * 60) * SECOND, a.account, dst, from.ip, from.cls, proto);
        } else if (kind < 0.8) {
          // support on a colleague's workstation, in working hours
          add(within(r, base, 8, 19), r.int(5 * 60, 90 * 60) * SECOND, a.account, r.pick(workstations).name, own === null ? jump.ip : own.ip, own === null ? "jump-host" : "office", proto === "ssh" ? "rdp" : proto);
        } else {
          // an administrator at home on a server
          add(within(r, base, 7, 22), r.int(10 * 60, 240 * 60) * SECOND, a.account, pickServer(r), r.pick(outside), "outside", proto);
        }
      }
    }
    sessions.set(day, out);
  }

  // ---- the artifacts of each day
  const artifacts = new Map<number, Row[]>();
  for (let day = 0; day < p.days; day++) {
    const r = stream(p.seed, `stack:evidence:artifacts:${day}`);
    const base = dayStart(p, day);
    const out: Row[] = [];
    hosts.forEach((h, hi) => {
      const role: Role = h.role;
      const n = counted(r, (role === "server" ? SERVER_ARTIFACT_RATE * mult.get(h.name)! : WORKSTATION_ARTIFACT_RATE) * p.volume);
      for (let i = 0; i < n; i++) {
        let ts: number;
        if (role === "server") { const y = r.next(); ts = y < 0.08 ? windowStart(r, base) : y < 0.33 ? night(r, base) : within(r, base, 7, 19); } else ts = within(r, base, 6, 21);
        out.push(artifactRow(r, ts, { name: h.name, role }, cast));
      }
      // a server clears its logs by rotation once a week, in the small hours
      if (role === "server" && (day + hi) % 7 === 0) out.push(artifactRow(r, within(r, base, 1, 5), { name: h.name, role }, cast, { kind: "log_clear", detail: "rotation", account: cast.services.includes("s.scanner") ? "s.scanner" : cast.services[0]! }));
    });
    artifacts.set(day, out);
  }

  // ---- the examined hosts: admin machines first, then the others, each imaged once and some re-imaged later
  const re = stream(p.seed, "stack:evidence:exhibits");
  const adminSet = new Set(admins.map((a) => a.account));
  const adminMachines = workstations.filter((h) => adminSet.has(h.owner));
  const others = re.shuffle(workstations.filter((h) => !adminSet.has(h.owner)));
  const examined = [...adminMachines, ...others].slice(0, BACKGROUND_EXHIBIT_HOSTS(p));
  const reimaged = Math.floor(examined.length / 2);
  // twelve minute and second specs, so that each quarter and the whole minute and whole second occur on at least two exhibits of a company with twelve (the default's eight hosts, four of them re-imaged)
  const MIN_SPEC = ["q2", "zero", "q1", "q3", "q0", "zero", "q2", "q1", "q3", "q0", "zero", "q1"], SEC_SPEC = ["q3", "zero", "q0", "q1", "q2", "zero", "q1", "q2", "q3", "q0", "q2", "q1"];
  const quarter = (spec: string): number => (spec === "zero" ? 0 : re.int(15 * Number(spec[1]), 15 * Number(spec[1]) + 14));
  interface Draft { host: string; at: number; condition: string; method: string }
  const drafts: Draft[] = [];
  const lastDay = p.days - 1;
  const hostRow = (name: string): { name: string; role: Role } => ({ name, role: "workstation" });
  const addArtifact = (host: string, ts: number): void => {
    if (ts < t0 || ts >= tEnd) return;
    const day = Math.floor((ts - t0) / DAY);
    artifacts.get(day)!.push(artifactRow(re, ts, hostRow(host), cast));
  };
  examined.forEach((h, i) => {
    const two = i < reimaged;
    const d1 = re.int(1, Math.max(1, p.days - 4));
    const days = two ? [d1, Math.min(lastDay, d1 + re.int(1, 2))] : [d1];
    days.forEach((d, k) => {
      const idx = drafts.length;
      const c12 = idx % 12;
      const hour = c12 === 4 || c12 === 10 ? re.int(0, 5) : c12 === 5 || c12 === 11 ? re.int(18, 23) : idx % 2 === 0 ? re.int(8, 11) : re.int(12, 17);
      const at = dayStart(p, d) + hour * HOUR + quarter(MIN_SPEC[c12]!) * MINUTE + quarter(SEC_SPEC[c12]!) * SECOND;
      drafts.push({ host: h.name, at, condition: !two ? "original" : k === 0 ? "superseded" : "re-imaged", method: EXHIBIT_METHODS[idx % EXHIBIT_METHODS.length]! });
    });
  });
  const before = (d: Draft): number => [2, 6, 14][drafts.indexOf(d) % 3]!;
  // the host's work around each imaging: before it, within the hour either side, and after it
  for (const d of drafts) {
    // a host has more or less history before its image (2, 6 or 14 rows), so the exhibits hold rows in three magnitudes
    for (let k = 0; k < before(d); k++) addArtifact(d.host, d.at - re.int(2 * 60, 2 * 24 * 3600) * SECOND);
    addArtifact(d.host, d.at - re.int(60, 50 * 60) * SECOND);
    addArtifact(d.host, d.at + re.int(60, 50 * 60) * SECOND);
    for (let k = 0; k < 2; k++) addArtifact(d.host, d.at + re.int(3601, 2 * 24 * 3600) * SECOND);
  }
  if (EXHIBIT_EXTRAS !== 14 + 4) throw new Error("the exhibits' extra artifacts are not the limits' count");

  const all = [...artifacts.values()].flat();
  const ordered = [...drafts].sort((a, b) => a.at - b.at || byString(a.host, b.host));
  const custodians = admins.length > 0 ? admins.map((a) => a.account) : [people[0]!.account];
  const exhibits: Row[] = [];
  ordered.forEach((d, i) => {
    const acquired = iso(d.at);
    const rows = exhibitRows(all, d.host, acquired);
    const bytes = re.pick(exhibitSizePool(p.seed, d.method));
    const custodian = re.pick(custodians);
    for (let copy = 1; copy <= COPIES_PER_EXHIBIT; copy++) {
      exhibits.push({ exhibit_id: `EX-${String(4100 + i)}`, host: d.host, acquired_at: acquired, method: d.method, condition: d.condition, copy_no: copy, claimed_hash: exhibitHash(rows), bytes, row_count: rows.length, custodian_account: custodian });
    }
  });
  return { sessions, artifacts, exhibits, examined: examined.map((h) => h.name).sort(byString), sources: outside };
}

/** The background rows of an evidence table for one day. A table that is not partitioned has its rows on day 0. */
/** The background's remote sessions of one day (the sessions an evidence build's archive also holds the logons of). */
export function backgroundSessions(c: Company, day: number): Row[] { return (planOf(c).sessions.get(day) ?? []).map((x) => ({ ...x })); }

export function evidenceNoise(table: TableSpec, day: number, c: Company): Row[] {
  const plan = planOf(c);
  switch (table.name) {
    case "remote_sessions": return (plan.sessions.get(day) ?? []).map((x) => ({ ...x }));
    case "host_artifacts": return (plan.artifacts.get(day) ?? []).map((x) => ({ ...x }));
    case "exhibits": return plan.exhibits.map((x) => ({ ...x }));
    default: throw new Error(`no noise is made for evidence table ${table.name}`);
  }
}
