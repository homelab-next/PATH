// SPDX-License-Identifier: Apache-2.0
// The stack layout's background on a TINY stack lake: every noise kind each day, the derived tables following the
// archive row for row, the plain-row sources, the agent list, the size bounds and determinism.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, type Json } from "../../../src/base/canonical";
import { makeCompany, type Company } from "../../../src/synth/company";
import { buildLake, type LakeBuild } from "../../../src/synth/lake";
import { noiseRows } from "../../../src/synth/noise";
import { dayStart, iso, TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { projectedBytes, tablesOf, type Row, type TableSpec } from "../../../src/synth/tables";
import { deriveAlert, deriveOcsf, OCSF_DERIVED } from "../../../src/synth/stack/derive";
import { queueLineRows } from "../../../src/synth/stack/queue-noise";
import { stackWorld, type StackWorld } from "../../../src/synth/stack/world";

const P: SynthParams = { ...TINY_PARAMS, layout: "stack" };
const HOUR = 3_600_000;
let dir: string;
let company: Company;
let world: StackWorld;
let build: LakeBuild;
let db: Database;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pivot-stack-noise-"));
  company = makeCompany(P);
  world = stackWorld(company);
  build = buildLake(join(dir, "lake.sqlite"), company);
  db = new Database(build.file, { readonly: true });
});
afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const all = (sql: string, ...args: (string | number)[]): Record<string, unknown>[] => db.query(sql).all(...args) as Record<string, unknown>[];
const days = Array.from({ length: P.days }, (_, n) => iso(dayStart(P, n)).slice(0, 10));
const archiveDay = (dt: string): Row[] => all("SELECT * FROM wazuh_events WHERE substr(event_timestamp, 1, 10) = ? ORDER BY rowid", dt) as Row[];
const sortRows = (rows: Row[]): string[] => rows.map((r) => canonical(r as Record<string, Json>)).sort();
/** The queue's rows of a day (queue-noise.ts, held by its own tests): left out where a test counts the v0.6.2 lines. */
const queueRows = (n: number): Row[] => queueLineRows(company, n).map((x) => x.row);
const withoutQueue = (rows: Row[], n: number): Row[] => {
  const q = new Set(queueRows(n).map((r) => canonical(r as Record<string, Json>)));
  return rows.filter((r) => !q.has(canonical(r as Record<string, Json>)));
};

// every rule the background renders on TINY (no Windows server in TINY: its kinds share the rules of the workstations')
const NOISE_RULES = [
  "100100", "100101", "100102", "100103", "100200", "100201", "100202", "100203", "100204",
  "100300", "100301", "100400", "100401", "100403", "100500", "100501",
  "100600", "100601", "100602", "100603", "100610", "100700", "100701", "100800",
  "100900", "100901", "100902", "100903", "100904", "100905", "100906", "100907", "100908", "100909",
];

test("the lake holds the thirteen stack tables and nothing of the generic layout", () => {
  const names = all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_lake\\_%' ESCAPE '\\' ORDER BY name").map((r) => r.name);
  expect(names).toEqual(tablesOf("stack").map((t) => t.name));
  expect(all("SELECT value FROM _lake_meta WHERE key = 'format'")[0]!.value).toBe("2");
});

test("every noise kind has at least one row every day, and a detection false positive of the Sysmon custom rules", () => {
  for (const [n, dt] of days.entries()) {
    const rows = withoutQueue(archiveDay(dt), n);
    const rules = new Set(rows.map((r) => String(r.rule_id)));
    for (const id of NOISE_RULES) expect({ dt, id, has: rules.has(id) }).toEqual({ dt, id, has: true });
    const sysmon1 = rows.filter((r) => ["100200", "100210", "100211", "100212"].includes(String(r.rule_id))).length;
    const fp = rows.filter((r) => ["100210", "100211", "100212"].includes(String(r.rule_id))).length;
    expect({ dt, fp }).toEqual({ dt, fp: Math.max(1, Math.round(0.002 * sysmon1)) });
    for (const t of ["honeypot_events", "safeline_attack_events", "waf_requests"]) {
      const n = all(`SELECT count(*) AS n FROM ${t} WHERE substr(event_time, 1, 10) = ?`, dt)[0]!.n as number;
      expect({ dt, t, some: n > 0 }).toEqual({ dt, t, some: true });
    }
  }
});

