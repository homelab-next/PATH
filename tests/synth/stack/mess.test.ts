// SPDX-License-Identifier: Apache-2.0
// The stack mess on a TINY stack lake: a sensor outage, the last site's sensor never connected, UniFi's clock seven
// minutes ahead, a renamed workstation, a randomising wireless client, partial guest DNS and a re-sent sensor buffer.
// The rules change the archive (and the agent list for the rename) only; the derived tables follow. Everything here is
// synthetic: the company, its hosts, its computed addresses.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, type Json } from "../../../src/base/canonical";
import { internalAddress, makeCompany, type Company } from "../../../src/synth/company";
import { buildLake } from "../../../src/synth/lake";
import { makeMess, type DropRule, type Mess, type MessNote, type MessRecord } from "../../../src/synth/mess";
import { dayStart, iso, TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { stream } from "../../../src/synth/rng";
import { tablesOf, type Row, type TableSpec } from "../../../src/synth/tables";
import { renderKind } from "../../../src/synth/stack/kinds";
import { stackWorld, type StackWorld } from "../../../src/synth/stack/world";

const P: SynthParams = { ...TINY_PARAMS, layout: "stack" };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SENSOR_DECODERS = ["zeek-conn", "zeek-dns", "json"];

let dir: string;
let company: Company;
let world: StackWorld;
let bare: Mess;
let mess: Mess;
let plain: Database;
let messy: Database;
const kept = new Map<DropRule, Set<string>>();

type R = Record<string, unknown>;
const all = (db: Database, sql: string, ...args: (string | number)[]): R[] => db.query(sql).all(...args) as R[];
const count = (db: Database, sql: string, ...args: (string | number)[]): number => Number(all(db, sql, ...args)[0]!.n);
const key = (row: R): string => canonical(row as Record<string, Json>);
const archive = (): TableSpec => tablesOf("stack").find((t) => t.name === "wazuh_events")!;
const agentsTable = (): TableSpec => tablesOf("stack").find((t) => t.name === "wazuh_agents")!;
const sensorNames = (): string => world.sensors.map((s) => `'${s.name}'`).join(", ");
const SENSOR_ROW = (): string => `decoder_name IN ('zeek-conn', 'zeek-dns', 'json') AND agent_name IN (${sensorNames()})`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pivot-stack-mess-"));
  company = makeCompany(P);
  world = stackWorld(company);
  bare = makeMess(company);
  plain = new Database(buildLake(join(dir, "plain.sqlite"), company).file, { readonly: true });
  // the fixture keep: one row each drop rule would take, chosen from the plain lake
  const gap = bare.notes.find((n) => n.id === "sensor-gap")!;
  const last = world.sensors[world.sensors.length - 1]!.name;
  // a row only the gap takes: not one of the last site's, which the coverage rule takes as well
  const inGap = all(plain, `SELECT * FROM wazuh_events WHERE ${SENSOR_ROW()} AND agent_name <> ? AND event_timestamp >= ? AND event_timestamp < ? ORDER BY rowid`, last, gap.from!, gap.to!);
  // a connection row (not a DNS one), so the one kept shows in OCSF network activity only
  const ofLast = all(plain, `SELECT * FROM wazuh_events WHERE agent_name = ? AND ${SENSOR_ROW()} AND decoder_name <> 'zeek-dns' ORDER BY rowid`, last);
  kept.set("gap", new Set(inGap.slice(0, 1).map(key)));
  kept.set("coverage", new Set(ofLast.slice(0, 1).map(key)));
  mess = makeMess(company, { keep: (rule, t, row) => t.name === "wazuh_events" && (kept.get(rule)?.has(key(row)) ?? false) });
  messy = new Database(buildLake(join(dir, "messy.sqlite"), company, { transforms: mess.transforms }).file, { readonly: true });
}, 120_000);
afterAll(() => {
  plain?.close();
  messy?.close();
  rmSync(dir, { recursive: true, force: true });
});

