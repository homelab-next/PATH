// SPDX-License-Identifier: Apache-2.0
// Slice 15, Task 8: the five malicious storylines. One TINY lake built once with the five, the mess and the catalogue, in a fresh
// temporary folder; each truth is held against the lake, and each chain of pivots is followed with the fakeathena connector.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pivotWeight } from "../../src/catalogue/manifests";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { ConnectorPool } from "../../src/connectors";
import type { PlanDeps } from "../../src/connectors/deps";
import { prepare } from "../../src/plan/render";
import { Secrets } from "../../src/secrets";
import { makeCompany, type Company } from "../../src/synth/company";
import { buildLake } from "../../src/synth/lake";
import { makeMess } from "../../src/synth/mess";
import { TINY_PARAMS } from "../../src/synth/params";
import { parseStoryline, placeStorylines, type Placed, type Storyline } from "../../src/synth/storyline";
import { TABLES } from "../../src/synth/tables";
import { LIKELIHOOD_TERMS, readGroundTruth, TRUTH_LIMITS, type GroundTruth } from "../../src/synth/truth";

const STORYLINES = join(import.meta.dir, "..", "..", "synth", "storylines");
const CATALOGUE = join(import.meta.dir, "..", "..", "synth", "catalogue");
const FIVE: Record<string, string> = {
  "phish-chain": "suspicious-process",
  "password-spray": "suspicious-signin",
  "insider-exfil": "large-transfer",
  "crypto-miner": "suspicious-process",
  "cloud-key": "cloud-activity",
};
const FILES = Object.keys(FIVE).map((id) => `${id}.yaml`);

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
  dir = mkdtempSync(join(tmpdir(), "pivot-malicious-"));
  company = makeCompany(TINY_PARAMS);
  stories = FILES.map((f) => parseStoryline(readFileSync(join(STORYLINES, f), "utf8")));
  const r = placeStorylines(stories, company);
  placed = r.placed;
  leftOut = r.left_out;
  const mess = makeMess(company, { keep: r.keep, hosts: r.hosts });
  const lake = buildLake(join(dir, "lake.sqlite"), company, { sources: [r.source], transforms: [r.quiet, ...mess.transforms] });
  db = new Database(lake.file, { readonly: true });
  cpSync(CATALOGUE, join(dir, "root"), { recursive: true });
  registry = Registry.load([{ path: join(dir, "root"), trusted: true, credentials: [] }]);
  observables = new Observables(registry.types());
  pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
  deps = { registry, pool, observables };
});
afterAll(() => {
  pool?.closeAll();
  db?.close();
  rmSync(dir, { recursive: true, force: true });
});

type R = Record<string, string | number | null>;
const all = (sql: string, ...args: (string | number)[]): R[] => db.query(sql).all(...args) as R[];
const one = (id: string): Placed => {
  const p = placed.find((x) => x.storyline.id === id);
  expect(p).toBeDefined();
  return p!;
};
const truth = (id: string): GroundTruth => one(id).truth;
const entity = (id: string, role: string): string => {
  const e = truth(id).entities.find((x) => x.role === role);
  expect({ id, role, found: e !== undefined }).toEqual({ id, role, found: true });
  return e!.value;
};
const ms = (x: unknown): number => Date.parse(String(x));
const textColumns = TABLES.map((t) => ({ name: t.name, columns: t.columns.filter((c) => c.sql === "TEXT" && c.name !== "dt").map((c) => c.name) }));

/** True when some text cell of the lake is exactly `value` (or, with `inside`, holds it). */
function inLake(value: string, inside = false): boolean {
  for (const t of textColumns) {
    const where = t.columns.map((c) => (inside ? `instr("${c}", ?) > 0` : `"${c}" = ?`)).join(" OR ");
    const hit = db.query(`SELECT 1 AS x FROM "${t.name}" WHERE ${where} LIMIT 1`).get(...t.columns.map(() => value));
    if (hit !== null) return true;
  }
  return false;
}

/** The typed values a careful analyst's text names: addresses, hashes, host names, accounts and domains. */
function namedValues(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?![\w.])/g)) out.add(m[0]);
  for (const m of text.matchAll(/\b[0-9a-f]{64}\b/g)) out.add(m[0]);
  for (const m of text.matchAll(/\b(?:ws-\d{4}|srv-[a-z]{2,6}\d{2})\b/g)) out.add(m[0]);
  for (const m of text.matchAll(/(?<![\w.@])[a-z]\.[a-z]{2,20}(?![\w.@-])/g)) out.add(m[0]);
  for (const m of text.matchAll(/\b(?:[a-z0-9-]+\.)+(?:example|example\.com|example\.net|example\.org)\b/g)) out.add(m[0]);
  return [...out];
}

