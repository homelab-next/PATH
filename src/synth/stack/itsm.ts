// SPDX-License-Identifier: Apache-2.0
// The stack's modelled ITSM source (slice 18): an ITSM's change table and CI table, as one exports them (`itsm_change_request`,
// `itsm_cmdb_ci`). The owner's stack has neither; they are modelled so that a benign alert can be proven benign by a change that
// authorises it, and so that a host's criticality is in the data. Changes: a night's server patching every day (from
// stream(seed, "stack:itsm:changes:<day>")), and a change covering every archive row of a queue line that a change authorises
// (from stream(seed, "stack:itsm:cover:<line>")), one a burst of its rows on a host. A change is one row per
// affected CI, numbered CHG0010001 onward by (opened_at, canonical row) over the period, storyline and background alike: the
// noise numbers its own rows, and the numbering transform renumbers them with whatever a source adds. The CMDB: one row per
// host and infrastructure agent of the stack world (from stream(seed, "stack:itsm:cmdb")), by its original name (the mess's
// rename is not reflected). Pure functions of the company and the day; every value is invented.
import { canonical, type Json } from "../../base/canonical";
import type { Company, Host } from "../company";
import type { DayTransform, RowSource } from "../lake";
import { dayStart, iso } from "../params";
import { stream, type Rng } from "../rng";
import type { Row, TableSpec } from "../tables";
import { worldOf } from "./noise";
import { hasQueue, QUEUE_LINES, queueLineRows } from "./queue-noise";
import { isWindowsHost, serverRole, type Agent } from "./world";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const CHANGE_TABLE = "itsm_change_request";
export const CMDB_TABLE = "itsm_cmdb_ci";
/** Background changes a host a day at volume 1. */
export const CHANGES_PER_HOST_DAY = 0.004;
/** The share of background changes that are emergency changes, raised after the work began. */
export const EMERGENCY_SHARE = 0.05;
/** The first change number. */
export const firstChangeNumber = "CHG0010001";
const FIRST = 10_001;
/** The prefix of a change number a source writes before the numbering transform gives the real one (any text after it, one per change). */
export const CHANGE_PENDING = "CHG?";
/** The CMDB's criticality values, most critical first. */
export const CRITICALITY = Object.freeze(["1 - most critical", "2 - somewhat critical", "3 - less critical", "4 - not critical"] as const);

/** One change: its rows (one per affected CI, the number still pending) and, for a covering change, the queue line it covers. */
export interface Change { line?: string; rows: Row[] }

const floorMinute = (t: number): number => Math.floor(t / MINUTE) * MINUTE;
const ceilMinute = (t: number): number => Math.ceil(t / MINUTE) * MINUTE;
const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A change's state when the lake was exported (at the period's end), and when it closed if it has. */
function stateAt(periodEnd: number, start: number, end: number, closed: number): { state: string; closed_at: string | null } {
  if (closed < periodEnd) return { state: "closed", closed_at: iso(closed) };
  return { state: periodEnd <= start ? "scheduled" : periodEnd <= end ? "implement" : "review", closed_at: null };
}

/** An administrator to request a change and another to carry it out (anyone else when the company has one administrator). */
function people(c: Company, r: Rng): { requested_by: string; assigned_to: string } {
  const admins = c.users.filter((u) => u.role === "admin");
  const pool = admins.length > 0 ? admins : c.users;
  const requested_by = r.pick(pool).account;
  const others = admins.filter((u) => u.account !== requested_by);
  const rest = others.length > 0 ? others : c.users.filter((u) => u.account !== requested_by && u.role !== "service");
  return { requested_by, assigned_to: r.pick(rest.length > 0 ? rest : c.users).account };
}

/** Whether a change row is the background's night patching (a routine or an emergency one), which covers a server by the clock alone. */
export const isPatching = (row: Row): boolean => /^(Server patching|Emergency patch)/.test(String(row.short_description));