const note = (id: string): MessNote => {
  const n = mess.notes.find((x) => x.id === id);
  expect(n).toBeDefined();
  return n!;
};
const rule = (name: string): MessRecord => {
  const r = mess.record.find((x) => x.rule === name);
  expect(r).toBeDefined();
  return r!;
};
const transform = (m: Mess, name: string): Mess["transforms"][number] => m.transforms.find((t) => t.name === name)!;
/** The value of one CEF extension in a line, or undefined. */
const ext = (text: string, k: string): string | undefined => new RegExp(`(?:^|[ |])${k}=(\\S*)`).exec(text)?.[1];
/** Every string leaf of a JSON value. */
const leaves = (v: Json): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(leaves) : v !== null && typeof v === "object" ? Object.values(v).flatMap(leaves) : []);
const ctx = (name: string) => ({ world, company, rng: stream(P.seed, `test:${name}`) });

test("the seven rules in today's order, each recorded with layout stack and the sources it touches", () => {
  expect(mess.record.map((r) => r.rule)).toEqual(["gap", "coverage", "skew", "rename", "random_mac", "dns_guest", "duplicate"]);
  for (const r of mess.record) expect(r.detail.layout).toBe("stack");
  const sources = Object.fromEntries(mess.record.map((r) => [r.rule, r.detail.sources]));
  expect(sources).toEqual({
    gap: ["ocsf", "wazuh-archive"], coverage: ["ocsf", "wazuh-archive"], skew: ["wazuh-archive"], rename: ["wazuh-agents"],
    random_mac: ["wazuh-archive"], dns_guest: ["ocsf", "wazuh-archive"], duplicate: ["ocsf", "wazuh-archive"],
  });
  expect(Object.fromEntries(mess.record.map((r) => [r.rule, r.declared]))).toEqual({ gap: true, coverage: true, skew: true, rename: false, random_mac: false, dns_guest: true, duplicate: true });
  expect(rule("dns_guest").detail.declared_by).toEqual(["zeek-dns-corp", "zeek-dns-guest"]);
});

test("the notes are on the archive and OCSF, with their kinds; the skew's amount is 7 minutes; the duplicate's says ingested_at", () => {
  const brief = mess.notes.map((n) => [n.source, n.id, n.kind]);
  expect(brief).toEqual([
    ["wazuh-archive", "sensor-gap", "gap"], ["ocsf", "ocsf-sensor-gap", "gap"],
    ["wazuh-archive", "sensor-site-coverage", "coverage"], ["ocsf", "ocsf-sensor-site-coverage", "coverage"],
    ["wazuh-archive", "unifi-clock-skew", "skew"],
    ["wazuh-archive", "sensor-resend-duplicates", "duplicate"], ["ocsf", "ocsf-sensor-resend-duplicates", "duplicate"],
  ]);
  expect(note("unifi-clock-skew")).toMatchObject({ amount: 7, unit: "minutes", from: null, to: null });
  expect(note("ocsf-sensor-gap")).toMatchObject({ from: note("sensor-gap").from, to: note("sensor-gap").to });
  // the gap's amount is its drawn window, in hours when whole (else minutes), on both notes
  for (const id of ["sensor-gap", "ocsf-sensor-gap"]) {
    const g = note(id);
    const ms = Date.parse(g.to!) - Date.parse(g.from!);
    expect(g).toMatchObject(ms % HOUR === 0 ? { amount: ms / HOUR, unit: "hours" } : { amount: Math.round(ms / MINUTE), unit: "minutes" });
    expect(g).toMatchObject({ amount: 6, unit: "hours" });
  }
  expect(note("sensor-resend-duplicates").text).toContain("ingested_at");
  for (const n of mess.notes) {
    expect(n.text.length).toBeLessThanOrEqual(200);
    expect(n.text).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  }
});

test("the mess is a pure function of the company, and a generic company's mess is today's", () => {
  expect(JSON.stringify(makeMess(company))).toBe(JSON.stringify(bare));
  const generic = makeMess(makeCompany(TINY_PARAMS));
  expect(generic.notes.map((n) => n.id)).toEqual(["proxy-gap", "flows-site-coverage", "wifi-clock-skew", "dns-duplicates"]);
  for (const r of generic.record) expect(r.detail.layout).toBeUndefined();
  for (const r of bare.record) expect(r.detail.layout).toBe("stack");
});

