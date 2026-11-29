// SPDX-License-Identifier: Apache-2.0
// The mess of the stack-shaped company: today's seven rules with the stack's effects. A sensor outage, the last site's
// sensor never connected, UniFi's own clock seven minutes ahead of the manager's, a renamed workstation, a randomising
// wireless client, partial guest DNS and a re-sent sensor buffer. Every rule changes the archive (`wazuh_events`), and
// the rename the agent list too; never a derived table, which follows the archive's final rows of the day. A JSON cell
// is changed by parsing it, changing leaves and writing it again with canonical(), a CEF line by replacing its one
// `key=value` extension. Every choice is drawn from stream(seed, "mess:stack:<rule>").
import { canonical, type Json } from "../../base/canonical";
import { internalAddress, type Company, type Host } from "../company";
import type { DayTransform } from "../lake";
import type { Mess, MessNote, MessOptions, MessRecord, KeepRow } from "../mess";
import { dayStart, iso } from "../params";
import { stream } from "../rng";
import type { Row, TableSpec } from "../tables";
import { worldOf } from "./noise";
import { DNS_DOMAIN } from "./world";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SKEW_MS = 7 * MINUTE;
const RESEND_MS = 20 * MINUTE;
const GUEST_DROP = 0.6;
/** A length of time as a note's amount: whole hours when it is a whole number of them, else minutes (rounded). */
const lengthOf = (ms: number): { amount: number; unit: "hours" | "minutes" } =>
  ms % HOUR === 0 ? { amount: ms / HOUR, unit: "hours" } : { amount: Math.round(ms / MINUTE), unit: "minutes" };

/** How many times the gap's window is drawn before the first clear one in order is taken. */
const GAP_DRAWS = 64;
const ARCHIVE = "wazuh_events";
const AGENTS = "wazuh_agents";
/** The decoders of the sensors' rows: Zeek's two and Suricata's EVE (`json` on a sensor). */
const SENSOR_DECODERS = new Set(["zeek-conn", "zeek-dns", "json"]);
/** UniFi's own clock in its CEF extensions. */
const UNIFI_TIMES = ["UNIFIutcTime", "UNIFIflowStartTime", "UNIFIflowEndTime"];
const CLIENT_MACS = ["UNIFIclientMac", "UNIFIsrcClientMac"];
const CLIENT_NAMES = ["UNIFIclientHostname", "UNIFIsrcClientHostname"];

const timeOfRow = (row: Row): string => String(row.event_timestamp);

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

/**
 * A CEF extension text (or a whole CEF line) with each named extension's value passed through `change`. Extension
 * keys are plain names and their values here hold no space (times, MACs, host names), so a value runs to the next space.
 */
function changeExtensions(text: string, keys: readonly string[], change: (key: string, value: string) => string): string {
  let out = text;
  for (const k of keys) out = out.replace(new RegExp(`(^|[ |])(${k})=(\\S*)`, "g"), (_m, pre: string, key: string, v: string) => `${pre}${key}=${change(key, v)}`);
  return out;
}

/** A UniFi row with its CEF extensions changed in full_log and in data_json's `data` (the extensions Wazuh decoded), canonical again. */
function changeUnifi(row: Row, keys: readonly string[], change: (key: string, value: string) => string): Row {
  const full = changeExtensions(String(row.full_log), keys, change);
  const data = JSON.parse(String(row.data_json)) as Record<string, Json>;
  if (typeof data.data === "string") data.data = changeExtensions(data.data, keys, change);
  const json = canonical(data);
  return full === row.full_log && json === row.data_json ? row : { ...row, full_log: full, data_json: json };
}

/** A JSON value with every string leaf in `names` replaced by its new value. */
function renameLeaves(v: Json, names: ReadonlyMap<string, string>): Json {
  if (typeof v === "string") return names.get(v) ?? v;
  if (Array.isArray(v)) return v.map((x) => renameLeaves(x, names));
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, renameLeaves(x, names)]));
  return v;
}

