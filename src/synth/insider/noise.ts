// SPDX-License-Identifier: Apache-2.0
// The insider tables' background (slice 23): who is at which site and when (badge_events), what each person does with the company's files (file_access),
// what the shares and applications hold (data_inventory) and the exercises the company has registered (exercise_registry). Modelled, as a badge system,
// a file-activity audit, a data inventory and an exercise register would hold them; every person is invented. Draws come from stream(seed, "stack:insider:<part>"):
// presence from "presence", badge numbers from "badges", a day's badge events from "badge:<day>", a day's file actions from "files:<day>", the bursts from
// "bursts:<day>", the backup from "backup:<day>", the inventory from "inventory", the registry from "registry". Nothing here touches another table's streams.
// The background has honest gaps (remote days, sickness, leave, people who have left), a facilities badge at night, backups, month-end report runs, a unit's
// batches of uploads and writes, and several registered exercises of its own with activity inside each window, so that a storyline is never the only one of anything.
import type { Company } from "../company";
import type { DayTransform } from "../lake";
import { dayStart, iso } from "../params";
import { stream, type Rng } from "../rng";
import type { Row, TableSpec } from "../tables";
import { orgOf, UNITS, type OrgMember } from "../org/model";
import { planOf } from "../org/noise";
import { BACKGROUND_EXERCISES, BACKUP_MAX, FACILITIES_BADGES, FILE_ACTIONS_PER_DAY, ZONE_VISITS_MAX } from "./limits";
import { PII_CATEGORIES } from "./tables";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SECOND = 1000;

/** Every window of the registry and its activity are drawn once per company. */
interface Plan {
  /** By account: for each day of the period, 0 absent, 1 on site, 2 working remotely. */
  presence: Map<string, Uint8Array>;
  badgeId: Map<string, string>;
  facilities: { account: string; site: string }[];
  inventory: Row[];
  registry: Row[];
  /** The file actions of the exercises, by day. */
  exerciseRows: Map<number, Row[]>;
  members: OrgMember[];
  userHost: Map<string, string | null>;
  backup: { account: string; host: string };
  bakery: string;
}
const PLANS = new WeakMap<Company, Plan>();
const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const dayOfMonth = (ms: number): number => new Date(ms).getUTCDate();
const daysInMonth = (ms: number): number => { const d = new Date(ms); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); };
const weekdayOf = (ms: number): number => new Date(ms).getUTCDay();

function planOfInsider(c: Company): Plan {
  let p = PLANS.get(c);
  if (p === undefined) { p = makePlan(c); PLANS.set(c, p); }
  return p;
}

// ---- the shares
/** `<unit>-common`, `-projects`, `-records` and the company's three: where each lives and how it is labelled. */
const shareClass = (share: string): { path: string[]; label: (r: Rng) => string } => {
  if (share.endsWith("-common")) return { path: ["documents", "documents", "documents", "documents", "documents", "documents", "reports"], label: () => "internal" };
  if (share.endsWith("-projects")) return { path: ["projects"], label: () => "confidential" };
  if (share.endsWith("-records")) return { path: ["records"], label: () => "restricted" };
  if (share === "company-docs") return { path: ["documents"], label: (r) => (r.chance(0.3) ? "public" : "internal") };
  if (share === "public-portal") return { path: ["documents"], label: () => "public" };
  return { path: ["archive"], label: () => "internal" };
};

const BADGES = new WeakMap<Company, Map<string, string>>();
/**
 * Badge numbers: one a person (and the two facilities badges), invented, B- and five digits. A function of the company's people alone (never of the org plan), so a storyline's cast
 * may be given its badge number before the plan exists; the background and a storyline's badge rows carry the same number for the same person.
 */
export function badgeNumbers(c: Company): Map<string, string> {
  let m = BADGES.get(c);
  if (m === undefined) {
    const badges = [...orgOf(c).members.map((x) => x.account), "k.cleaning", "m.maintenance"].sort(byString);
    const order = stream(c.params.seed, "stack:insider:badges").shuffle(badges.map((_, i) => i));
    m = new Map(badges.map((a, i) => [a, `B-${String(10000 + order[i]! * 7)}`]));
    BADGES.set(c, m);
  }
  return m;
}

