// SPDX-License-Identifier: Apache-2.0
// pivot v0.6.0, Task 6: the eleven storylines of the stack layout. One TINY stack lake is built once with the eleven placed, their
// quiet and the stack mess, as a build does, in a fresh temporary folder; each task's seed route and a chain of the stack catalogue's
// pivots are followed with the fakeathena connector, and each storyline's evidence is held against the lake.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { ConnectorPool } from "../../src/connectors";
import type { PlanDeps } from "../../src/connectors/deps";
import { explore } from "../../src/plan/explore";
import { prepare } from "../../src/plan/render";
import { Secrets } from "../../src/secrets";
import { makeCompany, type Company } from "../../src/synth/company";
import { buildLake } from "../../src/synth/lake";
import { makeMess } from "../../src/synth/mess";
import { DEFAULT_PARAMS, TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { SYNTH_CATALOGUE_STACK, SYNTH_STORYLINES_STACK } from "../../src/synth/paths";
import { loadStorylines, placeStorylines, type Placed, type Storyline } from "../../src/synth/storyline";
import { rowHost } from "../../src/synth/stack/itsm";
import { tablesOf } from "../../src/synth/tables";
import { GROUND_TRUTH_FORMAT, LIKELIHOOD_TERMS, partProblem, readGroundTruth, TRUTH_LIMITS, type GroundTruth, type TruthPart } from "../../src/synth/truth";

const P: SynthParams = { ...TINY_PARAMS, layout: "stack" };
/** The eleven, their case types and verdicts (global-constraints §Stack storylines). */
const ELEVEN: Record<string, { case_type: string; malicious: boolean }> = {
  "backup-job": { case_type: "large-transfer", malicious: false },
  "crypto-miner": { case_type: "suspicious-process", malicious: true },
  "insider-exfil": { case_type: "large-transfer", malicious: true },
  "it-admin": { case_type: "suspicious-process", malicious: false },
  "password-spray": { case_type: "suspicious-signin", malicious: true },
  "phish-chain": { case_type: "suspicious-process", malicious: true },
  "smart-tv": { case_type: "unknown-device", malicious: false },
  "ssh-key": { case_type: "suspicious-signin", malicious: true },
  "travel-ssh": { case_type: "suspicious-signin", malicious: false },
  "waf-burst": { case_type: "web-attack", malicious: true },
  "firewall-beacon": { case_type: "blocked-connection", malicious: true },
};
const IDS = Object.keys(ELEVEN).sort();

let dir: string;
let company: Company;
let stories: Storyline[];
let placed: Placed[];
let leftOut: { id: string; why: string }[];
let db: Database;
let registry: Registry;
let observables: Observables;
let pool: ConnectorPool;
let deps: PlanDeps;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pivot-storylines-stack-"));
  company = makeCompany(P);
  stories = loadStorylines(SYNTH_STORYLINES_STACK, "stack");
  const r = placeStorylines(stories, company);
  placed = r.placed;
  leftOut = r.left_out;
  const mess = makeMess(company, { keep: r.keep, hosts: r.hosts, held: r.held });
  const lake = buildLake(join(dir, "lake.sqlite"), company, { sources: [r.source], transforms: [r.quiet, ...mess.transforms] });
  db = new Database(lake.file, { readonly: true });
  cpSync(SYNTH_CATALOGUE_STACK, join(dir, "root"), { recursive: true });
  registry = Registry.load([{ path: join(dir, "root"), trusted: true, credentials: [] }]);
  observables = new Observables(registry.types());
  pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
  deps = { registry, pool, observables };
});
afterAll(() => {
  pool?.closeAll();
  db?.close();
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
});

type R = Record<string, string | number | null>;
const all = (sql: string, ...args: (string | number)[]): R[] => db.query(sql).all(...args) as R[];
const one = (id: string): Placed => {
  const p = placed.find((x) => x.storyline.id === id);
  expect({ id, placed: p !== undefined }).toEqual({ id, placed: true });
  return p!;
};
const truth = (id: string): GroundTruth => one(id).truth;
const entity = (id: string, role: string): string => {
  const e = truth(id).entities.find((x) => x.role === role);
  expect({ id, role, found: e !== undefined }).toEqual({ id, role, found: true });
  return e!.value;
};
const ms = (x: unknown): number => Date.parse(String(x));
const textColumns = tablesOf("stack").map((t) => ({ name: t.name, columns: t.columns.filter((c) => c.sql === "TEXT").map((c) => c.name) }));