/** The mess of a stack-shaped company. A pure function of it. */
export function makeStackMess(company: Company, opts: MessOptions = {}): Mess {
  const keep: KeepRow = opts.keep ?? (() => false);
  const p = company.params;
  const seed = p.seed;
  const world = worldOf(company);
  const dayOf = (n: number): string => iso(dayStart(p, n)).slice(0, 10);
  const transforms: DayTransform[] = [];
  const notes: MessNote[] = [];
  const record: MessRecord[] = [];
  const sensors = new Set(world.sensors.map((s) => s.name));
  const isSensorRow = (row: Row): boolean => sensors.has(String(row.agent_name)) && SENSOR_DECODERS.has(String(row.decoder_name));
  const isUnifi = (row: Row): boolean => row.decoder_name === "unifi-cef";

  // gap: six hours of one day in the middle third in which no sensor wrote a Zeek or Suricata row. The window is drawn clear
  // of every storyline's sensor rows (re-drawn from the stream until it is, then the first clear one in order), so the
  // declared window is truly empty; a period with no clear window is refused.
  {
    const r = stream(seed, "mess:stack:gap");
    const lo = Math.floor(p.days / 3);
    const hi = Math.max(lo, Math.ceil((2 * p.days) / 3) - 1);
    const held = (opts.held?.get("gap") ?? []).filter(isSensorRow).map(timeOfRow);
    const clear = (start: number): boolean => { const a = iso(start), b = iso(start + 6 * HOUR); return !held.some((t) => t >= a && t < b); };
    const at = (d: number, h: number): number => dayStart(p, d) + h * HOUR;
    let day = r.int(lo, hi);
    let fromMs = at(day, r.int(7, 13));
    for (let tries = 1; !clear(fromMs) && tries < GAP_DRAWS; tries++) { day = r.int(lo, hi); fromMs = at(day, r.int(7, 13)); }
    if (!clear(fromMs)) {
      const any = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).flatMap((d) => Array.from({ length: 7 }, (_, h) => ({ d, ms: at(d, 7 + h) }))).find((x) => clear(x.ms));
      if (any === undefined) throw new Error(`the stack mess cannot place its sensor gap: every six hours from 07:00 to 13:00 on days ${lo} to ${hi} hold a storyline's sensor row`);
      day = any.d;
      fromMs = any.ms;
    }
    const toMs = fromMs + 6 * HOUR;
    const from = iso(fromMs), to = iso(toMs);
    const size = lengthOf(toMs - fromMs);
    notes.push(
      { source: "wazuh-archive", id: "sensor-gap", text: "No sensor sent a Zeek or Suricata row between the two times: an empty network answer there is a gap, not an absence.", from, to, kind: "gap", ...size },
      { source: "ocsf", id: "ocsf-sensor-gap", text: "No network or DNS activity was mapped between the two times, as the sensors sent nothing: an empty answer there is a gap.", from, to, kind: "gap", ...size },
    );
    const detail: Record<string, Json> = { layout: "stack", sources: ["ocsf", "wazuh-archive"], note: "sensor-gap", notes: ["ocsf-sensor-gap", "sensor-gap"], from, to, decoders: ["json", "zeek-conn", "zeek-dns"] };
    const count = counter(detail, "removed");
    record.push({ rule: "gap", declared: true, table: ARCHIVE, detail });
    transforms.push({
      name: "mess:gap",
      apply: (t, n, rows) => {
        if (t.name !== ARCHIVE || n !== day) return rows;
        const kept = rows.filter((row) => !(isSensorRow(row) && timeOfRow(row) >= from && timeOfRow(row) < to) || keep("gap", t, row));
        count(t.name, dayOf(n), rows.length - kept.length);
        return kept;
      },
    });
  }

  // coverage: the last site's sensor never connected to the manager, so nothing it would have sent is in the archive.
  {
    const site = company.sites[company.sites.length - 1]!.id;
    const sensor = world.sensors.find((s) => s.site === site)!.name;
    notes.push(
      { source: "wazuh-archive", id: "sensor-site-coverage", text: `The sensor of ${site} never connected: no Zeek or Suricata row is kept for its hosts, so an empty answer for them is a gap, not an absence.`, from: null, to: null, kind: "coverage" },
      { source: "ocsf", id: "ocsf-sensor-site-coverage", text: `No network or DNS activity is mapped for ${site}, whose sensor never connected: an empty answer for its hosts is a gap, not an absence.`, from: null, to: null, kind: "coverage" },
    );
    const detail: Record<string, Json> = { layout: "stack", sources: ["ocsf", "wazuh-archive"], note: "sensor-site-coverage", notes: ["ocsf-sensor-site-coverage", "sensor-site-coverage"], site, sensor };
    const count = counter(detail, "removed");
    record.push({ rule: "coverage", declared: true, table: ARCHIVE, detail });
    transforms.push({
      name: "mess:coverage",
      apply: (t, n, rows) => {
        if (t.name !== ARCHIVE) return rows;
        const kept = rows.filter((row) => row.agent_name !== sensor || keep("coverage", t, row));
        count(t.name, dayOf(n), rows.length - kept.length);
        return kept;
      },
    });
  }

  // skew: the gateways' own clock (UniFi's times inside the CEF line) runs seven minutes ahead of the manager's.
  {
    const id = "unifi-clock-skew";
    notes.push({ source: "wazuh-archive", id, text: "UniFi's own times in its CEF lines (UNIFIutcTime and the flow times) run seven minutes ahead of event_timestamp: take seven minutes off them before lining them up.", from: null, to: null, kind: "skew", amount: SKEW_MS / MINUTE, unit: "minutes" });
    const detail: Record<string, Json> = { layout: "stack", sources: ["wazuh-archive"], note: id, minutes: SKEW_MS / MINUTE, decoder: "unifi-cef", fields: [...UNIFI_TIMES] };
    const count = counter(detail, "shifted");
    record.push({ rule: "skew", declared: true, table: ARCHIVE, detail });
    const ahead = (_k: string, v: string): string => { const ms = Date.parse(v); return Number.isFinite(ms) ? iso(ms + SKEW_MS) : v; };
    transforms.push({
      name: "mess:skew",
      apply: (t, n, rows) => {
        if (t.name !== ARCHIVE) return rows;
        let shifted = 0;
        const out = rows.map((row) => { if (!isUnifi(row)) return row; shifted++; return changeUnifi(row, UNIFI_TIMES, ahead); });
        count(t.name, dayOf(n), shifted);
        return out;
      },
    });
  }

  const named = opts.hosts ?? new Set<string>();
  const free = company.hosts.filter((h) => !named.has(h.name));
  const workstations = free.filter((h) => h.role === "workstation");

  // rename: one wired Windows workstation is renamed from the middle day on; the agent list holds only its new name.
  let renamed: Host;
  {
    const r = stream(seed, "mess:stack:rename");
    const wired = workstations.filter((h) => !h.wireless);
    renamed = r.pick(wired.length > 0 ? wired : workstations.length > 0 ? workstations : free.length > 0 ? free : company.hosts);
    const used = new Set([...company.hosts.map((h) => h.name), ...world.agents.map((a) => a.name)]);
    let newName = "";
    do newName = `ws-${r.int(1000, 9999)}`; while (used.has(newName));
    const oldName = renamed.name;
    const middle = Math.floor(p.days / 2);
    const from = dayOf(middle);
    const fromTs = `${from}T00:00:00.000Z`;
    const names = new Map<string, string>([
      [oldName, newName], [oldName.toUpperCase(), newName.toUpperCase()], [`${oldName.toUpperCase()}$`, `${newName.toUpperCase()}$`],
      [`${oldName}.${DNS_DOMAIN}`, `${newName}.${DNS_DOMAIN}`],
    ]);
    const tables = [ARCHIVE, AGENTS].sort();
    const detail: Record<string, Json> = { layout: "stack", sources: ["wazuh-agents"], old_name: oldName, new_name: newName, from, tables };
    const count = counter(detail, "renamed");
    record.push({ rule: "rename", declared: false, table: tables.join(", "), detail });
    const lower = oldName.toLowerCase();
    const renameJson = (text: string): string => canonical(renameLeaves(JSON.parse(text) as Json, names));
    transforms.push({
      name: "mess:rename",
      apply: (t, n, rows) => {
        if (t.name === AGENTS) {
          let changed = 0;
          const out = rows.map((row) => { if (row.agent_name !== oldName) return row; changed++; return { ...row, agent_name: newName }; });
          count(t.name, "", changed);
          return out;
        }
        if (t.name !== ARCHIVE || n < middle) return rows;
        let changed = 0;
        const out = rows.map((row) => {
          if (timeOfRow(row) < fromTs) return row;
          const full = String(row.full_log), data = String(row.data_json);
          if (row.agent_name !== oldName && !full.toLowerCase().includes(lower) && !data.toLowerCase().includes(lower)) return row;
          let next: Row = row.agent_name === oldName ? { ...row, agent_name: newName } : { ...row };
          next.data_json = renameJson(data);
          if (isUnifi(row)) {
            next = changeUnifi(next, CLIENT_NAMES, (_k, v) => names.get(v) ?? v);
          } else if (full.startsWith("{")) {
            next.full_log = renameJson(full);
          }
          if (next.agent_name === row.agent_name && next.data_json === row.data_json && next.full_log === row.full_log) return row;
          changed++;
          return next;
        });
        count(t.name, dayOf(n), changed);
        return out;
      },
    });
  }

  // random_mac: one wireless workstation shows a new locally administered MAC each day in its UniFi client and block events.
  {
    const r = stream(seed, "mess:stack:random_mac");
    const wireless = workstations.filter((h) => h.wireless && h !== renamed);
    const others = free.filter((h) => h !== renamed);
    const device = r.pick(wireless.length > 0 ? wireless : others.length > 0 ? others : company.hosts);
    const taken = new Set([...company.hosts.map((h) => h.mac), ...world.agents.map((a) => a.mac), ...world.gateways.map((g) => g.mac)]);
    const macs: Record<string, string> = {};
    for (let n = 0; n < p.days; n++) macs[dayOf(n)] = localMac(r, taken);
    const detail: Record<string, Json> = { layout: "stack", sources: ["wazuh-archive"], host: device.name, ip: device.ip, base_mac: device.mac, macs, tables: [ARCHIVE], decoder: "unifi-cef", fields: [...CLIENT_MACS] };
    const count = counter(detail, "changed");
    record.push({ rule: "random_mac", declared: false, table: ARCHIVE, detail });
    transforms.push({
      name: "mess:random_mac",
      apply: (t, n, rows) => {
        if (t.name !== ARCHIVE) return rows;
        let changed = 0;
        const out = rows.map((row) => {
          if (!isUnifi(row) || !String(row.full_log).includes(device.mac)) return row;
          const mac = macs[timeOfRow(row).slice(0, 10)] ?? macs[dayOf(n)]!;
          const next = changeUnifi(row, CLIENT_MACS, (_k, v) => (v === device.mac ? mac : v));
          if (next !== row) changed++;
          return next;
        });
        count(t.name, dayOf(n), changed);
        return out;
      },
    });
  }

  // dns_guest: Zeek's DNS log is complete for the corporate networks and partial for the guest ones (the catalogue's
  // inventories say so). Each guest row's fate is drawn from a stream of its own, so one row added to a day moves no other's.
  {
    const octets = (ip: string): number[] => { const parts = ip.split("."); return parts.map(Number); };
    const guestNets = company.sites.map((s) => octets(internalAddress(s, "guest", 1)));
    const isGuest = (ip: string): boolean => {
      const o = octets(ip);
      return o.length === 4 && guestNets.some((g) => o[0] === g[0] && o[1] === g[1] && o[2]! >= g[2]!);
    };
    const detail: Record<string, Json> = { layout: "stack", sources: ["ocsf", "wazuh-archive"], note: null, declared_by: ["zeek-dns-corp", "zeek-dns-guest"], decoder: "zeek-dns", dropped_share: GUEST_DROP };
    const seen = counter(detail, "guest_rows");
    const count = counter(detail, "dropped");
    record.push({ rule: "dns_guest", declared: true, table: ARCHIVE, detail });
    transforms.push({
      name: "mess:dns_guest",
      apply: (t: TableSpec, n, rows) => {
        if (t.name !== ARCHIVE) return rows;
        let guest = 0;
        const kept = rows.filter((row) => {
          if (row.decoder_name !== "zeek-dns") return true;
          const src = (JSON.parse(String(row.data_json)) as { srcip?: Json }).srcip;
          if (typeof src !== "string" || !isGuest(src)) return true;
          guest++;
          if (keep("dns_guest", t, row)) return true;
          return !stream(seed, `mess:stack:dns_guest:${canonical(row as Record<string, Json>)}`).chance(GUEST_DROP);
        });
        seen(t.name, dayOf(n), guest);
        count(t.name, dayOf(n), rows.length - kept.length);
        return kept;
      },
    });
  }

  // duplicate: the first site's sensor re-sent its buffer of four hours of one day; each copy differs only in ingested_at.
  {
    const r = stream(seed, "mess:stack:duplicate");
    const day = r.int(0, p.days - 1);
    const fromMs = dayStart(p, day) + r.int(8, 16) * HOUR;
    const from = iso(fromMs), to = iso(fromMs + 4 * HOUR);
    const sensor = world.sensors[0]!.name;
    const id = "sensor-resend-duplicates";
    // OCSF maps the archive's rows, the copies too, so the window is declared on OCSF as well, from the same drawn window.
    notes.push(
      { source: "wazuh-archive", id, text: `${sensor} sent every row between the two times twice; a copy differs only in ingested_at, so count rows distinct without ingested_at there.`, from, to, kind: "duplicate" },
      { source: "ocsf", id: `ocsf-${id}`, text: `Activity mapped from ${sensor}'s rows between the two times is there twice; a copy differs only in ingested_at, so count rows distinct without it.`, from, to, kind: "duplicate" },
    );
    const detail: Record<string, Json> = { layout: "stack", sources: ["ocsf", "wazuh-archive"], note: id, notes: [`ocsf-${id}`, id], from, to, sensor, minutes_later: RESEND_MS / MINUTE };
    const count = counter(detail, "doubled");
    record.push({ rule: "duplicate", declared: true, table: ARCHIVE, detail });
    transforms.push({
      name: "mess:duplicate",
      apply: (t, n, rows) => {
        if (t.name !== ARCHIVE || n !== day) return rows;
        const twice = rows.filter((row) => row.agent_name === sensor && timeOfRow(row) >= from && timeOfRow(row) < to);
        count(t.name, dayOf(n), twice.length);
        return [...rows, ...twice.map((row) => ({ ...row, ingested_at: iso(Date.parse(String(row.ingested_at)) + RESEND_MS) }))];
      },
    });
  }

  return { transforms, notes, record };
}
