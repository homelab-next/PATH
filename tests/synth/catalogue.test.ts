// SPDX-License-Identifier: Apache-2.0
// Slice 15, Task 7: the catalogue over the fake lake. Thirteen sources, their pivots, field notes on every column, loaded from a
// trusted root over a TINY lake built once in a fresh temporary folder. Everything in it is synthetic.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { pivotWeight } from "../../src/catalogue/manifests";
import { Registry } from "../../src/catalogue/registry";
import { ConnectorPool } from "../../src/connectors";
import type { PlanDeps } from "../../src/connectors/deps";
import { assertReadOnly, checkGuardedShape, checkGuardrails, tablePattern } from "../../src/guard/sqlguard";
import { renderLiteral } from "../../src/connectors/literals";
import { PLACEHOLDER } from "../../src/connectors/placeholders";
import { DEFAULT_SEARCH, enumerate } from "../../src/plan/search";
import { prepare } from "../../src/plan/render";
import { extractObservables } from "../../src/plan/observe";
import { Secrets } from "../../src/secrets";
import { makeCompany, type Company } from "../../src/synth/company";
import { buildLake, type RowSource } from "../../src/synth/lake";
import { dayStart, iso, TINY_PARAMS } from "../../src/synth/params";
import { TABLES } from "../../src/synth/tables";

const CATALOGUE = join(import.meta.dir, "..", "..", "synth", "catalogue");
const COSTLY = ["signins", "process", "dns", "proxy", "flows", "email", "cloud"];
const FREE = ["groups", "dhcp", "wifi", "vulns", "assets"];

let dir: string;
let root: string;
let lakeFile: string;
let company: Company;
let registry: Registry;

// Values the noise never holds, added as rows of the tiny lake so each extract rule has a row to read. Documentation addresses only.
const DROP_URL = "https://drop.zephyr.example.net/a.bin";
const DROP_ADDRESS = "203.0.113.9";
const BUCKET_HOST = "archive.storage-zephyr.example.org";
const extra: RowSource = {
  name: "catalogue-test",
  rows(table, day, c) {
    if (day !== 0) return [];
    const ts = iso(dayStart(c.params, 0) + 10 * 3_600_000);
    const h = c.hosts.find((x) => x.role === "workstation")!;
    if (table.name === "process_start") {
      return [{ ts, host: h.name, user: h.owner, process: "fetch.exe", command_line: `C:\\Temp\\fetch.exe ${DROP_URL} --via ${DROP_ADDRESS}`, parent: "shell.exe", sha256: "a".repeat(64), pid: 4242 }];
    }
    if (table.name === "cloud_audit") {
      return [{ ts, principal: h.owner, action: "PutObject", resource: `bucket/${BUCKET_HOST}/dump.zip`, src_ip: h.ip, user_agent: "example-cloud-cli/2.4", outcome: "success" }];
    }
    return [];
  },
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "synth-catalogue-"));
  root = join(dir, "root");
  cpSync(CATALOGUE, root, { recursive: true });
  lakeFile = join(dir, "lake.sqlite");
  company = makeCompany(TINY_PARAMS);
  buildLake(lakeFile, company, { sources: [extra] });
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

test("the catalogue loads from a trusted root over a tiny lake with no problems", () => {
  expect(registry.problems).toEqual([]);
  expect(registry.sources().length).toBe(13);
  expect(registry.pivots().length).toBeGreaterThanOrEqual(30);
  expect(registry.inventories().map((i) => i.id).sort()).toEqual(["assets", "dhcp-leases", "dns-corp", "dns-guest"]);
  expect(registry.playbook("address-triage")).not.toBeNull();
  expect(registry.types().map((t) => t.id).sort()).toEqual(["access_point", "account", "address", "domain", "hash", "host", "mac", "source", "url", "vendor", "verdict"]);
});

test("it is refused from a root that is not trusted", () => {
  const r = Registry.load([{ path: root, trusted: false, credentials: [] }]);
  expect(r.sources()).toEqual([]);
  expect(r.pivots()).toEqual([]);
  expect(r.types()).toEqual([]);
  expect(r.inventories()).toEqual([]);
  expect(r.playbooks()).toEqual([]);
  const errors = r.problems.map((p) => p.error);
  expect(errors.filter((e) => e === "a fakeathena source is accepted only from a trusted root" || e.startsWith("source ")).length).toBe(13);
});

