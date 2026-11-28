// SPDX-License-Identifier: Apache-2.0
// Slice 15, Task 9: the four benign look-alikes. Each looks like a malicious storyline of its case type until a source says
// otherwise. One TINY build with the four, the mess and the catalogue, made once in a fresh temporary folder. All synthetic.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "../../src/base/canonical";
import { Observables } from "../../src/catalogue/observables";
import { pivotWeight } from "../../src/catalogue/manifests";
import { Registry } from "../../src/catalogue/registry";
import { ConnectorPool } from "../../src/connectors";
import type { PlanDeps } from "../../src/connectors/deps";
import { prepare } from "../../src/plan/render";
import { extractObservables } from "../../src/plan/observe";
import { Secrets } from "../../src/secrets";
import { makeCompany, type Company } from "../../src/synth/company";
import { buildLake } from "../../src/synth/lake";
import { makeMess } from "../../src/synth/mess";
import { TINY_PARAMS } from "../../src/synth/params";
import { loadStorylines, parseStoryline, placeStorylines, type Placed } from "../../src/synth/storyline";
import { LIKELIHOOD_TERMS, TRUTH_LIMITS } from "../../src/synth/truth";

const STORYLINES = join(import.meta.dir, "..", "..", "synth", "storylines");
const CATALOGUE = join(import.meta.dir, "..", "..", "synth", "catalogue");
const BENIGN = ["backup-job", "it-admin", "smart-tv", "vpn-travel"];
const MALICIOUS = ["cloud-key", "crypto-miner", "insider-exfil", "password-spray", "phish-chain"];
const CASE_TYPE: Record<string, string> = { "smart-tv": "unknown-device", "it-admin": "suspicious-process", "backup-job": "large-transfer", "vpn-travel": "suspicious-signin" };
const SEED_ROUTE: Record<string, string> = { "smart-tv": "address_to_asset", "it-admin": "host_to_asset", "backup-job": "host_to_asset", "vpn-travel": "account_to_groups" };
const LOW_TERMS = ["almost no chance", "very unlikely", "unlikely"];
const DAY = 86_400_000;

let dir: string;
let company: Company;
let placed: Placed[];
let leftOut: { id: string; why: string }[];
let lakeFile: string;
let registry: Registry;
let observables: Observables;

const text = (id: string): string => readFileSync(join(STORYLINES, `${id}.yaml`), "utf8");

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "synth-benign-"));
  company = makeCompany(TINY_PARAMS);
  const r = placeStorylines(BENIGN.map((id) => parseStoryline(text(id))), company);
  placed = r.placed;
  leftOut = r.left_out;
  lakeFile = join(dir, "lake.sqlite");
  buildLake(lakeFile, company, { sources: [r.source], transforms: makeMess(company).transforms });
  const root = join(dir, "root");
  cpSync(CATALOGUE, root, { recursive: true });
  registry = Registry.load([{ path: root, trusted: true, credentials: [] }]);
  observables = new Observables(registry.types());
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

const of = (id: string): Placed => {
  const p = placed.find((x) => x.storyline.id === id);
  if (p === undefined) throw new Error(`${id} was not placed`);
  return p;
};
const lake = (sql: string, ...args: (string | number)[]): Record<string, Json>[] => {
  const db = new Database(lakeFile, { readonly: true });
  try { return db.query(sql).all(...args) as Record<string, Json>[]; } finally { db.close(); }
};
const entity = (p: Placed, role: string): string => {
  const e = p.truth.entities.find((x) => x.role === role);
  if (e === undefined) throw new Error(`${p.storyline.id} has no entity ${role}`);
  return e.value;
};

test("the four load, fit a period of four days and are all placed", () => {
  const all = loadStorylines(STORYLINES).filter((s) => BENIGN.includes(s.id));
  expect(all.map((s) => s.id)).toEqual(BENIGN);
  for (const s of all) {
    expect({ id: s.id, malicious: s.malicious, case_type: s.case_type }).toEqual({ id: s.id, malicious: false, case_type: CASE_TYPE[s.id]! });
    expect(s.span_days).toBeLessThanOrEqual(3);
    expect(s.span_days).toBeLessThanOrEqual(TINY_PARAMS.days);
  }
  expect(leftOut).toEqual([]);
  expect(placed.map((p) => p.storyline.id)).toEqual(BENIGN);
});