function changeOf(id: string, cis: readonly string[], f: Omit<Row, "number" | "cmdb_ci">, line?: string): Change {
  const rows = [...cis].sort(byString).map((ci) => ({ ...f, number: `${CHANGE_PENDING}${id}`, cmdb_ci: ci }));
  return line === undefined ? { rows } : { line, rows };
}

// ---- the background: a night's patching --------------------------------------------------------------------------------

/** Background changes a day: max(1, round(0.004 × the stack's hosts × volume)). */
export function backgroundChangesADay(c: Company): number {
  return Math.max(1, Math.round(CHANGES_PER_HOST_DAY * worldOf(c).hosts.length * c.params.volume));
}

/**
 * The background changes opened on a day: each a patch window for one to three servers on the next night (01:00 to 05:00 UTC),
 * standard and approved, an administrator requesting and another assigned; 5 in 100 an emergency change for this night's work,
 * raised after it began.
 */
export function backgroundChanges(c: Company, day: number): Change[] {
  const w = worldOf(c);
  const r = stream(c.params.seed, `stack:itsm:changes:${day}`);
  const servers = w.hosts.filter((h) => h.role === "server").map((h) => h.name);
  const base = dayStart(c.params, day);
  const periodEnd = dayStart(c.params, c.params.days);
  const out: Change[] = [];
  for (let i = 0; i < backgroundChangesADay(c); i++) {
    const emergency = r.next() < EMERGENCY_SHARE;
    const cis = r.shuffle(servers).slice(0, r.int(1, Math.min(3, servers.length)));
    const who = people(c, r);
    const night = emergency ? base : base + DAY;
    const start = night + HOUR + r.int(0, 119) * MINUTE;
    const end = start + r.int(60, 120) * MINUTE;
    const opened = emergency ? start + r.int(10, 90) * MINUTE : base + 9 * HOUR + r.int(0, 8 * 60 - 1) * MINUTE;
    const closed = end + r.int(30, 180) * MINUTE;
    out.push(changeOf(`bg:${day}:${i}`, cis, {
      opened_at: iso(opened), type: emergency ? "emergency" : "standard", approval: "approved",
      short_description: emergency ? "Emergency patch: a vendor security fix on servers" : "Server patching: OS and package updates in the night window",
      ...who, start_date: iso(start), end_date: iso(end), ...stateAt(periodEnd, start, end, closed),
    }));
  }
  return out;
}

// ---- the covering changes: what authorises a benign queue line ------------------------------------------------------------

/** What each covered line's change says. */
const COVER_TEXT: Readonly<Record<string, string>> = {
  "q.group_add": "Onboarding: add a new starter to a file-share read group",
  "q.encoded": "Deployment agent: scheduled inventory run on workstations",
  "q.ssh_outside": "Deployment key access to the web front from the build service",
  "q.big_upload": "Nightly off-site backup upload to cloud storage",
};

/** The host an archive row is about: its agent, or for a sensor's row the stack host of its source address (else its destination). */
export function rowHost(c: Company, row: Row): string | null {
  const w = worldOf(c);
  if (!w.sensors.some((s) => s.name === row.agent_name)) return String(row.agent_name);
  const data = JSON.parse(String(row.data_json)) as Record<string, Json>;
  for (const ip of [data.srcip, data.src_ip, data.dstip, data.dest_ip]) {
    const h = w.hosts.find((x) => x.ip === ip);
    if (h !== undefined) return h.name;
  }
  return null;
}

const COVERING = new WeakMap<Company, Change[]>();
/**
 * The changes that cover the queue lines a change authorises: for every burst of a covered line's archive rows on one host (rows
 * within two hours of each other), a standard, approved change on that host opened 1 to 3 days before it (never before the
 * period) whose window holds the whole burst and only its neighbourhood (5 to 120 minutes before the first row, 5 to 180 after the
 * last), so no change covers a stretch of the period the line was not active in. None for a company built without the queue.
 */
