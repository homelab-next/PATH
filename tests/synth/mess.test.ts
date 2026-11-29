// SPDX-License-Identifier: Apache-2.0
// The mess: seven kinds of real-world untidiness laid over the synthetic lake, four declared as quality notes.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, type Json } from "../../src/base/canonical";
import { makeCompany, type Company } from "../../src/synth/company";
import { buildLake } from "../../src/synth/lake";
import { noiseRows } from "../../src/synth/noise";
import { makeMess, type Mess, type MessNote, type MessRecord } from "../../src/synth/mess";
import { dayStart, DEFAULT_PARAMS, iso, TINY_PARAMS } from "../../src/synth/params";
import { rowBytes, TABLES } from "../../src/synth/tables";
import { parseStoryline, placeStorylines, type Placed } from "../../src/synth/storyline";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let dir: string;
let company: Company;
let mess: Mess;
let plain: Database;
let messy: Database;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pivot-mess-"));
  company = makeCompany(TINY_PARAMS);
  mess = makeMess(company);
  plain = new Database(buildLake(join(dir, "plain.sqlite"), company).file, { readonly: true });
  messy = new Database(buildLake(join(dir, "messy.sqlite"), company, { transforms: mess.transforms }).file, { readonly: true });
});
afterAll(() => {
  plain?.close();
  messy?.close();
  rmSync(dir, { recursive: true, force: true });
});

type R = Record<string, unknown>;
const all = (db: Database, sql: string, ...args: (string | number)[]): R[] => db.query(sql).all(...args) as R[];
const count = (db: Database, sql: string, ...args: (string | number)[]): number => Number(all(db, sql, ...args)[0]!.n);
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
const days = Array.from({ length: TINY_PARAMS.days }, (_, n) => iso(dayStart(TINY_PARAMS, n)).slice(0, 10));
const sorted = (xs: string[]): string[] => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

test("the proxy gap holds no row and the note's from and to are its ends", () => {
  const n = note("proxy-gap");
  expect(n.source).toBe("proxy");
  expect(n.from).not.toBeNull();
  expect(n.to).not.toBeNull();
  expect(Date.parse(n.to!) - Date.parse(n.from!)).toBe(6 * HOUR);
  const day = days.indexOf(n.from!.slice(0, 10));
  expect(day).toBeGreaterThanOrEqual(Math.floor(TINY_PARAMS.days / 3));
  expect(day).toBeLessThan(Math.ceil((2 * TINY_PARAMS.days) / 3));
  const inside = "SELECT count(*) AS n FROM proxy WHERE ts >= ? AND ts < ?";
  expect(count(plain, inside, n.from!, n.to!)).toBeGreaterThan(0);
  expect(count(messy, inside, n.from!, n.to!)).toBe(0);
  const outside = "SELECT count(*) AS n FROM proxy WHERE ts < ? OR ts >= ?";
  expect(count(messy, outside, n.from!, n.to!)).toBe(count(plain, outside, n.from!, n.to!));
  expect(rule("gap").detail.from).toBe(n.from);
  expect(rule("gap").detail.to).toBe(n.to);
});

test("the dns window holds each row twice and nothing outside it is doubled", () => {
  const n = note("dns-duplicates");
  expect(n.source).toBe("dns");
  expect(Date.parse(n.to!) - Date.parse(n.from!)).toBe(4 * HOUR);
  const cols = "ts, client_ip, query, qtype, answer, network, site";
  const groups = all(messy, `SELECT ts, count(*) AS n FROM dns GROUP BY ${cols}`);
  const inside = groups.filter((g) => (g.ts as string) >= n.from! && (g.ts as string) < n.to!);
  const outside = groups.filter((g) => !((g.ts as string) >= n.from! && (g.ts as string) < n.to!));
  expect(inside.length).toBeGreaterThan(0);
  expect(inside.every((g) => g.n === 2)).toBe(true);
  expect(outside.every((g) => g.n === 1)).toBe(true);
  // the plain lake has no doubled row anywhere
  expect(all(plain, `SELECT count(*) AS n FROM dns GROUP BY ${cols}`).every((g) => g.n === 1)).toBe(true);
});

