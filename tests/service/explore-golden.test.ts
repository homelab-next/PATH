// SPDX-License-Identifier: Apache-2.0
// POST /v1/explore, GET /v1/catalogue and POST /v1/plan-goals, pinned before explorer v2: the raw text of each answer. The literals
// were computed on unmodified v0.7.0 code (7d87f48); no later change edits them.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { canonical } from "../../src/base/canonical";
import type { Json } from "../../src/base/canonical";
import { sha256Hex } from "../../src/base/hash";
import { Registry } from "../../src/catalogue/registry";
import { catalogueOf } from "../../src/catalogue/views";
import type { GoalModel } from "../../src/goals/model";
import { SYNTH_CATALOGUE, SYNTH_CATALOGUE_STACK } from "../../src/synth/paths";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

let s: Served;
beforeAll(() => { s = served(); });
afterAll(async () => { await s.stop(); });

const W = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" };
const post = (srv: Served, path: string, body: unknown): Promise<Response> =>
  srv.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const seen = async (res: Response): Promise<{ status: number; type: string | null; sha256: string }> =>
  ({ status: res.status, type: res.headers.get("content-type"), sha256: sha256Hex(await res.text()) });

const BODIES: Record<string, unknown> = {
  "many goals, a refused start": {
    starts: [{ type: "address", value: "192.0.2.10" }, { type: "address", value: "not an address" }],
    goals: [{ kind: "type", type: "asset" }, { kind: "inventory", inventory: "assets" }, { kind: "type", type: "account" }], window: W,
  },
  "a taken hop, sort cost, limits": {
    starts: [{ type: "address" }], goals: [{ kind: "type", type: "account" }, { kind: "type", type: "verdict" }],
    taken: ["address_to_asset"], sort: "cost", limits: { max_hops: 4, max_routes: 3, allow_unconfirmed: true },
  },
  "a refusal": { starts: [{ type: "address" }], goals: [{ kind: "type", type: "account" }], limits: { max_hops: 99 } },
};

test("/v1/explore answers three bodies with the same bytes", async () => {
  const got: Record<string, unknown> = {};
  for (const [name, body] of Object.entries(BODIES)) got[name] = await seen(await post(s, "/v1/explore", body));
  expect(got).toEqual(PINS.explore);
});

test("/v1/catalogue answers the sample with the same bytes; catalogueOf keeps its bytes over the synthetic and stack catalogues", async () => {
  const got: Record<string, unknown> = { sample: await seen(await s.request("/v1/catalogue")) };
  for (const [name, path] of [["synth", SYNTH_CATALOGUE], ["stack", SYNTH_CATALOGUE_STACK]] as const) {
    const r = Registry.load([{ path, trusted: true, credentials: [] }]);
    expect(r.problems).toEqual([]);
    got[name] = sha256Hex(canonical(JSON.parse(JSON.stringify(catalogueOf(r))) as Json));
  }
  expect(got).toEqual(PINS.catalogue);
});

test("/v1/plan-goals with a scripted model answers with the same bytes", async () => {
  const answer: Json = {
    goals: [{ kind: "type", id: "account", why: "who" }, { kind: "inventory", id: "assets", why: "ours?" }],
    starts: [], start_types: [{ type: "address", why: "the analyst has an address" }], note: "synthetic",
  };
  const model: GoalModel = { id: "scripted", ask: async () => answer };
  const g = served({ goalModel: model });
  try {
    expect(await seen(await post(g, "/v1/plan-goals", { question: "who is behind 192.0.2.10, and is it ours?", start_types: ["email"] }))).toEqual(PINS.planGoals);
  } finally {
    await g.stop();
  }
});

const T = "application/json; charset=utf-8";
const PINS = {
  explore: {
    "many goals, a refused start": { status: 200, type: T, sha256: "2e856603bec75a7b478a4a14ee7122e865c5f4e74ccf3b42a2a4ea269103b070" },
    "a taken hop, sort cost, limits": { status: 200, type: T, sha256: "a576259620ece189e1b4115f81f89ad9597ac02ff70a7c3264d986d169da64e3" },
    "a refusal": { status: 400, type: T, sha256: "f40b3949a78d8e1369f465ac167ef3c550de48a6be4d4aa3c8b33f352a4c843b" },
  },
  catalogue: {
    sample: { status: 200, type: T, sha256: "bc402033f2e28a52a5fa7fd8cd253d1b8415045f7ccbc19f55375782855c008c" },
    synth: "99feb38179d8f07da6da3f471831ed4b17e711d736745a0e6e22aa4e91102743",
    stack: "e68b1434198196d59aef64c56cd8cc669af75294c4ff3d86663b5211a9482e31",
  },
  planGoals: { status: 200, type: T, sha256: "7ceebdcc47f0d7f4b3da251d510d9ff5354fd475542266daeeeac6194e6e5e62" },
};
