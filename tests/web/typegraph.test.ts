// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { catalogueOf } from "../../src/catalogue/views";
import type { Catalogue } from "../../src/catalogue/views";
import { planRoutes } from "../../src/plan/search";
import type { PlannedRoute } from "../../src/plan/search";
import { typeGraph } from "../../src/web/typegraph";
import { sampleRegistry } from "../helpers/sample-root";

let dir: string;
let catalogue: Catalogue;
let route: PlannedRoute;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "typegraph-"));
  const { registry } = sampleRegistry(dir);
  catalogue = JSON.parse(JSON.stringify(catalogueOf(registry))) as Catalogue;
  const plan = planRoutes(registry, new Observables(registry.types()), {
    starts: [{ type: "address", value: "192.0.2.10" }], goals: [{ kind: "type", type: "account" }], window: { from: null, to: null },
  });
  route = plan.goals[0]!.routes[0]!;
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

const starts = [{ type: "address", value: "192.0.2.10" }];
const goals = [{ kind: "type", type: "account" } as const];

test("there is a node per type and one edge per joined pair", () => {
  const g = typeGraph(catalogue, starts, goals, null);
  expect(g.nodes.map((n) => n.key).sort()).toEqual(["account", "address", "asset", "domain", "host", "verdict"]);
  expect(g.nodes.find((n) => n.key === "address")!.value).toBe("Address");
  expect(g.edges.find((e) => e.from === "address" && e.to === "asset")!.pivots).toEqual(["address_to_asset", "address_to_asset_by_lease"]);
  expect(new Set(g.edges.map((e) => e.key)).size).toBe(g.edges.length);
});

test("start types are starting, goal types are goals, and a route's hops are marked", () => {
  const g = typeGraph(catalogue, starts, goals, route);
  expect(g.nodes.find((n) => n.key === "address")!.starting).toBe(true);
  expect(g.nodes.find((n) => n.key === "asset")!.starting).toBe(false);
  expect(g.goals).toEqual(["account"]);
  expect(g.onRoute).toEqual([JSON.stringify(["address", "asset"]), JSON.stringify(["asset", "account"])]);
  expect(g.edges.map((e) => e.key)).toContain(g.onRoute[0]!);
});

test("an inventory goal marks the types its pivots reach", () => {
  const g = typeGraph(catalogue, starts, [{ kind: "inventory", inventory: "assets" }], null);
  expect(g.goals).toEqual(["asset"]);
});

test("a pivot from a type to itself adds no edge and is still listed for the type", () => {
  const g = typeGraph(catalogue, starts, goals, null);
  expect(g.edges.some((e) => e.from === e.to)).toBe(false);
  expect(g.nodes.find((n) => n.key === "address")!.pivots).toContain("address_to_internal_peers");
});
