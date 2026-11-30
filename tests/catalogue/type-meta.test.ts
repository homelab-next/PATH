// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 1: a type may state normalise, stix and tags, a pivot an evidence grade; every shipped type has them (ruling R17).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import { SYNTH_CATALOGUE, SYNTH_CATALOGUE_STACK } from "../../src/synth/paths";
import { writeExplorerV2Fixture } from "../helpers/explorer-v2-fixture";

let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "type-meta-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
/** A trusted root with these files; the registry loaded over it. */
function load(files: Record<string, string>): Registry {
  const root = join(dir, `r${n++}`);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), text);
  }
  return Registry.load([{ path: root, trusted: true, credentials: [] }]);
}
const typesFile = (item: string): string => `kind: types\ntypes:\n  - { id: t, title: T, pattern: 't', ${item} }\n`;
const bare = "kind: types\ntypes:\n  - { id: t, title: T, pattern: 't' }\n";

test("a type with normalise, stix and tags loads and carries them", () => {
  const r = load({ "types.yaml": typesFile("normalise: 'lower case', stix: [ipv4-addr, x-oca-asset], tags: [network, time-sensitive]") });
  expect(r.problems).toEqual([]);
  expect(r.types()).toEqual([{ id: "t", title: "T", pattern: "t", normalise: "lower case", stix: ["ipv4-addr", "x-oca-asset"], tags: ["network", "time-sensitive"] }]);
});
test("a type without them loads to exactly today's object, with no extra key", () => {
  const r = load({ "types.yaml": bare });
  expect(r.problems).toEqual([]);
  const t = r.types()[0]!;
  expect(t).toEqual({ id: "t", title: "T", pattern: "t" });
  expect(Object.keys(t)).toEqual(["id", "title", "pattern"]);
});
test("stix: an unknown name is refused with the sentence; an x- custom name loads; an empty list is kept", () => {
  const bad = load({ "types.yaml": typesFile("stix: [ip-address]") });
  expect(bad.types()).toEqual([]);
  expect(bad.problems.map((p) => p.error)).toEqual(['type "t": stix "ip-address" is not a STIX 2.1 object type or an x- custom type']);
  expect(load({ "types.yaml": typesFile("stix: [x-oca-asset]") }).problems).toEqual([]);
  const none = load({ "types.yaml": typesFile("stix: []") });
  expect(none.types()[0]).toEqual({ id: "t", title: "T", pattern: "t", stix: [] });
});
test("schema limits: nine tags, an upper-case tag, five stix names, a long or control-character normalise are refused", () => {
  const tags = (xs: string[]): string => `tags: [${xs.join(", ")}]`;
  for (const item of [
    tags(Array.from({ length: 9 }, (_, i) => `t${i}`)), tags(["Network"]), "stix: [file, url, process, tool, software]",
    `normalise: '${"x".repeat(201)}'`, 'normalise: "a\\u0007b"',
  ]) {
    const r = load({ "types.yaml": typesFile(item) });
    expect(r.types()).toEqual([]);
    expect(r.problems.length).toBe(1);
  }
  expect(load({ "types.yaml": typesFile(tags(Array.from({ length: 8 }, (_, i) => `t${i}`))) }).problems).toEqual([]);
});

const piv = (extra: string): Record<string, string> => ({
  "types.yaml": "kind: types\ntypes:\n  - { id: a, title: A, pattern: 'a' }\n  - { id: b, title: B, pattern: 'b' }\n",
  "s.yaml": 'kind: source\nid: s\ntitle: S\nconnector: files\nlocation: data\nmarking: "TLP:GREEN"\nwhere: machine\n',
  "p.yaml": `kind: pivots\npivots:\n  - { id: p, title: P, from: a, to: b, source: s, query: "select v from t where v = {value}", ${extra}yields: { v: b } }\n`,
});
test("evidence: a grade loads on a pivot; a bad one is a schema error; none leaves no key", () => {
  expect(load(piv("evidence: tool-name, ")).pivot("p")!.evidence).toBe("tool-name");
  const bad = load(piv("evidence: strong, "));
  expect(bad.pivot("p")).toBeNull();
  expect(bad.problems.length).toBe(1);
  const none = load(piv("")).pivot("p")!;
  expect(Object.keys(none)).not.toContain("evidence");
});