export function coveringChanges(c: Company): Change[] {
  let out = COVERING.get(c);
  if (out !== undefined) return out;
  out = [];
  if (hasQueue(c)) {
    const p = c.params;
    const periodStart = dayStart(p, 0), periodEnd = dayStart(p, p.days);
    const rows = new Map<string, Row[]>();
    for (let d = 0; d < p.days; d++) for (const x of queueLineRows(c, d)) rows.set(x.line, [...(rows.get(x.line) ?? []), x.row]);
    for (const l of QUEUE_LINES.filter((x) => x.covered)) {
      const r = stream(p.seed, `stack:itsm:cover:${l.name}`);
      const text = COVER_TEXT[l.name]!;
      // the line's rows by host, then in time; a burst runs while each row is less than two hours after the one before
      const timed = (rows.get(l.name) ?? []).flatMap((row) => { const host = rowHost(c, row); return host === null ? [] : [{ host, t: Date.parse(String(row.event_timestamp)) }]; })
        .sort((a, b) => byString(a.host, b.host) || a.t - b.t);
      const bursts: { host: string; first: number; last: number }[] = [];
      for (const x of timed) {
        const open = bursts[bursts.length - 1];
        if (open !== undefined && open.host === x.host && x.t - open.last < 2 * HOUR) open.last = x.t;
        else bursts.push({ host: x.host, first: x.t, last: x.t });
      }
      bursts.forEach((x, i) => {
        const opened = Math.max(periodStart, floorMinute(x.first - r.int(DAY + MINUTE, 3 * DAY - MINUTE)));
        const start = Math.max(opened, floorMinute(x.first - r.int(5, 120) * MINUTE));
        const end = ceilMinute(x.last + r.int(5, 180) * MINUTE);
        const closed = end + r.int(30, 180) * MINUTE;
        out!.push(changeOf(`cover:${l.name}:${i}`, [x.host], {
          opened_at: iso(opened), type: "standard", approval: "approved", short_description: text, ...people(c, r),
          start_date: iso(start), end_date: iso(end), ...stateAt(periodEnd, start, end, closed),
        }, l.name));
      });
    }
  }
  COVERING.set(c, out);
  return out;
}

// ---- the numbers --------------------------------------------------------------------------------------------------------

const numberText = (n: number): string => `CHG${String(n).padStart(7, "0")}`;

/** The rows of one day with their changes numbered from `next` by (opened_at, canonical row without its number); a change is the rows sharing a number. */
function numberDay(rows: readonly Row[], next: number): { rows: Row[]; count: number } {
  const first = new Map<string, string>();
  for (const r of rows) {
    const id = String(r.number);
    const k = `${String(r.opened_at)}|${canonical({ ...r, number: null } as Record<string, Json>)}`;
    const had = first.get(id);
    if (had === undefined || k < had) first.set(id, k);
  }
  const order = [...first].sort((a, b) => byString(a[1], b[1]) || byString(a[0], b[0]));
  const given = new Map(order.map(([id], i) => [id, numberText(next + i)]));
  return { rows: rows.map((r) => ({ ...r, number: given.get(String(r.number))! })), count: order.length };
}

const NUMBERED = new WeakMap<Company, Row[][]>();
/** The background's change rows of every day of the period, numbered over the period. */
function periodRows(c: Company): Row[][] {
  let days = NUMBERED.get(c);
  if (days !== undefined) return days;
  const p = c.params;
  const cover = coveringChanges(c);
  days = [];
  let next = FIRST;
  for (let d = 0; d < p.days; d++) {
    const dt = iso(dayStart(p, d)).slice(0, 10);
    const raw = [...backgroundChanges(c, d), ...cover.filter((ch) => String(ch.rows[0]!.opened_at).slice(0, 10) === dt)].flatMap((ch) => ch.rows);
    const n = numberDay(raw, next);
    days.push(n.rows);
    next += n.count;
  }
  NUMBERED.set(c, days);
  return days;
}

