// SPDX-License-Identifier: Apache-2.0
// The explorer and the walker agree on what a hop reaches: its `to` and every type it yields. Over the stack catalogue.
import { beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import type { Observables } from "../../src/catalogue/observables";
import { Observables as Types } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { explore } from "../../src/plan/explore";
import { followRoute } from "../../src/plan/follow";
import type { HopRun } from "../../src/plan/follow";
import { yielded, yieldedAll } from "../../src/plan/pivots";
import { DEFAULT_SEARCH, enumerate, goalKey, hopFor, planRoutes } from "../../src/plan/search";
import type { Hop } from "../../src/plan/seeker";

let registry: Registry;
/** The stand-in's values are not real ones, so every value is taken to be of its type. */
const any = { matches: () => true } as unknown as Observables;

beforeAll(() => {
  registry = Registry.load(["catalogue-stack", "catalogue-stack-cti"].map((d) => ({ path: join(import.meta.dir, "..", "..", "synth", d), trusted: true, credentials: [] })));
  expect(registry.problems).toEqual([]);
});

/** One row with a value in every yielded column. */
const exec = async (hop: Hop): Promise<HopRun> => {
  const yields = Object.entries(registry.pivot(hop.pivot)!.yields);
  return { status: "done", coverage: { kind: "full" }, columns: yields.map(([c]) => c), rows: [yields.map(([c, t]) => `${t}~${hop.pivot}~${c}`)] };
};

const TYPES = ["actor", "address", "host", "account", "domain", "file_hash", "alert", "email", "change"];
const limits = { ...DEFAULT_SEARCH, max_hops: 3, allow_unconfirmed: true };

test("every route the explorer gives within 3 hops can be walked to its goal, and the walker's own planner finds one too", async () => {
  const known = new Set(registry.types().map((t) => t.id));
  const types = TYPES.filter((t) => known.has(t));
  const observables = new Types(registry.types());
  let walked = 0;
  const failures: string[] = [];
  for (const from of types) {
    for (const want of types) {
      if (from === want) continue;
      const goal = { kind: "type", type: want } as const;
      const plan = explore(registry, observables, { starts: [{ type: from }], goals: [goal], window: { from: null, to: null }, limits: { max_hops: 3, allow_unconfirmed: true } });
      if (plan.routes.length === 0) continue;
      const have = [{ type: from, value: `${from}~given` }];
      if ((enumerate(registry, [from], [goal], limits).routes.get(goalKey(goal)) ?? []).length === 0) failures.push(`${from} -> ${want}: enumerate has no route`);
      else if ((await followRoute(registry, any, { have, goal, limits }, exec)).outcome !== "answered") failures.push(`${from} -> ${want}: the walk does not arrive`);
      for (const route of plan.routes) {
        walked++;
        const hops = route.hops.map((h) => hopFor(registry, h.pivot)!);
        const r = await followRoute(registry, any, { have, goal, limits, routes: () => [{ hops, weight: route.weight }] }, exec);
        if (r.outcome !== "answered" || !r.reached.every((o) => o.type === want)) failures.push(`${from} -> ${want}: ${route.id}`);
      }
    }
  }
  expect(failures.slice(0, 10)).toEqual([]);
  expect(walked).toBeGreaterThan(100);
});

test("actor to host has a two-hop route in both planners", () => {
  const observables = new Types(registry.types());
  const goal = { kind: "type", type: "host" } as const;
  expect(explore(registry, observables, { starts: [{ type: "actor" }], goals: [goal], window: { from: null, to: null }, limits: { max_hops: 2 } }).routes.length).toBeGreaterThan(0);

  expect((enumerate(registry, ["actor"], [goal], { ...DEFAULT_SEARCH, max_hops: 2 }).routes.get(goalKey(goal)) ?? []).length).toBeGreaterThan(0);
});

test("a route that ends on a column beside the lookup's own target proves no negative", () => {
  const synth = Registry.load([{ path: join(import.meta.dir, "..", "..", "synth", "catalogue"), trusted: true, credentials: [] }]);
  const plan = planRoutes(synth, new Types(synth.types()), {
    starts: [{ type: "address", value: "192.0.2.10" }], goals: [{ kind: "type", type: "host" }, { kind: "type", type: "account" }], window: { from: null, to: null },
  });
  const proofOf = (goal: number) => plan.goals[goal]!.routes.find((r) => r.hops.map((h) => h.pivot).join(">") === "address_to_asset")!.proof.empty;
  expect(synth.pivot("address_to_asset")).toMatchObject({ to: "host", empty_means: "proven-negative" });
  expect([proofOf(0), proofOf(1)]).toEqual(["proven-negative", "not-seen"]);
});

test("the walker reads every typed yield; yielded still gives the pivot's own target only", () => {
  const p = registry.pivot("actor_to_reports")!;
  const columns = Object.keys(p.yields);
  const rows = [columns.map((c) => `v-${c}`)];
  expect(yieldedAll(p, columns, rows, any).map((o) => o.type).sort()).toEqual(Object.values(p.yields).sort());
  expect([...new Set(yielded(p, columns, rows, any).map((o) => o.type))]).toEqual([p.to]);
});