test("there are thirteen sources, one a table of TABLES, and each manifest lists exactly its table's columns, in order", () => {
  const sources = registry.sources();
  expect(sources.map((s) => s.id).sort()).toEqual([...TABLES.map((t) => t.source)].sort());
  for (const t of TABLES) {
    const s = registry.source(t.source)!;
    expect(s.connector).toBe("fakeathena");
    expect(s.location).toBe("../../lake.sqlite");
    expect(s.marking).toBe("TLP:GREEN");
    expect(s.where).toBe("machine");
    expect(s.limits).toEqual({ max_rows: 500, timeout_ms: 20000 });
    expect(s.quality_notes).toEqual([]);
    expect(s.quality).toContain("SQLite");
    expect(s.purpose).not.toBe("");
    expect(s.answers.length).toBeGreaterThanOrEqual(2);
    expect(s.answers.length).toBeLessThanOrEqual(4);
    expect(s.tables.map((x) => x.name)).toEqual([t.name]);
    const table = s.tables[0]!;
    expect(table.about).not.toBe("");
    expect(table.columns.map((c) => c.name)).toEqual(t.columns.map((c) => c.name));
    expect(table.time_column).toBe(t.partitioned ? "ts" : null);
    expect(table.guarded).toBe(t.partitioned);
    for (const c of table.large_columns) expect(t.columns.map((x) => x.name)).toContain(c);
  }
  for (const id of COSTLY) {
    expect(registry.source(id)!.cost).toEqual({ weight: 0.001, unit: "USD" });
    expect(registry.source(id)!.adhoc).toBe(true);
  }
  for (const id of FREE) {
    expect(registry.source(id)!.cost).toEqual({ weight: 0, unit: "USD" });
    expect(registry.source(id)!.adhoc).toBe(false);
  }
  expect(registry.source("reputation")!.cost).toEqual({ weight: 0.002, unit: "USD", per_lookup: 0.002 });
  expect(registry.source("reputation")!.adhoc).toBe(false);
  expect(registry.source("process")!.tables[0]!.large_columns).toContain("command_line");
  expect(registry.source("proxy")!.tables[0]!.large_columns).toEqual(expect.arrayContaining(["url", "user_agent"]));
  expect(registry.source("wifi")!.tables[0]!.large_columns).toContain("message");
  expect(registry.source("email")!.tables[0]!.large_columns).toEqual(expect.arrayContaining(["subject", "url"]));
});

test("every column has a meaning and a reveals, each one line and not empty", () => {
  for (const s of registry.sources()) {
    for (const c of s.tables.flatMap((t) => t.columns)) {
      const where = `${s.id}.${c.name}`;
      expect({ where, meaning: c.meaning.trim() !== "" && !c.meaning.includes("\n") }).toEqual({ where, meaning: true });
      expect({ where, reveals: (c.reveals ?? "").trim() !== "" && !(c.reveals ?? "").includes("\n") }).toEqual({ where, reveals: true });
    }
  }
});

