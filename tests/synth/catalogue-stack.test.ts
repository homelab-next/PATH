// SPDX-License-Identifier: Apache-2.0
// pivot v0.6.0, Task 3, and v0.7.0 (slice 18, the ITSM source and the queue's types and pivots): the stack layout's catalogue over a
// TINY stack lake. Seven sources over fifteen tables, field notes on every
// column, JSON paths reached with json_extract under typed aliases, routes across the archive, the alert index, OCSF, the honeypot and
// the WAF, profile pivots for source health. Loaded from a trusted copy of the root, over a lake built in a fresh temporary folder.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { pivotWeight, timesColumns } from "../../src/catalogue/manifests";
import { Registry } from "../../src/catalogue/registry";
import { ConnectorPool } from "../../src/connectors";
import type { PlanDeps } from "../../src/connectors/deps";
import { assertReadOnly, checkGuardedShape, checkGuardrails, stripForAnalysis, tablePattern } from "../../src/guard/sqlguard";
import { renderLiteral } from "../../src/connectors/literals";
import { PLACEHOLDER } from "../../src/connectors/placeholders";
import { DEFAULT_SEARCH, enumerate } from "../../src/plan/search";
import { prepare } from "../../src/plan/render";
import { extractObservables } from "../../src/plan/observe";
import { Secrets } from "../../src/secrets";
import { makeCompany, type Company } from "../../src/synth/company";
import { buildLake } from "../../src/synth/lake";
import { dayStart, iso, TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { SYNTH_CATALOGUE_STACK } from "../../src/synth/paths";
import { tablesOf } from "../../src/synth/tables";
import { stackWorld, type StackWorld } from "../../src/synth/stack/world";

const P: SynthParams = { ...TINY_PARAMS, layout: "stack" };
const STACK = tablesOf("stack");
// the queue's types load first: types-queue.yaml sorts before types.yaml
const TYPES = ["alert", "change", "address", "account", "domain", "host", "mac", "hash", "url", "access_point", "cve", "technique", "community_id", "zeek_uid", "process_guid", "signature", "rule", "agent", "waf_event", "source"];
const COSTS: Record<string, number> = { "wazuh-archive": 0.002, "wazuh-alerts": 0.001, ocsf: 0.001, honeypot: 0, safeline: 0, "wazuh-agents": 0, itsm: 0 };
/** The pivots slice 18 adds (pivots-queue.yaml). */
const QUEUE_PIVOTS = ["alert_to_details", "host_to_alert_ids", "host_to_changes", "account_to_changes", "change_to_details", "host_to_ci"];
/** The pivots that read the change table, by its planned window. */
const CHANGE_PIVOTS = ["host_to_changes", "account_to_changes", "change_to_details"];
/** The where clause of a change pivot: the change's planned window overlaps the case's. */
const OVERLAP = "where start_date < {window.to} and end_date > {window.from}";
/** Every file of the stack catalogue at v0.6.2 (4f648f3) and its sha256: each but the README keeps its bytes. */
const V062: Record<string, string> = {
  "README.md": "477395a5510047ed8ccbee3d6cedb5bd1617acb1b6f11de0a4e604b61f535fd0",
  "inventories/unifi-blocks.yaml": "b8fc5a9ae3aa3cee9be08b9ee7c534e07dbd62a9fa19de02433e58c294bf0dde",
  "inventories/wazuh-agents.yaml": "ffe1351d0bbcf0ceb5c488ef05a59a840b546717bcd4df01a68e88b82fb0c53a",
  "inventories/zeek-dns-corp.yaml": "264e3685a836b8eb31944ab92d8469317c94853471c4363f78ec095531fb0902",
  "inventories/zeek-dns-guest.yaml": "e2a559664ea31497f4f3209e65aa9331a47c805c968a86f27ce63d6f35ee922c",
  "pivots.yaml": "e0587e77662e3b2837b99536d8b1feb5f8cd4264d0a7d8d495b6cb02189a5065",
  "playbooks/address-triage.yaml": "8caaa913c44ee2a67deff36c1b3863e90b7bc53d1f117045a18e801f824c3354",
  "playbooks/host-triage.yaml": "b0a80104a64c1b495062fa3bb3155faec977dd6bfcef8df5564d6c18d241b245",
  "sources/honeypot.yaml": "6b3effe61f5595d782ca5bfeab6373c6236986841cdcc48036e2f0c7277a6d00",
  "sources/ocsf.yaml": "50d8ff25fb07b93a9720b7931f04962e46bc0b990a8fc16e4dbcec28b6149e75",
  "sources/safeline.yaml": "f43a36d9b2836085ae754d11d42dcaa246fc06f96926a11cac125b0c2a5d5fa7",
  "sources/wazuh-agents.yaml": "8f2ef319dd15164f3aa42f685b77763a51b92d7b7724dee15894093ac2b0af90",
  "sources/wazuh-alerts.yaml": "229ac81643a58e82325e653ab12b4c3999fabe1e0a122934005aeb9de1db954f",
  "sources/wazuh-archive.yaml": "910a8e2bf396288343fab5ffd24c245052d7c0e06cfc7a00278be358e662ef9e",
  // v0.8.0 (ruling C6) adds normalise, stix and tags to each type; this is the hash of types.yaml with them
  "types.yaml": "e34545d3a95c76b395d34284a61b3b33117850c6fc51b1b8957ce2e8f14ee3d3",
};
const ROUTES = [
  "address_to_agent", "address_to_unifi_client", "address_blocked_from", "address_blocked_to", "address_conns_out", "address_conns_in", "address_to_dns_queries",
  "address_to_suricata_alerts", "address_to_honeypot", "address_to_waf_events", "address_to_waf_requests", "address_to_web_requests", "address_to_ssh_logins",
  "address_to_windows_logons", "address_to_vulns", "address_to_alerts", "host_to_agent", "host_to_processes", "host_to_logons", "host_to_sysmon_network",
  "host_to_sysmon_dns", "host_to_linux_commands", "host_to_file_changes", "host_to_vulns", "host_to_alerts", "host_to_firewall_blocks", "account_to_windows_logons",
  "account_to_ssh_logins", "account_to_processes", "account_to_group_changes", "account_to_linux_commands", "hash_to_processes", "hash_to_file_events",
  "domain_to_dns_clients", "domain_to_sysmon_dns", "domain_to_tls_sessions", "domain_to_web_requests", "domain_to_waf_events", "domain_to_firewall_blocks",
  "mac_to_agent", "mac_to_unifi_clients", "access_point_to_clients", "community_id_to_flows", "zeek_uid_to_dns", "process_guid_to_children",
  "process_guid_to_network", "signature_to_alerts", "rule_to_alerts", "technique_to_alerts", "cve_to_hosts", "waf_event_to_requests", "url_to_web_requests",
  "agent_to_host", ...QUEUE_PIVOTS,
];
const SEEDS = ["host_to_agent", "address_to_agent", "account_to_windows_logons", "account_to_ssh_logins", "address_to_waf_events", "address_to_honeypot", "host_to_processes", "host_to_firewall_blocks", "host_to_vulns"];
const OCSF = STACK.filter((t) => t.source === "ocsf").map((t) => t.name);
const PROFILES = [
  "wazuh_events_decoder_hourly", "wazuh_events_duplicate_keys", "wazuh_alerts_profile_hourly", ...OCSF.map((t) => `${t}_profile_hourly`), "ocsf_network_sensor_daily",
  "honeypot_profile_hourly", "safeline_profile_hourly", "waf_requests_profile_hourly", "wazuh_agents_sites",
].sort();

let dir: string;
let root: string;
let lakeFile: string;
let company: Company;
let world: StackWorld;
let registry: Registry;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "synth-catalogue-stack-"));
  root = join(dir, "root");
  cpSync(SYNTH_CATALOGUE_STACK, root, { recursive: true });
  lakeFile = join(dir, "lake.sqlite");
  company = makeCompany(P);
  world = stackWorld(company);
  buildLake(lakeFile, company);
  registry = Registry.load([{ path: root, trusted: true, credentials: [] }]);
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