// R17 asks for these fields on every shipped type. Editing sample/types.yaml and the synthetic catalogues' type files changes the
// hashes and the generic synthetic build's root that v0.7.0's goldens pin, so it is held for the controller's ruling (Task 1 report);
// the patch is ready. Until then the shipped catalogues must keep loading to the same types.
for (const [name, path] of [["sample", join(import.meta.dir, "..", "..", "sample")], ["synth/catalogue", SYNTH_CATALOGUE], ["synth/catalogue-stack", SYNTH_CATALOGUE_STACK]] as const) {
  test(`${name} still loads with no problems`, () => {
    const r = Registry.load([{ path, trusted: true, credentials: [] }]);
    expect(r.problems).toEqual([]);
    expect(r.types().length).toBeGreaterThan(5);
  });
}

test("the explorer-v2 fixture loads: 8 types, 7 sources (netlog with 14 tables), 1 inventory, 7 pivots", () => {
  const r = Registry.load([{ path: writeExplorerV2Fixture(join(dir, "v2")), trusted: true, credentials: [] }]);
  expect(r.problems).toEqual([]);
  expect(r.types().map((t) => t.id).sort()).toEqual(["actor", "aws_account", "domain", "email", "file_hash", "ip", "retail_customer", "url"]);
  expect(r.sources().length).toBe(7);
  expect(r.source("netlog")!.tables.length).toBe(14);
  expect(r.source("intel")!.confirmed).toBe(false);
  expect(r.inventories().map((i) => [i.id, i.complete, i.basis])).toEqual([["actor_kb", true, "every actor the team tracks"]]);
  expect(r.pivots().length).toBe(7);
  expect(r.pivot("aws_account_to_domain")!.evidence).toBe("tool-name");
  expect(r.pivot("ip_to_aws_account")!.evidence).toBeUndefined();
  for (const t of r.types()) expect([t.normalise, t.stix, t.tags].every((x) => x !== undefined)).toBe(true);
});

test("a column may state `native`, its source's own name for what it holds; unstated, the field has no such key", () => {
  const src = (col: string): string => `kind: source\nid: s\ntitle: S\nconnector: files\nlocation: data\nmarking: "TLP:GREEN"\nwhere: machine\ntables:\n  - name: t\n    columns:\n      - { ${col} }\n`;
  const r = load({ "types.yaml": bare, "s.yaml": src("name: a, type: t, native: 'inet:ipv4'") });
  expect(r.problems).toEqual([]);
  expect(r.source("s")!.tables[0]!.columns[0]).toEqual({ name: "a", type: "t", meaning: "", native: "inet:ipv4" });
  const plain = load({ "types.yaml": bare, "s.yaml": src("name: a, type: t") });
  expect(Object.keys(plain.source("s")!.tables[0]!.columns[0]!)).toEqual(["name", "type", "meaning"]);
});

// Ruling C6: the stack catalogue's types carry normalise, stix (an empty list means none fits) and tags; the generic synthetic catalogue
// and the sample keep their type files byte for byte (their goldens pin the hashes).
test("every stack catalogue type states normalise, stix and tags", () => {
  const r = Registry.load([{ path: SYNTH_CATALOGUE_STACK, trusted: true, credentials: [] }]);
  expect(r.problems).toEqual([]);
  for (const t of r.types()) {
    expect([t.id, t.normalise !== undefined && t.normalise !== "", Array.isArray(t.stix), (t.tags ?? []).length > 0]).toEqual([t.id, true, true, true]);
  }
  expect(r.types().find((t) => t.id === "address")).toMatchObject({ normalise: "dotted quad, no leading zeros", stix: ["ipv4-addr"], tags: ["network", "time-sensitive"] });
});