test("every extract rule compiles and pulls the value it names out of a row of the tiny lake", () => {
  const types = new Observables(registry.types());
  const accounts = new Set(company.users.map((u) => u.account));
  const hosts = new Set(company.hosts.map((h) => h.name));
  const points = new Set(company.sites.flatMap((s) => s.access_points));
  const domains = new Set(company.externals.map((e) => e.domain));
  // what each rule must give, by source, column and type
  const expected: Record<string, (v: string) => boolean> = {
    "process.command_line.url": (v) => v === DROP_URL,
    "process.command_line.domain": (v) => v === "drop.zephyr.example.net",
    "process.command_line.address": (v) => v === DROP_ADDRESS,
    "proxy.url.domain": (v) => domains.has(v),
    "wifi.message.host": (v) => hosts.has(v),
    "wifi.message.access_point": (v) => points.has(v),
    "dhcp.vendor_class.vendor": (v) => company.hosts.some((h) => h.os === v),
    "email.recipient.account": (v) => accounts.has(v),
    "email.sender.account": (v) => accounts.has(v),
    "email.url.domain": (v) => domains.has(v),
    "cloud.resource.domain": (v) => v === BUCKET_HOST,
    "vulns.product.vendor": (v) => /^[A-Z][A-Za-z]+$/.test(v),
  };
  const seen: string[] = [];
  const db = new Database(lakeFile, { readonly: true });
  try {
    for (const s of registry.sources()) {
      const t = s.tables[0]!;
      for (const c of t.columns) {
        for (const rule of c.extract ?? []) {
          const key = `${s.id}.${c.name}.${rule.type}`;
          seen.push(key);
          expect(rule.type).not.toBe(c.type ?? "");
          const cells = db.query(`SELECT "${c.name}" AS v FROM "${t.name}" WHERE "${c.name}" IS NOT NULL`).all() as { v: string }[];
          const got = extractObservables([c.name], cells.map((x) => [x.v]), { [c.name]: { extract: [rule] } }, types);
          const ok = got.find((g) => expected[key]?.(g.value) === true);
          expect({ key, found: ok !== undefined }).toEqual({ key, found: true });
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
  const db = new Database(lakeFile, { readonly: true });
  const hash = (db.query("SELECT sha256 FROM process_start LIMIT 1").get() as { sha256: string }).sha256;
  db.close();
  const h = company.hosts[0]!;
  const value: Record<string, string> = {
    address: h.ip, domain: company.externals[0]!.domain, host: h.name, account: h.owner, mac: h.mac, hash,
    url: `https://${company.externals[0]!.domain}/`, access_point: company.sites[0]!.access_points[0]!, vendor: h.vendor,
  };
  const valueOf = (p: { from: string; source: string }): string => (p.from === "source" ? p.source : value[p.from]!);
  const window = { from: iso(dayStart(TINY_PARAMS, 0)), to: iso(dayStart(TINY_PARAMS, TINY_PARAMS.days)) };
  const failures: string[] = [];
  let withRows = 0;
  try {
    for (const p of registry.pivots()) {
      expect({ id: p.id, typed: observables.matches(p.from, valueOf(p)) }).toEqual({ id: p.id, typed: true });
      const prepared = await prepare(deps, { pivot: p.id, value: valueOf(p), window });
      if (!("rendered" in prepared)) { failures.push(`${p.id}: ${prepared.reasons.join("; ")}`); continue; }
      try {
        const out = await prepared.connector.run(prepared.req);
        if (out.rows.length > 0) withRows++;
      } catch (err) {
        failures.push(`${p.id}: ${(err as Error).message}`);
      }
    }
  } finally {
    pool.closeAll();
  }
  expect(failures).toEqual([]);
  expect(withRows).toBeGreaterThan(registry.pivots().length / 2);
});

test("every type but verdict has a pivot from it and a pivot to it, and every source has a pivot", () => {
  const pivots = registry.pivots();
  for (const t of registry.types().map((x) => x.id)) {
    if (t !== "verdict") expect({ t, from: pivots.some((p) => p.from === t) }).toEqual({ t, from: true });
    expect({ t, to: pivots.some((p) => p.to === t) }).toEqual({ t, to: true });
  }
  for (const s of registry.sources()) expect({ s: s.id, has: pivots.some((p) => p.source === s.id) }).toEqual({ s: s.id, has: true });
  const named = [
    "address_to_asset", "host_to_asset", "address_to_lease", "mac_to_leases", "account_to_groups", "account_to_assets", "address_to_wifi",
    "host_to_vulns", "address_to_queries_corp", "address_to_queries_guest", "domain_to_clients", "address_to_signins", "account_to_signins",
    "host_to_processes", "hash_to_hosts", "address_to_flows_out", "address_to_flows_in", "address_to_proxy", "account_to_proxy",
    "domain_to_proxy_clients", "account_to_email", "hash_to_email", "account_to_cloud", "address_to_cloud", "address_to_reputation",
    "domain_to_reputation", "hash_to_reputation",
  ];
  for (const id of named) expect({ id, loaded: registry.pivot(id) !== null }).toEqual({ id, loaded: true });
  expect(registry.pivot("address_to_asset")!.inventory).toBe("assets");
  expect(registry.pivot("host_to_asset")!.inventory).toBe("assets");
  expect(registry.pivot("address_to_asset")!.empty_means).toBe("proven-negative");
  expect(registry.pivot("host_to_asset")!.empty_means).toBe("proven-negative");
  expect(registry.pivot("address_to_lease")!.inventory).toBe("dhcp-leases");
  expect(registry.pivot("mac_to_leases")!.inventory).toBe("dhcp-leases");
  for (const p of pivots) {
    const routes = p.profile !== true;
    expect({ id: p.id, title: p.title !== p.id, answers: p.answers !== "", yields: Object.keys(p.yields).length > 0 })
      .toEqual({ id: p.id, title: true, answers: true, yields: routes });
    expect(registry.get("pivot", p.id)!.body).toBeDefined();
    const event = registry.source(p.source)!.tables.some((t) => t.time_column !== null);
    // a profile pivot counts rows over the window: it needs the window and names no time a value was seen
    expect({ id: p.id, window: p.needs_window, times: p.times !== null }).toEqual({ id: p.id, window: event, times: event && routes });
  }
});

const GUARDED = ["cloud", "dhcp", "dns", "email", "flows", "process", "proxy", "signins", "vulns", "wifi"];
const PROFILES = [...GUARDED.map((s) => `${s}_profile_hourly`), "flows_site_daily", "assets_sites", "dns_duplicate_keys"].sort();

test("the source type and the profile pivots: one per guarded source, flows by site and day, assets by site, dns duplicates", () => {
  const source = registry.types().find((t) => t.id === "source")!;
  expect(source).toEqual({ id: "source", title: "Source", pattern: "[a-z][a-z0-9_-]{1,40}", recognise: false });
  const observables = new Observables(registry.types());
  for (const s of registry.sources()) expect({ s: s.id, ok: observables.matches("source", s.id) }).toEqual({ s: s.id, ok: true });
  // never recognised: a word in a question or a cell is not taken for a source
  expect(observables.recognise("proxy")).toBeNull();
  const profiles = registry.pivots().filter((p) => p.profile === true);
  expect(profiles.map((p) => p.id).sort()).toEqual(PROFILES);
  for (const s of GUARDED) {
    const p = registry.pivot(`${s}_profile_hourly`)!;
    const table = registry.source(s)!.tables[0]!.name;
    expect(p.source).toBe(s);
    expect(p.query).toBe(`select substr(ts, 1, 13) as hour, count(*) as row_count from ${table} where ts >= {window.from} and ts < {window.to} group by hour order by hour limit 500`);
  }
  expect(registry.pivot("assets_sites")!.query).toBe("select site, count(*) as hosts from assets group by site order by site");
  expect(registry.pivot("assets_sites")!.needs_window).toBe(false);
  expect(registry.pivot("dns_duplicate_keys")!.query).toContain("having count(*) > 1");
  for (const p of profiles) {
    expect({ id: p.id, from: p.from, to: p.to, yields: p.yields, inventory: p.inventory, count_distinct: /count\s*\(\s*distinct/i.test(p.query) })
      .toEqual({ id: p.id, from: "source", to: "source", yields: {}, inventory: null, count_distinct: false });
  }
});

test("every profile pivot, rendered, passes the guard's three checks and returns at most 500 rows for a 7-day window of the tiny lake", async () => {
  const observables = new Observables(registry.types());
  const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
  const deps: PlanDeps = { registry, pool, observables };
  const window = { from: iso(dayStart(TINY_PARAMS, 0)), to: iso(dayStart(TINY_PARAMS, 7)) };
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
  // the tiny lake has no mess, so no dns key is there twice; every other profile has rows
  expect(found.dns_duplicate_keys).toBe(0);
  for (const id of PROFILES.filter((x) => x !== "dns_duplicate_keys")) expect({ id, rows: (found[id] ?? 0) > 0 }).toEqual({ id, rows: true });
});

test("no profile pivot is a route", () => {
  const routes = enumerate(registry, registry.types().map((t) => t.id), registry.types().map((t) => ({ kind: "type" as const, type: t.id })), { ...DEFAULT_SEARCH, max_hops: 2 }).routes;
  for (const list of routes.values()) for (const r of list) for (const h of r.hops) expect(registry.pivot(h.pivot)!.profile).toBeUndefined();
  expect(routes.get("type:source")).toEqual([]);
});

/** The empty_means each pivot states in pivots.yaml. */
function statedEmptyMeans(): Map<string, unknown> {
  const doc = Bun.YAML.parse(readFileSync(join(CATALOGUE, "pivots.yaml"), "utf8")) as { pivots: Record<string, unknown>[] };
  return new Map(doc.pivots.map((p) => [p.id as string, p.empty_means]));
}

test("a pivot on a free source is free and one on a costly source is costly; no free pivot reads a costly table", () => {
  const stated = statedEmptyMeans();
  const doc = Bun.YAML.parse(readFileSync(join(CATALOGUE, "pivots.yaml"), "utf8")) as { pivots: Record<string, unknown>[] };
  const weights = new Map(doc.pivots.map((p) => [p.id as string, p.weight]));
  const costlyTables = registry.sources().filter((s) => s.cost.weight > 0).map((s) => s.tables[0]!.name);
  for (const p of registry.pivots()) {
    expect(stated.get(p.id)).toBeDefined();
    const s = registry.source(p.source)!;
    if (s.cost.weight === 0) {
      expect({ id: p.id, weight: weights.get(p.id) }).toEqual({ id: p.id, weight: 0 });
      expect(pivotWeight(p, s)).toBe(0);
      for (const t of costlyTables) expect({ id: p.id, reads: tablePattern(t).test(p.query.toLowerCase()) }).toEqual({ id: p.id, reads: false });
    } else {
      expect({ id: p.id, weight: weights.get(p.id) }).toEqual({ id: p.id, weight: undefined });
      expect(pivotWeight(p, s)).toBeGreaterThan(0);
    }
  }
});

test("the two dns inventories are one complete with a basis and one not, and each has its pivot", () => {
  const corp = registry.inventory("dns-corp")!;
  const guest = registry.inventory("dns-guest")!;
  expect(corp.complete).toBe(true);
  expect(corp.basis).not.toBe("");
  expect(guest.complete).toBe(false);
  const assets = registry.inventory("assets")!;
  expect(assets.complete).toBe(true);
  expect(assets.basis).not.toBe("");
  const leases = registry.inventory("dhcp-leases")!;
  expect(leases.complete).toBe(false);
  expect(leases.derived).toBe(true);
  const c = registry.pivot("address_to_queries_corp")!;
  const g = registry.pivot("address_to_queries_guest")!;
  expect(c.inventory).toBe("dns-corp");
  expect(c.empty_means).toBe("proven-negative");
  expect(c.query).toContain("network = 'corp'");
  expect(g.inventory).toBe("dns-guest");
  expect(g.empty_means).toBe("not-seen");
  expect(g.query).toContain("network = 'guest'");
  const steps = registry.playbook("address-triage")!.steps;
  expect(steps.map((s) => s.pivot)).toEqual(["address_to_asset", "address_to_lease", "address_to_wifi"]);
  expect(steps[1]!.when).toEqual({ step: steps[0]!.id, is: "empty" });
});

test("no manifest holds an address outside the documentation ranges, a home path or a URL host that is not a reserved example name", () => {
  const all = files(CATALOGUE);
  expect(all.length).toBe(1 + 13 + 1 + 4 + 1 + 1);
  const hits: string[] = [];
  const docRange = (q: string): boolean => /^(?:127\.0\.0\.1|192\.0\.2\.\d+|198\.51\.100\.\d+|203\.0\.113\.\d+)$/.test(q);
  const hostOk = (h: string): boolean => /^(?:localhost|127\.0\.0\.1|(?:.+\.)?example\.(?:com|net|org)|.+\.example)$/.test(h);
  for (const f of all) {
    readFileSync(join(CATALOGUE, f), "utf8").split("\n").forEach((line, i) => {
      for (const m of line.matchAll(/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d])/g)) if (!docRange(m[0])) hits.push(`${f}:${i + 1}: ${m[0]}`);
      if (/\/home\/|\/Users\/|[A-Za-z]:\\Users\\|~\//.test(line)) hits.push(`${f}:${i + 1}: a home path`);
      for (const m of line.matchAll(/https?:\/\/([^\s/:"'`)]+)/gi)) if (!hostOk(m[1]!.toLowerCase())) hits.push(`${f}:${i + 1}: ${m[1]}`);
    });
  }
  expect(hits).toEqual([]);
});
