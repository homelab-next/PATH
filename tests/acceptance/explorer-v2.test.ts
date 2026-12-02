// SPDX-License-Identifier: Apache-2.0
// Explorer v2 end to end (v0.8.0): the owner's screenshot scenario over the service (the graph, then the explore with five goals), the first
// route of each goal assembled into a plan whose JSON validates and equals R18's plan; the owner's mixed case on the stack catalogue plans
// both its goals; the version is 0.8.0 everywhere; the library exports the v2 names. Synthetic data only.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { validate } from "../../src/base/schema";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { explore } from "../../src/plan/explore";
import type { ExplorePlan } from "../../src/plan/explore";
import * as pivot from "../../src/index";
import { SYNTH_CATALOGUE_STACK } from "../../src/synth/paths";
import { draftHopOf } from "../../src/web/store";
import { writeExplorerV2Fixture } from "../helpers/explorer-v2-fixture";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

const REPO = join(import.meta.dir, "../..");
const toFixture = (root: string): void => {
  for (const name of readdirSync(root)) if (name !== "data") rmSync(join(root, name), { recursive: true, force: true });
  writeExplorerV2Fixture(root);
};
const GOALS = ["domain", "url", "aws_account", "actor", "retail_customer"];

let s: Served;
beforeAll(() => { s = served({ edit: toFixture }); });
afterAll(async () => { await s.stop(); });

test("1. the service's graph and explore answer the screenshot's scenario; the first route per goal is R18's", async () => {
  const g = await s.get("/v1/graph");
  expect(g.types.map((t: { id: string }) => t.id)).toContain("retail_customer");
  const body = {
    starts: ["ip", "email", "file_hash"].map((type) => ({ type })), goals: GOALS.map((type) => ({ kind: "type", type })),
    window: { from: null, to: null }, filters: {}, limits: { allow_unconfirmed: true },
  };
  const a = await s.post("/v1/explore", body);
  expect(a.ok).toBe(true);
  expect(a.goals.map((x: { key: string; routes: string[] }) => [x.key, x.routes[0]])).toEqual([
    ["type:domain", "ip_to_aws_account>aws_account_to_domain"], ["type:url", "email_to_actor"], ["type:aws_account", "ip_to_aws_account"],
    ["type:actor", "email_to_actor"], ["type:retail_customer", "email_to_customer"],
  ]);
});

test("2. the plan from the first route of each goal: its tree, its summary, its JSON validates and equals the literal", async () => {
  const a = (await s.post("/v1/explore", {
    starts: ["ip", "email", "file_hash"].map((type) => ({ type })), goals: GOALS.map((type) => ({ kind: "type", type })),
    window: { from: null, to: null }, filters: {}, limits: { allow_unconfirmed: true },
  })) as ExplorePlan;
  const byId = new Map(a.routes.map((r) => [r.id, r]));
  let d: pivot.PlanDraft = { starts: ["ip", "email", "file_hash"].map((type) => ({ kind: "type" as const, type })), goals: GOALS.map((type) => ({ kind: "type" as const, type })), picks: [] };
  for (const g of a.goals) d = pivot.addRoute(d, g.key, byId.get(g.routes[0]!)!.hops.map(draftHopOf));
  const plan = pivot.assemblePlan(d);
  expect(pivot.treeLines(plan)).toEqual([
    "ip (have)", "  → aws_account [ip_to_aws_account, api-model, cost M] ⚠ gate", "    → domain [aws_account_to_domain, tool-name, cost free]",
    "email (have)", "  → actor, url [email_to_actor, weak, cost free] ⚠ gate", "  → retail_customer [email_to_customer, api-model, cost free]",
    "file_hash (have)",
  ]);
  expect(pivot.summaryLine(plan)).toBe("5 goal(s) committed · 4 distinct lookup(s) to run · weakest evidence weak · highest cost M · 2 gated hop(s)");
  const text = pivot.planJson(plan, pivot.VERSION);
  const json = JSON.parse(text);
  expect(validate(pivot.PLAN_JSON_SCHEMA, json)).toEqual([]);
  expect(json.format).toBe("path-plan");
  expect(json.version).toBe(1);
  expect(json.path_version).toBe("0.11.0");
  expect(json.summary).toEqual({ goals_committed: 5, lookups: 4, weakest_evidence: "weak", highest_cost: "M", gated_hops: 2 });
  expect(json.hops.map((h: { pivot: string }) => h.pivot)).toEqual(["ip_to_aws_account", "aws_account_to_domain", "email_to_actor", "email_to_customer"]);
  expect(text).toBe(pivot.planJson(pivot.assemblePlan(d), "0.11.0"));
});

test("3. the owner's mixed case on the stack: a type start and a column start, a type goal and a column goal, both planned", () => {
  const stack = Registry.load([{ path: SYNTH_CATALOGUE_STACK, trusted: true, credentials: [] }]);
  expect(stack.problems).toEqual([]);
  const AGENT = "wazuh-archive.wazuh_events.agent_name";
  const QUERY = "ocsf.ocsf_dns_activity.query_hostname";
  const p = explore(stack, new Observables(stack.types()), { starts: [{ type: "address" }, { column: AGENT }], goals: [{ kind: "type", type: "account" }, { kind: "column", column: QUERY }], window: { from: null, to: null }, filters: {} });
  expect(p.refused).toEqual([]);
  for (const g of p.goals) expect([g.key, g.routes.length > 0]).toEqual([g.key, true]);
  const byId = new Map(p.routes.map((r) => [r.id, r]));
  let d: pivot.PlanDraft = { starts: [{ kind: "type", type: "address" }, { kind: "column", column: AGENT, type: "host" }], goals: [{ kind: "type", type: "account" }, { kind: "column", column: QUERY }], picks: [] };
  for (const g of p.goals) d = pivot.addRoute(d, g.key, byId.get(g.routes[0]!)!.hops.map(draftHopOf));
  const plan = pivot.assemblePlan(d);
  expect(plan.summary.goals_committed).toBe(2);
  expect(validate(pivot.PLAN_JSON_SCHEMA, JSON.parse(pivot.planJson(plan, pivot.VERSION)))).toEqual([]);
});

test("4. the version is 0.11.0 everywhere, and the library exports the v2 names", async () => {
  expect(pivot.VERSION).toBe("0.11.0");
  expect(JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).version).toBe("0.11.0");
  expect((await s.get("/v1/health")).version).toBe("0.11.0");
  for (const name of ["explorerGraph", "gradeOf", "costClassOf", "gateOf", "columnsOf", "pivotColumns", "parseColumnKey", "layersOf", "suggestOffline", "assemblePlan", "planJson", "summaryLine", "treeLines", "addRoute", "addWaypoint"]) {
    expect([name, typeof (pivot as Record<string, unknown>)[name]]).toEqual([name, "function"]);
  }
  expect(pivot.GRADES).toEqual(["verified", "api-model", "tool-name", "weak"]);
  expect(pivot.COST_CLASSES).toEqual(["free", "S", "M", "L", "XL"]);
  expect(pivot.COST_BOUNDS).toEqual({ S: 0.01, M: 1, L: 10 });
  expect(typeof pivot.PLAN_JSON_SCHEMA).toBe("object");
});