function makePlan(c: Company): Plan {
  const p = c.params;
  const org = orgOf(c);
  const plan = planOf(c);
  const members = org.members;
  const t0 = dayStart(p, 0);

  // ---- presence: weekdays on site, some remote, some sick, nobody on leave or after they leave, nobody before they join
  const r = stream(p.seed, "stack:insider:presence");
  const away = new Map<string, [number, number][]>();
  for (const e of plan.events) {
    if (e.kind !== "leave-of-absence") continue;
    const back = plan.events.find((x) => x.account === e.account && x.kind === "return" && Date.parse(String(x.effective_at)) > Date.parse(String(e.effective_at)));
    const from = Math.floor((Date.parse(String(e.effective_at)) - t0) / DAY);
    const to = back === undefined ? p.days : Math.floor((Date.parse(String(back.effective_at)) - t0) / DAY);
    away.set(String(e.account), [...(away.get(String(e.account)) ?? []), [from, to]]);
  }
  const presence = new Map<string, Uint8Array>();
  for (const m of members) {
    const s = plan.states.get(m.account)!;
    const kind = r.next();
    const remoteShare = kind < 0.5 ? 0.03 : kind < 0.85 ? 0.4 : 0.85;
    const onCall = m.role === "ops-technician" || m.role === "administrator";
    const days = new Uint8Array(p.days);
    for (let d = 0; d < p.days; d++) {
      const dow = weekdayOf(t0 + d * DAY);
      const weekend = dow === 0 || dow === 6;
      // every day draws exactly the same numbers, so a change of status moves nothing else
      const u1 = r.next(), u2 = r.next();
      let v: number;
      if (weekend) v = onCall && u1 < 0.08 ? (u2 < 0.4 ? 1 : 2) : 0;
      else v = u1 < 0.03 ? 0 : u2 < remoteShare ? 2 : 1;
      if (s.joinDay !== null && d < s.joinDay) v = 0;
      if (s.leaveDay !== null && d > s.leaveDay) v = 0;
      for (const [from, to] of away.get(m.account) ?? []) if (d >= from && d < to) v = 0;
      days[d] = v;
    }
    presence.set(m.account, days);
  }

  const badgeId = badgeNumbers(c);
  const facilities = [{ account: "k.cleaning", site: c.sites[0]!.id }, { account: "m.maintenance", site: c.sites[1 % c.sites.length]!.id }];
  if (FACILITIES_BADGES !== facilities.length) throw new Error("the facilities badges are not the limits' count");

  // ---- the inventory
  const ri = stream(p.seed, "stack:insider:inventory");
  const servers = org.assets.filter((a) => a.app === null && a.kind === "server");
  const serverOf = (unit: string): string => (servers.find((s) => s.unit === unit) ?? servers[0])!.host;
  const teamOf = (unit: string): string => org.units.find((u) => u.id === unit)!.teams[0]!.id;
  const peopleIn = (unit: string): number => Math.max(1, members.filter((m) => m.unit === unit).length);
  const inventory: Row[] = [];
  const pii: Record<string, string[]> = {
    "unit-a-records": ["identity", "contact", "financial", "employment"], "unit-b-records": ["identity", "contact", "health", "employment"], "unit-c-records": ["identity", "health", "employment"],
    payroll: ["identity", "financial", "employment", "health"], crm: ["identity", "contact", "financial"],
  };
  const known = new Set<string>(PII_CATEGORIES);
  for (const list of Object.values(pii)) for (const x of list) if (!known.has(x)) throw new Error(`${x} is not a personal-data category`);
  for (const u of UNITS) {
    inventory.push({ store: serverOf(u), share: `${u}-common`, data_class: "internal", pii_categories: "", record_count: peopleIn(u) * ri.int(40, 120), owner_team: teamOf(u) });
    inventory.push({ store: serverOf(u), share: `${u}-projects`, data_class: "confidential", pii_categories: "", record_count: peopleIn(u) * ri.int(20, 60), owner_team: teamOf(u) });
    inventory.push({ store: serverOf(u), share: `${u}-records`, data_class: "personal", pii_categories: pii[`${u}-records`]!.join(","), record_count: peopleIn(u) * ri.int(30, 90), owner_team: teamOf(u) });
  }
  const first = servers[0]!.host;
  inventory.push({ store: first, share: "company-docs", data_class: "public", pii_categories: "", record_count: members.length * ri.int(10, 30), owner_team: "team-company" });
  inventory.push({ store: first, share: "public-portal", data_class: "public", pii_categories: "", record_count: ri.int(50, 400), owner_team: "team-company" });
  inventory.push({ store: servers[servers.length - 1]!.host, share: "backup-store", data_class: "internal", pii_categories: "", record_count: members.length * ri.int(200, 400), owner_team: "team-company" });
  const classOf: Record<string, string> = { mail: "confidential", files: "internal", payroll: "personal", crm: "personal", wiki: "public", vpn: "internal" };
  for (const a of org.assets.filter((x) => x.app !== null).sort((x, y) => byString(x.app!, y.app!))) {
    const cls = classOf[a.app!]!;
    inventory.push({ store: a.host, share: a.app!, data_class: cls, pii_categories: cls === "personal" ? pii[a.app!]!.join(",") : "", record_count: members.length * ri.int(5, 200), owner_team: a.owner_team });
  }
  inventory.sort((x, y) => byString(`${x.store}|${x.share}`, `${y.store}|${y.share}`));

  // ---- the registry: several exercises of the background's own, each with activity from its registered accounts on its registered hosts inside its window
  const rr = stream(p.seed, "stack:insider:registry");
  const n = BACKGROUND_EXERCISES(p.days);
  const hosts = c.hosts.filter((h) => h.role === "workstation").map((h) => h.name).sort(byString);
  const accounts = members.map((m) => m.account).sort(byString);
  // the lower twelve /28 blocks of each documentation range (.0 to .191): the top is left to the storylines, so an address there is in no exercise's range
  const blocks = rr.shuffle(["192.0.2", "198.51.100", "203.0.113"].flatMap((net) => Array.from({ length: 12 }, (_, k) => `${net}.${k * 16}/28`)));
  // some exercises register one address (a /32) rather than a block: the company's own outside addresses below .192
  const solo = c.externals.map((e) => e.address).filter((a) => Number(a.split(".")[3]) < 192).sort(byString);
  const FROM_MIN = ["q2", "zero", "q1", "zero", "q3", "q0", "q1", "q2"], FROM_SEC = ["q3", "zero", "zero", "q2", "q1", "q0", "q3", "q1"];
  const TO_MIN = ["zero", "q1", "q3", "zero", "q0", "q2", "q1", "q3"], TO_SEC = ["zero", "q2", "q0", "q3", "zero", "q1", "q2", "q0"];
  const quarter = (spec: string): number => (spec === "zero" ? 0 : rr.int(15 * Number(spec[1]), 15 * Number(spec[1]) + 14));
  const registry: Row[] = [];
  const exerciseRows = new Map<number, Row[]>();
  const tEnd = dayStart(p, p.days);
  const span = Math.max(1, p.days - 2);
  for (let i = 0; i < n; i++) {
    const day = Math.floor(((i + 0.5) * span) / n);
    const from = t0 + day * DAY + (6 * (i % 4) + rr.int(0, 5)) * HOUR + quarter(FROM_MIN[i % 8]!) * MINUTE + quarter(FROM_SEC[i % 8]!) * SECOND;
    const toHour = 6 * ((i + 1) % 4) + rr.int(0, 5);
    let to = t0 + day * DAY + (i % 3 === 0 ? DAY : 0) + toHour * HOUR + quarter(TO_MIN[i % 8]!) * MINUTE + quarter(TO_SEC[i % 8]!) * SECOND;
    while (to <= from + 2 * HOUR) to += DAY;
    const h = rr.shuffle(hosts).slice(0, rr.int(2, 4));
    const a = rr.shuffle(accounts).slice(0, rr.int(2, 3));
    const ranges = [blocks[i]!, ...(rr.chance(0.4) ? [blocks[n + i]!] : [])];
    if (i % 4 === 3 && solo.length > 0) ranges.splice(0, ranges.length, `${solo[(i * 7) % solo.length]!}/32`);
    const id = `EXR-${String(101 + i)}`;
    registry.push({ exercise_id: id, window_from: iso(from), window_to: iso(to), hosts: h.join(","), accounts: a.join(","), source_ranges: ranges.join(","), kind: i % 2 === 0 ? "drill" : "pen-test" });
    // the activity: the first action within the first hour or some hours in, then the rest spread over the window
    const count = rr.int(8, 16);
    const last = Math.min(to, tEnd - SECOND);
    for (let k = 0; k < count; k++) {
      const ts = k === 0 ? from + (i % 2 === 0 ? rr.int(120, 3500) * SECOND : rr.int(3700, 6 * 3600) * SECOND) : from + rr.int(0, Math.max(0, Math.floor((last - from) / SECOND) - 1)) * SECOND;
      if (ts >= tEnd) continue;
      const who = rr.pick(a);
      const unit = members.find((m) => m.account === who)!.unit;
      const share = `${unit}-${rr.chance(0.5) ? "common" : "projects"}`;
      const cls = shareClass(share);
      const action = rr.chance(0.7) ? "read" : "copy";
      const row: Row = { ts: iso(ts), account: who, host: rr.pick(h), share, path_class: rr.pick(cls.path), action, bytes: sized(rr, action, p.seed), label: cls.label(rr), record_count: 0, dest_class: "internal" };
      const d = Math.floor((ts - t0) / DAY);
      exerciseRows.set(d, [...(exerciseRows.get(d) ?? []), row]);
    }
  }

  const svc = c.users.find((u) => u.role === "service" && /backup/.test(u.account)) ?? c.users.find((u) => u.role === "service")!;
  const bakeHost = c.hosts.find((h) => h.owner === svc.account)?.name ?? servers[0]!.host;
  return { presence, badgeId, facilities, inventory, registry, exerciseRows, members, userHost: new Map(c.users.map((u) => [u.account, u.host])), backup: { account: svc.account, host: bakeHost }, bakery: "backup-store" };
}

