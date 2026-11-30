// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 3: every column has a key (source.table.column), every pivot the columns it reads and yields (R7, R22).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import { columnKey, columnNotes, columnsByType, columnsOf, parseColumnKey, pivotColumns } from "../../src/plan/columns";
import { SYNTH_CATALOGUE, SYNTH_CATALOGUE_STACK } from "../../src/synth/paths";
import { writeExplorerV2Fixture } from "../helpers/explorer-v2-fixture";
import { sampleRegistry } from "../helpers/sample-root";

let dir: string;
let fx: Registry;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "columns-"));
  fx = Registry.load([{ path: writeExplorerV2Fixture(join(dir, "fx"), { noData: true }), trusted: true, credentials: [] }]);
  expect(fx.problems).toEqual([]);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
function load(files: Record<string, string>, trusted = true): Registry {
  const root = join(dir, `r${n++}`);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), text);
  }
  return Registry.load([{ path: root, trusted, credentials: [] }]);
}
const TYPES = "kind: types\ntypes:\n  - { id: ip, title: IP, pattern: '1' }\n  - { id: account, title: Account, pattern: 'a' }\n  - { id: name, title: Name, pattern: 'n' }\n  - { id: blob, title: Blob, pattern: 'b' }\n";
const source = (id: string, table: string, cols: string): string =>
  `kind: source\nid: ${id}\ntitle: S\nconnector: files\nlocation: data\nmarking: "TLP:GREEN"\nwhere: machine\ntables:\n  - name: ${table}\n    columns:\n${cols}\n`;
const COLS = [
  "      - { name: ip, type: ip, meaning: The address. }", "      - { name: other_ip, type: ip }", "      - { name: user_name, type: account }",
  "      - { name: data_json, type: blob }", "      - { name: src, type: account }", "      - { name: blob, type: blob }",
].join("\n");
const pivot = (id: string, query: string, from: string, yields: string, to = "account"): string =>
  `  - { id: ${id}, title: P, from: ${from}, to: ${to}, source: s, query: ${JSON.stringify(query)}, yields: { ${yields} } }`;
const heur = (...ps: string[]): Registry => {
  const r = load({ "types.yaml": TYPES, "s.yaml": source("s", "t", COLS), "p.yaml": `kind: pivots\npivots:\n${ps.join("\n")}\n` });
  expect(r.problems).toEqual([]);
  return r;
};
const of = (r: Registry, id: string) => pivotColumns(r, r.pivot(id)!);

test("keys: columnKey and parseColumnKey split at the first two dots", () => {
  expect(columnKey("netlog", "zone_01", "dst_endpoint.ip")).toBe("netlog.zone_01.dst_endpoint.ip");
  expect(parseColumnKey("netlog.zone_01.dst_endpoint.ip")).toEqual({ source: "netlog", table: "zone_01", column: "dst_endpoint.ip" });
  expect(parseColumnKey("a.b")).toBeNull();
  expect(parseColumnKey("abc")).toBeNull();
});

test("the fixture: what each pivot reads and yields; ip has 29 columns", () => {
  expect(pivotColumns(fx, fx.pivot("ip_to_aws_account")!)).toEqual({ in: ["cloud.ec2_ips.public_ip"], out: ["cloud.ec2_ips.account_id"], derived: [] });
  expect(of(fx, "email_to_actor")).toMatchObject({ in: ["intel.indicators.email"], out: ["intel.indicators.actor", "intel.indicators.url"], derived: [] });
  expect(of(fx, "email_to_customer").in).toEqual(["crm.customers.email"]);
  const by = columnsByType(columnsOf(fx));
  expect(by.ip!.length).toBe(29);
  expect(by.ip).toContain("netlog.zone_14.dst_endpoint.ip");
  expect(by.ip).toContain("cloud.ec2_ips.public_ip");
  expect(columnsOf(fx).length).toBe(14 * 2 + 2 + 2 + 3 + 3 + 3 + 2);
});

test("the input column: the text before {value}, wrapped or not", () => {
  const r = heur(
    pivot("p_lower", "select src from t where lower(user_name) = lower({value})", "account", "src: account"),
    pivot("p_json", "select src from t where json_extract(data_json, '$.x') = {value}", "blob", "src: account"),
    pivot("p_in", "select src from t where {value} in (json_extract(data_json, '$.a'), json_extract(data_json, '$.b'))", "blob", "src: account"),
    pivot("p_alias", "select src from t where t.ip = {value}", "ip", "src: account"),
    pivot("p_none", "select src from t where something_else({value}) > 1", "ip", "src: account"),
    pivot("p_trim", "select src from t where trim(user_name) = {value}", "account", "src: account"),
  );
  expect(of(r, "p_lower").in).toEqual(["s.t.user_name"]);
  expect(of(r, "p_json").in).toEqual(["s.t.data_json"]);
  expect(of(r, "p_in").in).toEqual(["s.t.data_json"]);
  expect(of(r, "p_alias").in).toEqual(["s.t.ip"]);
  expect(of(r, "p_trim").in).toEqual(["s.t.user_name"]);
  // R7: no column found, so every column of the tables read whose type is the pivot's from-type
  expect(of(r, "p_none").in).toEqual(["s.t.ip", "s.t.other_ip"]);
});