test("flows has no row of the last site, and every other table has rows of it", () => {
  const last = company.sites.at(-1)!.id;
  const n = note("flows-site-coverage");
  expect(n.source).toBe("flows");
  expect(n.from).toBeNull();
  expect(n.to).toBeNull();
  expect(n.text).toContain(last);
  expect(count(plain, "SELECT count(*) AS n FROM flows WHERE site = ?", last)).toBeGreaterThan(0);
  expect(count(messy, "SELECT count(*) AS n FROM flows WHERE site = ?", last)).toBe(0);
  expect(count(messy, "SELECT count(*) AS n FROM flows WHERE site <> ?", last)).toBe(count(plain, "SELECT count(*) AS n FROM flows WHERE site <> ?", last));
  const withSite = TABLES.filter((t) => t.name !== "flows" && t.columns.some((c) => c.name === "site"));
  expect(withSite.length).toBeGreaterThan(0);
  for (const t of withSite) expect(count(messy, `SELECT count(*) AS n FROM ${t.name} WHERE site = ?`, last)).toBeGreaterThan(0);
});

test("every wifi ts is seven minutes after the same row's ts in the lake without the mess", () => {
  const n = note("wifi-clock-skew");
  expect(n.source).toBe("wifi");
  expect(n.from).toBeNull();
  expect(n.to).toBeNull();
  const before = all(plain, "SELECT ts, ip, controller FROM wifi_events ORDER BY rowid");
  const after = all(messy, "SELECT ts, ip, controller FROM wifi_events ORDER BY rowid");
  expect(before.length).toBeGreaterThan(0);
  expect(after.length).toBe(before.length);
  const key = (r: R, shift: number): string => `${r.ip}|${r.controller}|${iso(Date.parse(r.ts as string) + shift)}`;
  expect(sorted(after.map((r) => key(r, 0)))).toEqual(sorted(before.map((r) => key(r, 7 * MINUTE))));
  for (const r of all(messy, "SELECT ts, dt FROM wifi_events")) expect(r.dt).toBe((r.ts as string).slice(0, 10));
});

test("the renamed host has one name before the middle day and the other from it, and assets holds only the new one", () => {
  const r = rule("rename");
  expect(r.declared).toBe(false);
  const { old_name, new_name, from } = r.detail as { old_name: string; new_name: string; from: string };
  expect(old_name).not.toBe(new_name);
  expect(company.hosts.some((h) => h.name === old_name && h.role === "workstation")).toBe(true);
  expect(company.hosts.some((h) => h.name === new_name)).toBe(false);
  expect(new_name).toMatch(/^ws-\d{4}$/);
  expect(from).toBe(days[Math.floor(TINY_PARAMS.days / 2)]);
  for (const [table, col] of [["process_start", "host"], ["dhcp_leases", "hostname"], ["vuln_findings", "host"]] as const) {
    expect(count(messy, `SELECT count(*) AS n FROM ${table} WHERE ${col} = ? AND dt >= ?`, old_name, from)).toBe(0);
    expect(count(messy, `SELECT count(*) AS n FROM ${table} WHERE ${col} = ? AND dt < ?`, new_name, from)).toBe(0);
    expect(count(messy, `SELECT count(*) AS n FROM ${table} WHERE ${col} = ? AND dt < ?`, old_name, from))
      .toBe(count(plain, `SELECT count(*) AS n FROM ${table} WHERE ${col} = ? AND dt < ?`, old_name, from));
    expect(count(messy, `SELECT count(*) AS n FROM ${table} WHERE ${col} = ? AND dt >= ?`, new_name, from))
      .toBe(count(plain, `SELECT count(*) AS n FROM ${table} WHERE ${col} = ? AND dt >= ?`, old_name, from));
  }
  expect(count(messy, "SELECT count(*) AS n FROM process_start WHERE host = ?", old_name)).toBeGreaterThan(0);
  expect(count(messy, "SELECT count(*) AS n FROM process_start WHERE host = ?", new_name)).toBeGreaterThan(0);
  expect(count(messy, "SELECT count(*) AS n FROM assets WHERE host = ?", new_name)).toBe(1);
  expect(count(messy, "SELECT count(*) AS n FROM assets WHERE host = ?", old_name)).toBe(0);
});