const intColumns = tablesOf("stack").map((t) => ({ name: t.name, columns: t.columns.filter((c) => c.sql === "INTEGER").map((c) => c.name) }));
/** True when some text cell of the lake is `value`, or holds it; or, for a whole number, some integer cell is it. */
function inLake(value: string): boolean {
  // a URL is what the pivots make of a request's host and path
  if (/^https:\/\//.test(value)) {
    return db.query("SELECT 1 AS x FROM waf_requests WHERE 'https://' || host || uri = ? UNION ALL SELECT 1 FROM ocsf_http_activity WHERE 'https://' || http_request_host || http_request_uri = ? LIMIT 1").get(value, value) !== null;
  }
  if (/^\d{1,15}$/.test(value)) {
    for (const t of intColumns) {
      if (t.columns.length === 0) continue;
      const where = t.columns.map((c) => `"${c}" = ?`).join(" OR ");
      if (db.query(`SELECT 1 AS x FROM "${t.name}" WHERE ${where} LIMIT 1`).get(...t.columns.map(() => Number(value))) !== null) return true;
    }
  }
  for (const t of textColumns) {
    // Sysmon writes hashes in upper case: compared without case
    const where = t.columns.map((c) => `instr(lower("${c}"), lower(?)) > 0`).join(" OR ");
    if (db.query(`SELECT 1 AS x FROM "${t.name}" WHERE ${where} LIMIT 1`).get(...t.columns.map(() => value)) !== null) return true;
  }
  return false;
}

/** The scored entities of a truth: the keys of its entities set part, as type:value. */
const scored = (t: GroundTruth): string[] => {
  const part = t.parts!.find((p) => p.scorer === "set" && p.field === "entities");
  return part !== undefined && part.scorer === "set" ? part.truth.map((x) => x.key) : [];
};
const weightOf = (p: TruthPart | undefined): number | null => (p !== undefined && "weight" in p ? (p.weight ?? null) : null);
const keyOf = (type: string, value: string): string => `${type.toLowerCase()}:${value.trim().toLowerCase()}`;

/** A pivot run with the task's window through the fakeathena connector. */
async function run(pivot: string, value: string, window: GroundTruth["task"]["window"]): Promise<(string | number | null)[][]> {
  const prepared = await prepare(deps, { pivot, value, window });
  if (!("rendered" in prepared)) throw new Error(`${pivot} ${value}: ${prepared.reasons.join("; ")}`);
  const out = await prepared.connector.run({ ...prepared.req, budget: 50 });
  return out.rows as (string | number | null)[][];
}

// ---- loading and placing ------------------------------------------------------------------------------------------------

test("the eleven load for the stack layout, with their case types and verdicts, and none leaves rows to the mess", () => {
  expect(readdirSync(SYNTH_STORYLINES_STACK).filter((f) => f.endsWith(".yaml")).sort()).toEqual(IDS.map((id) => `${id}.yaml`));
  expect(stories.map((s) => s.id)).toEqual(IDS);
  for (const s of stories) {
    expect({ id: s.id, case_type: s.case_type, malicious: s.malicious }).toEqual({ id: s.id, ...ELEVEN[s.id]! });
    expect({ id: s.id, mess: s.mess }).toEqual({ id: s.id, mess: [] });
    expect(s.span_days).toBeLessThanOrEqual(TINY_PARAMS.days);
  }
  // a stack storyline is not a generic one: the generic tables do not hold its events
  expect(() => loadStorylines(SYNTH_STORYLINES_STACK)).toThrow();
});

test("each places in TINY and in DEFAULT", () => {
  expect(leftOut).toEqual([]);
  expect(placed.map((p) => p.storyline.id).sort()).toEqual(IDS);
  const big = placeStorylines(stories, makeCompany({ ...DEFAULT_PARAMS, layout: "stack" }));
  expect(big.left_out).toEqual([]);
  expect(big.placed.map((p) => p.storyline.id).sort()).toEqual(IDS);
});

test("each truth is format 2, its parts pass partProblem, at the default weights; a malicious one forbids benign", () => {
  for (const p of placed) {
    const t = p.truth;
    const id = t.storyline;
    expect(readGroundTruth(new TextEncoder().encode(JSON.stringify(t)))).not.toBeNull();
    expect(t.format).toBe(GROUND_TRUTH_FORMAT);
    expect(GROUND_TRUTH_FORMAT).toBe(2);
    expect(t.kind).toBe("storyline");
    t.parts!.forEach((part, i) => expect({ id, i, problem: partProblem(part, i) }).toEqual({ id, i, problem: null }));
    expect({ id, claims_weight: t.claims_weight }).toEqual({ id, claims_weight: 50 });
    const byId = new Map(t.parts!.map((x) => [x.id, x]));
    const verdict = byId.get("verdict")!;
    expect(verdict.scorer).toBe("label");
    expect(weightOf(verdict)).toBe(30);
    if (verdict.scorer === "label") {
      expect(verdict.truth).toBe(t.malicious ? "hostile" : "benign");
      if (!t.malicious) expect(verdict.credit).toEqual({ undetermined: 250 });
    }
    const ents = byId.get("entities")!;
    expect({ id, scorer: ents.scorer, weight: weightOf(ents), beta2: ents.scorer === "set" ? ents.beta2 : null }).toEqual({ id, scorer: "set", weight: 10, beta2: 1 });
    const win = byId.get("window")!;
    expect({ id, scorer: win.scorer, weight: weightOf(win), slack: win.scorer === "interval" ? win.slack_ms : null }).toEqual({ id, scorer: "interval", weight: 10, slack: 900000 });
    const forbid = byId.get("not-benign");
    if (t.malicious) expect({ id, forbid: forbid?.scorer === "forbid" ? forbid.values : null }).toEqual({ id, forbid: ["benign"] });
    else expect({ id, forbid: forbid === undefined }).toEqual({ id, forbid: true });
  }
});

