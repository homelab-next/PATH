// SPDX-License-Identifier: Apache-2.0
// The workbench's seam, pinned before the explorer: the planner, the seeker, the walker, `yielded` and the catalogue view
// give these bytes for these inputs. The literals were computed on unmodified v0.4.1 code (10ea532); a later change edits them only when answers change on purpose (0.16.0: a hop reaches every typed yield).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical } from "../../src/base/canonical";
import type { Json } from "../../src/base/canonical";
import { sha256Hex } from "../../src/base/hash";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { catalogueOf } from "../../src/catalogue/views";
import { followRoute, followRoutes } from "../../src/plan/follow";
import type { HopRun } from "../../src/plan/follow";
import { yielded } from "../../src/plan/pivots";
import { DEFAULT_SEARCH, enumerate, planRoutes } from "../../src/plan/search";
import type { Goal, PlanInput } from "../../src/plan/search";
import { cheapestSeeker, DEFAULT_LIMITS } from "../../src/plan/seeker";
import type { Hop } from "../../src/plan/seeker";
import type { TimeWindow } from "../../src/types";
import { sampleRegistry } from "../helpers/sample-root";

/** Two hashes: of the canonical form (values) and of JSON.stringify (values and key order). */
function pin(x: unknown): { canonical: string; json: string } {
  const json = JSON.stringify(x);
  return { canonical: sha256Hex(canonical(JSON.parse(json) as Json)), json: sha256Hex(json) };
}

const W: TimeWindow = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" };
const OPEN: TimeWindow = { from: null, to: null };
const type = (t: string): Goal => ({ kind: "type", type: t });

let dir: string;
let sample: Registry;
let sampleObs: Observables;
let synth: Registry;
let synthObs: Observables;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "seam-golden-"));
  sample = sampleRegistry(dir).registry;
  expect(sample.problems).toEqual([]);
  sampleObs = new Observables(sample.types());
  synth = Registry.load([{ path: join(import.meta.dir, "..", "..", "synth", "catalogue"), trusted: true, credentials: [] }]);
  expect(synth.problems).toEqual([]);
  synthObs = new Observables(synth.types());
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("planRoutes on the sample and the synthetic catalogue keeps its bytes", () => {
  const cases: [string, () => Registry, () => Observables, PlanInput][] = [
    ["sample: address=192.0.2.10 to inventory:assets and account", () => sample, () => sampleObs,
      { starts: [{ type: "address", value: "192.0.2.10" }], goals: [{ kind: "inventory", inventory: "assets" }, type("account")], window: OPEN }],
    ["sample: address to domain and verdict, windowed", () => sample, () => sampleObs,
      { starts: [{ type: "address", value: "192.0.2.10" }], goals: [type("domain"), type("verdict")], window: W }],
    ["sample: account=a.person to address, 6 hops", () => sample, () => sampleObs,
      { starts: [{ type: "account", value: "a.person" }], goals: [type("address")], window: W, limits: { max_hops: 6 } }],
    ["sample: an unknown start type and an unknown goal", () => sample, () => sampleObs,
      { starts: [{ type: "colour", value: "red" }, { type: "address", value: "192.0.2.10" }], goals: [type("planet"), type("asset")], window: W }],
    ["synth: address=192.0.2.10 to host, mac, account", () => synth, () => synthObs,
      { starts: [{ type: "address", value: "192.0.2.10" }], goals: [type("host"), type("mac"), type("account")], window: W }],
  ];
  const got = Object.fromEntries(cases.map(([name, r, o, input]) => [name, pin(planRoutes(r(), o(), input))]));
  expect(got).toEqual(PINS.planRoutes);
});

