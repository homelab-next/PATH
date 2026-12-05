// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "../../src/base/canonical";
import type { GoalModel } from "../../src/goals/model";
import { ROUTES } from "../../src/service/handlers";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

const W = { from: "2026-11-16T00:00:00.000Z", to: "2026-11-23T00:00:00.000Z" };
let s: Served;
beforeAll(() => { s = served(); });
afterAll(async () => { await s.stop(); });

test("health says what is on", async () => { expect(await s.get("/v1/health")).toMatchObject({ ok: true, version: "0.17.0", run_enabled: false, goals_enabled: false, problems: 0 }); });
test("the catalogue has the five lists and no location", async () => {
  const res = await s.request("/v1/catalogue");
  const text = await res.text();
  const c = JSON.parse(text) as Record<string, unknown[]>;
  expect(c.ok).toBe(true as never);
  for (const k of ["types", "adapters", "pivots", "playbooks", "inventories"]) expect((c[k] ?? []).length).toBeGreaterThan(0);
  expect(c.problems).toEqual([]);
  expect(text).not.toContain(s.root);
  expect(text).not.toContain("127.0.0.1");
  expect(text).not.toContain("location");
});
test("recognise types each value or gives null", async () => { expect((await s.post("/v1/recognise", { values: ["192.0.2.10", "???"] })).values).toEqual([{ value: "192.0.2.10", type: "address" }, { value: "???", type: null }]); });
test("routes answers many goals at once and lists a refused start with status 200", async () => {
  const res = await s.request("/v1/routes", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      starts: [{ type: "address", value: "192.0.2.10" }, { type: "address", value: "not an address" }],
      goals: [{ kind: "type", type: "asset" }, { kind: "inventory", inventory: "assets" }, { kind: "type", type: "account" }], window: W,
    }),
  });
  expect(res.status).toBe(200);
  const r = (await res.json()) as Record<string, any>;
  expect(r.ok).toBe(true);
  expect(r.refused).toHaveLength(1);
  expect(r.goals.map((g: { key: string }) => g.key)).toEqual(["type:asset", "inventory:assets", "type:account"]);
  for (const g of r.goals) expect(g.routes.length).toBeGreaterThan(0);
  expect(r.starts).toEqual([{ type: "address", values: ["192.0.2.10"] }]);
});
test("render gives text and proof; a wrong value gives 200 with ok false and the reason", async () => {
  const good = await s.post("/v1/render", { pivot: "address_to_asset", value: "192.0.2.10", window: W });
  expect(good).toMatchObject({ ok: true, pivot: "address_to_asset", text: expect.stringContaining("$value"), bound: { value: "192.0.2.10" }, proof: { empty: "proven-negative" } });
  const res = await s.request("/v1/render", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pivot: "address_to_asset", value: "not an address", window: W }) });
  expect(res.status).toBe(200);
  const bad = (await res.json()) as { ok: boolean; reasons: string[] };
  expect(bad.ok).toBe(false);
  expect(bad.reasons.length).toBeGreaterThan(0);
});
test("plan-goals without a model is 501; with a scripted one it returns the proposal", async () => {
  const res = await s.request("/v1/plan-goals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "is 192.0.2.10 ours?" }) });
  expect(res.status).toBe(501);
  expect(await res.json()).toEqual({ ok: false, reasons: ["no model is configured for plan-goals"] });
  const answer: Json = { goals: [{ kind: "inventory", id: "assets", why: "the asset list says what is ours" }], starts: [], note: "" };
  const model: GoalModel = { id: "scripted", ask: async () => answer };
  const g = served({ goalModel: model });
  try {
    expect(await g.get("/v1/health")).toMatchObject({ goals_enabled: true });
    expect(await g.post("/v1/plan-goals", { question: "is 192.0.2.10 one of ours?" })).toMatchObject({
      ok: true, proposal: { model: "scripted", goals: [{ key: "inventory:assets", reachable: true }], starts: [{ type: "address", value: "192.0.2.10" }] },
    });
  } finally {
    await g.stop();
  }
});
test("with run off, run, follow and log are 404 and nothing is created in the data folder", async () => {
  for (const [path, body] of [["/v1/run", { pivot: "address_to_asset", value: "192.0.2.10", window: W, why: "x" }], ["/v1/follow", { starts: [], goals: [], why: "x" }]] as const) {
    const res = await s.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, reasons: ["not found"] });
  }
  const log = await s.request("/v1/log");
  expect(log.status).toBe(404);
  expect(await log.json()).toEqual({ ok: false, reasons: ["not found"] });
  expect(existsSync(join(s.dataDir, "run-log.sqlite"))).toBe(false);
  expect(existsSync(s.dataDir) ? readdirSync(s.dataDir) : []).toEqual([]);
});
test("a body of the wrong shape is 400 naming the field", async () => { expect((await s.post("/v1/routes", { starts: "x" })).reasons[0]).toContain("starts"); });
test("an unknown path is 404 and a known one asked with the wrong method is 405", async () => {
  expect((await s.request("/v1/nowhere")).status).toBe(404);
  expect((await s.request("/v1/health", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(405);
  expect((await s.request("/v1/routes")).status).toBe(405);
});
test("a handler's unexpected throw is 500 with its first line, without the places it names", async () => {
  const route = ROUTES["/v1/health"]!;
  const real = route.handle;
  route.handle = async () => { throw new Error(`cannot read ${join(s.root, "sources")}\nat a stack line`); };
  try {
    const res = await s.request("/v1/health");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, reasons: ["the service could not answer: cannot read [secret]/sources"] });
  } finally {
    route.handle = real;
  }
});
test("a third plan-goals call while run.parallel are in flight is 429", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let asked = 0;
  const answer: Json = { goals: [{ kind: "inventory", id: "assets", why: "ours" }], starts: [], note: "" };
  const g = served({ goalModel: { id: "slow", ask: async () => { asked++; await gate; return answer; } } });
  try {
    const call = (): Promise<Response> => g.request("/v1/plan-goals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "is 192.0.2.10 ours?" }) });
    const first = call();
    const second = call();
    for (let i = 0; i < 200 && asked < 2; i++) await Bun.sleep(10);
    expect(asked).toBe(2);
    const third = call();
    const status = await Promise.race([third.then((r) => r.status), Bun.sleep(1000).then(() => 0)]);
    release();
    expect(status).toBe(429);
    expect(await (await third).json()).toEqual({ ok: false, reasons: ["the service is planning goals for 2 requests; try again"] });
    expect([(await first).status, (await second).status, (await call()).status]).toEqual([200, 200, 200]);
  } finally {
    release();
    await g.stop();
  }
});