test("each truth is within a known answer's limits; its entities are typed, in the lake, and every claim names one", () => {
  for (const p of placed) {
    const t = p.truth;
    const id = t.storyline;
    expect(t.summary.length).toBeLessThanOrEqual(TRUTH_LIMITS.summary);
    expect(t.findings.length).toBeGreaterThanOrEqual(3);
    expect(t.findings.length).toBeLessThanOrEqual(6);
    for (const f of t.findings) {
      expect(f.claim.length).toBeLessThanOrEqual(TRUTH_LIMITS.claim);
      expect(LIKELIHOOD_TERMS as readonly string[]).toContain(f.likelihood);
      expect({ id, claim: f.claim, names: t.entities.some((e) => f.claim.includes(e.value)) }).toEqual({ id, claim: f.claim, names: true });
    }
    expect(t.entities.length).toBeGreaterThanOrEqual(2);
    for (const e of t.entities) {
      expect({ id, type: e.type, value: e.value, typed: observables.matches(e.type, e.value) }).toEqual({ id, type: e.type, value: e.value, typed: true });
      expect({ id, value: e.value, inLake: inLake(e.value) }).toEqual({ id, value: e.value, inLake: true });
      // an entity is a value a pivot returns: a hash in lower case, an account without the domain
      if (e.type === "hash") expect(e.value).toBe(e.value.toLowerCase());
      if (e.type === "account") expect(e.value.includes("\\")).toBe(false);
    }
    expect(scored(t).length).toBeGreaterThanOrEqual(2);
    // the truth's events reach the derived tables its archive rows give, and they are in the lake
    for (const ev of t.events) expect({ id, table: ev.table, rows: ev.rows > 0 }).toEqual({ id, table: ev.table, rows: true });
  }
});

test("an investigator sees no storyline's id and no verdict: not in a task, not in a storyline's rows", () => {
  for (const p of placed) {
    const id = p.storyline.id;
    const seen = [p.truth.task.title, p.truth.task.question, ...p.truth.task.starting.map((s) => s.value)].join("\n");
    expect({ id, seen: /\b(benign|malicious|hostile)\b/i.test(seen) || seen.includes(id) }).toEqual({ id, seen: false });
    for (const [table, rows] of p.rows) {
      for (const row of rows) for (const v of Object.values(row)) if (typeof v === "string" && v.includes(id)) throw new Error(`${id}: a row of ${table} names the storyline's id: ${v.slice(0, 120)}`);
    }
  }
});

// ---- the seed route and the chains ------------------------------------------------------------------------------------

test("each task's start value, run through its seed route on the TINY stack lake, returns a row naming another entity of its truth", async () => {
  for (const p of placed) {
    const t = p.truth;
    const id = t.storyline;
    expect(t.task.seed_route.length).toBe(1);
    const pivot = registry.pivot(t.task.seed_route[0]!);
    expect({ id, pivot: pivot?.id ?? null }).toEqual({ id, pivot: t.task.seed_route[0]! });
    const start = t.task.starting[0]!;
    expect({ id, from: pivot!.from }).toEqual({ id, from: start.type });
    expect(observables.matches(start.type, start.value)).toBe(true);
    expect(t.task.question).toContain(start.value);
    expect(t.task.want).not.toBe("");
    const rows = await run(pivot!.id, start.value, t.task.window);
    const others = new Set(t.entities.map((e) => e.value).filter((v) => v !== start.value));
    const named = rows.some((row) => row.some((cell) => cell !== null && others.has(String(cell))));
    expect({ id, seed: pivot!.id, named }).toEqual({ id, seed: pivot!.id, named: true });
  }
});

/**
 * Each storyline's chain: a pivot and the role of the entity it starts from ("start": the task's first starting value), and
 * "empty" where the empty answer is the evidence. Every value it is run from must have been reached before.
 */