test("the cheapest seeker and enumerate keep their bytes", () => {
  const seeker = cheapestSeeker(synth);
  const seek = {
    "address to account": pin(seeker.routes(["address"], "account", DEFAULT_LIMITS)),
    "address and host to mac, 5 hops": pin(seeker.routes(["address", "host"], "mac", { ...DEFAULT_LIMITS, max_hops: 5 })),
    "address to account, two pivots blocked": pin(seeker.routes(["address"], "account", DEFAULT_LIMITS, new Set(["address_to_cloud", "address_to_signins"]))),
  };
  expect(seek).toEqual(PINS.seeker);
  const routes = (r: { routes: Map<string, unknown>; stopped: boolean }) => ({ routes: [...r.routes], stopped: r.stopped });
  const leased = enumerate(sample, ["address"], [type("account"), { kind: "inventory", inventory: "assets" }], { ...DEFAULT_SEARCH, allow_unconfirmed: true }, new Set(["address_to_asset"]));
  expect(leased.routes.get("type:account")!.length).toBeGreaterThan(0);
  const short = enumerate(synth, ["address"], [type("account")], { ...DEFAULT_SEARCH, max_steps: 40 });
  expect(short.stopped).toBe(true);
  expect(short.routes.get("type:account")!.length).toBeGreaterThan(0);
  const en = {
    "sample, blocked address_to_asset, unconfirmed allowed": pin(routes(leased)),
    "synth, blocked host_to_asset": pin(routes(enumerate(synth, ["address"], [type("mac"), type("account")], { ...DEFAULT_SEARCH, max_hops: 5 }, new Set(["host_to_asset"])))),
    "synth, forty steps": pin(routes(short)),
  };
  expect(en).toEqual(PINS.enumerate);
});

/** Fixed rows per pivot; no source is contacted. A pivot not listed answers with no rows. */
const ROWS: Record<string, { columns: string[]; rows: string[][] }> = {
  address_to_asset: { columns: ["asset"], rows: [["ws-10.example.net"]] },
  asset_to_accounts: { columns: ["account"], rows: [["a.person"], ["b.person"]] },
  address_to_domains: { columns: ["name"], rows: [["www.example.net"]] },
  account_to_signin_addresses: { columns: ["from_address"], rows: [["198.51.100.7"]] },
};
function scripted(calls: string[]): (hop: Hop, value: string) => Promise<HopRun> {
  return async (hop, value) => {
    calls.push(`${hop.pivot}=${value}`);
    if (hop.weight > 0) return { status: "needs_budget" };
    const r = ROWS[hop.pivot] ?? { columns: [], rows: [] };
    return { status: "done", coverage: { kind: "full" }, columns: r.columns, rows: r.rows };
  };
}

test("followRoutes and followRoute with a scripted exec keep their bytes", async () => {
  const callsAll: string[] = [];
  const all = await followRoutes(sample, sampleObs, {
    starts: [{ type: "address", value: "192.0.2.10" }],
    goals: [type("account"), { kind: "inventory", inventory: "assets" }, type("verdict")], window: W,
  }, scripted(callsAll));
  const callsOne: string[] = [];
  const one = await followRoute(sample, sampleObs, {
    have: [{ type: "address", value: "192.0.2.10" }], goal: type("account"), limits: DEFAULT_SEARCH,
  }, scripted(callsOne));
  expect(callsAll).toContain("address_to_asset=192.0.2.10");
  expect(all.goals.map((g) => g.outcome)).toEqual(["answered", "answered", "not-seen"]);
  expect({ all: pin(all), callsAll: pin(callsAll), one: pin(one), callsOne: pin(callsOne) }).toEqual(PINS.follow);
});

test("yielded reads only the to columns of a multi-yield pivot", () => {
  const p = synth.pivot("host_to_asset")!;
  const columns = ["host", "ip", "mac", "owner", "vendor"];
  const rows = [["ws-01", "192.0.2.10", "00:00:5e:00:53:01", "a.person", "Example Vendor"], ["ws-02", "192.0.2.11", "00:00:5e:00:53:02", "b.person", "Example Vendor"], ["ws-01", "192.0.2.12", "00:00:5e:00:53:03", "a.person", "Example Vendor"]];
  const out = yielded(p, columns, rows, synthObs);
  expect(out).toEqual([{ type: "host", value: "ws-01" }, { type: "host", value: "ws-02" }]);
  expect(pin(out)).toEqual(PINS.yielded);
});

test("catalogueOf keeps its bytes", () => {
  expect({ sample: pin(catalogueOf(sample)), synth: pin(catalogueOf(synth)) }).toEqual(PINS.catalogue);
});

