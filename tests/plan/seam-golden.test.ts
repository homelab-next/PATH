// SPDX-License-Identifier: Apache-2.0
// The workbench's seam, pinned before the explorer: the planner, the seeker, the walker, `yielded`, the catalogue view and the type
// graph give these bytes for these inputs. The literals were computed on unmodified v0.4.1 code (10ea532); no later change edits them.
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
import { typeGraph } from "../../src/web/typegraph";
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

test("catalogueOf and typeGraph keep their bytes", () => {
  const cat = catalogueOf(sample);
  const route = planRoutes(sample, sampleObs, { starts: [{ type: "address", value: "192.0.2.10" }], goals: [type("account")], window: W }).goals[0]!.routes[0]!;
  expect({
    sample: pin(cat), synth: pin(catalogueOf(synth)),
    typeGraph: pin(typeGraph(cat, [{ type: "address", value: "192.0.2.10" }], [type("account"), { kind: "inventory", inventory: "assets" }], route)),
    typeGraphNoRoute: pin(typeGraph(cat, [{ type: "address", value: "192.0.2.10" }], [type("verdict")], null)),
  }).toEqual(PINS.catalogue);
});

const h = (canonical: string, json: string) => ({ canonical, json });
const PINS: Record<string, any> = {
  planRoutes: {
    "sample: address=192.0.2.10 to inventory:assets and account": h("bbf072eac83d3880d54ceba5e598e5fd2c4a7072ac6b866726473832937858cb", "019e734265537edf10e316182352ee6a6ce02c79dc61de3d87e830aa61f697e6"),
    "sample: address to domain and verdict, windowed": h("da2566134f34492aac3e3e748eb01409de8842fd08a3cca19538a330ea743037", "0ca2fb2871a57619f666c1bf0950c53b42b6a7f040f3f722ee8fc79ab6f5a518"),
    "sample: account=a.person to address, 6 hops": h("c1d08deb7a137fec4ffabad70276191d2e99f91990bfc3500e0c902daff919b3", "82a21ba3c8ce50fd96b5fb49ec2a0a804a64515087d7219acde0cf7378eacfd2"),
    "sample: an unknown start type and an unknown goal": h("9384c44b3ab8424debd78930502aa3161344db6f83e8e02f4c797b0351987d17", "57d745af52b90ef8f159e5e7d2e3169434ce371bb0bf278878fccce72c5f59ac"),
    "synth: address=192.0.2.10 to host, mac, account": h("ff617cb2fec4d65383c24743ecd154b2b9a476c172851f99a5ad41056064cc7a", "fdd459a6d5385d41ea80e7d8a93b0430ecb89023f9cf33c89e3f7d5e6360cd1a"),
  },
  seeker: {
    "address to account": h("687a0ad8a567663d7a31228131eab1008660f25c66a027e6eb4ba28b0d091d51", "6417d4ea9a8b8fd1b34fa06a97f309633cda5eb96072a023043801e8d628d67d"),
    "address and host to mac, 5 hops": h("18622532ef6176e7460af07f61d6b77ddf75f6b9a8b751c8aa7053b4ea319640", "29049ae82153e9e2a0ea9af00912e40c99e9a5d1799519c1f224ff30aace202e"),
    "address to account, two pivots blocked": h("60da19d194be4394f6f54a24b658a514df9c92b099a4a221d8db049d1f52a8ff", "70678242e3239c80ab0bd5c9911edeb1ce7f94a0c7b68f605b1185985ebd6227"),
  },
  enumerate: {
    "sample, blocked address_to_asset, unconfirmed allowed": h("fbe3139141be1509a95f2ee298874831b371d36262ee674cdcd2a962c6fe14e7", "9ef4a6bdd7c0df1ca72d58311817baccd7e178eafbb7ebb4af42659c50f42c55"),
    "synth, blocked host_to_asset": h("653f8041b9e2afa36777cf595d8704fe313074340f16ab9c0207008d7b2d4d10", "6dd0648727ec9a3203d7dbbe824ef3f3bf8b71b402ea57d946573c6dcc7b3dbe"),
    "synth, forty steps": h("615396a6f717f9e543df704897a48dbf33e0816c667125ddec3cb99750e2311a", "cd56e06d960340f47a3dd9bbaa703e4e13df12c857dfb41d664cdde43af76106"),
  },
  follow: {
    all: h("b0d4b349a6fd192067947fad549c1fef7913fd457da1a180684e0e1c94d608b9", "5697b94b25367c9e36cfc9d174a645e393ef25a8eec0670c572a1f3294a779a1"),
    callsAll: h("c42f818d58712cd32b29a868a1e5598919da9c2a93af3349c8f4fa0d63bcc8ff", "c42f818d58712cd32b29a868a1e5598919da9c2a93af3349c8f4fa0d63bcc8ff"),
    one: h("c9f69c971cac33b0d14da65733c855bbe2bd0e9843ef1d6f93e99dfbadde1993", "e8df57b1f27c4a054625f3d2eaf15c4c1391b7b5b88a398dd8ff0fc875fc5625"),
    callsOne: h("2d46ec4b1d2aab72aa50c23703ae52e83232d5f4a8614357ee0c85598f7cea48", "2d46ec4b1d2aab72aa50c23703ae52e83232d5f4a8614357ee0c85598f7cea48"),
  },
  yielded: h("4f756aed1aabadf5c86d6565848eef2585d54165efee9fb6dcb81adc50d62ef8", "4f756aed1aabadf5c86d6565848eef2585d54165efee9fb6dcb81adc50d62ef8"),
  catalogue: {
    sample: h("6eb3b99bfc63d801bface98045206bd4d03587cb03cfc04f0db0a5b9cc19d3cb", "053cbd3e6a3b98bfb4c5f06521c6d1bbfd923082aecd68eb5992f9d8d411ec27"),
    synth: h("a2b56ff7a05fc377928716f6d1dffe7079a9be3f62170dc0cea603195d6f19af", "63f97d85c686cdfafd748a4e2e2937a58c51e42be2434a10086354f2b070fc12"),
    typeGraph: h("bc7180f3f0ffd0bfd12af868a4f411ecb8c66f0dc6bed44cd043e04d0d020561", "528b967a7021d0b96a50e761fb481252622c48e167f5062dabc1406b52d3abc0"),
    typeGraphNoRoute: h("c898f184c88d13243ce9adda7088dbc94cc5fc1731bb5423a9b6371cffc795c2", "64fd9ef077ce3212a3778c54eeacbfe609b2b5501aa3b0da6f4a60d6a25868a6"),
  },
};