test("gap: six hours of one day in the middle third with no Zeek or Suricata row from any sensor, but the kept one; other decoders untouched; OCSF follows", () => {
  const n = note("sensor-gap");
  expect(Date.parse(n.to!) - Date.parse(n.from!)).toBe(6 * HOUR);
  const day = Math.floor((Date.parse(n.from!) - dayStart(P, 0)) / (24 * HOUR));
  expect(day).toBeGreaterThanOrEqual(Math.floor(P.days / 3));
  expect(day).toBeLessThan(Math.ceil((2 * P.days) / 3));
  const inside = `SELECT count(*) AS n FROM wazuh_events WHERE ${SENSOR_ROW()} AND event_timestamp >= ? AND event_timestamp < ?`;
  expect(count(plain, inside, n.from!, n.to!)).toBeGreaterThan(1);
  expect(count(messy, inside, n.from!, n.to!)).toBe(kept.get("gap")!.size);
  expect(kept.get("gap")!.size).toBe(1);
  const keptRow = JSON.parse([...kept.get("gap")!][0]!) as R;
  expect(count(messy, "SELECT count(*) AS n FROM wazuh_events WHERE data_json = ? AND event_timestamp = ?", String(keptRow.data_json), String(keptRow.event_timestamp))).toBeGreaterThan(0);
  for (const dec of ["windows_eventchannel", "auditd", "unifi-cef", "sshd"]) {
    const q = "SELECT count(*) AS n FROM wazuh_events WHERE decoder_name = ? AND event_timestamp >= ? AND event_timestamp < ?";
    expect({ dec, n: count(messy, q, dec, n.from!, n.to!) }).toEqual({ dec, n: count(plain, q, dec, n.from!, n.to!) });
  }
  const ocsf = "SELECT count(*) AS n FROM ocsf_dns_activity WHERE time >= ? AND time < ?";
  const zeekDns = `SELECT count(*) AS n FROM wazuh_events WHERE decoder_name = 'zeek-dns' AND event_timestamp >= ? AND event_timestamp < ?`;
  expect(count(messy, ocsf, n.from!, n.to!)).toBe(count(messy, zeekDns, n.from!, n.to!));
  expect(rule("gap").detail).toMatchObject({ note: "sensor-gap", from: n.from, to: n.to });
});

test("coverage: no row of the last site's sensor, but the kept one, and no sensor row from its hosts; its agent never connected; OCSF follows", () => {
  const last = world.sensors[world.sensors.length - 1]!;
  expect(last.status).toBe("never_connected");
  const of = "SELECT count(*) AS n FROM wazuh_events WHERE agent_name = ?";
  expect(count(plain, of, last.name)).toBeGreaterThan(1);
  expect(kept.get("coverage")!.size).toBe(1);
  expect(count(messy, of, last.name)).toBe(1);
  const site = company.sites[company.sites.length - 1]!;
  const prefix = internalAddress(site, "corp", 1).split(".").slice(0, 2).join(".") + ".";
  const fromSite = `SELECT count(*) AS n FROM wazuh_events WHERE ${SENSOR_ROW()} AND (json_extract(data_json, '$.srcip') LIKE ? || '%' OR json_extract(data_json, '$.src_ip') LIKE ? || '%')`;
  expect(count(plain, fromSite, prefix, prefix)).toBeGreaterThan(1);
  expect(count(messy, fromSite, prefix, prefix)).toBe(1);
  expect(count(messy, "SELECT count(*) AS n FROM ocsf_network_activity WHERE agent_name = ?", last.name)).toBeLessThanOrEqual(1);
  expect(count(messy, "SELECT count(*) AS n FROM ocsf_dns_activity WHERE agent_name = ?", last.name)).toBe(0);
  expect(rule("coverage").detail).toMatchObject({ note: "sensor-site-coverage", site: site.id, sensor: last.name });
});