test("each truth is within a known answer's limits, is not malicious, and holds a finding that says so with a term of 'unlikely' or below for the hostile reading", () => {
  for (const p of placed) {
    const t = p.truth;
    expect(t.malicious).toBe(false);
    expect(t.summary.length).toBeLessThanOrEqual(TRUTH_LIMITS.summary);
    expect(t.findings.length).toBeGreaterThan(0);
    expect(t.findings.length).toBeLessThanOrEqual(TRUTH_LIMITS.findings);
    for (const f of t.findings) {
      expect(f.claim.length).toBeLessThanOrEqual(TRUTH_LIMITS.claim);
      expect(LIKELIHOOD_TERMS as readonly string[]).toContain(f.likelihood);
    }
    const hostile = t.findings.filter((f) => /\b(?:hostile|malicious|an attack|an intruder)\b/.test(f.claim));
    expect({ id: t.storyline, hostile: hostile.length > 0 }).toEqual({ id: t.storyline, hostile: true });
    for (const f of hostile) expect({ id: t.storyline, term: LOW_TERMS.includes(f.likelihood) }).toEqual({ id: t.storyline, term: true });
    expect(t.summary).toMatch(/\bbenign\b/i);
  }
});

test("each seed route is one free pivot of the catalogue from the type of the task's first starting value", () => {
  expect(registry.problems).toEqual([]);
  for (const p of placed) {
    const task = p.truth.task;
    expect(task.seed_route).toEqual([SEED_ROUTE[p.storyline.id]!]);
    const pivot = registry.pivot(task.seed_route[0]!)!;
    expect(pivot).not.toBeNull();
    const first = task.starting[0]!;
    expect({ id: p.storyline.id, from: pivot.from }).toEqual({ id: p.storyline.id, from: first.type });
    expect({ id: p.storyline.id, typed: observables.matches(first.type, first.value) }).toEqual({ id: p.storyline.id, typed: true });
    expect(pivotWeight(pivot, registry.source(pivot.source)!)).toBe(0);
    expect(task.question).toContain(first.value);
  }
});

/** The pivots followed from the starting value, in order; each step runs its pivot on every value of its from type reached so far. */
const CHAINS: Record<string, string[]> = {
  "smart-tv": ["address_to_asset", "address_to_lease", "address_to_wifi", "address_to_queries_guest", "address_to_flows_out", "domain_to_reputation"],
  "it-admin": ["host_to_asset", "host_to_processes", "hash_to_hosts", "account_to_groups"],
  "backup-job": ["host_to_asset", "host_to_processes", "address_to_flows_out", "address_to_reputation"],
  "vpn-travel": ["account_to_groups", "account_to_signins", "account_to_assets", "address_to_reputation"],
};

test("each entity of each truth is reached by a chain of the catalogue's pivots from the starting value", async () => {
  const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
  const deps: PlanDeps = { registry, pool, observables };
  try {
    for (const p of placed) {
      const task = p.truth.task;
      const reached = new Map<string, Set<string>>();
      const add = (type: string, value: string): void => { (reached.get(type) ?? reached.set(type, new Set()).get(type)!).add(value); };
      for (const s of task.starting) add(s.type, s.value);
      for (const id of CHAINS[p.storyline.id]!) {
        const pivot = registry.pivot(id)!;
        for (const value of [...(reached.get(pivot.from) ?? [])]) {
          const prepared = await prepare(deps, { pivot: id, value, window: task.window });
          if (!("rendered" in prepared)) throw new Error(`${p.storyline.id}: ${id}: ${prepared.reasons.join("; ")}`);
          const out = await prepared.connector.run({ ...prepared.req, budget: 100 });
          for (const row of out.rows) {
            out.columns.forEach((c, i) => {
              const type = pivot.yields[c];
              if (type !== undefined && typeof row[i] === "string") add(type, row[i] as string);
            });
          }
        }
      }
      for (const e of p.truth.entities) {
        expect({ id: p.storyline.id, role: e.role, reached: reached.get(e.type)?.has(e.value) === true })
          .toEqual({ id: p.storyline.id, role: e.role, reached: true });
      }
    }
  } finally {
    pool.closeAll();
  }
});

