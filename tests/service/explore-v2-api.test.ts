// SPDX-License-Identifier: Apache-2.0
// POST /v1/explore takes column starts, column goals and filters; every other shape of the body is as it was.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { explore } from "../../src/plan/explore";
import type { ExploreInput } from "../../src/plan/explore";
import { writeExplorerV2Fixture } from "../helpers/explorer-v2-fixture";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

const toV2 = (root: string): void => {
  for (const name of readdirSync(root)) if (name !== "data") rmSync(join(root, name), { recursive: true, force: true });
  writeExplorerV2Fixture(root);
};
let t: Served;
let registry: Registry;
let observables: Observables;
beforeAll(() => {
  t = served({ edit: toV2 });
  registry = Registry.load([{ path: t.root, trusted: true, credentials: [] }]);
  expect(registry.problems).toEqual([]);
  observables = new Observables(registry.types());
});
afterAll(async () => { await t.stop(); });

const post = async (body: unknown): Promise<{ status: number; body: Record<string, any> }> => {
  const res = await t.request("/v1/explore", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const OPEN = { from: null, to: null };

test("the mixed body answers 200, deep-equal to explore()", async () => {
  const body = {
    starts: [{ type: "ip" }, { column: "crm.customers.email", value: null }],
    goals: [{ kind: "type", type: "domain" }, { kind: "column", column: "crm.customers.customerid" }],
    window: OPEN, filters: { max_cost: "L", min_evidence: "api-model" },
  };
  const r = await post(body);
  expect(r.status).toBe(200);
  const direct = explore(registry, observables, body as unknown as ExploreInput);
  expect(r.body).toEqual({ ok: true, ...JSON.parse(JSON.stringify(direct)) });
  expect(r.body.filters).toEqual({ max_cost: "L", min_evidence: "api-model" });
  expect(r.body.starts[1].columns).toEqual(["crm.customers.email"]);
  expect(r.body.routes.length).toBeGreaterThan(0);
});

test("a request with no new input has no new field", async () => {
  const r = await post({ starts: [{ type: "ip" }], goals: [{ kind: "type", type: "domain" }], window: OPEN });
  expect(r.status).toBe(200);
  expect("filters" in r.body).toBe(false);
  expect("pivot_hash" in r.body.routes[0].hops[0]).toBe(false);
});

test("shapes the schema refuses answer 400 with reasons", async () => {
  const ok = { starts: [{ type: "ip" }], goals: [{ kind: "type", type: "domain" }], window: OPEN };
  const bad: [string, unknown][] = [
    ["a bad max_cost", { ...ok, filters: { max_cost: "XXL" } }],
    ["a bad min_evidence", { ...ok, filters: { min_evidence: "strong" } }],
    ["neither type nor column", { ...ok, starts: [{ value: "x" }] }],
    ["a column goal with no column", { ...ok, goals: [{ kind: "column" }] }],
    ["an unknown filters key", { ...ok, filters: { max_price: "S" } }],
  ];
  for (const [name, body] of bad) {
    const r = await post(body);
    expect([name, r.status, r.body.ok, Array.isArray(r.body.reasons) && r.body.reasons.length > 0]).toEqual([name, 400, false, true]);
  }
});

test("a start with both a type and a column is a 400 with explore's sentence", async () => {
  const both = await post({ starts: [{ type: "ip", column: "cloud.ec2_ips.public_ip" }], goals: [{ kind: "type", type: "domain" }], window: OPEN });
  expect([both.status, both.body.ok, both.body.reasons]).toEqual([400, false, ["start 1: give a type or a column, not both"]]);
});

test("an unknown column start is listed under refused", async () => {
  const r = await post({ starts: [{ column: "crm.customers.nope" }], goals: [{ kind: "type", type: "domain" }], window: OPEN });
  expect(r.status).toBe(200);
  expect(r.body.refused).toEqual(["start 1: unknown column crm.customers.nope"]);
});
