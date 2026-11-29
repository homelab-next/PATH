// SPDX-License-Identifier: Apache-2.0
// POST /v1/explore: types-only planning over HTTP with a plan token; /v1/routes does not move (its golden is routes-golden.test.ts).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "../../src/base/canonical";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import type { GoalModel } from "../../src/goals/model";
import { explore } from "../../src/plan/explore";
import type { ExploreInput } from "../../src/plan/explore";
import { writeExplorerFixture } from "../helpers/explorer-fixture";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

const W = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" };
const PLANNER = "p".repeat(40);
const RUNNER = "r".repeat(40);
const as = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

/** Replaces the sample's manifests (each by its own path, the generated data kept) with the explorer fixture. */
const toFixture = (root: string): void => {
  for (const name of readdirSync(root)) if (name !== "data") rmSync(join(root, name), { recursive: true, force: true });
  writeExplorerFixture(root);
};

let s: Served;
let fx: Served;
let fxRegistry: Registry;
let fxObs: Observables;
let sampleRegistry: Registry;
let sampleObs: Observables;
beforeAll(() => {
  s = served();
  fx = served({ edit: toFixture });
  fxRegistry = Registry.load([{ path: fx.root, trusted: true, credentials: [] }]);
  expect(fxRegistry.problems).toEqual([]);
  fxObs = new Observables(fxRegistry.types());
  sampleRegistry = Registry.load([{ path: s.root, trusted: true, credentials: [] }]);
  sampleObs = new Observables(sampleRegistry.types());
});
afterAll(async () => { await s.stop(); await fx.stop(); });