/**
 * Bytes a file action moves: a power of two between 2^e and 2^(e+1), e by action. The sizes a company sees are a FINITE menu per action (two values for
 * each exponent, drawn once per seed from stream(seed, "stack:insider:sizes:<action>")), so that a storyline's size is a value the background holds too:
 * an exact size is never a mark of a storyline's row.
 */
const BYTE_EXPONENTS: Record<string, [number, number]> = { read: [10, 22], copy: [14, 24], usb_write: [14, 24], upload: [12, 24] };
const SIZE_POOLS = new Map<string, number[]>();
export function sizePool(seed: number, action: string): number[] {
  const key = `${seed}:${action}`;
  let pool = SIZE_POOLS.get(key);
  if (pool === undefined) {
    const range = BYTE_EXPONENTS[action];
    if (range === undefined) throw new Error(`no file size is drawn for the action ${action}`);
    const r = stream(seed, `stack:insider:sizes:${action}`);
    pool = [];
    for (let e = range[0]; e <= range[1]; e++) for (let k = 0; k < 2; k++) pool.push(Math.floor(2 ** e * (1 + r.next() * 0.9999)));
    SIZE_POOLS.set(key, pool);
  }
  return pool;
}
/** One size of the action, as the background draws it; a storyline's `{{event.size}}` is this too, drawn from the storyline's own stream. */
export const drawSize = (r: Rng, seed: number, action: string): number => r.pick(sizePool(seed, action));
const sized = (r: Rng, action: string, seed: number): number => drawSize(r, seed, action);