const CHAINS: Record<string, [string, string, "empty"?][]> = {
  "backup-job": [["host_to_agent", "start"], ["address_conns_out", "server-address"], ["address_to_dns_queries", "server-address"], ["host_to_linux_commands", "server"]],
  "crypto-miner": [
    ["host_to_vulns", "start"], ["host_to_file_changes", "server"], ["host_to_linux_commands", "server"], ["address_to_dns_queries", "server-address"],
    ["address_conns_out", "server-address"], ["address_to_suricata_alerts", "server-address"],
  ],
  "insider-exfil": [
    ["account_to_group_changes", "start"], ["account_to_windows_logons", "insider"], ["address_to_agent", "workstation-address"],
    ["host_to_sysmon_network", "workstation"], ["address_conns_out", "workstation-address"],
  ],
  "it-admin": [["host_to_processes", "start"], ["host_to_logons", "first-host"], ["account_to_linux_commands", "admin"]],
  "password-spray": [["address_to_honeypot", "start"], ["address_to_ssh_logins", "attacker"], ["host_to_linux_commands", "target"]],
  "phish-chain": [
    ["host_to_processes", "start"], ["host_to_agent", "workstation"], ["host_to_file_changes", "workstation"], ["host_to_sysmon_network", "workstation"],
    ["account_to_windows_logons", "victim"], ["host_to_processes", "second-host"],
  ],
  "smart-tv": [
    ["address_to_unifi_client", "start"], ["address_to_agent", "address", "empty"], ["address_to_dns_queries", "address"], ["address_conns_out", "address"],
    ["address_blocked_from", "address"],
  ],
  "ssh-key": [
    ["account_to_ssh_logins", "start"], ["address_to_agent", "workstation-address"], ["host_to_processes", "workstation"], ["host_to_linux_commands", "build-server"],
    ["address_conns_in", "attacker"],
  ],
  "travel-ssh": [["account_to_ssh_logins", "start"], ["account_to_linux_commands", "traveller"]],
  "waf-burst": [["address_to_waf_events", "start"], ["waf_event_to_requests", "attack-event"], ["address_to_web_requests", "scanner"], ["address_to_honeypot", "scanner"]],
  "firewall-beacon": [["host_to_firewall_blocks", "start"], ["host_to_processes", "workstation"], ["host_to_agent", "workstation"], ["address_conns_out", "workstation-address"]],
};

test("each storyline's entities are reached: a chain of the stack catalogue's pivots from the start, in the task's window, arrives at every one a malicious truth names and every one a benign truth scores", async () => {
  expect(Object.keys(CHAINS).sort()).toEqual(IDS);
  for (const [id, chain] of Object.entries(CHAINS)) {
    const t = truth(id);
    expect(chain[0]![0]).toBe(t.task.seed_route[0]!);
    const reached = new Set<string>(t.task.starting.map((s) => s.value));
    for (const [pivot, role, empty] of chain) {
      const value = role === "start" ? t.task.starting[0]!.value : entity(id, role);
      expect({ id, pivot, value, reached: reached.has(value) }).toEqual({ id, pivot, value, reached: true });
      const rows = await run(pivot, value, t.task.window);
      expect({ id, pivot, rows: rows.length > 0 }).toEqual({ id, pivot, rows: empty !== "empty" });
      for (const row of rows) for (const cell of row) if (cell !== null) reached.add(String(cell));
    }
    const want = t.malicious ? t.entities : t.entities.filter((e) => scored(t).includes(keyOf(e.type, e.value)));
    for (const e of want) expect(`${id} ${e.role} ${e.value}: ${reached.has(e.value) ? "reached" : "not reached"}`).toBe(`${id} ${e.role} ${e.value}: reached`);
  }
});

test("each storyline's start with its truth entities' types as goals is complete at five hops", () => {
  for (const p of placed) {
    const t = p.truth;
    const goals = [...new Set(t.entities.map((e) => e.type))].filter((x) => x !== t.task.starting[0]!.type).map((type) => ({ kind: "type" as const, type }));
    const plan = explore(registry, observables, { starts: [{ type: t.task.starting[0]!.type }], goals, window: t.task.window, limits: { max_hops: 5 } });
    expect({ id: t.storyline, complete: plan.complete }).toEqual({ id: t.storyline, complete: true });
    for (const g of plan.goals) expect({ id: t.storyline, goal: g.key, routes: g.routes.length > 0 }).toEqual({ id: t.storyline, goal: g.key, routes: true });
  }
});

// ---- each storyline's evidence ------------------------------------------------------------------------------------------

const archive = (where: string, ...args: (string | number)[]): R[] => all(`SELECT * FROM wazuh_events WHERE ${where} ORDER BY event_timestamp`, ...args);
const distinct = (rows: R[]): R[] => {
  // the mess's re-sent buffer writes some sensor rows twice, differing only in ingested_at
  const seen = new Set<string>();
  return rows.filter((r) => { const k = JSON.stringify({ ...r, ingested_at: null }); if (seen.has(k)) return false; seen.add(k); return true; });
};

test("backup-job: three nights of about 48 GB from the server to the storage address, each by the backup daemon a minute before", () => {
  const server = entity("backup-job", "server-address");
  const store = entity("backup-job", "store");
  const conns = distinct(archive("decoder_name = 'zeek-conn' AND json_extract(data_json, '$.srcip') = ? AND json_extract(data_json, '$.dstip') = ? AND json_extract(full_log, '$.orig_bytes') > 1000000000", server, store));
  expect(conns.length).toBe(3);
  for (const c of conns) expect(JSON.parse(String(c.full_log)).orig_bytes).toBe(48_000_000_000);
  const runs = archive("agent_name = ? AND decoder_name = 'auditd' AND json_extract(data_json, '$.audit.exe') = '/opt/example/bin/backupd'", entity("backup-job", "server"));
  expect(runs.length).toBe(3);
  expect(new Set(conns.map((c) => String(c.event_timestamp).slice(0, 10))).size).toBe(3);
});