const post = async (t: Served, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, any> }> => {
  const res = await t.request("/v1/explore", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

test("a types-only body answers 200 with the plan explore gives, over the fixture", async () => {
  const body = { starts: [{ type: "address" }, { type: "email", value: null }], goals: [{ kind: "type", type: "account" }, { kind: "type", type: "name" }], window: W };
  const r = await post(fx, body);
  expect(r.status).toBe(200);
  const want = explore(fxRegistry, fxObs, { starts: body.starts, goals: body.goals as ExploreInput["goals"], window: W });
  expect(r.body).toEqual({ ok: true, ...JSON.parse(JSON.stringify(want)) });
  expect(r.body.goals.find((g: { key: string }) => g.key === "type:account").routes.length).toBeGreaterThan(0);
});
test("taken hops, a sort and limits reach explore as given", async () => {
  const body = {
    starts: [{ type: "address", value: "192.0.2.10" }], goals: [{ kind: "type", type: "email" }, { kind: "type", type: "name" }], window: { from: null, to: null },
    taken: ["address_to_host"], sort: "cost", limits: { max_hops: 3, max_routes: 2, max_weight: 10, allow_unconfirmed: true },
  };
  const r = await post(fx, body);
  expect(r.status).toBe(200);
  const want = explore(fxRegistry, fxObs, {
    starts: body.starts, goals: body.goals as ExploreInput["goals"], window: { from: null, to: null }, taken: body.taken, sort: "cost", limits: body.limits,
  });
  expect(r.body).toEqual({ ok: true, ...JSON.parse(JSON.stringify(want)) });
  expect(r.body.taken.map((h: { pivot: string }) => h.pivot)).toEqual(["address_to_host"]);
  expect(r.body).toMatchObject({ sort: "cost", limits: { max_hops: 3, max_routes: 2, max_weight: 10, allow_unconfirmed: true } });
});
test("over the sample, a body with no window answers as explore with an open window", async () => {
  const body = { starts: [{ type: "address" }], goals: [{ kind: "inventory", inventory: "assets" }, { kind: "type", type: "account" }] };
  const r = await post(s, body);
  expect(r.status).toBe(200);
  const want = explore(sampleRegistry, sampleObs, { starts: body.starts, goals: body.goals as ExploreInput["goals"], window: { from: null, to: null } });
  expect(r.body).toEqual({ ok: true, ...JSON.parse(JSON.stringify(want)) });
});
test.each([
  ["a start with a number value", { starts: [{ type: "address", value: 10 }], goals: [] }, "starts[0].value"],
  ["max_hops 7", { starts: [], goals: [], limits: { max_hops: 7 } }, "limits.max_hops"],
  ["max_routes 21", { starts: [], goals: [], limits: { max_routes: 21 } }, "limits.max_routes"],
  ["a negative max_weight", { starts: [], goals: [], limits: { max_weight: -1 } }, "limits.max_weight"],
  ["sort fast", { starts: [], goals: [], sort: "fast" }, "sort"],
  ["21 taken hops", { starts: [], goals: [], taken: Array.from({ length: 21 }, () => "address_to_host") }, "taken"],
  ["51 starts", { starts: Array.from({ length: 51 }, () => ({ type: "address" })), goals: [] }, "starts"],
  ["an unknown property", { starts: [], goals: [], fast: true }, "fast"],
  ["no goals", { starts: [] }, "goals"],
])("%s is 400 with the schema's reason", async (_name, body, field) => {
  const r = await post(fx, body);
  expect(r.status).toBe(400);
  expect(r.body.ok).toBe(false);
  expect(r.body.reasons.length).toBeGreaterThan(0);
  expect(r.body.reasons.join(" ")).toContain(field);
});
test("a taken hop that does not apply is 400 with the planner's sentence", async () => {
  const r = await post(fx, { starts: [{ type: "address" }], goals: [{ kind: "type", type: "name" }], taken: ["email_to_user"] });
  expect(r).toEqual({ status: 400, body: { ok: false, reasons: ["taken 1: email_to_user takes an email, which is not reached"] } });
  expect(await post(fx, { starts: [{ type: "address" }], goals: [], taken: ["nothing_here"] })).toEqual({ status: 400, body: { ok: false, reasons: ["taken 1: there is no pivot nothing_here"] } });
  expect(await post(fx, { starts: [{ type: "address" }], goals: [], window: { from: W.to, to: W.from } })).toMatchObject({ status: 400, body: { ok: false, reasons: [expect.any(String)] } });
});
test("a plan token suffices, with run disabled", async () => {
  const t = served({ edit: toFixture, tokens: [{ name: "planner", value: PLANNER, run: false }, { name: "runner", value: RUNNER, run: true }] });
  try {
    const body = { starts: [{ type: "address" }], goals: [{ kind: "type", type: "account" }] };
    expect((await post(t, body)).status).toBe(401);
    const planned = await post(t, body, as(PLANNER));
    expect(planned.status).toBe(200);
    expect(planned.body).toEqual({ ok: true, ...JSON.parse(JSON.stringify(explore(fxRegistry, fxObs, { ...body, window: { from: null, to: null } } as ExploreInput))) });
    expect((await post(t, body, as(RUNNER))).status).toBe(200);
    expect(await t.get("/v1/health", as(PLANNER))).toMatchObject({ run_enabled: false });
  } finally {
    await t.stop();
  }
});
test("plan-goals answers the model's start types; a goal with no route stays acceptable with its reason, not dropped", async () => {
  const answer: Json = {
    goals: [{ kind: "type", id: "host", why: "the box" }, { kind: "type", id: "account", why: "who" }],
    starts: [], start_types: [{ type: "email", why: "the analyst has a mail address" }], note: "",
  };
  const model: GoalModel = { id: "scripted", ask: async () => answer };
  const g = served({ edit: toFixture, goalModel: model });
  try {
    const r = await g.post("/v1/plan-goals", { question: "who has this mail address, and on which box?" });
    expect(r).toMatchObject({ ok: true, proposal: { model: "scripted", note: "" } });
    expect(r.proposal.start_types).toEqual([{ type: "email", why: "the analyst has a mail address", from: "model" }]);
    expect(r.proposal.dropped).toEqual([]);
    expect(r.proposal.goals.map((x: { key: string; reachable: boolean; reason: string | null }) => [x.key, x.reachable, x.reason])).toEqual([
      ["type:host", false, "no route within 6 hops"], ["type:account", true, null],
    ]);
  } finally {
    await g.stop();
  }
});
test("plan-goals takes the page's start types (optional) and plans from them too; a bad one is the schema's 400", async () => {
  const answer: Json = { goals: [{ kind: "type", id: "host", why: "the box" }], starts: [], start_types: [], note: "" };
  const model: GoalModel = { id: "scripted", ask: async () => answer };
  const g = served({ edit: toFixture, goalModel: model });
  try {
    const q = "which box is it on?";
    const without = await g.post("/v1/plan-goals", { question: q });
    expect(without.proposal.goals).toMatchObject([{ key: "type:host", reachable: false, reason: "no start is given" }]);
    const typed = await g.post("/v1/plan-goals", { question: q, start_types: ["address"] });
    expect(typed.proposal.goals).toMatchObject([{ key: "type:host", reachable: true, reason: null }]);
    expect(typed.proposal.dropped).toEqual([]);
    for (const bad of [{ question: q, start_types: [1] }, { question: q, start_types: Array.from({ length: 51 }, () => "address") }]) {
      const res = await g.request("/v1/plan-goals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(bad) });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { reasons: string[] }).reasons.join(" ")).toContain("start_types");
    }
  } finally {
    await g.stop();
  }
});