/** Every file under a folder, relative paths. */
function files(base: string, at = ""): string[] {
  return readdirSync(join(base, at)).flatMap((n) => {
    const rel = at === "" ? n : `${at}/${n}`;
    return statSync(join(base, rel)).isDirectory() ? files(base, rel) : [rel];
  });
}

/** One value of each from-type, read from the tiny lake or the company. */
function values(): Record<string, string> {
  const db = new Database(lakeFile, { readonly: true });
  try {
    const one = (sql: string): string => String((db.query(sql).get() as { v: string | number }).v);
    const h = company.hosts.find((x) => x.role === "workstation")!;
    return {
      address: h.ip, account: h.owner, host: h.name, mac: h.mac, access_point: company.sites[0]!.access_points[0]!,
      domain: one("SELECT query_hostname AS v FROM ocsf_dns_activity LIMIT 1"),
      url: one("SELECT 'https://' || http_request_host || http_request_uri AS v FROM ocsf_http_activity LIMIT 1"),
      // Sysmon writes the hash in upper case: the type takes either case and the pivots compare lower()
      hash: one("SELECT substr(json_extract(data_json, '$.win.eventdata.hashes'), 8, 64) AS v FROM wazuh_events WHERE json_extract(data_json, '$.win.system.eventID') = '1' LIMIT 1"),
      cve: one("SELECT vuln_cve AS v FROM ocsf_vulnerability_finding LIMIT 1"),
      technique: "T1565",
      community_id: one("SELECT json_extract(data_json, '$.community_id') AS v FROM wazuh_events WHERE decoder_name = 'zeek-conn' LIMIT 1"),
      zeek_uid: one("SELECT connection_uid AS v FROM ocsf_dns_activity LIMIT 1"),
      process_guid: one("SELECT json_extract(data_json, '$.win.eventdata.processGuid') AS v FROM wazuh_events WHERE json_extract(data_json, '$.win.system.eventID') = '1' LIMIT 1"),
      signature: one("SELECT json_extract(data_json, '$.alert.signature') AS v FROM wazuh_events WHERE json_extract(data_json, '$.event_type') = 'alert' LIMIT 1"),
      rule: "100500",
      agent: "001",
      waf_event: one("SELECT id AS v FROM safeline_attack_events LIMIT 1"),
      alert: one("SELECT id AS v FROM wazuh_alerts WHERE rule_level >= 8 ORDER BY timestamp LIMIT 1"),
      change: one("SELECT number AS v FROM itsm_change_request ORDER BY opened_at LIMIT 1"),
    };
  } finally {
    db.close();
  }
}

test("the stack catalogue loads from a trusted root over a tiny stack lake with no problems", () => {
  expect(registry.problems).toEqual([]);
  expect(registry.sources().length).toBe(7);
  expect(registry.types().map((t) => t.id)).toEqual(TYPES);
  expect(registry.pivots().filter((p) => p.profile !== true).map((p) => p.id).sort()).toEqual([...ROUTES].sort());
  expect(registry.inventories().map((i) => i.id).sort()).toEqual(["unifi-blocks", "wazuh-agents", "zeek-dns-corp", "zeek-dns-guest"]);
  expect(registry.playbooks().map((p) => p.id).sort()).toEqual(["address-triage", "host-triage"]);
  for (const id of SEEDS) expect({ id, loaded: registry.pivot(id) !== null }).toEqual({ id, loaded: true });
});