test("crypto-miner: the open finding is before the miner, which runs from /tmp, resolves the pool and calls it every ten minutes; Suricata names it", () => {
  const server = entity("crypto-miner", "server");
  const ip = entity("crypto-miner", "server-address");
  const pool = entity("crypto-miner", "pool-address");
  const finding = all("SELECT time FROM ocsf_vulnerability_finding WHERE resource_name = ? AND vuln_cve = 'CVE-2099-0451'", server);
  expect(finding.length).toBe(1);
  // the background's package builds run from /tmp too (the queue's q.tmp_exec): the miner is the run that names the pool
  const ran = archive("agent_name = ? AND rule_id = '100310' AND instr(full_log, ?) > 0", server, entity("crypto-miner", "pool"));
  expect(ran.length).toBe(1);
  expect(ms(finding[0]!.time)).toBeLessThan(ms(ran[0]!.event_timestamp));
  expect(String(ran[0]!.full_log)).toContain(entity("crypto-miner", "pool"));
  const added = all("SELECT file_path FROM ocsf_file_activity WHERE agent_name = ? AND file_hash_sha256 = ?", server, entity("crypto-miner", "miner"));
  expect(added.length).toBe(1);
  const calls = distinct(archive("decoder_name = 'zeek-conn' AND json_extract(data_json, '$.srcip') = ? AND json_extract(data_json, '$.dstip') = ? AND json_extract(data_json, '$.dstport') = '3333'", ip, pool));
  expect(calls.length).toBeGreaterThanOrEqual(12);
  for (let i = 1; i < calls.length; i++) expect(Math.abs(ms(calls[i]!.event_timestamp) - ms(calls[i - 1]!.event_timestamp) - 600_000)).toBeLessThan(60_000);
  const alerts = all("SELECT 1 FROM wazuh_alerts WHERE rule_id = '100610' AND json_extract(data_json, '$.alert.signature') = 'SYNTH POLICY coin mining pool login' AND json_extract(data_json, '$.src_ip') = ?", ip);
  expect(alerts.length).toBe(1);
  expect(all("SELECT 1 FROM ocsf_detection_finding WHERE rule_id = '100310' AND agent_name = ? AND time = ?", server, String(ran[0]!.event_timestamp)).length).toBe(1);
});

test("insider-exfil: the insider added its own account to the share group the day before fourteen large uploads after hours", () => {
  const account = entity("insider-exfil", "insider");
  const changes = archive("rule_id = '100104' AND json_extract(data_json, '$.win.eventdata.subjectUserName') = ?", account);
  expect(changes.length).toBe(1);
  expect(changes[0]!.agent_name).toBe(entity("insider-exfil", "file-server"));
  const sid = JSON.parse(String(changes[0]!.data_json)).win.eventdata.memberSid as string;
  expect(sid.endsWith(`-${1000 + company.users.findIndex((u) => u.account === account)}`)).toBe(true);
  const ups = distinct(archive("decoder_name = 'zeek-conn' AND json_extract(data_json, '$.srcip') = ? AND json_extract(data_json, '$.dstip') = ? AND json_extract(full_log, '$.orig_bytes') > 1000000", entity("insider-exfil", "workstation-address"), entity("insider-exfil", "storage-address")));
  expect(ups.length).toBe(14);
  expect(new Set(ups.map((r) => String(r.event_timestamp).slice(0, 10))).size).toBe(2);
  for (const r of ups) {
    expect(Number(String(r.event_timestamp).slice(11, 13))).toBeGreaterThanOrEqual(19);
    expect(JSON.parse(String(r.full_log)).orig_bytes).toBe(180_000_000);
  }
  expect(ms(changes[0]!.event_timestamp)).toBeLessThan(ms(ups[0]!.event_timestamp));
  // the uploads are far above what the workstation usually sends
  const usual = all("SELECT max(traffic_bytes_out) AS n FROM ocsf_network_activity WHERE src_endpoint_ip = ? AND dst_endpoint_ip <> ?", entity("insider-exfil", "workstation-address"), entity("insider-exfil", "storage-address"));
  expect(Number(usual[0]!.n ?? 0) * 100).toBeLessThan(180_000_000);
});

test("it-admin: the same two hashes ran as the administrator on five workstations, on two days", () => {
  const admin = entity("it-admin", "admin");
  const ran = archive("json_extract(data_json, '$.win.system.eventID') = '1' AND json_extract(data_json, '$.win.eventdata.user') = ?", `CORP\\${admin}`);
  const script = ran.filter((r) => String(JSON.parse(String(r.data_json)).win.eventdata.hashes).toLowerCase().includes(entity("it-admin", "script")));
  expect(script.length).toBe(10);
  expect(new Set(script.map((r) => r.agent_name)).size).toBe(5);
  expect(new Set(script.map((r) => String(r.event_timestamp).slice(0, 10))).size).toBe(2);
  expect(script.some((r) => String(r.full_log).includes("deploy.corp.example"))).toBe(true);
  expect(company.users.find((u) => u.account === admin)!.role).toBe("admin");
});

