// SPDX-License-Identifier: Apache-2.0
// Slice 15, Task 0: the fakeathena connector kind in the catalogue (a synthetic lake, billed in USD per terabyte or per lookup).
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sha256Hex } from "../../src/base/hash";
import type { RootConfig } from "../../src/catalogue/roots";
import { Registry } from "../../src/catalogue/registry";

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "fakeathena-manifest-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function root(files: Record<string, string>, trusted = true): RootConfig {
  const dir = tmp();
  for (const [name, text] of Object.entries(files)) {
    const p = join(dir, name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
  return { path: dir, trusted, credentials: [] };
}

const TABLES = `tables:
  - name: signins
    time_column: ts
    guarded: true
    columns:
      - { name: ts, type: null }
      - { name: account, type: null }
`;
const lake = (id: string, opts: { cost?: string; location?: string; tables?: string } = {}): string =>
  `kind: source\nid: ${id}\ntitle: A synthetic lake\nconnector: fakeathena\nlocation: ${opts.location ?? "../../lake.sqlite"}\nmarking: "TLP:GREEN"\nwhere: machine\n` +
  `cost: ${opts.cost ?? "{ weight: 0.001, unit: USD, per_tb: 5 }"}\n${opts.tables ?? TABLES}`;

test("a fakeathena source loads from a trusted root, with its tables, its USD cost and per_tb", () => {
  const r = Registry.load([root({ "sources/signins.yaml": lake("signins") })]);
  expect(r.problems).toEqual([]);
  const s = r.source("signins")!;
  expect(s.connector).toBe("fakeathena");
  expect(s.location).toBe("../../lake.sqlite");
  expect(s.cost).toEqual({ weight: 0.001, unit: "USD", per_tb: 5 });
  expect(s.tables.map((t) => t.name)).toEqual(["signins"]);
  expect(s.tables[0]!.guarded).toBe(true);
  expect(s.tables[0]!.time_column).toBe("ts");
});

test("a fakeathena source with per_lookup loads, and its cost carries per_lookup and no per_tb", () => {
  const r = Registry.load([root({ "sources/rep.yaml": lake("rep", { cost: "{ weight: 0.002, unit: USD, per_lookup: 0.002 }" }) })]);
  expect(r.problems).toEqual([]);
  const cost = r.source("rep")!.cost;
  expect(cost).toEqual({ weight: 0.002, unit: "USD", per_lookup: 0.002 });
  expect("per_tb" in cost).toBe(false);
});

test("each refusal is said in its sentence", () => {
  const untrusted = Registry.load([root({ "sources/a.yaml": lake("a") }, false)]);
  expect(untrusted.sources()).toEqual([]);
  expect(untrusted.problems.map((p) => p.error)).toEqual(["a fakeathena source is accepted only from a trusted root"]);

  const sqlSource = `kind: source\nid: s\ntitle: T\nconnector: sql\nlocation: data.sqlite\nmarking: "TLP:GREEN"\nwhere: machine\ncost: { weight: 1, unit: seconds, per_tb: 5 }\n`;
  const cases: [string, string][] = [
    [lake("u", { cost: "{ weight: 1, unit: rows }" }), "a fakeathena source's cost unit must be USD (the lake is billed in dollars), not rows"],
    [lake("abs", { location: "/lake.sqlite" }), "a fakeathena source's location is a path to a lake file, relative to the manifest"],
    [lake("url", { location: "file://lake.sqlite" }), "a fakeathena source's location is a path to a lake file, relative to the manifest"],
    [lake("both", { cost: "{ weight: 1, unit: USD, per_tb: 5, per_lookup: 0.002 }" }), "a source is billed per terabyte scanned or per lookup, not both"],
    [sqlSource, "only a fakeathena source states per_tb or per_lookup"],
    [lake("none", { tables: "" }), "a fakeathena source lists its tables"],
    [lake("empty", { tables: "tables: []\n" }), "a fakeathena source lists its tables"],
  ];
  for (const [text, sentence] of cases) {
    const r = Registry.load([root({ "sources/x.yaml": text })]);
    expect(r.sources()).toEqual([]);
    expect(r.problems.map((p) => p.error)).toEqual([sentence]);
  }
});

test("a location that leads outside the root is accepted for fakeathena and still refused for sql", () => {
  const ok = Registry.load([root({ "sources/a.yaml": lake("a", { location: "../../../elsewhere/lake.sqlite" }) })]);
  expect(ok.problems).toEqual([]);
  expect(ok.source("a")).not.toBeNull();
  const sql = `kind: source\nid: s\ntitle: T\nconnector: sql\nlocation: ../../../elsewhere/lake.sqlite\nmarking: "TLP:GREEN"\nwhere: machine\n`;
  const refused = Registry.load([root({ "sources/s.yaml": sql })]);
  expect(refused.sources()).toEqual([]);
  expect(refused.problems.map((p) => p.error)).toEqual([`location "../../../elsewhere/lake.sqlite" is outside the module root`]);
});

test("a source that states neither field has a cost of exactly { weight, unit }: the sample's sources are what they were", () => {
  const r = Registry.load([{ path: join(import.meta.dir, "..", "..", "sample"), trusted: true, credentials: [] }]);
  expect(r.problems).toEqual([]);
  expect(r.sources().length).toBeGreaterThan(0);
  for (const s of r.sources()) {
    expect(Object.keys(s.cost)).toEqual(["weight", "unit"]);
    const m = r.get("source", s.id)!;
    expect(s.hash).toBe(sha256Hex(readFileSync(m.path)));
    expect(m.hash).toBe(s.hash);
  }
});