test("skew: every UniFi row's own times run 7 minutes ahead of event_timestamp, in full_log and data_json alike, and data_json stays canonical", () => {
  const plainRows = all(plain, "SELECT * FROM wazuh_events WHERE decoder_name = 'unifi-cef'");
  const rows = all(messy, "SELECT * FROM wazuh_events WHERE decoder_name = 'unifi-cef'");
  expect(rows.length).toBe(plainRows.length);
  expect(rows.length).toBeGreaterThan(0);
  for (const r of plainRows) expect(ext(String(r.full_log), "UNIFIutcTime")).toBe(String(r.event_timestamp));
  let flows = 0;
  for (const r of rows) {
    const ahead = iso(Date.parse(String(r.event_timestamp)) + 7 * MINUTE);
    const data = JSON.parse(String(r.data_json)) as Record<string, Json>;
    expect(canonical(data)).toBe(String(r.data_json));
    for (const text of [String(r.full_log), String(data.data)]) {
      expect(ext(text, "UNIFIutcTime")).toBe(ahead);
      if (ext(text, "UNIFIflowStartTime") !== undefined) {
        flows++;
        expect(ext(text, "UNIFIflowStartTime")).toBe(ahead);
        expect(ext(text, "UNIFIflowEndTime")).toBe(ahead);
      }
    }
  }
  expect(flows).toBeGreaterThan(0);
  expect(rule("skew").detail).toMatchObject({ note: "unifi-clock-skew", minutes: 7 });
});

test("rename: from the middle day the workstation's agent name, its computer and every JSON leaf naming it are the new name; the agent list has the new name only", () => {
  const d = rule("rename").detail as { old_name: string; new_name: string; from: string };
  const oldName = d.old_name, newName = d.new_name;
  expect(company.hosts.find((h) => h.name === oldName)!.role).toBe("workstation");
  expect(company.hosts.some((h) => h.name === newName)).toBe(false);
  expect(d.from).toBe(iso(dayStart(P, Math.floor(P.days / 2))).slice(0, 10));
  const fromTs = `${d.from}T00:00:00.000Z`;
  const after = "SELECT count(*) AS n FROM wazuh_events WHERE agent_name = ? AND event_timestamp >= ?";
  expect(count(plain, after, oldName, fromTs)).toBeGreaterThan(0);
  expect(count(messy, after, oldName, fromTs)).toBe(0);
  expect(count(messy, after, newName, fromTs)).toBe(count(plain, after, oldName, fromTs));
  const before = "SELECT count(*) AS n FROM wazuh_events WHERE agent_name = ? AND event_timestamp < ?";
  expect(count(messy, before, oldName, fromTs)).toBe(count(plain, before, oldName, fromTs));
  expect(count(messy, before, newName, fromTs)).toBe(0);
  const forms = [oldName, oldName.toUpperCase(), `${oldName}.corp.example`];
  for (const r of all(messy, "SELECT * FROM wazuh_events WHERE event_timestamp >= ? AND (data_json LIKE ? OR full_log LIKE ?)", fromTs, `%${oldName}%`, `%${oldName}%`)) {
    for (const leaf of leaves(JSON.parse(String(r.data_json)) as Json)) expect(forms).not.toContain(leaf);
    expect(ext(String(r.full_log), "UNIFIsrcClientHostname")).not.toBe(oldName);
    expect(ext(String(r.full_log), "UNIFIclientHostname")).not.toBe(oldName);
  }
  for (const r of all(messy, "SELECT data_json FROM wazuh_events WHERE agent_name = ? AND decoder_name = 'windows_eventchannel'", newName)) {
    const data = JSON.parse(String(r.data_json)) as { win: { system: { computer: string } } };
    expect(data.win.system.computer).toBe(`${newName}.corp.example`);
    expect(canonical(data as unknown as Json)).toBe(String(r.data_json));
  }
  const agents = all(messy, "SELECT agent_name FROM wazuh_agents").map((r) => r.agent_name);
  expect(agents).toContain(newName);
  expect(agents).not.toContain(oldName);
  expect(count(messy, "SELECT count(*) AS n FROM wazuh_alerts WHERE agent_name = ? AND timestamp >= ?", oldName, fromTs)).toBe(0);
});