test("the five load, fit a period of four days and are all placed", () => {
  expect(stories.map((s) => s.id).sort()).toEqual(Object.keys(FIVE).sort());
  for (const s of stories) {
    expect({ id: s.id, malicious: s.malicious, case_type: s.case_type }).toEqual({ id: s.id, malicious: true, case_type: FIVE[s.id]! });
    expect(s.span_days).toBeLessThanOrEqual(3);
    expect(s.span_days).toBeLessThanOrEqual(TINY_PARAMS.days);
    expect(s.mess).toEqual([]);
  }
  expect(leftOut).toEqual([]);
  expect(placed.map((p) => p.storyline.id).sort()).toEqual(Object.keys(FIVE).sort());
});

test("each truth is within a known answer's limits and names only values that are in the lake", () => {
  for (const p of placed) {
    const t = p.truth;
    const id = t.storyline;
    expect(readGroundTruth(new TextEncoder().encode(JSON.stringify(t)))).not.toBeNull();
    expect(t.summary.length).toBeLessThanOrEqual(TRUTH_LIMITS.summary);
    expect(t.findings.length).toBeGreaterThanOrEqual(3);
    expect(t.findings.length).toBeLessThanOrEqual(6);
    for (const f of t.findings) {
      expect(f.claim.length).toBeLessThanOrEqual(TRUTH_LIMITS.claim);
      expect(LIKELIHOOD_TERMS as readonly string[]).toContain(f.likelihood);
      expect(["low", "moderate", "high"]).toContain(f.confidence);
    }
    expect(t.entities.length).toBeGreaterThanOrEqual(2);
    for (const e of t.entities) {
      expect({ id, entity: e.value, typed: observables.matches(e.type, e.value) }).toEqual({ id, entity: e.value, typed: true });
      expect({ id, entity: e.value, inLake: inLake(e.value) }).toEqual({ id, entity: e.value, inLake: true });
    }
    // every claim names at least one entity, and every value a claim or the summary names is in the lake
    for (const f of t.findings) expect({ id, claim: f.claim, names: t.entities.some((e) => f.claim.includes(e.value)) }).toEqual({ id, claim: f.claim, names: true });
    for (const v of namedValues([t.summary, ...t.findings.map((f) => f.claim)].join("\n"))) {
      expect({ id, value: v, inLake: inLake(v, true) }).toEqual({ id, value: v, inLake: true });
    }
  }
});

test("each seed route is one free pivot of the catalogue from the type of the task's first starting value", () => {
  for (const p of placed) {
    const task = p.truth.task;
    expect(task.seed_route.length).toBe(1);
    const pivot = registry.pivot(task.seed_route[0]!);
    expect({ id: task.storyline, pivot: pivot !== null }).toEqual({ id: task.storyline, pivot: true });
    expect({ id: task.storyline, from: pivot!.from }).toEqual({ id: task.storyline, from: task.starting[0]!.type });
    expect(pivotWeight(pivot!, registry.source(pivot!.source)!)).toBe(0);
    expect(observables.matches(task.starting[0]!.type, task.starting[0]!.value)).toBe(true);
    expect(task.question).toContain(task.starting[0]!.value);
  }
});

/** Each storyline's chain: a pivot and the role of the entity it starts from ("start": the task's first starting value). */
const CHAINS: Record<string, [string, string][]> = {
  "phish-chain": [
    ["host_to_asset", "start"], ["host_to_processes", "workstation"], ["hash_to_email", "attachment"],
    ["address_to_flows_out", "workstation-address"], ["account_to_processes", "victim"],
  ],
  "password-spray": [["address_to_asset", "start"], ["address_to_signins", "attacker"], ["address_to_cloud", "attacker"]],
  "insider-exfil": [
    ["account_to_groups", "start"], ["account_to_proxy", "insider"], ["address_to_flows_out", "workstation-address"], ["address_to_asset", "workstation-address"],
  ],
  "crypto-miner": [
    ["host_to_vulns", "start"], ["host_to_asset", "server"], ["host_to_processes", "server"], ["address_to_queries_corp", "server-address"],
    ["address_to_flows_out", "server-address"], ["domain_to_reputation", "pool"],
  ],
  "cloud-key": [
    ["account_to_groups", "start"], ["account_to_cloud", "service-account"], ["address_to_cloud", "attacker"],
    ["address_to_asset", "workstation-address"], ["host_to_processes", "workstation"],
  ],
};

