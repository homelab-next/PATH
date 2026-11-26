// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical } from "../../src/base/canonical";
import type { Json } from "../../src/base/canonical";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { planRoutes } from "../../src/plan/search";
import type { Goal, Start } from "../../src/plan/search";
import type { TimeWindow } from "../../src/types";
import { sampleRegistry } from "../helpers/sample-root";

let dir: string;
let registry: Registry;
let observables: Observables;
let dense: Registry;
let denseObservables: Observables;

const W: TimeWindow = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" };
const A: Start = { type: "address", value: "192.0.2.10" };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "search-"));
  registry = sampleRegistry(dir).registry;
  expect(registry.problems).toEqual([]);
  observables = new Observables(registry.types());
  // 4 types, 40 free pivots between every ordered pair of distinct types
  const d = join(dir, "dense");
  mkdirSync(join(d, "data"), { recursive: true });
  writeFileSync(join(d, "s.yaml"), "kind: source\nid: s\ntitle: Source s\nconnector: files\nlocation: data\nmarking: \"TLP:GREEN\"\nwhere: machine\n");
  const types = ["t0", "t1", "t2", "t3"];
  writeFileSync(join(d, "types.yaml"), `kind: types\ntypes:\n${types.map((t) => `  - { id: ${t}, title: ${t}, pattern: '${t}|a' }`).join("\n")}\n`);
  const pivots: string[] = [];
  for (const from of types) for (const to of types) {
    if (from === to) continue;
    for (let i = 0; i < 40; i++) {
      pivots.push(`  - { id: ${from}_${to}_${i}, title: P, from: ${from}, to: ${to}, source: s, query: "select x from t where x = {value}", weight: 0, empty_means: not-seen, yields: { x: ${to} } }`);
    }
  }
  writeFileSync(join(d, "pivots.yaml"), `kind: pivots\npivots:\n${pivots.join("\n")}\n`);
  dense = Registry.load([{ path: d, trusted: true, credentials: [] }]);
  expect(dense.problems).toEqual([]);
  denseObservables = new Observables(dense.types());
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("three goals from one start are answered in one plan", () => {
  const plan = planRoutes(registry, observables, { starts: [A], window: W, goals: [
    { kind: "type", type: "account" }, { kind: "inventory", inventory: "assets" }, { kind: "type", type: "verdict" }] });
  const [account, assets, verdict] = plan.goals;
  expect(account!.routes[0]!.hops.map((h) => h.pivot)).toEqual(["address_to_asset", "asset_to_accounts"]);
  expect(account!.routes[0]!.proof.empty).toBe("not-seen");
  expect(assets!.routes[0]!.hops.map((h) => h.pivot)).toEqual(["address_to_asset"]);
  expect(assets!.routes[0]!.proof).toMatchObject({ empty: "proven-negative", inventory: { id: "assets", complete: true, scope: "internal hosts" } });
  expect(assets!.routes[0]!.proof.line).toBe("an empty answer is a proven negative for internal hosts, if every lookup reports full coverage and no value is left unfollowed");
  expect(verdict!.routes[0]).toMatchObject({ weight: 5, costs: [{ amount: 5, unit: "lookups" }], caveats: ["address_to_verdict: needs a budget (5 lookups)"] });
});

test("an inventory behind an unconfirmed source says why it has no route, and has one when allowed", () => {
  const goals: Goal[] = [{ kind: "inventory", inventory: "leases" }];
  expect(planRoutes(registry, observables, { starts: [A], goals, window: W }).goals[0]).toMatchObject({ routes: [], reason: "the only routes use unconfirmed sources: leases" });
  const r = planRoutes(registry, observables, { starts: [A], goals, window: W, limits: { allow_unconfirmed: true } }).goals[0]!.routes[0]!;
  expect(r.caveats).toEqual(["address_to_asset_by_lease: unconfirmed source leases"]);
  expect(r.proof.line).toBe("Lease records is not declared complete: an empty answer means not seen");
});

test("an open window is a caveat on each hop that needs one", () => {
  const r = planRoutes(registry, observables, { starts: [A], goals: [{ kind: "type", type: "account" }], window: { from: null, to: null } }).goals[0]!.routes[0]!;
  expect(r.caveats).toEqual(["asset_to_accounts: needs a window with both ends set"]);
});

test("starts of several types are searched together and grouped by type", () => {
  const plan = planRoutes(registry, observables, { starts: [A, { type: "domain", value: "www.example.net" }, { type: "address", value: "192.0.2.11" }], goals: [{ kind: "type", type: "asset" }], window: W });
  expect(plan.starts).toEqual([{ type: "address", values: ["192.0.2.10", "192.0.2.11"] }, { type: "domain", values: ["www.example.net"] }]);
  expect(plan.goals[0]!.routes.map((r) => r.from)).toContain("domain");
});

test("a bad start is refused by number and the rest are planned", () => {
  const plan = planRoutes(registry, observables, { starts: [{ type: "address", value: "not an address" }, { type: "widget", value: "x" }, { type: "address", value: "9".repeat(513) }, A], goals: [{ kind: "type", type: "asset" }], window: W });
  expect(plan.refused).toEqual(["start 1: the value is not a address", "start 2: unknown type widget", "start 3: the value is not a address"]);
  expect(plan.goals[0]!.routes.length).toBeGreaterThan(0);
});

test("an unknown goal and an unreachable goal each say why", () => {
  const plan = planRoutes(registry, observables, { starts: [{ type: "verdict", value: "benign" }], window: W, goals: [{ kind: "type", type: "widget" }, { kind: "type", type: "asset" }, { kind: "inventory", inventory: "nope" }] });
  expect(plan.goals.map((g) => g.reason)).toEqual(["unknown type: widget", "no route within 4 hops", "unknown inventory: nope"]);
});

test("a dense catalogue ends the search early and says so", () => {
  // a registry built in a temp root: 4 types, 40 free pivots between every ordered pair, limits { max_hops: 6, max_routes: 20 }
  const started = performance.now();
  const plan = planRoutes(dense, denseObservables, { starts: [{ type: "t0", value: "a" }], goals: [{ kind: "type", type: "t3" }], window: W, limits: { max_hops: 9, max_routes: 99 } });
  expect(plan.caveats).toContain("search stopped early");
  expect(plan.goals[0]!.routes).toHaveLength(20);
  expect(performance.now() - started).toBeLessThan(2000);
});

test("more than 50 starts is a RangeError", () => { expect(() => planRoutes(registry, observables, { starts: Array(51).fill(A), goals: [], window: W })).toThrow("at most 50 starts"); });

test("planning contacts nothing", () => {
  // the registry is the only argument that knows a source; no pool is passed. The plan is plain JSON.
  const plan = planRoutes(registry, observables, { starts: [A], window: W, goals: [{ kind: "type", type: "account" }, { kind: "inventory", inventory: "assets" }] });
  expect(() => canonical(plan as unknown as Json)).not.toThrow();
});
