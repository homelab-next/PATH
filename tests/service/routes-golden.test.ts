// SPDX-License-Identifier: Apache-2.0
// POST /v1/routes, pinned before the explorer: the raw text of the answer for these bodies. The literals were computed on
// unmodified v0.4.1 code (10ea532); no later change edits them.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { sha256Hex } from "../../src/base/hash";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

let s: Served;
beforeAll(() => { s = served(); });
afterAll(async () => { await s.stop(); });

const W = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" };
const BODIES: Record<string, unknown> = {
  "many goals, a refused start": {
    starts: [{ type: "address", value: "192.0.2.10" }, { type: "address", value: "not an address" }],
    goals: [{ kind: "type", type: "asset" }, { kind: "inventory", inventory: "assets" }, { kind: "type", type: "account" }], window: W,
  },
  "an open window, limits, an unknown goal": {
    starts: [{ type: "account", value: "a.person" }, { type: "domain", value: "www.example.net" }],
    goals: [{ kind: "type", type: "address" }, { kind: "type", type: "verdict" }, { kind: "type", type: "planet" }],
    window: { from: null, to: null }, limits: { max_hops: 6, max_routes: 3, allow_unconfirmed: true },
  },
  "a refusal": { starts: [{ type: "address", value: "192.0.2.10" }], goals: [{ kind: "type", type: "asset" }], window: { from: "2026-11-08T00:00:00.000Z", to: "2026-11-01T00:00:00.000Z" } },
};

test("/v1/routes answers these bodies with the same bytes", async () => {
  const got: Record<string, { status: number; type: string | null; sha256: string }> = {};
  for (const [name, body] of Object.entries(BODIES)) {
    const res = await s.request("/v1/routes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    got[name] = { status: res.status, type: res.headers.get("content-type"), sha256: sha256Hex(await res.text()) };
  }
  expect(got).toEqual(PINS);
});

const PINS = {
  "many goals, a refused start": { status: 200, type: "application/json; charset=utf-8", sha256: "d7a073b26483c32bdfb8b7aed8f680362dff0099969b4be37f94532c27474421" },
  "an open window, limits, an unknown goal": { status: 200, type: "application/json; charset=utf-8", sha256: "b215e1baa63ea6647140df90052edbf2fb98988630e2939d2d458c05691bbb5f" },
  "a refusal": { status: 400, type: "application/json; charset=utf-8", sha256: "959bd4c4258d262ec7e1dcf8c83ef852bd324ef423a2cceaf63a467175826bd9" },
};