test("each archive row is written by an agent of the world, never by a gateway; workstation Windows rows lie in work hours", () => {
  const agents = new Map(world.agents.map((a) => [a.name, a]));
  const gateways = new Set(world.gateways.map((g) => g.name));
  for (const r of all("SELECT agent_id, agent_name, agent_ip, decoder_name, event_timestamp FROM wazuh_events")) {
    const a = agents.get(String(r.agent_name));
    expect({ name: r.agent_name, known: a !== undefined, gateway: gateways.has(String(r.agent_name)) }).toEqual({ name: r.agent_name, known: true, gateway: false });
    expect([r.agent_id, r.agent_ip]).toEqual([a!.id, a!.ip]);
    if (r.decoder_name === "windows_eventchannel" && a!.role === "workstation") {
      const h = (Date.parse(String(r.event_timestamp)) % (24 * HOUR)) / HOUR;
      expect({ t: r.event_timestamp, work: h >= 7 && h < 19 }).toEqual({ t: r.event_timestamp, work: true });
    }
  }
});

test("wazuh_alerts is exactly the archive rows at level 3 or more, day by day, each the archive row's image", () => {
  for (const dt of days) {
    const rows = archiveDay(dt);
    const want = rows.map((r, i) => deriveAlert(r, i)).filter((x): x is Row => x !== null);
    expect(want.length).toBe(rows.filter((r) => Number(r.rule_level) >= 3).length);
    const got = all("SELECT * FROM wazuh_alerts WHERE substr(timestamp, 1, 10) = ?", dt) as Row[];
    expect({ dt, n: got.length }).toEqual({ dt, n: want.length });
    expect(sortRows(got)).toEqual(sortRows(want));
  }
  expect((all("SELECT count(*) AS n FROM wazuh_alerts")[0]!.n as number)).toBeGreaterThan(0);
});

test("every OCSF row of the six derived tables is the image of one archive row, and every image is there", () => {
  for (const t of OCSF_DERIVED) {
    let total = 0;
    for (const dt of days) {
      const want = archiveDay(dt).flatMap((r) => deriveOcsf(t, r));
      const got = all(`SELECT * FROM ${t} WHERE substr(time, 1, 10) = ?`, dt) as Row[];
      expect({ t, dt, rows: sortRows(got) }).toEqual({ t, dt, rows: sortRows(want) });
      total += got.length;
    }
    expect({ t, some: total > 0 }).toEqual({ t, some: true });
  }
});

test("the vulnerability scan has rows on scan days only (day % 7 = 0), on the stack's hosts, with invented CVEs and product", () => {
  // the stack's hosts: the company's, and the stack-only Windows server when the company has none (ruling C5)
  const hosts = new Map(world.hosts.map((h) => [h.name, h]));
  days.forEach((dt, n) => {
    const rows = all("SELECT * FROM ocsf_vulnerability_finding WHERE substr(time, 1, 10) = ?", dt);
    expect({ dt, some: rows.length > 0 }).toEqual({ dt, some: n % 7 === 0 });
    for (const r of rows) {
      expect(String(r.vuln_cve)).toMatch(/^CVE-2099-\d{4}$/);
      expect(r.metadata_product_name).toBe("Sample Vuln Scanner");
      expect([r.class_uid, r.category_uid, r.type_uid]).toEqual([2002, 2, 2002 * 100 + (r.activity_id as number)]);
      expect(hosts.get(String(r.resource_name))?.ip).toBe(String(r.resource_ip));
    }
  });
  expect(all("SELECT count(*) AS n FROM ocsf_vulnerability_finding")[0]!.n).toBe(Math.max(1, Math.round(3 * world.hosts.length * P.volume)));
});