test("smart-tv: the device is in no row of assets; its lease and its WiFi message give the vendor and the host name; the extract rules pull both out", () => {
  const p = of("smart-tv");
  const ip = p.truth.task.starting[0]!.value;
  const mac = entity(p, "device");
  const name = entity(p, "name");
  expect(name).toBe("tv-lounge");
  expect(lake("SELECT * FROM assets WHERE ip = ? OR mac = ? OR host = ?", ip, mac, name)).toEqual([]);
  const leases = lake("SELECT vendor_class, hostname, network FROM dhcp_leases WHERE ip = ? AND mac = ?", ip, mac);
  expect(leases.length).toBeGreaterThan(0);
  for (const l of leases) expect([l.hostname, l.network]).toEqual([name, "guest"]);
  const wifi = lake("SELECT message FROM wifi_events WHERE ip = ? AND message LIKE '% connected to %'", ip);
  expect(wifi.length).toBeGreaterThan(0);
  const dhcp = registry.source("dhcp")!.tables[0]!.columns.find((c) => c.name === "vendor_class")!;
  const msg = registry.source("wifi")!.tables[0]!.columns.find((c) => c.name === "message")!;
  const vendors = extractObservables(["vendor_class"], leases.map((l) => [l.vendor_class!]), { vendor_class: { extract: dhcp.extract ?? [] } }, observables);
  expect(vendors.map((v) => [v.type, v.value])).toContainEqual(["vendor", "Demo Displays"]);
  const hosts = extractObservables(["message"], wifi.map((w) => [w.message!]), { message: { extract: msg.extract ?? [] } }, observables);
  expect(hosts.map((v) => [v.type, v.value])).toContainEqual(["host", name]);
  for (const w of wifi) expect(w.message as string).toContain("Demo Displays");
  // the vendor's domains are benign in the feed
  for (const d of p.truth.entities.filter((e) => e.type === "domain")) {
    expect(lake("SELECT verdict FROM reputation WHERE kind = 'domain' AND indicator = ?", d.value)).toEqual([{ verdict: "benign" }]);
  }
});

test("it-admin: the admin is in the administrators group and every hash of the run is also in the noise of an earlier day", () => {
  const p = of("it-admin");
  const admin = entity(p, "admin");
  expect(company.users.find((u) => u.account === admin)!.role).toBe("admin");
  expect(lake("SELECT group_name FROM group_members WHERE user = ? AND group_name = 'admins'", admin).length).toBe(1);
  const rows = p.rows.get("process_start")!;
  const runDay = (rows[rows.length - 1]!.ts as string).slice(0, 10);
  const run = rows.filter((r) => (r.ts as string).slice(0, 10) === runDay);
  const hosts = new Set(run.map((r) => r.host));
  expect(hosts.size).toBe(6);
  const times = run.map((r) => Date.parse(r.ts as string));
  expect(Math.max(...times) - Math.min(...times)).toBeLessThan(3_600_000);
  for (const r of run) expect(r.command_line as string).toContain("deploy.corp.example");
  for (const h of new Set(run.map((r) => r.sha256 as string))) {
    expect({ h, earlier: lake("SELECT count(*) AS n FROM process_start WHERE sha256 = ? AND dt < ?", h, runDay)[0]!.n as number > 0 }).toEqual({ h, earlier: true });
  }
});

test("backup-job: the nightly flows start within five minutes of the same time", () => {
  const p = of("backup-job");
  const server = company.hosts.find((h) => h.name === entity(p, "server"))!;
  const store = entity(p, "store");
  const flows = lake("SELECT ts, bytes FROM flows WHERE src_ip = ? AND dst_ip = ? ORDER BY ts", server.ip, store);
  expect(flows.length).toBe(3);
  expect(new Set(flows.map((f) => (f.ts as string).slice(0, 10))).size).toBe(3);
  const ofDay = flows.map((f) => Date.parse(f.ts as string) % DAY);
  expect(Math.max(...ofDay) - Math.min(...ofDay)).toBeLessThanOrEqual(5 * 60_000);
  for (const f of flows) expect(f.bytes as number).toBeGreaterThan(1_000_000_000);
  expect(lake("SELECT verdict FROM reputation WHERE kind = 'address' AND indicator = ?", store)).toEqual([{ verdict: "benign" }]);
  expect(lake("SELECT DISTINCT user FROM process_start WHERE host = ? AND process = 'backupd' AND command_line LIKE '%' || ? || '%'", server.name, store)).toEqual([{ user: "s.backup" }]);
});