test("it-admin, travel-ssh and backup-job: an approved change request covers each of their queue-level rows on its host (slice 18)", () => {
  const want: Record<string, { type: string; by: string; hosts: number }> = {
    "it-admin": { type: "normal", by: entity("it-admin", "admin"), hosts: 5 },
    "travel-ssh": { type: "standard", by: entity("travel-ssh", "traveller"), hosts: 1 },
    "backup-job": { type: "standard", by: company.hosts.find((h) => h.name === entity("backup-job", "server"))!.owner, hosts: 1 },
  };
  for (const [id, w] of Object.entries(want)) {
    const p = one(id);
    const changes = p.rows.get("itsm_change_request") ?? [];
    expect({ id, types: [...new Set(changes.map((c) => c.type))], by: [...new Set(changes.map((c) => c.requested_by))], approval: [...new Set(changes.map((c) => c.approval))] })
      .toEqual({ id, types: [w.type], by: [w.by], approval: ["approved"] });
    expect(new Set(changes.map((c) => c.cmdb_ci)).size).toBe(w.hosts);
    const alerts = (p.rows.get("wazuh_events") ?? []).filter((r) => Number(r.rule_level) >= 8);
    expect({ id, alerts: alerts.length > 0 }).toEqual({ id, alerts: true });
    for (const a of alerts) {
      const at = String(a.event_timestamp), host = rowHost(company, a);
      const covered = changes.some((c) => c.cmdb_ci === host && String(c.start_date) <= at && at < String(c.end_date));
      expect({ id, at, host, covered }).toEqual({ id, at, host, covered: true });
    }
  }
  // the travelling member of staff's change says so
  expect(one("travel-ssh").rows.get("itsm_change_request")![0]!.short_description).toBe("Remote administration while travelling");
});

test("password-spray: the trap saw the address first; many accounts failed over SSH, one succeeded, then ran a command from /tmp", () => {
  const address = entity("password-spray", "attacker");
  const victim = entity("password-spray", "victim");
  const auth = all("SELECT user_name, status, time FROM ocsf_authentication WHERE src_endpoint_ip = ? ORDER BY time", address);
  const ok = auth.filter((r) => r.status === "Success");
  const failed = auth.filter((r) => r.status !== "Success");
  expect(ok.map((r) => r.user_name)).toEqual([victim]);
  expect(new Set(failed.map((r) => r.user_name)).size).toBeGreaterThanOrEqual(5);
  expect(failed.every((r) => ms(r.time) < ms(ok[0]!.time))).toBe(true);
  const trap = all("SELECT event_time FROM honeypot_events WHERE src_ip = ?", address);
  expect(trap.length).toBeGreaterThan(0);
  expect(ms(trap[0]!.event_time)).toBeLessThan(ms(auth[0]!.time));
  expect(archive("rule_id = '100402' AND agent_name = ?", entity("password-spray", "target")).length).toBe(1);
  expect(archive("rule_id = '100310' AND agent_name = ?", entity("password-spray", "target")).length).toBe(1);
  expect(company.hosts.some((h) => h.ip === address)).toBe(false);
});

test("phish-chain: the lure's download, the script host under the writer, the beacon every ten minutes, a credential tool, two logons from the workstation", () => {
  const ws = entity("phish-chain", "workstation");
  const ip = entity("phish-chain", "workstation-address");
  const c2 = entity("phish-chain", "beacon");
  const script = archive("agent_name = ? AND rule_id = '100210'", ws);
  expect(script.length).toBe(1);
  const ev = JSON.parse(String(script[0]!.data_json)).win.eventdata;
  const writer = archive("agent_name = ? AND json_extract(data_json, '$.win.eventdata.processGuid') = ?", ws, ev.parentProcessGuid);
  expect(writer.length).toBe(1);
  expect(JSON.parse(String(writer[0]!.data_json)).win.eventdata.image).toContain("writer.exe");
  const beacons = distinct(archive("decoder_name = 'zeek-conn' AND json_extract(data_json, '$.srcip') = ? AND json_extract(data_json, '$.dstip') = ? AND json_extract(full_log, '$.orig_bytes') = 1840", ip, c2));
  expect(beacons.length).toBe(36);
  for (let i = 1; i < beacons.length; i++) expect(Math.abs(ms(beacons[i]!.event_timestamp) - ms(beacons[i - 1]!.event_timestamp) - 600_000)).toBeLessThan(60_000);
  expect(archive("agent_name = ? AND rule_id = '100212'", ws).length).toBe(1);
  const logons = archive("rule_id = '100100' AND json_extract(data_json, '$.win.eventdata.ipAddress') = ? AND json_extract(data_json, '$.win.eventdata.logonType') = '3'", ip);
  // the noise signs people in to the Windows servers from their own workstations too: the two hosts are among those reached
  const reachedHosts = new Set(logons.filter((r) => JSON.parse(String(r.data_json)).win.eventdata.targetUserName === entity("phish-chain", "victim")).map((r) => r.agent_name));
  for (const h of [entity("phish-chain", "second-host"), entity("phish-chain", "third-host")]) expect({ h, logon: reachedHosts.has(h) }).toEqual({ h, logon: true });
  for (const h of [entity("phish-chain", "second-host"), entity("phish-chain", "third-host")]) expect(archive("agent_name = ? AND rule_id = '100211' AND json_extract(data_json, '$.win.eventdata.image') = ?", h, "C:\\Temp\\stager.exe").length).toBe(1);
  expect(all("SELECT 1 FROM ocsf_file_activity WHERE agent_name = ? AND file_hash_sha256 = ?", ws, entity("phish-chain", "attachment")).length).toBe(1);
});