test("the device with the randomised MAC has as many MACs in dhcp_leases as days it was seen, each locally administered", () => {
  const r = rule("random_mac");
  expect(r.declared).toBe(false);
  const { host, base_mac, macs } = r.detail as { host: string; base_mac: string; macs: Record<string, string> };
  const h = company.hosts.find((x) => x.name === host)!;
  expect(h.role).toBe("workstation");
  expect(h.wireless).toBe(true);
  expect(base_mac).toBe(h.mac);
  expect(host).not.toBe((rule("rename").detail as { old_name: string }).old_name);
  const leases = all(messy, "SELECT dt, mac FROM dhcp_leases WHERE hostname = ?", host);
  const seen = new Set(leases.map((l) => l.dt as string));
  const distinct = new Set(leases.map((l) => l.mac as string));
  expect(seen.size).toBeGreaterThan(1);
  expect(distinct.size).toBe(seen.size);
  for (const l of leases) {
    const mac = l.mac as string;
    expect(mac).toBe(macs[l.dt as string]!);
    expect(mac).not.toBe(h.mac);
    expect(mac).toMatch(/^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/);
    const first = Number.parseInt(mac.slice(0, 2), 16);
    expect(first & 2).toBe(2); // locally administered
    expect(first & 1).toBe(0); // unicast
  }
  expect(count(messy, "SELECT count(*) AS n FROM dhcp_leases WHERE mac = ?", h.mac)).toBe(0);
  // the WiFi controller sees the day's MAC too, never the device's own
  for (const w of all(messy, "SELECT dt, message FROM wifi_events WHERE ip = ?", h.ip)) {
    expect(w.message as string).toContain(macs[w.dt as string]!.slice(-5));
  }
});

test("guest dns rows are about two in five of what they were, and corp rows are all there", () => {
  const n = note("dns-duplicates");
  const outside = (net: string): string => `SELECT count(*) AS n FROM dns WHERE network = '${net}' AND (ts < ? OR ts >= ?)`;
  const insideDistinct = (net: string): string =>
    `SELECT count(*) AS n FROM (SELECT DISTINCT ts, client_ip, query, qtype, answer, network, site FROM dns WHERE network = '${net}' AND ts >= ? AND ts < ?)`;
  const guestBefore = count(plain, "SELECT count(*) AS n FROM dns WHERE network = 'guest'");
  const guestAfter = count(messy, outside("guest"), n.from!, n.to!) + count(messy, insideDistinct("guest"), n.from!, n.to!);
  expect(guestBefore).toBeGreaterThan(20);
  expect(guestAfter / guestBefore).toBeGreaterThan(0.2);
  expect(guestAfter / guestBefore).toBeLessThan(0.6);
  expect(count(messy, outside("corp"), n.from!, n.to!)).toBe(count(plain, outside("corp"), n.from!, n.to!));
  expect(count(messy, insideDistinct("corp"), n.from!, n.to!)).toBe(count(plain, insideDistinct("corp"), n.from!, n.to!));
  const r = rule("dns_guest");
  expect(mess.notes.some((x) => x.id === r.detail.note)).toBe(false);
});