test("random_mac: the wireless workstation's UniFi client and block events show a new locally administered MAC each day", () => {
  const d = rule("random_mac").detail as { host: string; base_mac: string; macs: Record<string, string> };
  const host = company.hosts.find((h) => h.name === d.host)!;
  expect(host.wireless).toBe(true);
  expect(d.host).not.toBe((rule("rename").detail as { old_name: string }).old_name);
  const macs = Object.values(d.macs);
  expect(macs.length).toBe(P.days);
  expect(new Set(macs).size).toBe(P.days);
  const taken = new Set([...company.hosts.map((h) => h.mac), ...world.agents.map((a) => a.mac), ...world.gateways.map((g) => g.mac)]);
  for (const m of macs) {
    expect(m).toMatch(/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/);
    expect(parseInt(m.slice(0, 2), 16) & 3).toBe(2);
    expect(taken.has(m)).toBe(false);
  }
  // in the lake, every row that names the host carries the day's MAC
  for (const r of all(messy, "SELECT * FROM wazuh_events WHERE decoder_name = 'unifi-cef' AND (full_log LIKE ? OR full_log LIKE ?)", `%UNIFIclientHostname=${d.host} %`, `%UNIFIsrcClientHostname=${d.host} %`)) {
    const day = String(r.event_timestamp).slice(0, 10);
    const data = JSON.parse(String(r.data_json)) as { data: string };
    for (const text of [String(r.full_log), data.data]) expect(ext(text, "UNIFIclientMac") ?? ext(text, "UNIFIsrcClientMac")).toBe(d.macs[day]!);
  }
  // and on rendered rows of each day, whether or not TINY's background drew the host
  const t = transform(mess, "mess:random_mac");
  for (let n = 0; n < P.days; n++) {
    const at = dayStart(P, n) + 9 * HOUR;
    const gw = world.gateways.find((g) => g.site === host.site)!.name;
    const rows = [
      ...renderKind("unifi.wifi_connected", at, gw, { client_host: host.name }, ctx(`wifi:${n}`)),
      ...renderKind("unifi.blocked", at, gw, { src_ip: host.ip, client_host: host.name, dst_ip: "203.0.113.9" }, ctx(`blocked:${n}`)),
    ];
    const out = t.apply(archive(), n, rows, company);
    const day = iso(dayStart(P, n)).slice(0, 10);
    expect(ext(String(out[0]!.full_log), "UNIFIclientMac")).toBe(d.macs[day]!);
    expect(ext(String(out[1]!.full_log), "UNIFIsrcClientMac")).toBe(d.macs[day]!);
    expect(ext((JSON.parse(String(out[0]!.data_json)) as { data: string }).data, "UNIFIclientMac")).toBe(d.macs[day]!);
    expect(canonical(JSON.parse(String(out[1]!.data_json)) as Json)).toBe(String(out[1]!.data_json));
    expect(ext(String(rows[0]!.full_log), "UNIFIclientMac")).toBe(d.base_mac);
  }
});

test("dns_guest: about 60 in 100 guest zeek-dns rows are not kept; corporate rows, Suricata's dns rows and a kept row are untouched; counts are set, not added", () => {
  const siteA = company.sites[0]!;
  const gw = world.gateways[0]!;
  const corpHost = company.hosts.find((h) => h.site === siteA.id)!;
  const rows: Row[] = [];
  for (let i = 0; i < 200; i++) {
    rows.push(...renderKind("sensor.dns", dayStart(P, 0) + i * MINUTE, gw.name, { src_ip: internalAddress(siteA, "guest", 1 + (i % 50)), dst_ip: gw.ip, query: `q${i}.example.net` }, ctx(`g:${i}`)));
  }
  for (let i = 0; i < 50; i++) {
    rows.push(...renderKind("sensor.dns", dayStart(P, 0) + i * MINUTE, gw.name, { src_ip: corpHost.ip, dst_ip: gw.ip, query: `c${i}.example.net` }, ctx(`c:${i}`)));
  }
  const keepOne = rows.find((r) => r.decoder_name === "zeek-dns")!;
  const m = makeMess(company, { keep: (rl, _t, row) => rl === "dns_guest" && key(row) === key(keepOne) });
  const t = transform(m, "mess:dns_guest");
  const out = t.apply(archive(), 0, rows, company);
  const zeekGuest = (xs: Row[]): Row[] => xs.filter((r) => r.decoder_name === "zeek-dns" && String(r.data_json).includes(`"srcip":"${internalAddress(siteA, "guest", 1).split(".").slice(0, 3).join(".")}.`));
  const before = zeekGuest(rows).length, after = zeekGuest(out).length;
  expect(before).toBe(200);
  expect(after / before).toBeGreaterThan(0.25);
  expect(after / before).toBeLessThan(0.55);
  expect(out.filter((r) => r.decoder_name === "json").length).toBe(250);
  expect(out.filter((r) => r.decoder_name === "zeek-dns").length - after).toBe(50);
  expect(out.some((r) => key(r) === key(keepOne))).toBe(true);
  // the same day applied again records the same, and a second application of the output drops more but sets the count
  t.apply(archive(), 0, rows, company);
  const detail = m.record.find((r) => r.rule === "dns_guest")!.detail as { dropped: Record<string, Record<string, number>>; guest_rows: Record<string, Record<string, number>> };
  const day = iso(dayStart(P, 0)).slice(0, 10);
  expect(detail.dropped.wazuh_events![day]).toBe(before - after);
  expect(detail.guest_rows.wazuh_events![day]).toBe(200);
  // in the lake, never more guest rows than without the mess
  const guest = (db: Database): number => count(db, "SELECT count(*) AS n FROM wazuh_events WHERE decoder_name = 'zeek-dns' AND json_extract(data_json, '$.srcip') LIKE ?",
    `${internalAddress(siteA, "guest", 1).split(".").slice(0, 2).join(".")}.%`);
  expect(guest(messy)).toBeLessThanOrEqual(guest(plain));
});

