// SPDX-License-Identifier: Apache-2.0
// The route explorer re-plans from the hops a person takes: what is reached and by which hop, goals reached, held or open, why a goal
// has no route, and the playbooks whose inputs are reached.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { explore } from "../../src/plan/explore";
import { exploreWithoutGoalCut } from "../helpers/explore-reference";
import type { ExploreInput, ExplorePlan, ExploreSort } from "../../src/plan/explore";
import type { Goal } from "../../src/plan/search";
import type { TimeWindow } from "../../src/types";
import { writeExplorerFixture } from "../helpers/explorer-fixture";

const W: TimeWindow = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" };
const type = (t: string): Goal => ({ kind: "type", type: t });
const inv = (i: string): Goal => ({ kind: "inventory", inventory: i });
const load = (root: string): Registry => {
  const r = Registry.load([{ path: root, trusted: true, credentials: [] }]);
  expect(r.problems).toEqual([]);
  return r;
};

let dir: string;
let fx: Registry;
let synth: Registry;
let sample: Registry;

type In = Partial<ExploreInput> & Pick<ExploreInput, "starts" | "goals">;
const plan = (input: In, registry = fx): ExplorePlan => explore(registry, new Observables(registry.types()), { window: W, ...input });
const starts = (...ts: string[]): ExploreInput["starts"] => ts.map((t) => ({ type: t }));
const goal = (p: ExplorePlan, key: string) => p.goals.find((g) => g.key === key)!;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "explore-replan-"));
  fx = load(writeExplorerFixture(join(dir, "fx")));
  synth = load(join(import.meta.dir, "..", "..", "synth", "catalogue"));
  sample = load(join(import.meta.dir, "..", "..", "sample"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// ---- taken

test("a taken hop adds what its row reaches; its goals close; the rest re-plan from the new set without it", () => {
  const p = plan({ starts: starts("address"), goals: [type("account"), type("email")], taken: ["address_to_host"] });
  expect(p.reached).toEqual([{ type: "address", by: null }, { type: "account", by: "address_to_host" }, { type: "host", by: "address_to_host" }]);
  expect(p.taken.map((h) => [h.pivot, h.reaches, h.new])).toEqual([["address_to_host", ["account", "host"], ["account", "host"]]]);
  expect(goal(p, "type:account")).toEqual({ goal: type("account"), key: "type:account", status: "reached", by: "address_to_host", routes: [], reason: null });
  expect(goal(p, "type:email")).toMatchObject({ status: "open", by: null, routes: ["account_to_email"], reason: null });
  expect(p.routes.map((r) => [r.id, r.goals, r.hops.map((h) => h.new)])).toEqual([["account_to_email", ["type:email"], [["email"]]]]);
  for (const r of p.routes) expect(r.hops.map((h) => h.pivot)).not.toContain("address_to_host");
});

test("a type first reached by a later taken hop names that hop; a type reached twice keeps its first", () => {
  const p = plan({ starts: starts("address"), goals: [type("name")], taken: ["address_to_host", "account_to_email", "host_to_users"] });
  expect(p.reached).toEqual([
    { type: "address", by: null }, { type: "account", by: "address_to_host" }, { type: "host", by: "address_to_host" }, { type: "email", by: "account_to_email" },
  ]);
  expect(p.taken.map((h) => [h.pivot, h.new])).toEqual([["address_to_host", ["account", "host"]], ["account_to_email", ["email"]], ["host_to_users", []]]);
  expect(goal(p, "type:name").routes).toEqual(["email_to_user"]);
});

test("no taken hop and an empty taken list plan the same bytes", () => {
  const input: In = { starts: starts("address", "email"), goals: [type("name"), type("email"), type("account")] };
  expect(JSON.stringify(plan({ ...input, taken: [] }))).toBe(JSON.stringify(plan(input)));
});

test("each taken refusal is its sentence", () => {
  const refuse = (input: Partial<In>, sentence: string, registry = fx): void => {
    expect(() => plan({ starts: starts("address"), goals: [type("email")], ...input }, registry)).toThrow(new RangeError(sentence));
  };
  refuse({ taken: ["nope"] }, "taken 1: there is no pivot nope");
  const profile = synth.pivots().find((p) => p.profile === true)!;
  refuse({ taken: [profile.id] }, `taken 1: ${profile.id} is a profile pivot`, synth);
  refuse({ taken: ["address_to_host"], blocked: new Set(["address_to_host"]) }, "taken 1: address_to_host is blocked");
  refuse({ starts: starts("name"), taken: ["name_to_account"] }, "taken 1: name_to_account uses the unconfirmed source names");
  refuse({ taken: ["address_to_host", "address_to_host"] }, "taken 2: address_to_host is taken twice");
  refuse({ taken: ["host_to_users"] }, "taken 1: host_to_users takes a host, which is not reached");
  refuse({ starts: starts("email"), taken: ["email_to_user", "host_to_users"] }, "taken 2: host_to_users takes a host, which is not reached");
  refuse({ taken: Array.from({ length: 21 }, () => "address_to_host") }, "at most 20 taken hops");
  // allowed, an unconfirmed source may be taken
  const open = plan({ starts: starts("name"), goals: [type("account")], taken: ["name_to_account"], limits: { allow_unconfirmed: true } });
  expect(goal(open, "type:account")).toMatchObject({ status: "reached", by: "name_to_account" });
});

// ---- status

test("a goal whose type is a start type is held, and its routes end at a hop reaching that type", () => {
  const p = plan({ starts: starts("address"), goals: [type("address")] }, sample);
  const g = goal(p, "type:address");
  expect(g.status).toBe("held");
  expect(g.routes.length).toBeGreaterThan(0);
  for (const id of g.routes) expect(p.routes.find((r) => r.id === id)!.hops.at(-1)!.reaches).toContain("address");
});

// ---- reasons

test("a goal with no route says why, the first reason that applies", () => {
  expect(goal(plan({ starts: starts("name"), goals: [type("account")] }), "type:account").reason).toBe("the only routes use unconfirmed sources: names");
  expect(goal(plan({ starts: starts("host"), goals: [type("account")], limits: { max_weight: 2 } }), "type:account").reason).toBe("the only routes are over the weight limit");
  expect(goal(plan({ starts: starts("email"), goals: [type("address")] }), "type:address").reason).toBe("no pivot reaches an address");
  expect(goal(plan({ starts: starts("colour"), goals: [type("account")] }), "type:account").reason).toBe("no start is given");
  // unconfirmed only, and over the weight once allowed: the unconfirmed reason comes first
  expect(goal(plan({ starts: starts("name"), goals: [type("account")], limits: { max_weight: 0 } }), "type:account").reason).toBe("the only routes use unconfirmed sources: names");
  // the second searches leave the main search's steps and routes alone
  const p = plan({ starts: starts("host"), goals: [type("account"), type("host")], limits: { max_weight: 2 } });
  expect(p.routes).toEqual([]);
  expect(p.complete).toBe(true);
});

test("the unconfirmed reason names every unconfirmed source of the routes, sorted", () => {
  const p = plan({ starts: starts("address"), goals: [type("asset")] }, sample);
  const blocked = new Set(["address_to_asset"]);
  const q = plan({ starts: starts("address"), goals: [type("asset")], blocked }, sample);
  expect(goal(p, "type:asset").reason).toBeNull();
  const unconfirmed = sample.pivots().filter((x) => x.to === "asset" && !sample.source(x.source)!.confirmed).map((x) => x.source).sort();
  expect(goal(q, "type:asset").reason).toBe(`the only routes use unconfirmed sources: ${unconfirmed.join(", ")}`);
});

// ---- playbooks

test("a playbook whose inputs are all reached is listed, with what its steps reach and the goals they reach", () => {
  const goals = [type("asset"), type("verdict"), inv("assets"), type("domain"), inv("leases")];
  const p = plan({ starts: starts("address"), goals }, sample);
  expect(p.playbooks).toEqual([
    { playbook: "address-triage", title: "Triage an address", inputs: ["address"], reaches: ["address", "asset", "domain"], goals: ["type:asset", "inventory:assets", "type:domain", "inventory:leases"] },
  ]);
  expect(plan({ starts: starts("domain"), goals }, sample).playbooks).toEqual([]);
  // reached by a taken hop, the input counts; goals the taken hops reached are not listed
  const viaTaken = plan({ starts: starts("domain"), goals, taken: ["domain_to_clients", "address_to_asset"] }, sample);
  expect(viaTaken.playbooks.map((b) => [b.playbook, b.goals])).toEqual([["address-triage", ["type:domain", "inventory:leases"]]]);
});

// ---- stability

test("taking a listed route reaches every goal that route listed", () => {
  const goals = ["host", "mac", "hash", "url", "vendor", "access_point", "domain", "account"].map(type);
  for (const s of [["address"], ["address", "account"]]) {
    const p = plan({ starts: starts(...s), goals, limits: { max_hops: 3, max_routes: 5 } }, synth);
    expect(p.routes.length).toBeGreaterThan(0);
    for (const r of p.routes) {
      const q = plan({ starts: starts(...s), goals, taken: r.hops.map((h) => h.pivot), limits: { max_hops: 3, max_routes: 5 } }, synth);
      for (const key of r.goals) expect([r.id, key, goal(q, key).status, goal(q, key).by]).toEqual([r.id, key, "reached", r.hops.find((h) => h.reaches.includes(key.slice(5)))!.pivot]);
      for (const x of q.routes) for (const h of x.hops) expect(r.hops.map((y) => y.pivot)).not.toContain(h.pivot);
    }
  }
}, 60000);

// ---- ruling R19: the goal cut never changes the output

const NINE = ["host", "mac", "hash", "url", "vendor", "access_point", "domain", "account", "address"].map(type);
const SAMPLE_GOALS = ["address", "domain", "host", "account", "asset", "verdict"].map(type);
const withoutSteps = (p: ExplorePlan): string => JSON.stringify({ ...p, steps: 0 });

for (const sort of ["hops", "cost"] as ExploreSort[]) {
  for (const [name, registry, s, goals, hops, routes] of [
    // the deepest settings where the uncut search still completes: 6 hops from address stops uncut at the step cap
    ["synthetic", () => synth, ["address"], NINE, 5, 20],
    ["synthetic", () => synth, ["address", "account"], NINE, 6, 20],
    ["synthetic, few routes", () => synth, ["address"], NINE, 5, 2],
    ["synthetic, few routes", () => synth, ["address", "account"], NINE, 6, 2],
    ["sample", () => sample, ["address"], SAMPLE_GOALS, 6, 20],
    ["sample, few routes", () => sample, ["address"], SAMPLE_GOALS, 6, 1],
  ] as [string, () => Registry, string[], Goal[], number, number][]) {
    test(`R19: ${name} from ${s.join(" and ")}, ${hops} hops, ${routes} routes, by ${sort}: the same plan with and without the goal cut`, () => {
      const r = registry();
      const input: ExploreInput = { starts: starts(...s), goals, window: W, sort, limits: { max_hops: hops, max_routes: routes } };
      const cut = explore(r, new Observables(r.types()), input);
      const uncut = exploreWithoutGoalCut(r, new Observables(r.types()), input);
      expect(uncut.complete).toBe(true);
      expect(cut.complete).toBe(true);
      expect(cut.steps).toBeLessThanOrEqual(uncut.steps);
      expect(withoutSteps(cut)).toBe(withoutSteps(uncut));
    }, 60000);
  }
}