test("each claim's values can be reached: for each storyline, a chain of the catalogue's pivots from the starting value arrives at every entity of its truth", async () => {
  // followed with the fakeathena connector, the task's window, and a budget; the chain is written in the test, one a storyline
  expect(Object.keys(CHAINS).sort()).toEqual(Object.keys(FIVE).sort());
  for (const [id, chain] of Object.entries(CHAINS)) {
    const t = truth(id);
    expect(chain[0]![0]).toBe(t.task.seed_route[0]!);
    const reached = new Set<string>(t.task.starting.map((s) => s.value));
    for (const [pivot, role] of chain) {
      const value = role === "start" ? t.task.starting[0]!.value : entity(id, role);
      expect({ id, pivot, value, reached: reached.has(value) }).toEqual({ id, pivot, value, reached: true });
      const prepared = await prepare(deps, { pivot, value, window: t.task.window });
      if (!("rendered" in prepared)) throw new Error(`${id} ${pivot}: ${prepared.reasons.join("; ")}`);
      const out = await prepared.connector.run({ ...prepared.req, budget: 50 });
      if (pivot !== t.task.seed_route[0] || out.rows.length > 0) {
        expect({ id, pivot, rows: out.rows.length > 0 }).toEqual({ id, pivot, rows: true });
      }
      for (const row of out.rows) for (const cell of row) if (cell !== null) reached.add(String(cell));
    }
    for (const e of t.entities) expect(`${id} ${e.role} ${e.value}: ${reached.has(e.value) ? "reached" : "not reached"}`).toBe(`${id} ${e.role} ${e.value}: reached`);
  }
});

test("phish-chain: the beacon's flows are ten minutes apart, and the attachment's hash is in email and in process_start", () => {
  const ip = entity("phish-chain", "workstation-address");
  const c2 = entity("phish-chain", "beacon");
  const flows = all("SELECT ts FROM flows WHERE src_ip = ? AND dst_ip = ? AND bytes = 1840 ORDER BY ts", ip, c2);
  expect(flows.length).toBe(36);
  for (let i = 1; i < flows.length; i++) expect(ms(flows[i]!.ts) - ms(flows[i - 1]!.ts)).toBe(600_000);
  const hash = entity("phish-chain", "attachment");
  const mail = all("SELECT recipient, ts FROM email WHERE attachment_sha256 = ?", hash);
  expect(mail.length).toBe(1);
  expect(mail[0]!.recipient).toBe(`${entity("phish-chain", "victim")}@${company.domain}`);
  const ran = all("SELECT host, parent, ts FROM process_start WHERE sha256 = ?", hash);
  expect(ran.length).toBe(1);
  expect(ran[0]!.host).toBe(entity("phish-chain", "workstation"));
  expect(ran[0]!.parent).toBe("writer.exe");
  expect(ms(ran[0]!.ts)).toBeGreaterThan(ms(mail[0]!.ts));
  expect(ms(flows[0]!.ts)).toBeGreaterThan(ms(ran[0]!.ts));
});

test("password-spray: exactly one success from the address, after the failures", () => {
  const address = entity("password-spray", "attacker");
  const rows = all("SELECT user, outcome, mfa, ts FROM signins WHERE src_ip = ? ORDER BY ts", address);
  const ok = rows.filter((r) => r.outcome === "success");
  const failed = rows.filter((r) => r.outcome === "failure");
  expect(ok.length).toBe(1);
  expect(ok[0]!.user).toBe(entity("password-spray", "victim"));
  expect(ok[0]!.mfa).toBe("not_required");
  expect(failed.length).toBe(5);
  expect(new Set(failed.map((r) => r.user)).size).toBe(5);
  expect(failed.every((r) => r.user !== ok[0]!.user && ms(r.ts) < ms(ok[0]!.ts))).toBe(true);
  // the address is no host of the company's, and the noise never signs in from outside
  expect(company.hosts.some((h) => h.ip === address)).toBe(false);
  const read = all("SELECT ts FROM cloud_audit WHERE src_ip = ? AND principal = ?", address, ok[0]!.user!);
  expect(read.length).toBe(4);
  expect(read.every((r) => ms(r.ts) > ms(ok[0]!.ts))).toBe(true);
});

test("insider-exfil: the bytes posted to the storage domain are more than a hundred times the user's daily median", () => {
  const account = entity("insider-exfil", "insider");
  const domain = entity("insider-exfil", "storage");
  const posted = Number(all("SELECT sum(bytes_out) AS n FROM proxy WHERE user = ? AND domain = ? AND method = 'POST'", account, domain)[0]!.n);
  const days = all("SELECT dt, sum(bytes_out) AS n FROM proxy WHERE user = ? AND domain <> ? GROUP BY dt ORDER BY n", account, domain).map((r) => Number(r.n));
  expect(days.length).toBeGreaterThan(0);
  const median = days.length % 2 === 1 ? days[(days.length - 1) / 2]! : (days[days.length / 2 - 1]! + days[days.length / 2]!) / 2;
  expect(posted).toBeGreaterThan(100 * median);
  // fourteen posts over two evenings, each matched by a flow of the same size to the domain's address
  const posts = all("SELECT ts, bytes_out FROM proxy WHERE user = ? AND domain = ? ORDER BY ts", account, domain);
  expect(posts.length).toBe(14);
  expect(new Set(posts.map((r) => String(r.ts).slice(0, 10))).size).toBe(2);
  expect(posts.every((r) => Number(String(r.ts).slice(11, 13)) >= 19)).toBe(true);
  const flows = all("SELECT bytes FROM flows WHERE src_ip = ? AND dst_ip = ?", entity("insider-exfil", "workstation-address"), entity("insider-exfil", "storage-address"));
  expect(flows.map((r) => r.bytes).sort()).toEqual(posts.map((r) => r.bytes_out).sort());
  // the user joined the group before the first post
  const joined = all("SELECT added_ts FROM group_members WHERE user = ? AND group_name = 'fs-finance-read'", account);
  expect(joined.length).toBe(1);
  expect(ms(joined[0]!.added_ts)).toBeLessThan(ms(posts[0]!.ts));
});