test("makeMess is the same for the same company; four rules have a note and three have none; the record names all seven", () => {
  const a = makeMess(makeCompany(TINY_PARAMS));
  const b = makeMess(makeCompany(TINY_PARAMS));
  const plainOf = (m: Mess): Json => ({ notes: m.notes as unknown as Json, record: m.record as unknown as Json });
  expect(canonical(plainOf(a))).toBe(canonical(plainOf(b)));
  expect(a.transforms.map((t) => t.name)).toEqual(b.transforms.map((t) => t.name));
  expect(sorted(a.record.map((r) => r.rule))).toEqual(sorted(["gap", "duplicate", "coverage", "skew", "rename", "random_mac", "dns_guest"]));
  expect(sorted(a.notes.map((x) => x.id))).toEqual(["dns-duplicates", "flows-site-coverage", "proxy-gap", "wifi-clock-skew"]);
  const noted = a.record.filter((r) => typeof r.detail.note === "string").map((r) => r.rule);
  expect(sorted(noted)).toEqual(sorted(["gap", "duplicate", "coverage", "skew"]));
  for (const r of a.record) {
    if (typeof r.detail.note === "string") expect(a.notes.some((x) => x.id === r.detail.note)).toBe(true);
  }
  expect(a.record.filter((r) => !r.declared).map((r) => r.rule).sort()).toEqual(["random_mac", "rename"]);
  for (const x of a.notes) expect(x.text.length).toBeGreaterThan(20);
  const other = makeMess(makeCompany({ ...TINY_PARAMS, seed: 16 }));
  expect(canonical(plainOf(other))).not.toBe(canonical(plainOf(a)));
});

test("the partitions' rows and bytes are the rows that are there after the mess", () => {
  const parts = all(messy, "SELECT tbl, dt, rows, bytes FROM _lake_partitions");
  for (const t of TABLES) {
    const mine = parts.filter((p) => p.tbl === t.name);
    if (t.partitioned) {
      const counted = all(messy, `SELECT dt, count(*) AS n FROM ${t.name} GROUP BY dt`);
      for (const c of counted) {
        const p = mine.find((x) => x.dt === c.dt);
        expect(p).toBeDefined();
        expect(p!.rows).toBe(c.n);
      }
      expect(mine.reduce((s, p) => s + Number(p.rows), 0)).toBe(count(messy, `SELECT count(*) AS n FROM ${t.name}`));
    } else {
      expect(mine.map((p) => p.dt)).toEqual([""]);
      expect(mine[0]!.rows).toBe(count(messy, `SELECT count(*) AS n FROM ${t.name}`));
    }
    for (const p of mine) expect(p.bytes).toBe(Number(p.rows) * rowBytes(t) * TINY_PARAMS.scale);
  }
  const gapDay = note("proxy-gap").from!.slice(0, 10);
  const rowsOf = (db: Database, tbl: string, dt: string): number => Number(all(db, "SELECT rows FROM _lake_partitions WHERE tbl = ? AND dt = ?", tbl, dt)[0]!.rows);
  expect(rowsOf(messy, "proxy", gapDay)).toBeLessThan(rowsOf(plain, "proxy", gapDay));
  const dupDay = note("dns-duplicates").from!.slice(0, 10);
  expect(rowsOf(messy, "dns", dupDay)).toBe(count(messy, "SELECT count(*) AS n FROM dns WHERE dt = ?", dupDay));
});

