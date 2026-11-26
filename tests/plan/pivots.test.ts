// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import type { PivotManifest } from "../../src/catalogue/manifests";
import { Observables } from "../../src/catalogue/observables";
import { PivotError, bindPivot, yielded } from "../../src/plan/pivots";

const observables = new Observables([
  { id: "address", title: "Address", pattern: "(?:\\d{1,3}\\.){3}\\d{1,3}" },
  { id: "domain", title: "Domain", pattern: "[a-z0-9.-]+\\.example\\.(?:org|net)|example\\.(?:org|net)" },
]);

let dir: string;
let p: PivotManifest;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pivots-"));
  const root = join(dir, "modules");
  mkdirSync(join(root, "data"), { recursive: true });
  writeFileSync(join(root, "data", "dns.csv"), "address,domain\n192.0.2.17,example.org\n192.0.2.17,www.example.org\n");
  writeFileSync(join(root, "src.yaml"), `kind: source
id: dns
title: DNS
connector: files
location: data
marking: "TLP:GREEN"
where: machine
tables:
  - { name: dns, file: dns.csv, format: csv, columns: [{ name: address, type: address }, { name: domain, type: domain }] }
`);
  writeFileSync(join(root, "types.yaml"), `kind: types
types:
  - { id: address, title: Address, pattern: '(?:\\d{1,3}\\.){3}\\d{1,3}' }
  - { id: domain, title: Domain, pattern: '[a-z0-9.-]+\\.example\\.(?:org|net)|example\\.(?:org|net)' }
`);
  writeFileSync(join(root, "pivots.yaml"), `kind: pivots
pivots:
  - { id: ad, title: Domains of an address, from: address, to: domain, source: dns, query: "select domain from dns where address = {value}", weight: 0, yields: { domain: domain } }
`);
  const registry = Registry.load([{ path: root, trusted: true, credentials: [] }]);
  p = registry.pivot("ad")!;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("bindPivot returns the template and the value", () => {
  expect(bindPivot(p, "192.0.2.17", observables)).toEqual({ text: p.query, bound: { value: "192.0.2.17" } });
});

test("a value that is not of the pivot's type is refused", () => {
  expect(() => bindPivot(p, "192.0.2.17' OR '1'='1", observables)).toThrow(PivotError);
  expect(() => bindPivot(p, "example.org", observables)).toThrow(PivotError);
});

test("yielded returns distinct values of the target type only", () => {
  const columns = ["domain", "other"];
  const data = [["example.org", "x"], ["example.org", "y"], [null, "z"], ["not a domain", "w"], ["a.example.net", "v"]];
  expect(yielded(p, columns, data, observables)).toEqual([{ type: "domain", value: "example.org" }, { type: "domain", value: "a.example.net" }]);
  // an unrelated column whose values match the type is not read
  expect(yielded(p, ["name", "domain"], [["example.net", null], ["x.example.org", "example.org"]], observables)).toEqual([{ type: "domain", value: "example.org" }]);
  expect(yielded(p, [], [], observables)).toEqual([]);
});