test("crypto-miner: the server has the finding before the process starts", () => {
  const server = entity("crypto-miner", "server");
  expect(company.hosts.find((h) => h.name === server)!.role).toBe("server");
  const finding = all("SELECT ts, status FROM vuln_findings WHERE host = ? AND severity = 'critical' AND status = 'open' ORDER BY ts", server);
  expect(finding.length).toBeGreaterThan(0);
  const started = all("SELECT ts, command_line FROM process_start WHERE host = ? AND sha256 = ?", server, entity("crypto-miner", "miner"));
  expect(started.length).toBe(1);
  expect(ms(finding[0]!.ts)).toBeLessThan(ms(started[0]!.ts));
  expect(String(started[0]!.command_line)).toContain(entity("crypto-miner", "pool-address"));
  const verdicts = all("SELECT verdict FROM reputation WHERE kind = 'domain' AND indicator = ?", entity("crypto-miner", "pool")).map((r) => r.verdict);
  expect(verdicts).toContain("malicious");
  const flow = all("SELECT ts FROM flows WHERE src_ip = ? AND dst_ip = ? AND dst_port = 3333", entity("crypto-miner", "server-address"), entity("crypto-miner", "pool-address"));
  expect(flow.length).toBe(1);
});

test("cloud-key: the service account's rows from the new address are all after the key was typed", () => {
  const account = entity("cloud-key", "service-account");
  expect(account).toBe("s.deploy");
  const typed = all("SELECT ts, command_line FROM process_start WHERE host = ? AND sha256 = ?", entity("cloud-key", "workstation"), entity("cloud-key", "commit-tool"));
  expect(typed.length).toBe(1);
  expect(String(typed[0]!.command_line)).toContain(account);
  const attacker = entity("cloud-key", "attacker");
  const fromThere = all("SELECT ts, action FROM cloud_audit WHERE principal = ? AND src_ip = ? ORDER BY ts", account, attacker);
  expect(fromThere.length).toBe(9);
  expect(fromThere.every((r) => ms(r.ts) > ms(typed[0]!.ts) + 24 * 3_600_000)).toBe(true);
  expect(new Set(fromThere.map((r) => r.action))).toEqual(new Set(["ListBuckets", "CreateAccessKey", "GetObject"]));
  // the address is new to the account: none of its other rows came from outside the company
  const own = new Set(company.hosts.map((h) => h.ip));
  const others = all("SELECT DISTINCT src_ip FROM cloud_audit WHERE principal = ? AND src_ip <> ?", account, attacker).map((r) => String(r.src_ip));
  expect(others.every((ip) => own.has(ip))).toBe(true);
});

test("nothing in the five files is an address written out that is not a documentation address", () => {
  const hits: string[] = [];
  const docRange = (q: string): boolean => /^(?:127\.0\.0\.1|192\.0\.2\.\d+|198\.51\.100\.\d+|203\.0\.113\.\d+)$/.test(q);
  for (const f of FILES) {
    readFileSync(join(STORYLINES, f), "utf8").split("\n").forEach((line, i) => {
      for (const m of line.matchAll(/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?!\d)/g)) if (!docRange(m[0])) hits.push(`${f}:${i + 1}: ${m[0]}`);
      if (/\/home\/|\/Users\/|[A-Za-z]:\\Users\\|~\//.test(line)) hits.push(`${f}:${i + 1}: a home path`);
      for (const m of line.matchAll(/https?:\/\/([^\s/:"'`)]+)/gi)) {
        if (!/^(?:\{\{[a-z_]+\.domain\}\}|(?:.+\.)?example\.(?:com|net|org)|.+\.example)$/.test(m[1]!)) hits.push(`${f}:${i + 1}: ${m[1]}`);
      }
    });
    expect(readFileSync(join(STORYLINES, f), "utf8").startsWith("# A synthetic storyline")).toBe(true);
  }
  expect(hits).toEqual([]);
});