test("smart-tv: the device is not in the agent list; UniFi saw it join the guest WiFi, and the gateway blocked its discovery traffic into corp", () => {
  const ip = entity("smart-tv", "address");
  expect(all("SELECT 1 FROM wazuh_agents WHERE agent_ip = ? OR mac = ?", ip, entity("smart-tv", "device")).length).toBe(0);
  const joins = archive("rule_id = '100901' AND json_extract(data_json, '$.srcip') = ?", ip);
  expect(joins.length).toBeGreaterThan(0);
  expect(String(joins[0]!.full_log)).toContain(`UNIFIclientMac=${entity("smart-tv", "device")}`);
  const blocks = archive("rule_id = '100900' AND json_extract(data_json, '$.srcip') = ?", ip);
  expect(blocks.length).toBeGreaterThan(0);
  for (const b of blocks) expect(String(b.full_log)).toContain("UNIFIsrcZone=Guest");
});

test("ssh-key: the deploy key was typed into a commit, tried once from inside, and two days later used at night from outside to send a repository out", () => {
  const attacker = entity("ssh-key", "attacker");
  const auth = all("SELECT src_endpoint_ip, time FROM ocsf_authentication WHERE user_name = 's.deploy' AND source_decoder = 'sshd' ORDER BY time");
  const outside = auth.filter((r) => r.src_endpoint_ip === attacker);
  expect(outside.length).toBe(1);
  const inside = auth.filter((r) => r.src_endpoint_ip === entity("ssh-key", "workstation-address"));
  expect(inside.length).toBe(1);
  expect(ms(outside[0]!.time) - ms(inside[0]!.time)).toBeGreaterThan(24 * 3_600_000);
  const commit = archive("agent_name = ? AND json_extract(data_json, '$.win.system.eventID') = '1' AND json_extract(data_json, '$.win.eventdata.commandLine') LIKE '%s.deploy%'", entity("ssh-key", "workstation"));
  expect(commit.length).toBe(1);
  const up = distinct(archive("decoder_name = 'zeek-conn' AND json_extract(data_json, '$.srcip') = ? AND json_extract(data_json, '$.dstip') = ?", entity("ssh-key", "build-address"), attacker));
  expect(up.length).toBe(1);
});

test("travel-ssh: three days of public-key sign-ins from the hotel's address, none failed, and the traveller's workstation silent on those days", () => {
  const traveller = entity("travel-ssh", "traveller");
  const away = entity("travel-ssh", "travel-address");
  const auth = all("SELECT status, auth_protocol, time FROM ocsf_authentication WHERE user_name = ? AND src_endpoint_ip = ?", traveller, away);
  expect(auth.length).toBe(3);
  expect(auth.every((r) => r.status === "Success")).toBe(true);
  expect(new Set(auth.map((r) => String(r.time).slice(0, 10))).size).toBe(3);
  const days = [...new Set(auth.map((r) => String(r.time).slice(0, 10)))];
  const ws = entity("travel-ssh", "workstation");
  for (const d of days) expect({ d, rows: all("SELECT count(*) AS n FROM wazuh_events WHERE agent_name = ? AND substr(event_timestamp, 1, 10) = ?", ws, d)[0]!.n }).toEqual({ d, rows: 0 });
});

test("waf-burst: SafeLine denied 140 requests and passed 3, which Caddy answered 404, 404 and 400; the trap saw the address first", () => {
  const scanner = entity("waf-burst", "scanner");
  const id = Number(entity("waf-burst", "attack-event"));
  const ev = all("SELECT deny_count, pass_count, host FROM safeline_attack_events WHERE id = ?", id);
  expect(ev).toEqual([{ deny_count: 140, pass_count: 3, host: entity("waf-burst", "site") }]);
  const reqs = all("SELECT action, attack_type, payload FROM waf_requests WHERE event_id = ? AND client_ip = ?", id, scanner);
  expect(reqs.filter((r) => r.action === "deny").length).toBe(140);
  expect(reqs.filter((r) => r.action === "pass").length).toBe(3);
  expect(new Set(reqs.map((r) => r.attack_type))).toEqual(new Set(["sqli", "xss", "path_traversal"]));
  const web = all("SELECT http_response_code FROM ocsf_http_activity WHERE src_endpoint_ip = ? AND http_request_host = ? AND http_request_uri IN ('/catalog/item?id=301', '/help/search?q=302', '/static/app.js?v=303') ORDER BY time", scanner, entity("waf-burst", "site"));
  expect(web.map((r) => r.http_response_code)).toEqual([404, 404, 400]);
  expect(all("SELECT 1 FROM honeypot_events WHERE src_ip = ?", scanner).length).toBeGreaterThan(0);
});