test("the types: the generic patterns where kept, the new ones as stated, the free-text ones never recognised", () => {
  const generic = Bun.YAML.parse(readFileSync(join(SYNTH_CATALOGUE_STACK, "..", "catalogue", "types.yaml"), "utf8")) as { types: { id: string; pattern: string }[] };
  const types = new Map(registry.types().map((t) => [t.id, t]));
  for (const id of ["address", "account", "domain", "host", "mac", "url", "access_point"]) expect(types.get(id)!.pattern).toBe(generic.types.find((t) => t.id === id)!.pattern);
  expect(types.get("hash")!.pattern).toBe("[0-9a-fA-F]{64}");
  expect(types.get("cve")!.pattern).toBe("CVE-\\d{4}-\\d{4,7}");
  expect(types.get("technique")!.pattern).toBe("T\\d{4}(?:\\.\\d{3})?");
  expect(types.get("community_id")!.pattern).toBe("1:[A-Za-z0-9+/]{27}=");
  expect(types.get("zeek_uid")!.pattern).toBe("C[A-Za-z0-9]{17}");
  expect(types.get("process_guid")!.pattern).toBe("\\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\\}");
  for (const id of ["signature", "rule", "agent", "waf_event", "source"]) expect({ id, recognise: types.get(id)!.recognise }).toEqual({ id, recognise: false });
  for (const id of TYPES.slice(2, 15)) expect({ id, recognise: types.get(id)!.recognise }).toEqual({ id, recognise: undefined });
  expect(types.get("alert")!.pattern).toBe("\\d{10}\\.\\d{6}");
  expect(types.get("alert")!.recognise).toBe(false);
  expect(types.get("change")!.pattern).toBe("CHG\\d{7}");
  expect(types.get("change")!.recognise).toBeUndefined();
});

test("it is refused from a root that is not trusted", () => {
  const r = Registry.load([{ path: root, trusted: false, credentials: [] }]);
  expect(r.sources()).toEqual([]);
  expect(r.pivots()).toEqual([]);
  expect(r.types()).toEqual([]);
  expect(r.inventories()).toEqual([]);
  expect(r.playbooks()).toEqual([]);
  const errors = r.problems.map((p) => p.error);
  // each source is refused, the archive first for its extract rules
  expect(errors.filter((e) => e === "a fakeathena source is accepted only from a trusted root" || e.startsWith("source ")).length).toBe(7);
});

test("seven sources hold the fifteen stack tables, each listing exactly its table's columns in order, with its time column and guard", () => {
  const sources = registry.sources();
  expect(sources.map((s) => s.id).sort()).toEqual([...new Set(STACK.map((t) => t.source))].sort());
  for (const s of sources) {
    expect(s.connector).toBe("fakeathena");
    expect(s.location).toBe("../../lake.sqlite");
    expect(s.marking).toBe("TLP:GREEN");
    expect(s.where).toBe("machine");
    expect(s.limits).toEqual({ max_rows: 500, timeout_ms: 20000 });
    expect(s.quality_notes).toEqual([]);
    expect(s.quality).toContain("SQLite");
    expect(s.quality).toContain("json_extract_scalar");
    expect(s.purpose).not.toBe("");
    expect(s.answers.length).toBeGreaterThanOrEqual(2);
    expect(s.answers.length).toBeLessThanOrEqual(4);
    expect(s.cost).toEqual({ weight: COSTS[s.id]!, unit: "USD" });
    expect({ id: s.id, adhoc: s.adhoc }).toEqual({ id: s.id, adhoc: COSTS[s.id]! > 0 });
    expect(s.tables.map((t) => t.name)).toEqual(STACK.filter((t) => t.source === s.id).map((t) => t.name));
  }
  for (const t of STACK) {
    const table = registry.source(t.source)!.tables.find((x) => x.name === t.name)!;
    expect({ t: t.name, columns: table.columns.map((c) => c.name) }).toEqual({ t: t.name, columns: t.columns.map((c) => c.name) });
    expect({ t: t.name, time: table.time_column }).toEqual({ t: t.name, time: t.partitioned ? t.time! : null });
    // the change table is not guarded: a change is found by its planned window overlapping the case's, not by when it was opened
    expect({ t: t.name, guarded: table.guarded }).toEqual({ t: t.name, guarded: t.partitioned && t.name !== "itsm_change_request" });
    expect(table.about).not.toBe("");
    for (const c of table.large_columns) expect(t.columns.map((x) => x.name)).toContain(c);
    // the Trino name (R4), except the archive's (C4) and the tables the owner's lake does not hold
    if (t.source === "ocsf") expect(table.about).toContain(`ocsf.${t.name.slice(5)}`);
    if (t.name === "honeypot_events") expect(table.about).toContain("honeypot.events");
    if (t.name === "waf_requests" || t.name === "wazuh_agents" || t.source === "itsm") expect(table.about.toLowerCase()).toContain("modelled");
    if (t.name === "wazuh_alerts") expect(table.about).toContain("OpenSearch");
  }
  const archive = registry.source("wazuh-archive")!.tables[0]!;
  expect(archive.large_columns).toEqual(expect.arrayContaining(["full_log", "data_json"]));
  expect(registry.source("wazuh-alerts")!.tables[0]!.large_columns).toEqual(expect.arrayContaining(["full_log", "data_json"]));
  for (const t of registry.source("ocsf")!.tables) if (t.columns.some((c) => c.name === "ocsf_json")) expect(t.large_columns).toContain("ocsf_json");
});

