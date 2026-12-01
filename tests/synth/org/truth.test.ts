// SPDX-License-Identifier: Apache-2.0
// Slice 22, Task 1: the org truth reader, strict, format 1, within its limits.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ORG_TRUTH_KINDS, ORG_TRUTH_LIMITS, readOrgTruth } from "../../../src/synth/org/truth";

const enc = (x: unknown): Uint8Array => new TextEncoder().encode(`${JSON.stringify(x, null, 2)}\n`);
const keys = (n: number, prefix: string): string[] => Array.from({ length: n }, (_, i) => `${prefix}${i}|x`);
const route = (i = 1) => ({ item: `q-${i}`, unit: "unit-a", owner_team: "team-unit-a-1", route: "investigation", edges: [{ kind: "request", to: "unit-a", count: 2 }, { kind: "spawn", to: "q-9" }] });
const control = { week: 1, control: "leaver-removed", population: 120, deviating: ["leaver-removed|a.x"], waivable: false };
const access = { week: 1, set: "excess", keys: ["a.x|crm"] };
const variant = { key: "v-001", storyline: "s1", malicious: true, anchor: { type: "account", value: "a.x" }, window: { from: "2026-10-01T00:00:00.000Z", to: "2026-10-02T00:00:00.000Z" } };

test("the three kinds are read, empty or with items", () => {
  expect([...ORG_TRUTH_KINDS]).toEqual(["routing", "populations", "variants"]);
  for (const kind of ORG_TRUTH_KINDS) expect(readOrgTruth(enc({ format: 1, kind, items: [] }))).toEqual({ format: 1, kind, items: [] });
  expect(readOrgTruth(enc({ format: 1, kind: "routing", items: [route()] }))!.items.length).toBe(1);
  expect(readOrgTruth(enc({ format: 1, kind: "populations", items: [control, access] }))!.items.length).toBe(2);
  expect(readOrgTruth(enc({ format: 1, kind: "variants", items: [variant] }))!.items.length).toBe(1);
});

test("anything else is null: a wrong format, kind or extra key, bad bytes, a missing item key", () => {
  expect(readOrgTruth(enc({ format: 2, kind: "routing", items: [] }))).toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "triage", items: [] }))).toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "routing", items: [], extra: 1 }))).toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "routing" }))).toBeNull();
  expect(readOrgTruth(enc([]))).toBeNull();
  expect(readOrgTruth(new Uint8Array([0xff, 0xfe, 0x00]))).toBeNull();
  expect(readOrgTruth(new TextEncoder().encode("{"))).toBeNull();
  const { unit: _u, ...noUnit } = route();
  expect(readOrgTruth(enc({ format: 1, kind: "routing", items: [noUnit] }))).toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "routing", items: [{ ...route(), extra: 1 }] }))).toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "routing", items: [{ ...route(), edges: [{ kind: "teleport", to: "x" }] }] }))).toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "routing", items: [{ ...route(), edges: [{ kind: "request", to: "x", count: -1 }] }] }))).toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "routing", items: [{ ...route(), edges: [{ kind: "request", to: "x", more: 1 }] }] }))).toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "populations", items: [{ ...control, waivable: "no" }] }))).toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "populations", items: [{ week: 1, set: "mfa", keys: [] }] }))).toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "variants", items: [{ ...variant, key: "variant-1" }] }))).toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "variants", items: [{ ...variant, window: { from: "b", to: "a" } }] }))).toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "variants", items: [{ ...variant, malicious: "yes" }] }))).toBeNull();
});

test("a set holds at most 64 keys: 64 reads, 65 does not", () => {
  expect(ORG_TRUTH_LIMITS.keys).toBe(64);
  expect(readOrgTruth(enc({ format: 1, kind: "populations", items: [{ ...control, deviating: keys(64, "c|") }] }))).not.toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "populations", items: [{ ...control, deviating: keys(65, "c|") }] }))).toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "populations", items: [{ ...access, keys: keys(64, "a") }] }))).not.toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "populations", items: [{ ...access, keys: keys(65, "a") }] }))).toBeNull();
});

test("the item counts are capped: at the limit reads, one over does not", () => {
  expect(ORG_TRUTH_LIMITS.routing).toBe(1000);
  expect(ORG_TRUTH_LIMITS.variants).toBe(128);
  expect(readOrgTruth(enc({ format: 1, kind: "routing", items: Array.from({ length: 1000 }, (_, i) => route(i)) }))).not.toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "routing", items: Array.from({ length: 1001 }, (_, i) => route(i)) }))).toBeNull();
  const v = (i: number) => ({ ...variant, key: `v-${String(i).padStart(3, "0")}` });
  expect(readOrgTruth(enc({ format: 1, kind: "variants", items: Array.from({ length: 128 }, (_, i) => v(i + 1)) }))).not.toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "variants", items: Array.from({ length: 129 }, (_, i) => v(i + 1)) }))).toBeNull();
  const e = (n: number) => Array.from({ length: n }, () => ({ kind: "child", to: "x" }));
  expect(readOrgTruth(enc({ format: 1, kind: "routing", items: [{ ...route(), edges: e(16) }] }))).not.toBeNull();
  expect(readOrgTruth(enc({ format: 1, kind: "routing", items: [{ ...route(), edges: e(17) }] }))).toBeNull();
});

test("the package exports the reader and the model by path, and only the person's commands and the build import the reader", () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dir, "../../../package.json"), "utf8")) as { exports: Record<string, string> };
  expect(pkg.exports["./*"]).toBe("./src/*.ts");
  const src = join(import.meta.dir, "../../../src");
  const all = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? all(join(d, n)) : n.endsWith(".ts") ? [join(d, n)] : []));
  const importers = all(src).filter((f) => /from "[^"]*org\/truth"/.test(readFileSync(f, "utf8"))).map((f) => f.slice(src.length + 1));
  expect(importers).toEqual(["synth/build.ts"]);
});