const h = (canonical: string, json: string) => ({ canonical, json });
const PINS: Record<string, any> = {
  planRoutes: {
    "sample: address=192.0.2.10 to inventory:assets and account": h("bbf072eac83d3880d54ceba5e598e5fd2c4a7072ac6b866726473832937858cb", "019e734265537edf10e316182352ee6a6ce02c79dc61de3d87e830aa61f697e6"),
    "sample: address to domain and verdict, windowed": h("da2566134f34492aac3e3e748eb01409de8842fd08a3cca19538a330ea743037", "0ca2fb2871a57619f666c1bf0950c53b42b6a7f040f3f722ee8fc79ab6f5a518"),
    "sample: account=a.person to address, 6 hops": h("c1d08deb7a137fec4ffabad70276191d2e99f91990bfc3500e0c902daff919b3", "82a21ba3c8ce50fd96b5fb49ec2a0a804a64515087d7219acde0cf7378eacfd2"),
    "sample: an unknown start type and an unknown goal": h("9384c44b3ab8424debd78930502aa3161344db6f83e8e02f4c797b0351987d17", "57d745af52b90ef8f159e5e7d2e3169434ce371bb0bf278878fccce72c5f59ac"),
    "synth: address=192.0.2.10 to host, mac, account": h("91996d311f0c6be245a3befd62c1c902f5bd267becba73d7d4fdf782a16adf0f", "b5d4ec6ac32613069a0f5d1303e122b2e1fd707bace381a9128c65472d12f51d"),
  },
  seeker: {
    "address to account": h("9265b4530135d58185d7eb1e0be47897b0214fee2109df16a54ea0e7d38a7f3e", "d38e03d2f2e623d9eae025339a3605223db7c19473d7c3cbc20fc45bae8bcafb"),
    "address and host to mac, 5 hops": h("6df081c08db573a0e3c6e347d708bd6d5ea0a501eade0b96571ec8770323f95e", "b4b0a84010930cd1cf16f301f14255cd527923c207151ecbe2592a902533234c"),
    "address to account, two pivots blocked": h("9265b4530135d58185d7eb1e0be47897b0214fee2109df16a54ea0e7d38a7f3e", "d38e03d2f2e623d9eae025339a3605223db7c19473d7c3cbc20fc45bae8bcafb"),
  },
  enumerate: {
    "sample, blocked address_to_asset, unconfirmed allowed": h("fbe3139141be1509a95f2ee298874831b371d36262ee674cdcd2a962c6fe14e7", "9ef4a6bdd7c0df1ca72d58311817baccd7e178eafbb7ebb4af42659c50f42c55"),
    "synth, blocked host_to_asset": h("bf460fab74285332b2db0a5ff9fccc986e92f5d15b55c75d6292971e1454bfa1", "8e8f490c05f3fd33b2e78d86dd75ed3da2eeabb7c8b3dd99ccf0351ec4dd1b1f"),
    "synth, forty steps": h("2caa5936e67c553c944a094224614d0e25db05bb8e155d7196bfd62492d66e64", "e75a0f3cac898f46a21dd913556bcf025cd420821adc811788f8aa7bac9f6808"),
  },
  follow: {
    all: h("b0d4b349a6fd192067947fad549c1fef7913fd457da1a180684e0e1c94d608b9", "5697b94b25367c9e36cfc9d174a645e393ef25a8eec0670c572a1f3294a779a1"),
    callsAll: h("c42f818d58712cd32b29a868a1e5598919da9c2a93af3349c8f4fa0d63bcc8ff", "c42f818d58712cd32b29a868a1e5598919da9c2a93af3349c8f4fa0d63bcc8ff"),
    one: h("c9f69c971cac33b0d14da65733c855bbe2bd0e9843ef1d6f93e99dfbadde1993", "e8df57b1f27c4a054625f3d2eaf15c4c1391b7b5b88a398dd8ff0fc875fc5625"),
    callsOne: h("2d46ec4b1d2aab72aa50c23703ae52e83232d5f4a8614357ee0c85598f7cea48", "2d46ec4b1d2aab72aa50c23703ae52e83232d5f4a8614357ee0c85598f7cea48"),
  },
  yielded: h("4f756aed1aabadf5c86d6565848eef2585d54165efee9fb6dcb81adc50d62ef8", "4f756aed1aabadf5c86d6565848eef2585d54165efee9fb6dcb81adc50d62ef8"),
  catalogue: {
    sample: h("567de1d946b9221ed79e8bab2f56c38aab520f0b2435444dca75bbea8e5850e4", "a487940c71db643a4625129e9b9ecd4b3aeeb78a03b8cd7c00267190a42fb7fc"),
    synth: h("99feb38179d8f07da6da3f471831ed4b17e711d736745a0e6e22aa4e91102743", "8c34eae184e04b3bce46ba382f5a48f6dd8277dc670901a7b5ab349d3855135f"),
  },
};
