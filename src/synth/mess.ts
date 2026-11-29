// SPDX-License-Identifier: Apache-2.0
// The mess: seven kinds of real-world untidiness laid over the synthetic lake as day transforms. Four are declared as
// quality notes on their sources, DNS completeness is declared by the catalogue's inventories, and two are left for
// the analyst to find. Every choice is drawn from stream(seed, "mess:<rule>"), so the mess is a pure function of the
// company; what each rule did is in `record`, for the build's mess.json.
import { canonical, type Json } from "../base/canonical";
import type { QualityKind } from "../catalogue/manifests";
import type { Company, Host } from "./company";
import type { DayTransform } from "./lake";
import { dayStart, iso, layoutOf } from "./params";
import { stream } from "./rng";
import { makeStackMess } from "./stack/mess";
import type { Row, TableSpec } from "./tables";

/** A quality note the mess declares on a source: its kind of defect, and for the skew how much (the build writes them into the root). */
export interface MessNote { source: string; id: string; text: string; from: string | null; to: string | null; kind: QualityKind; amount?: number; unit?: "hours" | "minutes" }
export interface MessRecord { rule: string; declared: boolean; table: string; detail: Record<string, Json> }
export interface Mess { transforms: DayTransform[]; notes: MessNote[]; record: MessRecord[] }
/** The rules that take rows away. A storyline's rows are kept from each unless its manifest names the rule under `mess:`. */
export const DROP_RULES = ["gap", "coverage", "dns_guest"] as const;
export type DropRule = (typeof DROP_RULES)[number];
/** True for a row a drop rule must leave where it is (a storyline's evidence). */
export type KeepRow = (rule: DropRule, table: TableSpec, row: Row) => boolean;
/**
 * `keep`: rows the drop rules leave. `hosts`: the hosts storylines name, which are never the renamed host or the randomised device.
 * `held`: by drop rule, the archive rows of the storylines that rule must leave; the stack gap's window is drawn clear of their
 * sensor rows, so the window it declares is truly empty. The generic mess does not read it.
 */
export interface MessOptions { keep?: KeepRow; hosts?: ReadonlySet<string>; held?: ReadonlyMap<DropRule, readonly Row[]> }

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SKEW_MS = 7 * MINUTE;
const GUEST_DROP = 0.6;
const RENAMED_TABLES: [string, string][] = [["dhcp_leases", "hostname"], ["process_start", "host"], ["vuln_findings", "host"]];

const tail = (mac: string): string => mac.slice(-5);
const dtOfRow = (row: Row): string => String(row.ts).slice(0, 10);

/** A count of what a rule did, by table and day; set, not added, so building the same lake twice records the same. */
function counter(detail: Record<string, Json>, key: string): (table: string, dt: string, n: number) => void {
  const counts: Record<string, Json> = {};
  detail[key] = counts;
  return (table, dt, n) => {
    const byDay = (counts[table] ??= {}) as Record<string, Json>;
    byDay[dt] = n;
  };
}

/** A unicast, locally administered MAC none of `taken` holds. */
function localMac(r: ReturnType<typeof stream>, taken: Set<string>): string {
  for (;;) {
    const first = ((r.int(0, 63) << 2) | 2).toString(16).padStart(2, "0");
    const m = [first, ...Array.from({ length: 5 }, () => r.hex(2))].join(":");
    if (!taken.has(m)) { taken.add(m); return m; }
  }
}