test("firewall-beacon: a new binary from a temp folder tries one outside address every five minutes; UniFi blocks each try and Zeek sees each rejected", () => {
  const ws = entity("firewall-beacon", "workstation");
  const ip = entity("firewall-beacon", "workstation-address");
  const c2 = entity("firewall-beacon", "beacon");
  expect(archive("agent_name = ? AND rule_id = '100211'", ws).length).toBe(1);
  const tries = archive("agent_name = ? AND json_extract(data_json, '$.win.system.eventID') = '3' AND json_extract(data_json, '$.win.eventdata.destinationIp') = ? AND json_extract(data_json, '$.win.eventdata.destinationPort') = '4443'", ws, c2);
  expect(tries.length).toBe(24);
  for (let i = 1; i < tries.length; i++) expect(Math.abs(ms(tries[i]!.event_timestamp) - ms(tries[i - 1]!.event_timestamp) - 300_000)).toBeLessThan(60_000);
  const blocks = archive("rule_id = '100900' AND full_log LIKE ?", `% UNIFIsrcClientHostname=${ws} %`).filter((r) => String(r.full_log).includes(` dst=${c2} `) && String(r.full_log).includes(" dpt=4443 "));
  expect(blocks.length).toBe(24);
  const rej = distinct(archive("decoder_name = 'zeek-conn' AND json_extract(data_json, '$.srcip') = ? AND json_extract(data_json, '$.dstip') = ? AND json_extract(data_json, '$.dstport') = '4443'", ip, c2));
  expect(rej.length).toBe(24);
  expect(rej.every((r) => JSON.parse(String(r.data_json)).conn_state === "REJ")).toBe(true);
});

// ---- markers only ---------------------------------------------------------------------------------------------------------

test("markers only: payloads are <synthetic-payload-NNN>, signatures SYNTH, passwords synthpw-, addresses documentation ones, no home path", () => {
  const hits: string[] = [];
  const docRange = (q: string): boolean => /^(?:127\.0\.0\.1|192\.0\.2\.\d+|198\.51\.100\.\d+|203\.0\.113\.\d+)$/.test(q);
  for (const id of IDS) {
    const f = `${id}.yaml`;
    const text = readFileSync(join(SYNTH_STORYLINES_STACK, f), "utf8");
    expect(text.startsWith("# A synthetic")).toBe(true);
    text.split("\n").forEach((line, i) => {
      for (const m of line.matchAll(/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?!\d)/g)) if (!docRange(m[0])) hits.push(`${f}:${i + 1}: ${m[0]}`);
      if (/\/home\/|\/Users\/|[A-Za-z]:\\Users\\|~\//.test(line)) hits.push(`${f}:${i + 1}: a home path`);
      for (const m of line.matchAll(/https?:\/\/([^\s/:"'`)]+)/gi)) {
        if (!/^(?:\{\{[a-z_]+\.(?:domain|site)\}\}|(?:.+\.)?example\.(?:com|net|org)|.+\.example)$/.test(m[1]!)) hits.push(`${f}:${i + 1}: ${m[1]}`);
      }
      for (const m of line.matchAll(/payload: *"?([^",}]+)/g)) if (!/^<synthetic-payload-\d{3}>$/.test(m[1]!.trim())) hits.push(`${f}:${i + 1}: payload ${m[1]}`);
      for (const m of line.matchAll(/signature: *"?([^",}]+)/g)) if (!m[1]!.trim().startsWith("SYNTH ")) hits.push(`${f}:${i + 1}: signature ${m[1]}`);
      for (const m of line.matchAll(/cred_password: *"?([^",}]+)/g)) if (!/^synthpw-[0-9a-f]{4}$/.test(m[1]!.trim())) hits.push(`${f}:${i + 1}: password ${m[1]}`);
      for (const m of line.matchAll(/CVE-\d{4}-\d+/g)) if (!m[0].startsWith("CVE-2099-")) hits.push(`${f}:${i + 1}: ${m[0]}`);
    });
  }
  expect(hits).toEqual([]);
  // and in the lake the storylines helped write
  for (const t of ["waf_requests", "honeypot_events"]) {
    const bad = all(`SELECT payload FROM ${t} WHERE payload IS NOT NULL AND payload NOT GLOB '<synthetic-payload-[0-9][0-9][0-9]>'`);
    expect({ t, bad }).toEqual({ t, bad: [] });
  }
  expect(all("SELECT cred_password FROM honeypot_events WHERE cred_password IS NOT NULL AND cred_password NOT GLOB 'synthpw-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]'")).toEqual([]);
  expect(all("SELECT 1 FROM wazuh_events WHERE rule_id = '100610' AND json_extract(data_json, '$.alert.signature') NOT LIKE 'SYNTH %'")).toEqual([]);
});