/** A storyline that writes rows the three drop rules would take: proxy all period, flows of the last site, guest dns. */
function exposed(id: string, mess: string[] | null): string {
  const last = TINY_PARAMS.sites - 1;
  return JSON.stringify({
    kind: "storyline", id, title: `A synthetic storyline in the way of the mess (${id})`, malicious: false, case_type: "fixture", span_days: TINY_PARAMS.days,
    start: { earliest: 0, latest: 0, hour: 0 },
    ...(mess === null ? {} : { mess }),
    cast: {
      far: { pick: "host", where: { site: `site-${String.fromCharCode(97 + last)}` } },
      guest: { pick: "new_device" },
      out: { pick: "external_address" },
    },
    events: [
      { table: "proxy", at: "+00:00:30", repeat: { count: 190, every_s: 1800 }, row: { client_ip: "{{far.ip}}", user: "{{far.owner}}", method: "GET", url: `https://{{out.domain}}/${id}`, domain: "{{out.domain}}", status: 200, bytes_out: 777, bytes_in: 7 } },
      { table: "flows", at: "+00:01:00", repeat: { count: 40, every_s: 3600 }, row: { src_ip: "{{far.ip}}", dst_ip: "{{out.address}}", dst_port: 443, proto: "tcp", bytes: 4242, packets: 4, action: "allow" } },
      { table: "dns", at: "+00:02:00", repeat: { count: 40, every_s: 3600 }, row: { client_ip: "{{guest.ip}}", query: `${id}.{{out.domain}}`, qtype: "A", answer: "{{out.address}}" } },
    ],
    task: { title: "t", question: "What is {{far.name}}?", starting: [{ type: "host", value: "{{far.name}}" }], window: { before_days: 0, after_days: 0 }, want: "host", seed_route: ["host_to_asset"] },
    truth: { summary: "s", entities: [], findings: [{ claim: "c", likelihood: "likely", confidence: "low" }] },
  });
}

test("a storyline's rows survive the gap, the coverage and the guest dns rules, unless its manifest names the rule under mess", () => {
  const kept = parseStoryline(exposed("story-kept", null));
  const named = parseStoryline(exposed("story-named", ["gap", "coverage", "dns_guest"]));
  expect(kept.mess).toEqual([]);
  expect(named.mess).toEqual(["gap", "coverage", "dns_guest"]);
  expect(() => parseStoryline(exposed("story-bad", ["skew"]))).toThrow("storyline story-bad: mess names skew, which is not a rule that drops rows (gap, coverage, dns_guest)");
  const placed = placeStorylines([kept, named], company);
  expect(placed.left_out).toEqual([]);
  const m = makeMess(company, { keep: placed.keep });
  const file = buildLake(join(dir, "stories.sqlite"), company, { sources: [placed.source], transforms: m.transforms }).file;
  const db = new Database(file, { readonly: true });
  try {
    const n = (sql: string, ...args: string[]): number => count(db, sql, ...args);
    const gap = note("proxy-gap");
    // the gap's six hours hold the kept storyline's proxy rows, and none of the one that named the rule
    expect(n("SELECT count(*) AS n FROM proxy WHERE url LIKE '%/story-kept' AND ts >= ? AND ts < ?", gap.from!, gap.to!)).toBe(12);
    expect(n("SELECT count(*) AS n FROM proxy WHERE url LIKE '%/story-named' AND ts >= ? AND ts < ?", gap.from!, gap.to!)).toBe(0);
    expect(n("SELECT count(*) AS n FROM proxy WHERE url LIKE '%/story-kept'")).toBe(190);
    expect(n("SELECT count(*) AS n FROM proxy WHERE url LIKE '%/story-named'")).toBe(190 - 12);
    // the last site's flows are not collected, but the kept storyline's are there
    const far = (pl: Placed): string => pl.cast.far![0]!.ip!;
    const [pk, pn] = placed.placed;
    expect(n("SELECT count(*) AS n FROM flows WHERE src_ip = ? AND bytes = 4242", far(pk!))).toBe(40);
    expect(n("SELECT count(*) AS n FROM flows WHERE src_ip = ? AND bytes = 4242", far(pn!))).toBe(0);
    // guest dns is partial, but not for the kept storyline's rows
    expect(n("SELECT count(DISTINCT ts) AS n FROM dns WHERE query LIKE 'story-kept.%'")).toBe(40);
    expect(n("SELECT count(DISTINCT ts) AS n FROM dns WHERE query LIKE 'story-named.%'")).toBeLessThan(40);
    // no noise row is kept by it: the rules took as many of the noise's rows as they take with no storyline
    const removed = (mm: Mess, r: string): number => Object.values(mm.record.find((x) => x.rule === r)!.detail.removed as Record<string, Record<string, number>>)
      .flatMap((d) => Object.values(d)).reduce((s, v) => s + v, 0);
    expect(removed(m, "gap")).toBe(removed(mess, "gap") + 12);
    expect(removed(m, "coverage")).toBe(removed(mess, "coverage") + 40);
  } finally {
    db.close();
  }
});