/** The seven rules for this company. A pure function of it. A stack company's are the stack's. */
export function makeMess(company: Company, opts: MessOptions = {}): Mess {
  // the stack layout's rules have the same names and the stack's effects (src/synth/stack/mess.ts)
  if (layoutOf(company.params) === "stack") return makeStackMess(company, opts);
  const keep: KeepRow = opts.keep ?? (() => false);
  const p = company.params;
  const seed = p.seed;
  const dayOf = (n: number): string => iso(dayStart(p, n)).slice(0, 10);
  const transforms: DayTransform[] = [];
  const notes: MessNote[] = [];
  const record: MessRecord[] = [];

  // gap: six hours of one day in the middle third with no proxy row.
  {
    const r = stream(seed, "mess:gap");
    const lo = Math.floor(p.days / 3);
    const hi = Math.max(lo, Math.ceil((2 * p.days) / 3) - 1);
    const day = r.int(lo, hi);
    const fromMs = dayStart(p, day) + r.int(7, 13) * HOUR;
    const from = iso(fromMs), to = iso(fromMs + 6 * HOUR);
    const id = "proxy-gap";
    notes.push({ source: "proxy", id, text: "No proxy log was kept between the two times: an empty answer there is a gap, not an absence.", from, to, kind: "gap" });
    const detail: Record<string, Json> = { note: id, from, to };
    const count = counter(detail, "removed");
    record.push({ rule: "gap", declared: true, table: "proxy", detail });
    transforms.push({
      name: "mess:gap",
      apply: (t, n, rows) => {
        if (t.name !== "proxy" || n !== day) return rows;
        const kept = rows.filter((row) => !(String(row.ts) >= from && String(row.ts) < to) || keep("gap", t, row));
        count(t.name, dayOf(n), rows.length - kept.length);
        return kept;
      },
    });
  }

  // coverage: the last site's flow log is not collected.
  {
    const site = company.sites[company.sites.length - 1]!.id;
    const id = "flows-site-coverage";
    notes.push({ source: "flows", id, text: `No flow log is collected at ${site}: an empty answer for its hosts is a gap, not an absence.`, from: null, to: null, kind: "coverage" });
    const detail: Record<string, Json> = { note: id, site };
    const count = counter(detail, "removed");
    record.push({ rule: "coverage", declared: true, table: "flows", detail });
    transforms.push({
      name: "mess:coverage",
      apply: (t, n, rows) => {
        if (t.name !== "flows") return rows;
        const kept = rows.filter((row) => row.site !== site || keep("coverage", t, row));
        count(t.name, dayOf(n), rows.length - kept.length);
        return kept;
      },
    });
  }

  // skew: the WiFi controllers' clocks run seven minutes fast.
  {
    const id = "wifi-clock-skew";
    notes.push({ source: "wifi", id, text: "The WiFi controllers' clocks run seven minutes fast: take seven minutes off a WiFi time before lining it up with another source.", from: null, to: null, kind: "skew", amount: SKEW_MS / MINUTE, unit: "minutes" });
    const detail: Record<string, Json> = { note: id, minutes: SKEW_MS / MINUTE };
    const count = counter(detail, "shifted");
    record.push({ rule: "skew", declared: true, table: "wifi_events", detail });
    transforms.push({
      name: "mess:skew",
      apply: (t, n, rows) => {
        if (t.name !== "wifi_events") return rows;
        count(t.name, dayOf(n), rows.length);
        return rows.map((row) => ({ ...row, ts: iso(Date.parse(String(row.ts)) + SKEW_MS) }));
      },
    });
  }

  const named = opts.hosts ?? new Set<string>();
  const free = company.hosts.filter((h) => !named.has(h.name));
  const workstations = free.filter((h) => h.role === "workstation");

  // rename: one wired workstation is renamed from the middle day on; the asset list holds only its new name.
  let renamed: Host | null = null;
  {
    const r = stream(seed, "mess:rename");
    const wired = workstations.filter((h) => !h.wireless);
    renamed = r.pick(wired.length > 0 ? wired : workstations.length > 0 ? workstations : free.length > 0 ? free : company.hosts);
    const used = new Set(company.hosts.map((h) => h.name));
    let newName = "";
    do newName = `ws-${r.int(1000, 9999)}`; while (used.has(newName));
    const oldName = renamed.name;
    const middle = Math.floor(p.days / 2);
    const from = dayOf(middle);
    const tables = ["assets", ...RENAMED_TABLES.map(([t]) => t)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const detail: Record<string, Json> = { old_name: oldName, new_name: newName, from, tables };
    const count = counter(detail, "renamed");
    record.push({ rule: "rename", declared: false, table: tables.join(", "), detail });
    const columnOf = new Map<string, string>([["assets", "host"], ...RENAMED_TABLES]);
    transforms.push({
      name: "mess:rename",
      apply: (t, n, rows) => {
        const col = columnOf.get(t.name);
        if (col === undefined) return rows;
        if (t.partitioned && n < middle) return rows;
        let changed = 0;
        const out = rows.map((row) => {
          if (row[col] !== oldName || (t.partitioned && dtOfRow(row) < from)) return row;
          changed++;
          return { ...row, [col]: newName };
        });
        count(t.name, t.partitioned ? dayOf(n) : "", changed);
        return out;
      },
    });
  }

  // random_mac: one wireless workstation shows a new locally administered MAC each day, and leases each day it has it.
  {
    const r = stream(seed, "mess:random_mac");
    const wireless = workstations.filter((h) => h.wireless && h !== renamed);
    const others = free.filter((h) => h !== renamed);
    const device = r.pick(wireless.length > 0 ? wireless : others.length > 0 ? others : company.hosts);
    const taken = new Set(company.hosts.map((h) => h.mac));
    const macs: Record<string, string> = {};
    for (let n = 0; n < p.days; n++) macs[dayOf(n)] = localMac(r, taken);
    const leaseAt = Array.from({ length: p.days }, () => r.int(7 * HOUR, 10 * HOUR));
    const site = company.sites.find((s) => s.id === device.site)!;
    const detail: Record<string, Json> = { host: device.name, ip: device.ip, base_mac: device.mac, macs, tables: ["dhcp_leases", "wifi_events"] };
    const count = counter(detail, "changed");
    const added = counter(detail, "added");
    record.push({ rule: "random_mac", declared: false, table: "dhcp_leases, wifi_events", detail });
    transforms.push({
      name: "mess:random_mac",
      apply: (t, n, rows) => {
        const dt = dayOf(n);
        if (t.name === "dhcp_leases") {
          let changed = 0;
          const out = rows.map((row) => {
            if (row.mac !== device.mac) return row;
            changed++;
            return { ...row, mac: macs[String(row.ts).slice(0, 10)] ?? macs[dt]! };
          });
          count(t.name, dt, changed);
          const fresh = changed === 0;
          added(t.name, dt, fresh ? 1 : 0);
          if (fresh) {
            const at = dayStart(p, n) + leaseAt[n]!;
            out.push({
              ts: iso(at), mac: macs[dt]!, ip: device.ip, hostname: device.name, vendor_class: `dhcp-client ${device.os}`,
              lease_end: iso(at + 8 * HOUR), network: "corp", site: site.id, dt,
            });
          }
          return out;
        }
        if (t.name === "wifi_events") {
          let changed = 0;
          const out = rows.map((row) => {
            if (row.ip !== device.ip || typeof row.message !== "string" || !row.message.includes(tail(device.mac))) return row;
            changed++;
            return { ...row, message: row.message.split(tail(device.mac)).join(tail(macs[dtOfRow(row)] ?? macs[dt]!)) };
          });
          count(t.name, dt, changed);
          return out;
        }
        return rows;
      },
    });
  }

  // dns_guest: DNS is complete for the corporate networks and partial for the guest one (the catalogue's inventories say so).
  // Each guest row's fate is drawn from a stream of its own, so one row added to a day moves no other row's.
  {
    const detail: Record<string, Json> = { note: null, declared_by: ["dns-corp", "dns-guest"], dropped_share: GUEST_DROP };
    const seen = counter(detail, "guest_rows");
    const count = counter(detail, "dropped");
    record.push({ rule: "dns_guest", declared: true, table: "dns", detail });
    transforms.push({
      name: "mess:dns_guest",
      apply: (t: TableSpec, n, rows) => {
        if (t.name !== "dns") return rows;
        let guest = 0;
        const kept = rows.filter((row) => {
          if (row.network !== "guest") return true;
          guest++;
          if (keep("dns_guest", t, row)) return true;
          return !stream(seed, `mess:dns_guest:${canonical(row as Record<string, Json>)}`).chance(GUEST_DROP);
        });
        seen(t.name, dayOf(n), guest);
        count(t.name, dayOf(n), rows.length - kept.length);
        return kept;
      },
    });
  }

  // duplicate: every DNS row of a four-hour window of one day is written twice. After dns_guest, so a pair stays a pair.
  {
    const r = stream(seed, "mess:duplicate");
    const day = r.int(0, p.days - 1);
    const fromMs = dayStart(p, day) + r.int(8, 16) * HOUR;
    const from = iso(fromMs), to = iso(fromMs + 4 * HOUR);
    const id = "dns-duplicates";
    notes.push({ source: "dns", id, text: "Every DNS row between the two times was written twice: count distinct rows there, not rows.", from, to, kind: "duplicate" });
    const detail: Record<string, Json> = { note: id, from, to };
    const count = counter(detail, "doubled");
    record.push({ rule: "duplicate", declared: true, table: "dns", detail });
    transforms.push({
      name: "mess:duplicate",
      apply: (t, n, rows) => {
        if (t.name !== "dns" || n !== day) return rows;
        const twice = rows.filter((row) => String(row.ts) >= from && String(row.ts) < to);
        count(t.name, dayOf(n), twice.length);
        return [...rows, ...twice.map((row) => ({ ...row }))];
      },
    });
  }

  return { transforms, notes, record };
}