test("every column has a meaning and a reveals, each one line; the JSON and log columns name their decoders and point to the README", () => {
  for (const s of registry.sources()) {
    for (const t of s.tables) {
      for (const c of t.columns) {
        const where = `${t.name}.${c.name}`;
        expect({ where, meaning: c.meaning.trim() !== "" && !c.meaning.includes("\n") }).toEqual({ where, meaning: true });
        expect({ where, reveals: (c.reveals ?? "").trim() !== "" && !(c.reveals ?? "").includes("\n") }).toEqual({ where, reveals: true });
      }
    }
  }
  for (const id of ["wazuh-archive", "wazuh-alerts"]) {
    for (const name of ["data_json", "full_log"]) {
      const c = registry.source(id)!.tables[0]!.columns.find((x) => x.name === name)!;
      expect(`${c.meaning} ${c.reveals}`).toContain("README");
      expect(`${c.meaning} ${c.reveals}`).toContain("windows_eventchannel");
    }
  }
});

test("every extract rule compiles and pulls a value of its type out of a row of the tiny lake", () => {
  const types = new Observables(registry.types());
  const accounts = new Set(company.users.map((u) => u.account));
  const hosts = new Set(world.agents.map((a) => a.name));
  const macs = new Set([...world.agents.map((a) => a.mac), ...company.hosts.map((h) => h.mac)]);
  const expected: Record<string, (v: string) => boolean> = {
    "wazuh_events.data_json.srcip": (v) => types.matches("address", v),
    "wazuh_events.data_json.dest_ip": (v) => types.matches("address", v),
    "wazuh_events.data_json.destinationIp": (v) => types.matches("address", v),
    "wazuh_events.data_json.targetUserName": (v) => accounts.has(v),
    "wazuh_events.data_json.queryName": (v) => types.matches("domain", v),
    "wazuh_events.data_json.sha256": (v) => types.matches("hash", v),
    "wazuh_events.data_json.community_id": (v) => types.matches("community_id", v),
    "wazuh_events.data_json.sni": (v) => types.matches("domain", v),
    "wazuh_events.full_log.src": (v) => types.matches("address", v),
    "wazuh_events.full_log.dst": (v) => types.matches("address", v),
    "wazuh_events.full_log.client_mac": (v) => macs.has(v),
    "wazuh_events.full_log.client_host": (v) => hosts.has(v),
    "wazuh_events.full_log.dst_domain": (v) => types.matches("domain", v),
    "wazuh_events.full_log.ssh_from": (v) => types.matches("address", v),
    "wazuh_events.full_log.ssh_for": (v) => accounts.has(v),
  };
  const seen: string[] = [];
  const db = new Database(lakeFile, { readonly: true });
  try {
    for (const s of registry.sources()) {
      for (const t of s.tables) {
        for (const c of t.columns) {
          for (const rule of c.extract ?? []) {
            const key = `${t.name}.${c.name}.${rule.id}`;
            seen.push(key);
            const cells = db.query(`SELECT "${c.name}" AS v FROM "${t.name}" WHERE "${c.name}" IS NOT NULL`).all() as { v: string }[];
            const got = extractObservables([c.name], cells.map((x) => [x.v]), { [c.name]: { extract: [rule] } }, types);
            const ok = got.find((g) => g.type === rule.type && expected[key]?.(g.value) === true);
            expect({ key, found: ok !== undefined }).toEqual({ key, found: true });
          }
        }
      }
    }
  } finally {
    db.close();
  }
  expect(seen.sort()).toEqual(Object.keys(expected).sort());
});

test("every pivot's query passes the connector's render with a value of its from type and a window, and runs on the tiny lake", async () => {
  const observables = new Observables(registry.types());
  const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
  const deps: PlanDeps = { registry, pool, observables };
  const value = values();
  const valueOf = (p: { from: string; source: string }): string => (p.from === "source" ? p.source : value[p.from]!);
  const window = { from: iso(dayStart(P, 0)), to: iso(dayStart(P, P.days)) };
  const failures: string[] = [];
  const empty: string[] = [];
  try {
    for (const p of registry.pivots()) {
      expect({ id: p.id, typed: observables.matches(p.from, valueOf(p)) }).toEqual({ id: p.id, typed: true });
      // json_each and every table-valued function are refused by the plan check; none is written
      expect({ id: p.id, json_each: /json_each|json_tree/i.test(p.query) }).toEqual({ id: p.id, json_each: false });
      const prepared = await prepare(deps, { pivot: p.id, value: valueOf(p), window });
      if (!("rendered" in prepared)) { failures.push(`${p.id}: ${prepared.reasons.join("; ")}`); continue; }
      try {
        const out = await prepared.connector.run(prepared.req);
        if (out.rows.length === 0) empty.push(p.id);
      } catch (err) {
        failures.push(`${p.id}: ${(err as Error).message}`);
      }
    }
  } finally {
    pool.closeAll();
  }
  expect(failures).toEqual([]);
  expect(empty.length).toBeLessThan(registry.pivots().length / 2);
});

test("every pivot's query starts its where clause with the window on its table's time column and ends with limit 500", () => {
  for (const p of registry.pivots()) {
    const s = registry.source(p.source)!;
    const text = stripForAnalysis(p.query);
    const tables = s.tables.filter((t) => tablePattern(t.name).test(text));
    expect({ id: p.id, tables: tables.length }).toEqual({ id: p.id, tables: 1 });
    const t = tables[0]!;
    if (t.time_column !== null) {
      const where = t.guarded ? `where ${t.time_column} >= {window.from} and ${t.time_column} < {window.to}` : OVERLAP;
      expect({ id: p.id, window: p.query.includes(where) }).toEqual({ id: p.id, window: true });
      expect({ id: p.id, limit: /limit 500$/.test(p.query) }).toEqual({ id: p.id, limit: true });
    }
  }
});