test("the renamed host and the device with the randomised MAC are never a host a storyline names", () => {
  const plainMess = makeMess(company);
  const detail = (mm: Mess, r: string): Record<string, Json> => mm.record.find((x) => x.rule === r)!.detail;
  const renamed = String(detail(plainMess, "rename").old_name);
  const randomised = String(detail(plainMess, "random_mac").host);
  const avoided = makeMess(company, { hosts: new Set([renamed, randomised]) });
  expect(String(detail(avoided, "rename").old_name)).not.toBe(renamed);
  expect(String(detail(avoided, "rename").old_name)).not.toBe(randomised);
  expect(String(detail(avoided, "random_mac").host)).not.toBe(randomised);
  expect(String(detail(avoided, "random_mac").host)).not.toBe(renamed);
  // placeStorylines names every company host its casts hold, as a host or as a user's workstation
  const placed = placeStorylines([parseStoryline(exposed("story-kept", null))], company);
  const far = placed.placed[0]!.cast.far![0]!.name!;
  expect(placed.hosts.has(far)).toBe(true);
  expect([...placed.hosts].every((h) => company.hosts.some((x) => x.name === h))).toBe(true);
  // with no hosts given, the mess is what it was
  expect(canonical(detail(makeMess(company, { hosts: new Set() }), "rename"))).toBe(canonical(detail(plainMess, "rename")));
});

test("the four notes say what kind of defect they declare, and the skew by how much; their text is as it was", () => {
  const kinds = Object.fromEntries(mess.notes.map((n) => [n.id, { kind: n.kind, amount: n.amount, unit: n.unit }]));
  expect(kinds).toEqual({
    "proxy-gap": { kind: "gap", amount: undefined, unit: undefined },
    "dns-duplicates": { kind: "duplicate", amount: undefined, unit: undefined },
    "flows-site-coverage": { kind: "coverage", amount: undefined, unit: undefined },
    "wifi-clock-skew": { kind: "skew", amount: 7, unit: "minutes" },
  });
  // a note states only the keys it has
  for (const n of mess.notes) expect(Object.keys(n)).toEqual(["source", "id", "text", "from", "to", "kind", ...(n.amount === undefined ? [] : ["amount", "unit"])]);
  expect(note("proxy-gap").text).toBe("No proxy log was kept between the two times: an empty answer there is a gap, not an absence.");
  expect(note("wifi-clock-skew").text).toBe("The WiFi controllers' clocks run seven minutes fast: take seven minutes off a WiFi time before lining it up with another source.");
});

/** A pivot's query from the synthetic catalogue, run on a lake with the window bound. */
function profile(db: Database, id: string, from: string, to: string): R[] {
  const doc = Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", "..", "synth", "catalogue", "pivots.yaml"), "utf8")) as { pivots: { id: string; query: string }[] };
  const q = doc.pivots.find((p) => p.id === id)!.query.replace("{window.from}", "$from").replace("{window.to}", "$to");
  return db.query(q).all({ $from: from, $to: to }) as R[];
}