test("wazuh_agents lists every agent once, no gateway, the last site's sensor never connected", () => {
  const rows = all("SELECT * FROM wazuh_agents ORDER BY agent_id");
  expect(rows.map((r) => r.agent_name)).toEqual([...world.agents].sort((a, b) => (a.id < b.id ? -1 : 1)).map((a) => a.name));
  expect(new Set(rows.map((r) => r.agent_name)).size).toBe(rows.length);
  for (const g of world.gateways) expect(rows.some((r) => r.agent_name === g.name)).toBe(false);
  const last = world.sensors[world.sensors.length - 1]!;
  expect(rows.find((r) => r.agent_name === last.name)!.status).toBe("never_connected");
  const a = world.agents.find((x) => x.role === "workstation")!;
  expect(rows.find((r) => r.agent_name === a.name)).toEqual({
    agent_id: a.id, agent_name: a.name, agent_ip: a.ip, mac: a.mac, os_name: a.os_name, os_platform: a.platform, agent_group: a.group, site: a.site, status: a.status,
  });
});

test("SafeLine events and their requests agree: event_id, times inside the event, counts, outside addresses, markers only", () => {
  const externals = new Set(company.externals.map((e) => e.address));
  const events = all("SELECT * FROM safeline_attack_events");
  const reqs = all("SELECT * FROM waf_requests");
  expect(events.length).toBe(P.days * Math.max(1, Math.round(5 * P.volume)));
  for (const e of events) {
    const mine = reqs.filter((r) => r.event_id === e.id);
    expect(mine.length >= 1 && mine.length <= 20).toBe(true);
    expect(e.event_time).toBe(iso((e.start_at as number) * 1000));
    expect((e.end_at as number) >= (e.start_at as number) && (e.updated_at as number) >= (e.end_at as number)).toBe(true);
    expect([e.deny_count, e.pass_count]).toEqual([mine.filter((r) => r.action === "deny").length, mine.filter((r) => r.action === "pass").length]);
    expect(externals.has(String(e.ip))).toBe(true);
    expect(world.apps).toContain(String(e.host));
    for (const r of mine) {
      const t = Date.parse(String(r.event_time)) / 1000;
      expect(t >= (e.start_at as number) && t <= (e.end_at as number)).toBe(true);
      expect([r.client_ip, r.host, r.dst_port]).toEqual([e.ip, e.host, e.dst_port]);
      expect(String(r.payload)).toMatch(/^<synthetic-payload-\d{3}>$/);
    }
  }
  expect(reqs.every((r) => events.some((e) => e.id === r.event_id))).toBe(true);
});

test("honeypot hits come from outside addresses to the honeypot's edge address; passwords, payloads and signatures are markers", () => {
  const externals = new Set(company.externals.map((e) => e.address));
  const rows = all("SELECT * FROM honeypot_events");
  expect(rows.length).toBe(P.days * Math.max(1, Math.round(40 * P.volume)));
  for (const r of rows) {
    expect(externals.has(String(r.src_ip))).toBe(true);
    expect([r.honeypot_host, r.dest_ip]).toEqual(["dmz-hp01", world.edge[1]]);
    if (r.cred_password !== null) expect(String(r.cred_password)).toMatch(/^synthpw-[0-9a-f]{4}$/);
    if (r.payload !== null) expect(String(r.payload)).toMatch(/^<synthetic-payload-\d{3}>$/);
    if (r.alert_signature !== null) expect(String(r.alert_signature)).toMatch(/^SYNTH /);
  }
  for (const r of all("SELECT data_json FROM wazuh_events WHERE rule_id = '100610'")) {
    expect(String((JSON.parse(String(r.data_json)) as { alert: { signature: string } }).alert.signature)).toMatch(/^SYNTH /);
  }
});