test("every projected expression has notes, every yielded column has a meaning, and route pivots on event tables say their times", () => {
  for (const p of registry.pivots()) {
    const list = /^\s*select\s+(?:distinct\s+)?([\s\S]*?)\s+from\s/i.exec(p.query)![1]!;
    const times = p.times === null ? [] : timesColumns(p.times);
    const aliases = [...list.matchAll(/(?:\)|\bend)\s+as\s+([a-z_][a-z0-9_]*)/gi)].map((m) => m[1]!).filter((a) => !times.includes(a));
    if (p.profile !== true) {
      for (const a of aliases) {
        const n = p.columns?.[a];
        expect({ id: p.id, a, notes: n !== undefined && n.means !== "" && n.reveals !== "" }).toEqual({ id: p.id, a, notes: true });
      }
    }
    for (const k of Object.keys(p.yields)) {
      expect({ id: p.id, k, means: (p.columns?.[k]?.means ?? "") !== "" }).toEqual({ id: p.id, k, means: true });
    }
    const event = registry.source(p.source)!.tables.some((t) => t.time_column !== null && tablePattern(t.name).test(stripForAnalysis(p.query)));
    const routes = p.profile !== true;
    expect({ id: p.id, title: p.title !== p.id, answers: p.answers !== "", yields: Object.keys(p.yields).length > 0 }).toEqual({ id: p.id, title: true, answers: true, yields: routes });
    expect({ id: p.id, window: p.needs_window, times: p.times !== null }).toEqual({ id: p.id, window: event, times: event && routes });
  }
});

test("every type but source has a pivot from it and a pivot to it, and every source has a pivot", () => {
  const pivots = registry.pivots().filter((p) => p.profile !== true);
  for (const t of TYPES.filter((x) => x !== "source")) {
    expect({ t, from: pivots.some((p) => p.from === t) }).toEqual({ t, from: true });
    expect({ t, to: pivots.some((p) => p.to === t) }).toEqual({ t, to: true });
  }
  for (const s of registry.sources()) expect({ s: s.id, has: pivots.some((p) => p.source === s.id) }).toEqual({ s: s.id, has: true });
  for (const id of ["address_to_agent", "host_to_agent", "mac_to_agent"]) {
    expect({ id, inventory: registry.pivot(id)!.inventory, empty: registry.pivot(id)!.empty_means }).toEqual({ id, inventory: "wazuh-agents", empty: "proven-negative" });
  }
  expect(registry.pivot("address_blocked_from")!.inventory).toBe("unifi-blocks");
  expect(registry.pivot("address_blocked_from")!.empty_means).toBe("proven-negative");
});