// ---- the outside addresses of remote sessions
/**
 * The outside addresses people open remote sessions from (insider builds only): ten of the company's outside addresses below .192 (the range a registered
 * exercise may list) and ten from .192 up (listed by none), chosen once per company. The archive's background draws every remote session from them
 * (stack/noise.ts), and a storyline picks its session source from them (`where: { band: low | high }`), so a source address is never a value only a
 * storyline's rows hold.
 */
export const REMOTE_PER_BAND = 10;
const REMOTE = new WeakMap<Company, { low: string[]; high: string[] }>();
export function remoteSources(c: Company): { low: string[]; high: string[] } {
  let r = REMOTE.get(c);
  if (r === undefined) {
    const g = stream(c.params.seed, "stack:insider:remote-sources");
    const all = c.externals.map((e) => e.address).sort(byString);
    const band = (high: boolean): string[] => g.shuffle(all.filter((a) => (Number(a.split(".")[3]) >= 192) === high)).slice(0, REMOTE_PER_BAND).sort(byString);
    r = { low: band(false), high: band(true) };
    REMOTE.set(c, r);
  }
  return r;
}

// ---- badge_events
const ZONES_BY_ROLE: Record<string, string[]> = {
  administrator: ["server-room", "floor", "floor"], "ops-technician": ["loading-bay", "server-room", "floor"], engineer: ["lab", "lab", "floor"],
};
/** A time within a day: seconds drawn uniformly from [fromH, toH) hours, so minute and second are as spread as any. */
const within = (r: Rng, base: number, fromH: number, toH: number): number => base + r.int(fromH * 3600, toH * 3600 - 1) * SECOND;