test("the profile pivots see the declared defects of the messy lake, and nothing of them in the plain one", () => {
  const from = iso(dayStart(TINY_PARAMS, 0)), to = iso(dayStart(TINY_PARAMS, 7));
  const dup = note("dns-duplicates");
  const buckets = profile(messy, "dns_duplicate_keys", from, to);
  expect(buckets.length).toBeGreaterThan(0);
  expect(buckets.length).toBeLessThanOrEqual(500);
  // one row per hour that holds a duplicate group, each inside the duplicated window
  for (const b of buckets) {
    expect(Object.keys(b)).toEqual(["bucket", "dup_groups"]);
    expect({ bucket: b.bucket, inside: (b.bucket as string) >= dup.from!.slice(0, 13) && (b.bucket as string) < dup.to!.slice(0, 13), groups: (b.dup_groups as number) > 0 })
      .toEqual({ bucket: b.bucket, inside: true, groups: true });
  }
  expect(profile(plain, "dns_duplicate_keys", from, to)).toEqual([]);
  const gap = note("proxy-gap");
  const hours = new Set(profile(messy, "proxy_profile_hourly", from, to).map((r) => r.hour as string));
  for (let t = Date.parse(gap.from!); t < Date.parse(gap.to!); t += HOUR) expect(hours.has(iso(t).slice(0, 13))).toBe(false);
  expect(new Set(profile(plain, "proxy_profile_hourly", from, to).map((r) => r.hour as string)).has(gap.from!.slice(0, 13))).toBe(true);
  const last = company.sites[company.sites.length - 1]!.id;
  expect(profile(messy, "flows_site_daily", from, to).some((r) => r.site === last)).toBe(false);
  expect(profile(plain, "flows_site_daily", from, to).some((r) => r.site === last)).toBe(true);
});

test("at DEFAULT_PARAMS the dns duplicate profile gives one row per hour, and its hours are the whole duplicated window", () => {
  // Built in memory, not as a lake on disk: the dns table of the duplicated day only, its noise put through the mess's transforms in order.
  const big = makeCompany(DEFAULT_PARAMS);
  const bigMess = makeMess(big);
  const dup = bigMess.notes.find((n) => n.id === "dns-duplicates")!;
  const day = Math.floor((Date.parse(dup.from!) - dayStart(DEFAULT_PARAMS, 0)) / (24 * HOUR));
  const dns = TABLES.find((t) => t.name === "dns")!;
  let rows = noiseRows(dns, day, big);
  for (const x of bigMess.transforms) rows = x.apply(dns, day, rows, big);
  const db = new Database(":memory:");
  try {
    db.run(`create table dns (${dns.columns.map((c) => `"${c.name}" ${c.sql}`).join(", ")})`);
    const insert = db.prepare(`insert into dns values (${dns.columns.map(() => "?").join(", ")})`);
    db.transaction(() => { for (const r of rows) insert.run(...dns.columns.map((c) => (c.name === "dt" ? String(r.ts).slice(0, 10) : (r[c.name] ?? null)))); })();
    insert.finalize();
    // the 7-day window from the duplicated day, the source-health task's size
    const from = iso(dayStart(DEFAULT_PARAMS, day)), to = iso(dayStart(DEFAULT_PARAMS, day) + 7 * 24 * HOUR);
    const groups = count(db, "select count(*) as n from (select 1 from dns group by ts, client_ip, query, qtype, answer, network, site having count(*) > 1)");
    expect(groups).toBeGreaterThan(500);
    const buckets = profile(db, "dns_duplicate_keys", from, to);
    expect(buckets.length).toBeLessThanOrEqual(500);
    const hours: string[] = [];
    for (let t = Date.parse(dup.from!); t < Date.parse(dup.to!); t += HOUR) hours.push(iso(t).slice(0, 13));
    expect(hours.length).toBe(4);
    expect(buckets.filter((b) => (b.dup_groups as number) > 0).map((b) => b.bucket)).toEqual(hours);
    // every duplicate group is counted, none lost to the row limit
    expect(buckets.reduce((s, b) => s + (b.dup_groups as number), 0)).toBe(groups);
  } finally {
    db.close();
  }
});