test("the profile pivots: as listed, each one table of its own source, grouped, from and to source, yielding nothing", () => {
  const profiles = registry.pivots().filter((p) => p.profile === true);
  expect(profiles.map((p) => p.id).sort()).toEqual(PROFILES);
  for (const p of profiles) {
    expect({ id: p.id, from: p.from, to: p.to, yields: p.yields, inventory: p.inventory, count_distinct: /count\s*\(\s*distinct/i.test(p.query) })
      .toEqual({ id: p.id, from: "source", to: "source", yields: {}, inventory: null, count_distinct: false });
  }
  expect(registry.pivot("wazuh_events_decoder_hourly")!.query).toContain("decoder_name");
  // copies of a re-sent buffer differ only in ingested_at (R19): the duplicate keys group by every other column
  const dup = registry.pivot("wazuh_events_duplicate_keys")!.query;
  expect(dup).toContain("having count(*) > 1");
  const groupBy = /group by ([\s\S]*?) having/.exec(dup)![1]!.split(",").map((x) => x.trim());
  const archive = STACK.find((t) => t.name === "wazuh_events")!.columns.map((c) => c.name).filter((c) => c !== "ingested_at");
  expect([...groupBy].sort()).toEqual([...archive].sort());
  expect(registry.pivot("wazuh_agents_sites")!.needs_window).toBe(false);
  expect(registry.pivot("ocsf_network_sensor_daily")!.query).toContain("agent_name");
});

test("every profile pivot, rendered, passes the guard's three checks and returns at most 500 rows for a 7-day window of the tiny lake", async () => {
  const observables = new Observables(registry.types());
  const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
  const deps: PlanDeps = { registry, pool, observables };
  const window = { from: iso(dayStart(P, 0)), to: iso(dayStart(P, 7)) };
  const literals = { from: renderLiteral("window.from", window.from), to: renderLiteral("window.to", window.to) };
  const found: Record<string, number> = {};
  try {
    for (const p of registry.pivots().filter((x) => x.profile === true)) {
      const source = registry.source(p.source)!;
      const guards = source.tables.filter((t) => t.guarded).map((t) => ({ table: t.name, time_column: t.time_column, large_columns: t.large_columns }));
      const sql = p.query.replace(PLACEHOLDER, (_m, n: string) => renderLiteral(n, n === "window.from" ? window.from : window.to));
      expect(() => assertReadOnly(sql)).not.toThrow();
      expect({ id: p.id, shape: checkGuardedShape(sql, guards, literals, source.limits.max_rows), rails: checkGuardrails(sql, guards) })
        .toEqual({ id: p.id, shape: [], rails: [] });
      const prepared = await prepare(deps, { pivot: p.id, value: p.source, window });
      if (!("rendered" in prepared)) throw new Error(`${p.id}: ${prepared.reasons.join("; ")}`);
      expect(prepared.rendered.bound).toEqual({});
      const out = await prepared.connector.run(prepared.req);
      expect({ id: p.id, coverage: out.coverage }).toEqual({ id: p.id, coverage: { kind: "full" } });
      expect(out.rows.length).toBeLessThanOrEqual(500);
      found[p.id] = out.rows.length;
    }
  } finally {
    pool.closeAll();
  }
  // the tiny lake has no mess, so no archive row is there twice; every other profile has rows
  expect(found.wazuh_events_duplicate_keys).toBe(0);
  for (const id of PROFILES.filter((x) => x !== "wazuh_events_duplicate_keys")) expect({ id, rows: (found[id] ?? 0) > 0 }).toEqual({ id, rows: true });
});

test("no profile pivot is a route", () => {
  const routes = enumerate(registry, ["source", "host"], [{ kind: "type", type: "source" }, { kind: "type", type: "agent" }], { ...DEFAULT_SEARCH, max_hops: 2 }).routes;
  for (const list of routes.values()) for (const r of list) for (const h of r.hops) expect(registry.pivot(h.pivot)!.profile).toBeUndefined();
});

test("a pivot on a free source is free and one on a costly source is costly; no free pivot reads a costly table", () => {
  const docs = ["pivots.yaml", "pivots-queue.yaml"].map((f) => Bun.YAML.parse(readFileSync(join(SYNTH_CATALOGUE_STACK, f), "utf8")) as { pivots: Record<string, unknown>[] });
  const stated = new Map(docs.flatMap((d) => d.pivots).map((p) => [p.id as string, p]));
  const costlyTables = registry.sources().filter((s) => s.cost.weight > 0).flatMap((s) => s.tables.map((t) => t.name));
  for (const p of registry.pivots()) {
    expect(stated.get(p.id)!.empty_means).toBeDefined();
    const s = registry.source(p.source)!;
    if (s.cost.weight === 0) {
      expect({ id: p.id, weight: stated.get(p.id)!.weight }).toEqual({ id: p.id, weight: 0 });
      expect(pivotWeight(p, s)).toBe(0);
      for (const t of costlyTables) expect({ id: p.id, reads: tablePattern(t).test(p.query.toLowerCase()) }).toEqual({ id: p.id, reads: false });
    } else {
      expect({ id: p.id, weight: stated.get(p.id)!.weight }).toEqual({ id: p.id, weight: undefined });
      expect(pivotWeight(p, s)).toBeGreaterThan(0);
    }
  }
});

test("the inventories: the agent list and the gateways' blocks complete, corporate DNS complete for the sensed sites, guest DNS not; the playbooks", () => {
  for (const id of ["wazuh-agents", "unifi-blocks", "zeek-dns-corp"]) {
    const inv = registry.inventory(id)!;
    expect({ id, complete: inv.complete, basis: inv.basis !== "", derived: inv.derived }).toEqual({ id, complete: true, basis: true, derived: false });
  }
  expect(registry.inventory("wazuh-agents")!.holds).toBe("agent");
  expect(registry.inventory("unifi-blocks")!.holds).toBe("address");
  expect(registry.inventory("zeek-dns-guest")!.complete).toBe(false);
  const address = registry.playbook("address-triage")!.steps;
  expect(address.map((s) => s.pivot)).toEqual(["address_to_agent", "address_to_unifi_client", "address_blocked_from"]);
  expect(address[1]!.when).toEqual({ step: address[0]!.id, is: "empty" });
  expect(registry.playbook("host-triage")!.steps.map((s) => s.pivot)).toEqual(["host_to_agent", "host_to_processes", "host_to_logons", "host_to_alerts"]);
});

test("the README is a readme manifest with a field reference per decoder and the explorer note", () => {
  const readme = registry.get("readme", "synth-catalogue-stack")!;
  expect(readme).not.toBeNull();
  const text = readFileSync(join(SYNTH_CATALOGUE_STACK, "README.md"), "utf8");
  for (const d of ["windows_eventchannel", "auditd", "sshd", "sudo", "syscheck_", "zeek-conn", "zeek-dns", "unifi-cef", "Caddy", "Suricata"]) expect({ d, named: text.includes(d) }).toEqual({ d, named: true });
  expect(text).toContain("json_extract_scalar");
  const routes = registry.pivots().filter((p) => p.profile !== true).length;
  expect(text).toContain(`${routes} route pivots`);
});

test("no manifest holds an address outside the documentation ranges, a home path, a URL host that is not an example name or a tool-named host", () => {
  const all = files(SYNTH_CATALOGUE_STACK);
  expect(all.length).toBe(1 + 2 + 7 + 2 + 4 + 2);
  const hits: string[] = [];
  const docRange = (q: string): boolean => /^(?:127\.0\.0\.1|192\.0\.2\.\d+|198\.51\.100\.\d+|203\.0\.113\.\d+)$/.test(q);
  const hostOk = (h: string): boolean => /^(?:localhost|127\.0\.0\.1|(?:.+\.)?example\.(?:com|net|org)|.+\.example)$/.test(h);
  for (const f of all) {
    readFileSync(join(SYNTH_CATALOGUE_STACK, f), "utf8").split("\n").forEach((line, i) => {
      for (const m of line.matchAll(/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d])/g)) if (!docRange(m[0])) hits.push(`${f}:${i + 1}: ${m[0]}`);
      if (/\/home\/|\/Users\/|[A-Za-z]:\\\\?Users\\|~\//.test(line)) hits.push(`${f}:${i + 1}: a home or private path`);
      for (const m of line.matchAll(/https?:\/\/([^\s/:"'`)|{]+)/gi)) if (!hostOk(m[1]!.toLowerCase())) hits.push(`${f}:${i + 1}: ${m[1]}`);
      for (const m of line.matchAll(/\b(?:wazuh|zeek|opensearch|safeline|suricata|sysmon|caddy)-[a-z]*\d+\b/gi)) hits.push(`${f}:${i + 1}: a tool-named host ${m[0]}`);
    });
  }
  expect(hits).toEqual([]);
});

test("every v0.6.2 catalogue file but the README keeps its bytes; the queue adds only new files", () => {
  const now = files(SYNTH_CATALOGUE_STACK).sort();
  for (const [f, sha] of Object.entries(V062)) {
    if (f === "README.md") continue;
    expect({ f, sha: new Bun.CryptoHasher("sha256").update(readFileSync(join(SYNTH_CATALOGUE_STACK, f))).digest("hex") }).toEqual({ f, sha });
  }
  expect(now.filter((f) => !(f in V062))).toEqual(["pivots-queue.yaml", "sources/itsm.yaml", "types-queue.yaml"]);
});

test("the ITSM source is modelled and free, and lists both tables' columns in order, each with a meaning and a reveals", () => {
  const s = registry.source("itsm")!;
  expect(s.purpose.toLowerCase()).toContain("modelled");
  expect(s.purpose).toContain("change");
  expect(s.quality.toLowerCase()).toContain("modelled");
  expect(s.cost).toEqual({ weight: 0, unit: "USD" });
  expect(s.adhoc).toBe(false);
  expect(s.tables.map((t) => t.name)).toEqual(["itsm_change_request", "itsm_cmdb_ci"]);
  for (const t of s.tables) {
    expect(t.columns.map((c) => c.name)).toEqual(STACK.find((x) => x.name === t.name)!.columns.map((c) => c.name));
    for (const c of t.columns) expect({ c: c.name, ok: c.meaning !== "" && (c.reveals ?? "") !== "" }).toEqual({ c: c.name, ok: true });
  }
  expect(s.tables[0]!.time_column).toBe("opened_at");
  expect(s.tables[1]!.time_column).toBeNull();
  // a change is found by its planned window, so a covering change opened days before needs no wider window
  expect(s.tables[0]!.guarded).toBe(false);
  expect(s.quality).toContain("planned window overlaps the case's window");
  expect(s.quality).not.toContain("widen the window");
  for (const id of QUEUE_PIVOTS.filter((x) => registry.pivot(x)!.source === "itsm")) expect(pivotWeight(registry.pivot(id)!, s)).toBe(0);
});

test("the alert and change types match their samples, and no sample of a v0.6.2 type matches either", () => {
  const types = new Observables(registry.types());
  expect(types.matches("alert", "1759366801.000123")).toBe(true);
  expect(types.matches("change", "CHG0010001")).toBe(true);
  expect(types.matches("alert", "1759366801")).toBe(false);
  expect(types.matches("change", "CHG001")).toBe(false);
  const v = values();
  for (const [t, x] of Object.entries(v)) {
    if (t === "alert" || t === "change") continue;
    expect({ t, alert: types.matches("alert", x), change: types.matches("change", x) }).toEqual({ t, alert: false, change: false });
  }
  expect(types.matches("alert", v.alert!)).toBe(true);
  expect(types.matches("change", v.change!)).toBe(true);
});

test("the queue's six pivots render, pass the guard's checks and return rows on the tiny lake; their yields and notes", async () => {
  const observables = new Observables(registry.types());
  const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
  const deps: PlanDeps = { registry, pool, observables };
  const db = new Database(lakeFile, { readonly: true });
  const one = (sql: string): string => String((db.query(sql).get() as { v: string }).v);
  const changed = one("SELECT cmdb_ci AS v FROM itsm_change_request ORDER BY opened_at LIMIT 1");
  const value: Record<string, string> = {
    alert_to_details: one("SELECT id AS v FROM wazuh_alerts WHERE rule_level >= 8 ORDER BY timestamp LIMIT 1"),
    host_to_alert_ids: one("SELECT agent_name AS v FROM wazuh_alerts WHERE rule_level >= 8 ORDER BY timestamp LIMIT 1"),
    host_to_changes: changed,
    account_to_changes: one("SELECT requested_by AS v FROM itsm_change_request ORDER BY opened_at LIMIT 1"),
    change_to_details: one("SELECT number AS v FROM itsm_change_request ORDER BY opened_at LIMIT 1"),
    host_to_ci: changed,
  };
  db.close();
  const window = { from: iso(dayStart(P, 0)), to: iso(dayStart(P, P.days)) };
  const literals = { from: renderLiteral("window.from", window.from), to: renderLiteral("window.to", window.to) };
  try {
    for (const id of QUEUE_PIVOTS) {
      const p = registry.pivot(id)!;
      const source = registry.source(p.source)!;
      const guards = source.tables.filter((t) => t.guarded).map((t) => ({ table: t.name, time_column: t.time_column, large_columns: t.large_columns }));
      const sql = p.query.replace(PLACEHOLDER, (_m, n: string) => (n === "value" ? renderLiteral(n, value[id]!) : renderLiteral(n, n === "window.from" ? window.from : window.to)));
      expect(() => assertReadOnly(sql)).not.toThrow();
      expect({ id, shape: checkGuardedShape(sql, guards, literals, source.limits.max_rows), rails: checkGuardrails(sql, guards) }).toEqual({ id, shape: [], rails: [] });
      const prepared = await prepare(deps, { pivot: id, value: value[id]!, window });
      if (!("rendered" in prepared)) throw new Error(`${id}: ${prepared.reasons.join("; ")}`);
      const out = await prepared.connector.run(prepared.req);
      expect({ id, rows: out.rows.length > 0 }).toEqual({ id, rows: true });
    }
  } finally {
    pool.closeAll();
  }
  // host_to_alert_ids holds the queue's level only; the alert index is costly, the ITSM free
  expect(registry.pivot("host_to_alert_ids")!.query).toContain("rule_level >= 8");
  expect(registry.pivot("host_to_alert_ids")!.yields).toEqual({ id: "alert", rule_id: "rule" });
  expect(registry.pivot("alert_to_details")!.yields).toEqual({ agent_name: "host", src_ip: "address", rule_id: "rule", technique: "technique" });
  expect(registry.pivot("host_to_changes")!.yields).toEqual({ number: "change", requested_by: "account" });
  expect(registry.pivot("account_to_changes")!.yields).toEqual({ number: "change", cmdb_ci: "host" });
  expect(registry.pivot("change_to_details")!.yields).toEqual({ cmdb_ci: "host", assigned_to: "account" });
  for (const id of ["alert_to_details", "host_to_alert_ids"]) expect(pivotWeight(registry.pivot(id)!, registry.source("wazuh-alerts")!)).toBeGreaterThan(0);
  for (const id of CHANGE_PIVOTS) {
    const p = registry.pivot(id)!;
    expect({ id, overlap: p.query.includes(OVERLAP), opened: /where opened_at/.test(p.query) }).toEqual({ id, overlap: true, opened: false });
    for (const c of ["start_date", "end_date", "approval"]) expect({ id, c, noted: (p.columns?.[c]?.means ?? "") !== "" }).toEqual({ id, c, noted: true });
  }
});

test("a change pivot finds a covering change opened days before, from a window that holds only its planned work", async () => {
  const observables = new Observables(registry.types());
  const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
  const deps: PlanDeps = { registry, pool, observables };
  const db = new Database(lakeFile, { readonly: true });
  // a change opened at least a day before its work, and an emergency one opened after its work began
  const early = db.query("SELECT number, cmdb_ci, requested_by, assigned_to, opened_at, start_date, end_date FROM itsm_change_request WHERE julianday(start_date) - julianday(opened_at) >= 1 ORDER BY opened_at, cmdb_ci LIMIT 1").get() as Record<string, string>;
  const late = db.query("SELECT number, cmdb_ci, requested_by, assigned_to, opened_at, start_date, end_date FROM itsm_change_request WHERE opened_at > start_date ORDER BY opened_at, cmdb_ci LIMIT 1").get() as Record<string, string> | null;
  db.close();
  expect(early).not.toBeNull();
  try {
    for (const c of late === null ? [early] : [early, late]) {
      // the case window: an hour inside the change's planned work, after it was opened (or, for the emergency, before)
      const from = new Date(Date.parse(c.start_date!) + 60_000).toISOString();
      const window = { from, to: new Date(Date.parse(from) + 3_600_000).toISOString() };
      if (c === early) expect(Date.parse(c.opened_at!)).toBeLessThan(Date.parse(window.from));
      for (const [id, value] of [["host_to_changes", c.cmdb_ci], ["account_to_changes", c.assigned_to], ["account_to_changes", c.requested_by], ["change_to_details", c.number]] as const) {
        const prepared = await prepare(deps, { pivot: id, value: value!, window });
        if (!("rendered" in prepared)) throw new Error(`${id}: ${prepared.reasons.join("; ")}`);
        const out = await prepared.connector.run(prepared.req);
        // the change's own row: by its number, or (change_to_details, by number already) by its host
        const [col, want] = id === "change_to_details" ? ["cmdb_ci", c.cmdb_ci!] : ["number", c.number!];
        const at = out.columns.indexOf(col);
        expect({ id, value, found: at >= 0 && out.rows.some((r) => r[at] === want) }).toEqual({ id, value, found: true });
      }
    }
    // a window before the work, after it was opened, finds nothing of that change on its host
    const before = { from: new Date(Date.parse(early.start_date!) - 7_200_000).toISOString(), to: new Date(Date.parse(early.start_date!) - 3_600_000).toISOString() };
    const prepared = await prepare(deps, { pivot: "change_to_details", value: early.number!, window: before });
    if (!("rendered" in prepared)) throw new Error(prepared.reasons.join("; "));
    expect((await prepared.connector.run(prepared.req)).rows).toEqual([]);
  } finally {
    pool.closeAll();
  }
});

test("host_to_ci renders, passes the guard's checks and returns the host's CI on the tiny lake, free, its criticality and exposure noted", async () => {
  const observables = new Observables(registry.types());
  const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
  const deps: PlanDeps = { registry, pool, observables };
  const host = company.hosts.find((h) => h.role === "server")!.name;
  const p = registry.pivot("host_to_ci")!;
  const source = registry.source(p.source)!;
  expect(p.source).toBe("itsm");
  expect(pivotWeight(p, source)).toBe(0);
  expect(p.yields).toEqual({ owned_by: "account" });
  expect(p.needs_window).toBe(false);
  for (const c of ["business_criticality", "u_internet_facing", "u_data_class"]) expect({ c, noted: (p.columns?.[c]?.means ?? "") !== "" }).toEqual({ c, noted: true });
  const sql = p.query.replace(PLACEHOLDER, (_m, n: string) => renderLiteral(n, host));
  expect(() => assertReadOnly(sql)).not.toThrow();
  expect(checkGuardrails(sql, [])).toEqual([]);
  try {
    const prepared = await prepare(deps, { pivot: p.id, value: host, window: { from: iso(dayStart(P, 0)), to: iso(dayStart(P, P.days)) } });
    if (!("rendered" in prepared)) throw new Error(prepared.reasons.join("; "));
    const out = await prepared.connector.run(prepared.req);
    expect(out.rows.length).toBe(1);
  } finally {
    pool.closeAll();
  }
});