test("the output columns: by name, renamed from a column, or derived (R22)", () => {
  const r = heur(
    pivot("p_name", "select ip, user_name from t where ip = {value}", "ip", "user_name: account"),
    pivot("p_rename", "select src as peer from t where ip = {value}", "ip", "peer: account"),
    pivot("p_derived", "select substr(user_name, 1, 3) as account from t where ip = {value}", "ip", "account: account"),
    pivot("p_computed", "select count(*) as queries from t where ip = {value}", "ip", "queries: name", "name"),
  );
  expect(of(r, "p_name")).toMatchObject({ out: ["s.t.user_name"], derived: [] });
  expect(of(r, "p_rename")).toMatchObject({ out: ["s.t.src"], derived: [] });
  const d = of(r, "p_derived");
  expect(d.out).toEqual(["s.t.account"]);
  expect(d.derived).toEqual([{ key: "s.t.account", source: "s", table: "t", column: "account", type: "account", derived: true, via: "p_derived", meaning: "" }]);
  expect(of(r, "p_computed").derived.map((c) => [c.key, c.type, c.via])).toEqual([["s.t.queries", "name", "p_computed"]]);
  const all = columnsOf(r);
  expect(all.filter((c) => c.derived).map((c) => c.key)).toEqual(["s.t.account", "s.t.queries"]);
  expect(all.map((c) => c.key)).toEqual([...all.map((c) => c.key)].sort());
});

test("an http source: its endpoint's fields are the columns", () => {
  const { registry } = sampleRegistry(dir);
  const p = registry.pivot("address_to_verdict")!;
  expect(pivotColumns(registry, p)).toEqual({ in: ["reputation.lookup.address"], out: ["reputation.lookup.verdict"], derived: [] });
  expect(columnsOf(registry).filter((c) => c.source === "reputation").map((c) => c.key)).toEqual(["reputation.lookup.address", "reputation.lookup.first_seen", "reputation.lookup.verdict"]);
});

test("the stack: agent_name is a host column; the DNS pivot reads src_endpoint_ip and yields query_hostname", () => {
  const r = Registry.load([{ path: SYNTH_CATALOGUE_STACK, trusted: true, credentials: [] }]);
  const cols = columnsOf(r);
  expect(cols.find((c) => c.key === "wazuh-archive.wazuh_events.agent_name")!.type).toBe("host");
  const p = pivotColumns(r, r.pivot("address_to_dns_queries")!);
  expect(p.in).toEqual(["ocsf.ocsf_dns_activity.src_endpoint_ip"]);
  expect(p.out).toContain("ocsf.ocsf_dns_activity.query_hostname");
});

// Fallbacks, in order: the column the query compares with {value}; else every column of the tables read that has the from-type (R7); else
// the column the text names last before the first {value} (a pivot that compares an expression, or a pattern, over a differently typed column).
test("every pivot of the three catalogues reads at least one column", () => {
  for (const r of [sampleRegistry(dir).registry, Registry.load([{ path: SYNTH_CATALOGUE, trusted: true, credentials: [] }]), Registry.load([{ path: SYNTH_CATALOGUE_STACK, trusted: true, credentials: [] }])]) {
    for (const p of r.pivots()) {
      if (p.profile === true) continue;
      const c = pivotColumns(r, p);
      expect({ p: p.id, in: c.in.length > 0 }).toEqual({ p: p.id, in: true });
      expect(c.out.length > 0 || Object.keys(p.yields).length === 0).toBe(true);
    }
  }
});

test("meanings are withheld for an untrusted root", () => {
  const write = (name: string, files: Record<string, string>): string => {
    const root = join(dir, name);
    for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), text); }
    return root;
  };
  const types = write("untrusted-types", { "types.yaml": TYPES });
  const src = write("untrusted-src", { "s.yaml": source("s", "t", COLS) });
  const meaning = (trusted: boolean): string | undefined => {
    const r = Registry.load([{ path: types, trusted: true, credentials: [] }, { path: src, trusted, credentials: [] }]);
    expect(r.problems).toEqual([]);
    return columnsOf(r).find((c) => c.key === "s.t.ip")?.meaning;
  };
  expect(meaning(true)).toBe("The address.");
  expect(meaning(false)).toBe("");
});

test("a source id that holds a dot gives its columns no key, and one note", () => {
  const r = load({ "types.yaml": TYPES, "s.yaml": source("a.b", "t", COLS) });
  expect(r.problems).toEqual([]);
  expect(columnsOf(r)).toEqual([]);
  expect(columnNotes(r)).toEqual(["the columns of a.b.t have no key: a source or table id holds a dot"]);
});

test("a column's native name is carried when the source states it", () => {
  const r = load({ "types.yaml": TYPES, "s.yaml": source("s", "t", "      - { name: ip, type: ip, native: 'inet:ipv4' }\n      - { name: x, type: name }") });
  const cols = columnsOf(r);
  expect(cols.find((c) => c.key === "s.t.ip")!.native).toBe("inet:ipv4");
  expect(Object.keys(cols.find((c) => c.key === "s.t.x")!)).not.toContain("native");
});

test("deterministic: the manifests loaded in another order give equal output", () => {
  const a = Registry.load([{ path: writeExplorerV2Fixture(join(dir, "ord-a"), { noData: true }), trusted: true, credentials: [] }]);
  const b = Registry.load([{ path: writeExplorerV2Fixture(join(dir, "ord-b"), { noData: true, reverse: true }), trusted: true, credentials: [] }]);
  expect(columnsOf(b)).toEqual(columnsOf(a));
  for (const p of a.pivots()) expect(pivotColumns(b, b.pivot(p.id)!)).toEqual(pivotColumns(a, p));
});