/** The change rows the background opens on a day, numbered over the background's period. */
export function changeRows(c: Company, day: number): Row[] {
  return (periodRows(c)[day] ?? []).map((r) => ({ ...r }));
}

/**
 * The numbering transform: renumbers a day's change rows with the changes a source adds (their number any text, one per change,
 * conventionally CHANGE_PENDING and an id), counting every earlier day's changes from the noise and the sources after the
 * transforms `before`. With no source row it gives the background's own numbers. Every other table passes through.
 */
export function changeNumbering(c: Company, sources: readonly RowSource[], before: readonly DayTransform[]): DayTransform {
  const counts = new Map<number, number>();
  const countOf = (t: TableSpec, day: number): number => {
    let n = counts.get(day);
    if (n !== undefined) return n;
    let rows: Row[] = [...changeRows(c, day), ...sources.flatMap((s) => s.rows(t, day, c))];
    for (const x of before) rows = x.apply(t, day, rows, c);
    n = new Set(rows.map((r) => String(r.number))).size;
    counts.set(day, n);
    return n;
  };
  return {
    name: "itsm:numbers",
    apply(t, day, rows) {
      if (t.name !== CHANGE_TABLE) return rows;
      let next = FIRST;
      for (let d = 0; d < day; d++) next += countOf(t, d);
      return numberDay(rows, next).rows;
    },
  };
}

// ---- the CMDB -----------------------------------------------------------------------------------------------------------

const DMZ_ROLES = new Set(["waf", "web", "honeypot"]);
const VITAL_SERVERS = new Set(["dc", "db", "file", "bak"]);

/** The CMDB: one row per host and infrastructure agent of the stack world, in the agent list's order, by its original name. */
export function cmdbRows(c: Company): Row[] {
  const w = worldOf(c);
  const r = stream(c.params.seed, "stack:itsm:cmdb");
  const hosts = new Map<string, Host>(w.hosts.map((h) => [h.name, h]));
  const admins = c.users.filter((u) => u.role === "admin");
  return w.agents.map((a: Agent): Row => {
    const h = hosts.get(a.name);
    const role = h === undefined ? null : serverRole(h);
    let cls: string, crit: number, group: string, data: string, owner: string;
    if (h === undefined) {
      // the infrastructure: the manager, the sensors and the DMZ
      cls = a.role === "waf" ? "cmdb_ci_netgear" : "cmdb_ci_linux_server";
      crit = 2;
      group = DMZ_ROLES.has(a.role) ? "Network and Edge" : "Security Operations";
      data = DMZ_ROLES.has(a.role) ? "public" : "restricted";
      owner = r.pick(admins.length > 0 ? admins : c.users).account;
    } else if (h.role === "workstation") {
      cls = "cmdb_ci_computer";
      crit = r.pick([3, 4]);
      group = "Service Desk";
      data = r.pick(["internal", "confidential"]);
      owner = h.owner;
    } else {
      const windows = isWindowsHost(h);
      cls = windows ? "cmdb_ci_win_server" : "cmdb_ci_linux_server";
      const vital = VITAL_SERVERS.has(role ?? "");
      crit = vital ? r.pick([1, 2]) : r.pick([2, 3]);
      group = windows ? "Windows Server Team" : "Linux Server Team";
      data = vital ? r.pick(["restricted", "confidential"]) : "internal";
      owner = h.owner;
    }
    return {
      name: a.name, ip_address: a.ip, mac_address: a.mac, sys_class_name: cls, business_criticality: CRITICALITY[crit - 1]!, used_for: "Production",
      support_group: group, owned_by: owner, install_status: "Installed", u_internet_facing: DMZ_ROLES.has(a.role) ? 1 : 0, u_data_class: data,
    };
  });
}

/** Rows of each ITSM table, for the projection: a day's background changes' rows on average (two CIs a change), and the CMDB's. */
export function itsmRowsADay(c: Company): { changes: number; cmdb: number } {
  return { changes: backgroundChangesADay(c) * 2, cmdb: worldOf(c).agents.length };
}
