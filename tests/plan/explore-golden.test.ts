// SPDX-License-Identifier: Apache-2.0
// The route explorer, pinned before explorer v2: nine inputs over the explorer fixture, the sample, the generic synthetic catalogue and
// the stack catalogue. Each literal is sha256 of the canonical form, computed on unmodified v0.7.0 code (7d87f48); no later change edits them.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical } from "../../src/base/canonical";
import type { Json } from "../../src/base/canonical";
import { sha256Hex } from "../../src/base/hash";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { explore } from "../../src/plan/explore";
import type { ExploreInput } from "../../src/plan/explore";
import type { Goal } from "../../src/plan/search";
import { SYNTH_CATALOGUE, SYNTH_CATALOGUE_STACK } from "../../src/synth/paths";
import { writeExplorerFixture } from "../helpers/explorer-fixture";
import { sampleRegistry } from "../helpers/sample-root";

const pin = (x: unknown): string => sha256Hex(canonical(JSON.parse(JSON.stringify(x)) as Json));
const W = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" };
const OPEN = { from: null, to: null };
const type = (t: string): Goal => ({ kind: "type", type: t });
const load = (root: string): Registry => {
  const r = Registry.load([{ path: root, trusted: true, credentials: [] }]);
  expect(r.problems).toEqual([]);
  return r;
};

let dir: string;
let fx: Registry;
let sample: Registry;
let synth: Registry;
let stack: Registry;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "explore-golden-"));
  fx = load(writeExplorerFixture(join(dir, "fx")));
  sample = sampleRegistry(dir).registry;
  synth = load(SYNTH_CATALOGUE);
  stack = load(SYNTH_CATALOGUE_STACK);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("explore keeps its bytes for nine inputs", () => {
  const cases: [string, () => Registry, ExploreInput][] = [
    ["fx: address to account", () => fx, { starts: [{ type: "address" }], goals: [type("account")], window: W }],
    ["fx: address and email to account, name, host", () => fx, { starts: [{ type: "address", value: "192.0.2.10" }, { type: "email" }], goals: [type("account"), type("name"), type("host")], window: W }],
    ["fx: address to name by cost, unconfirmed allowed", () => fx, { starts: [{ type: "address" }], goals: [type("name")], window: OPEN, sort: "cost", limits: { allow_unconfirmed: true } }],
    ["fx: a taken hop", () => fx, { starts: [{ type: "address" }], goals: [type("account"), type("email")], window: W, taken: ["address_to_host"] }],
    ["fx: one hop, an unknown goal, a refused start", () => fx, { starts: [{ type: "address", value: "not an address" }, { type: "colour" }, { type: "host" }], goals: [type("planet"), type("email")], window: W, limits: { max_hops: 1 } }],
    ["sample: address to inventory:assets and account", () => sample, { starts: [{ type: "address", value: "192.0.2.10" }], goals: [{ kind: "inventory", inventory: "assets" }, type("account")], window: W }],
    ["synth: address to host, mac, account", () => synth, { starts: [{ type: "address" }], goals: [type("host"), type("mac"), type("account")], window: W }],
    ["stack: host to hash, url and rule", () => stack, { starts: [{ type: "host" }], goals: [type("hash"), type("url"), type("rule")], window: W }],
    ["stack: account and address to waf_event, six hops, max_routes 3", () => stack, { starts: [{ type: "account" }, { type: "address" }], goals: [type("waf_event"), type("mac")], window: W, limits: { max_routes: 3 } }],
  ];
  const got = Object.fromEntries(cases.map(([name, r, input]) => [name, pin(explore(r(), new Observables(r().types()), input))]));
  expect(got).toEqual(PINS);
});

const PINS: Record<string, string> = {
  "fx: address to account": "f0fbaf5cf98096f2655669b1d92ca5f0391e7efcf0c10b67909acadc45d9a41c",
  "fx: address and email to account, name, host": "c2bfb1cea84ec503d3474bc0c39529d7b17400e29d4ed8df5b2683254db290b5",
  "fx: address to name by cost, unconfirmed allowed": "5d90ca24cdbaca9dae2057b95fbdc108607b4651ff376354366caab224890996",
  "fx: a taken hop": "84c29740495671a2f8e1b5d76b8507a32f7d349080fb0c6834f61c134caa8473",
  "fx: one hop, an unknown goal, a refused start": "588b3d175d84e0407450e86e33bfcbc80c8a0b50f5f323c608e6232426ab5d01",
  "sample: address to inventory:assets and account": "9d0a810de081466500a52d7cec01ef209b2928fabf9c141ab6c26f08231edf30",
  "synth: address to host, mac, account": "41ec16afd34441f4fffd147d8e59d9afc16a9f83ee0264ef962736fa59a8285a",
  "stack: host to hash, url and rule": "ca6051c02ab5bcbe916eebffefc637fae834cb0f9fb54c5da35c47dcf500ffb3",
  "stack: account and address to waf_event, six hops, max_routes 3": "931862fc13c24f94e275d92866d73e1ffb398b7223f551b57e618dace3832471",
};