function badgeRows(c: Company, day: number): Row[] {
  const p = c.params;
  const plan = planOfInsider(c);
  const r = stream(p.seed, `stack:insider:badge:${day}`);
  const base = dayStart(p, day);
  const out: Row[] = [];
  const zmax = ZONE_VISITS_MAX(p.volume);
  for (const m of plan.members) {
    const state = plan.presence.get(m.account)![day]!;
    // fixed draws a person-day, so an absent person moves no one else's
    const arrive = within(r, base, 7, 10), depart = within(r, base, 15.5, 19), lunchAt = within(r, base, 11.75, 13.5), lunchBack = r.int(20, 70) * MINUTE;
    const lunch = r.chance(0.4), missed = r.chance(0.03), visits = r.int(0, zmax);
    const visitAt: [number, number][] = Array.from({ length: visits }, () => [within(r, base, 8, 17), r.int(5, 90) * MINUTE]);
    const zones = ZONES_BY_ROLE[m.role] ?? ["floor", "floor", "floor"];
    const zoneFor = visitAt.map(() => zones[r.int(0, zones.length - 1)]!);
    if (state !== 1) continue;
    const id = plan.badgeId.get(m.account)!;
    const ev = (ts: number, zone: string, direction: string): void => { out.push({ ts: iso(ts), account: m.account, site: m.site, zone, direction, badge_id: id }); };
    ev(arrive, "lobby", "in");
    visitAt.forEach(([at, len], i) => { const t1 = Math.min(Math.max(at, arrive + MINUTE), depart - 2 * MINUTE); ev(t1, zoneFor[i]!, "in"); ev(Math.min(t1 + len, depart - SECOND), zoneFor[i]!, "out"); });
    if (lunch) { ev(lunchAt, "lobby", "out"); ev(lunchAt + lunchBack, "lobby", "in"); }
    if (!missed) ev(depart, "lobby", "out");
  }
  // the facilities badges: cleaning in the evening, maintenance in the small hours
  const fr = stream(p.seed, `stack:insider:facilities:${day}`);
  for (const [i, f] of plan.facilities.entries()) {
    const id = plan.badgeId.get(f.account)!;
    const here = fr.chance(i === 0 ? 0.9 : 0.5);
    const a = i === 0 ? within(fr, base, 20, 21.5) : within(fr, base, 1.5, 3.5);
    const len = fr.int(40, 150) * MINUTE;
    if (!here) continue;
    const ev = (ts: number, zone: string, direction: string): void => { out.push({ ts: iso(ts), account: f.account, site: f.site, zone, direction, badge_id: id }); };
    const zone = i === 0 ? "floor" : "server-room";
    ev(a, "lobby", "in"); ev(a + 5 * MINUTE + fr.int(0, 59) * SECOND, zone, "in"); ev(a + len, zone, "out"); ev(a + len + 5 * MINUTE + fr.int(0, 59) * SECOND, "lobby", "out");
  }
  return out;
}

// ---- file_access
function actionRow(r: Rng, ts: number, m: OrgMember, plan: Plan, c: Company, forced?: { action?: string; share?: string }): Row {
  const x = r.next();
  const action = forced?.action ?? (x < 0.8 ? "read" : x < 0.97 ? "copy" : x < 0.98 ? "usb_write" : "upload");
  const own = (kind: string): string => `${m.unit}-${kind}`;
  let share = forced?.share;
  if (share === undefined) {
    const z = r.next();
    const records = ["finance-analyst", "support-agent", "administrator"].includes(m.role) ? 0.25 : 0.05;
    if (action === "upload" && r.chance(0.6)) share = "public-portal";
    else if (z < 0.04) share = `${r.pick(UNITS.filter((u) => u !== m.unit))}-${r.chance(0.6) ? "common" : "projects"}`;
    else if (z < 0.19) share = "company-docs";
    else if (z < 0.25) share = "public-portal";
    else { const w = r.next(); share = w < 0.45 ? own("common") : w < 0.45 + records ? own("records") : own("projects"); }
  }
  const cls = shareClass(share);
  const path = r.pick(cls.path);
  const dest = action === "read" ? "internal" : action === "usb_write" ? "removable" : action === "upload" ? "external" : (() => { const y = r.next(); return y < 0.9 ? "internal" : y < 0.96 ? "removable" : "external"; })();
  return {
    ts: iso(ts), account: m.account, host: plan.userHost.get(m.account) ?? c.hosts.find((h) => h.role === "server")!.name, share, path_class: path, action, bytes: sized(r, action, c.params.seed),
    label: cls.label(r), record_count: path === "records" ? r.int(1, 300) : 0, dest_class: dest,
  };
}
const BATCH_SIZES = [2, 2, 3, 3, 3, 4, 4, 5, 6, 7, 8, 9, 10, 12, 14];