// The second half cannot hold yet: the noise gives every host flows every day, and a storyline can only add rows, so the
// traveller's workstation is never silent, except at the site whose flows are not collected, which is a gap, not silence. It needs the storyline engine (src/synth/storyline.ts, not this task's) to let a
// storyline quiet a cast member's background rows. test.failing turns red the day it holds; then make it test().
test.failing("vpn-travel: every sign-in from the travel address passed MFA, and the workstation has no flows on those days", () => {
  const p = of("vpn-travel");
  const account = entity(p, "traveller");
  const away = entity(p, "travel address");
  const signins = lake("SELECT mfa, outcome, user_agent, dt FROM signins WHERE user = ? AND src_ip = ?", account, away);
  expect(signins.length).toBeGreaterThanOrEqual(3);
  for (const s of signins) expect([s.mfa, s.outcome]).toEqual(["passed", "success"]);
  const days = [...new Set(signins.map((s) => s.dt as string))];
  expect(days.length).toBe(3);
  const ws = company.hosts.find((h) => h.name === entity(p, "workstation"))!;
  // silence at a site whose flows are not collected (the mess's declared coverage gap) is a gap, not silence
  expect(ws.site).not.toBe(company.sites[company.sites.length - 1]!.id);
  expect(lake(`SELECT count(*) AS n FROM flows WHERE src_ip = ? AND dt IN (${days.map(() => "?").join(", ")})`, ws.ip, ...days)).toEqual([{ n: 0 }]);
});

test("vpn-travel: every sign-in from the travel address passed MFA, on three days, with a browser the office's own sign-ins use", () => {
  const p = of("vpn-travel");
  const account = entity(p, "traveller");
  const away = entity(p, "travel address");
  const signins = lake("SELECT mfa, outcome, user_agent, country, dt FROM signins WHERE user = ? AND src_ip = ?", account, away);
  expect(signins.length).toBeGreaterThanOrEqual(3);
  for (const s of signins) expect([s.mfa, s.outcome]).toEqual(["passed", "success"]);
  expect(new Set(signins.map((s) => s.dt)).size).toBe(3);
  expect(new Set(signins.map((s) => s.country)).size).toBe(1);
  expect(signins[0]!.country).not.toBe("Exampleland");
  const usual = new Set(lake("SELECT user_agent FROM signins WHERE src_ip LIKE '10.%' AND user <> ?", account).map((s) => s.user_agent));
  for (const s of signins) expect(usual.has(s.user_agent)).toBe(true);
});

const nine = [...BENIGN, ...MALICIOUS].map((id) => join(STORYLINES, `${id}.yaml`));
test.skipIf(!nine.every((f) => existsSync(f)))("with all nine storylines in one tiny build, no two share a cast member and all nine are placed", () => {
  // Skipped until Task 8's five files are there; Task 11 runs it unskipped.
  const all = loadStorylines(STORYLINES).filter((s) => BENIGN.includes(s.id) || MALICIOUS.includes(s.id));
  expect(all.length).toBe(9);
  const r = placeStorylines(all, makeCompany(TINY_PARAMS));
  expect(r.left_out).toEqual([]);
  expect(r.placed.length).toBe(9);
  /** What names a member: its account, host name, address, MAC or hash; a site is shared freely. */
  const keys = (p: Placed): string[] => Object.values(p.cast).flat().flatMap((m) =>
    m.account !== undefined ? [`user:${m.account}`] : m.mac !== undefined ? [`host:${m.name}`, `mac:${m.mac}`, `ip:${m.ip}`]
      : m.address !== undefined ? [`ext:${m.address}`] : m.value !== undefined ? [`sha:${m.value}`] : m.id !== undefined ? [] : [`ap:${m.name}`]);
  const owner = new Map<string, string>();
  for (const p of r.placed) {
    for (const k of new Set(keys(p))) {
      expect({ k, shared: owner.has(k) ? `${owner.get(k)} and ${p.storyline.id}` : null }).toEqual({ k, shared: null });
      owner.set(k, p.storyline.id);
    }
  }
});