test("Caddy's requests come from outside addresses to the company's web apps", () => {
  const externals = new Set(company.externals.map((e) => e.address));
  const rows = all("SELECT src_endpoint_ip, http_request_host, agent_name FROM ocsf_http_activity");
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) {
    expect(externals.has(String(r.src_endpoint_ip))).toBe(true);
    expect(world.apps).toContain(String(r.http_request_host));
    expect(r.agent_name).toBe("dmz-web01");
  }
});

test("the projection's rows a day are the background's rows a day, table by table (the requests at their average; the queue's rows apart)", async () => {
  const { stackRowsADay } = await import("../../../src/synth/stack/tables");
  const want = stackRowsADay(P);
  const queued = (t: TableSpec, n: number): number =>
    t.name === "wazuh_events" ? queueRows(n).length
      : t.name === "wazuh_alerts" ? queueRows(n).filter((r) => Number(r.rule_level) >= 3).length
        : t.derive !== undefined ? queueRows(n).flatMap((r) => deriveOcsf(t.name, r)).length : 0;
  for (const t of tablesOf("stack")) {
    // the requests and the change rows (one to three CIs a change, and the covering changes) are projected at their average; itsm.test.ts counts the changes
    if (t.name === "waf_requests" || t.name === "itsm_change_request") continue;
    const per = t.partitioned
      ? days.map((dt, n) => (t.name === "ocsf_vulnerability_finding" && n % 7 !== 0 ? null : (all(`SELECT count(*) AS n FROM ${t.name} WHERE substr(${t.time}, 1, 10) = ?`, dt)[0]!.n as number) - queued(t, n))).filter((x) => x !== null)
      : [all(`SELECT count(*) AS n FROM ${t.name}`)[0]!.n];
    expect({ t: t.name, per }).toEqual({ t: t.name, per: per.map(() => want[t.name]) });
  }
});

test("the TINY stack file is at most 8 MB and projectedBytes is within 35 % of it", () => {
  const size = statSync(build.file).size;
  expect(size).toBeLessThanOrEqual(8_000_000);
  const projected = projectedBytes(P);
  expect(Math.abs(projected - size) / size).toBeLessThanOrEqual(0.35);
});

test("two stack builds of the same params give the same digest and the same file bytes; noise is a pure function of its arguments", () => {
  const file = join(dir, "again.sqlite");
  const again = buildLake(file, makeCompany(P));
  expect(again.digest).toBe(build.digest);
  expect(readFileSync(file).equals(readFileSync(build.file))).toBe(true);
  const archive = tablesOf("stack").find((t) => t.name === "wazuh_events")!;
  expect(noiseRows(archive, 1, makeCompany(P))).toEqual(noiseRows(archive, 1, company));
  // a derived table is never given noise
  const alerts = tablesOf("stack").find((t) => t.name === "wazuh_alerts")!;
  expect(() => noiseRows(alerts, 0, company)).toThrow(/derived/);
});

test("Windows servers see remote desktop logons (type 10) from the company's workstations, as the README's chain reads them", () => {
  const servers = new Set(world.agents.filter((a) => a.role === "server" && a.platform === "windows").map((a) => a.name));
  expect(servers.size).toBeGreaterThan(0);
  const rdp = all("SELECT agent_name, data_json FROM wazuh_events WHERE json_extract(data_json, '$.win.system.eventID') = '4624' AND json_extract(data_json, '$.win.eventdata.logonType') = '10'");
  expect(rdp.length).toBeGreaterThan(0);
  const workstations = new Set(world.hosts.filter((h) => h.role === "workstation").map((h) => h.ip));
  const accounts = new Set(company.users.map((u) => u.account));
  for (const r of rdp) {
    expect(servers.has(String(r.agent_name))).toBe(true);
    const e = (JSON.parse(String(r.data_json)) as { win: { eventdata: Record<string, string> } }).win.eventdata;
    expect(workstations.has(e.ipAddress!)).toBe(true);
    expect(accounts.has(e.targetUserName!)).toBe(true);
    expect(e.logonProcessName).not.toBe("Advapi");
  }
});