function fileRows(c: Company, day: number): Row[] {
  const p = c.params;
  const plan = planOfInsider(c);
  const base = dayStart(p, day);
  const out: Row[] = [];
  const per = FILE_ACTIONS_PER_DAY(p.volume);
  const r = stream(p.seed, `stack:insider:files:${day}`);
  for (const m of plan.members) {
    const state = plan.presence.get(m.account)![day]!;
    const n = r.int(0, 2 * per);
    if (state === 0) continue;
    for (let i = 0; i < n; i++) {
      // 4 in 100 outside office hours (an evening's work)
      const ts = r.chance(0.04) ? within(r, base, 19, 22) : within(r, base, 8, 18);
      out.push(actionRow(r, ts, m, plan, c));
    }
  }
  // the nightly backup: a service account copying a run of files to the backup store
  const rb = stream(p.seed, `stack:insider:backup:${day}`);
  const files = rb.int(20, BACKUP_MAX);
  const t = within(rb, base, 1, 2);
  for (let i = 0; i < files; i++) {
    out.push({
      ts: iso(t + i * rb.int(20, 90) * SECOND), account: plan.backup.account, host: plan.backup.host, share: plan.bakery, path_class: "archive", action: "copy",
      bytes: Math.floor(2 ** rb.int(18, 24) * (1 + rb.next() * 0.9999)), label: "internal", record_count: rb.int(100, 900), dest_class: "internal",
    });
  }
  // month-end report runs (the last two days of a month and the first of the next) and the unit's batches of uploads and writes
  const rr = stream(p.seed, `stack:insider:bursts:${day}`);
  const dom = dayOfMonth(base), last = daysInMonth(base);
  const here = (role: string): OrgMember[] => plan.members.filter((m) => m.role === role && plan.presence.get(m.account)![day]! > 0);
  if (dom >= last - 1 || dom === 1) {
    for (const m of rr.shuffle(here("finance-analyst")).slice(0, 4)) {
      const k = rr.int(20, 35);
      const t0 = within(rr, base, 9, 16);
      for (let i = 0; i < k; i++) out.push(actionRow(rr, t0 + i * rr.int(5, 60) * SECOND, m, plan, c, { action: "copy", share: `${m.unit}-common` }));
    }
  }
  if (rr.chance(0.6)) {
    for (const m of rr.shuffle(here("sales-rep")).slice(0, 2)) {
      const k = BATCH_SIZES[rr.int(0, BATCH_SIZES.length - 1)]!;
      const t0 = within(rr, base, 10, 16);
      for (let i = 0; i < k; i++) out.push(actionRow(rr, t0 + i * rr.int(10, 90) * SECOND, m, plan, c, { action: "upload", share: "public-portal" }));
    }
    for (const m of rr.shuffle(here("ops-technician")).slice(0, 2)) {
      const k = BATCH_SIZES[rr.int(0, BATCH_SIZES.length - 1)]!;
      const t0 = within(rr, base, 10, 16);
      for (let i = 0; i < k; i++) out.push(actionRow(rr, t0 + i * rr.int(10, 90) * SECOND, m, plan, c, { action: "usb_write", share: `${m.unit}-projects` }));
    }
  }
  for (const row of plan.exerciseRows.get(day) ?? []) out.push({ ...row });
  return out;
}

/**
 * The exercise registry's ids, numbered EXR-101 on by window start over the background's rows and a storyline's together, so a storyline's exercise is among the background's,
 * never at the end of the register (a storyline writes a placeholder id).
 */
export function insiderNumbering(): DayTransform {
  return {
    name: "insider:numbering",
    apply(table, _day, rows) {
      if (table.name !== "exercise_registry") return rows;
      const order = [...rows].sort((a, b) => byString(String(a.window_from), String(b.window_from)) || byString(String(a.window_to), String(b.window_to)) || byString(String(a.hosts), String(b.hosts)));
      return order.map((r, i) => ({ ...r, exercise_id: `EXR-${101 + i}` }));
    },
  };
}

/** The background rows of an insider table for one day. A table that is not partitioned has its rows on day 0. */
export function insiderNoise(table: TableSpec, day: number, c: Company): Row[] {
  switch (table.name) {
    case "badge_events": return badgeRows(c, day);
    case "file_access": return fileRows(c, day);
    case "data_inventory": return planOfInsider(c).inventory.map((x) => ({ ...x }));
    case "exercise_registry": return planOfInsider(c).registry.map((x) => ({ ...x }));
    default: throw new Error(`no noise is made for insider table ${table.name}`);
  }
}