test("duplicate: every archive row of the first site's sensor in a 4-hour window written twice, the copy 20 minutes later in ingested_at only", () => {
  const n = note("sensor-resend-duplicates");
  expect(Date.parse(n.to!) - Date.parse(n.from!)).toBe(4 * HOUR);
  const sensor = world.sensors[0]!.name;
  const q = "SELECT * FROM wazuh_events WHERE agent_name = ? AND event_timestamp >= ? AND event_timestamp < ? ORDER BY rowid";
  const once = all(plain, q, sensor, n.from!, n.to!);
  const twice = all(messy, q, sensor, n.from!, n.to!);
  const gap = note("sensor-gap");
  const overlapsGap = n.from! < gap.to! && n.to! > gap.from!;
  if (!overlapsGap) {
    expect(once.length).toBeGreaterThan(0);
    expect(twice.length).toBe(2 * once.length);
  }
  const groups = new Map<string, R[]>();
  for (const r of twice) {
    const { ingested_at: _i, ...rest } = r;
    const k = key(rest);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  for (const g of groups.values()) {
    expect(g.length).toBe(2);
    const ts = g.map((r) => Date.parse(String(r.ingested_at))).sort((a, b) => a - b);
    expect(ts[1]! - ts[0]!).toBe(20 * MINUTE);
  }
  const outside = "SELECT count(*) AS n FROM wazuh_events WHERE agent_name = ? AND (event_timestamp < ? OR event_timestamp >= ?)";
  expect(count(messy, outside, sensor, n.from!, n.to!)).toBeLessThanOrEqual(count(plain, outside, sensor, n.from!, n.to!));
  expect(rule("duplicate").detail).toMatchObject({ note: "sensor-resend-duplicates", notes: ["ocsf-sensor-resend-duplicates", "sensor-resend-duplicates"], from: n.from, to: n.to, sensor });
  expect(note("ocsf-sensor-resend-duplicates")).toMatchObject({ from: n.from, to: n.to, kind: "duplicate" });
});

test("no rule changes a derived table or a plain-row table; the rename alone touches the agent list", () => {
  const sample: Row[] = [{ x: 1 }];
  for (const t of tablesOf("stack")) {
    if (t.name === "wazuh_events") continue;
    for (const x of mess.transforms) {
      if (t.name === "wazuh_agents" && x.name === "mess:rename") continue;
      for (let n = 0; n < P.days; n++) expect({ t: t.name, x: x.name, same: x.apply(t, n, sample, company) === sample }).toEqual({ t: t.name, x: x.name, same: true });
    }
  }
  const d = rule("rename").detail as { old_name: string; new_name: string };
  const rows = all(plain, "SELECT * FROM wazuh_agents") as Row[];
  const out = transform(mess, "mess:rename").apply(agentsTable(), 0, rows, company);
  expect(out.map((r) => r.agent_name)).toContain(d.new_name);
  expect(out.map((r) => r.agent_name)).not.toContain(d.old_name);
});
