// SPDX-License-Identifier: Apache-2.0
// pivot v0.6.0, Task 3, and v0.7.0 (slice 18, the queue's types and pivots): the explorer gate over the stack catalogue (ruling R22,
// controller ruling C1): every single-goal plan between two types completes at five hops, every pair has a route at the default limits
// (six hops, where the step cap may stop a plan, which the plan then says, and the README records how many), each stack storyline's
// start with its truth entities' types completes at five, and so does a queue item's alert. The explorer is pure, so the catalogue is
// read from the package's own folder; no lake is opened.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { EXPLORE_CAPS, explore } from "../../src/plan/explore";
import { SYNTH_CATALOGUE_STACK } from "../../src/synth/paths";

const registry = Registry.load([{ path: SYNTH_CATALOGUE_STACK, trusted: true, credentials: [] }]);
const observables = new Observables(registry.types());
const window = { from: "2026-10-01T00:00:00.000Z", to: "2026-10-05T00:00:00.000Z" };
const types = registry.types().map((t) => t.id).filter((t) => t !== "source");
const goal = (type: string) => ({ kind: "type" as const, type });

/** The eleven stack storylines (plan §5): the type each starts from, and the types of the entities its truth names. */
const STORYLINES: Record<string, { start: string; entities: string[] }> = {
  "backup-job": { start: "host", entities: ["address", "domain", "account"] },
  "crypto-miner": { start: "host", entities: ["cve", "domain", "address", "signature", "rule"] },
  "insider-exfil": { start: "account", entities: ["host", "domain", "address", "hash"] },
  "it-admin": { start: "host", entities: ["account", "hash", "address"] },
  "password-spray": { start: "address", entities: ["account", "host", "signature", "rule"] },
  "phish-chain": { start: "host", entities: ["domain", "hash", "address", "account", "process_guid", "rule", "url"] },
  "smart-tv": { start: "address", entities: ["mac", "domain", "host", "access_point"] },
  "ssh-key": { start: "account", entities: ["address", "host"] },
  "travel-ssh": { start: "account", entities: ["address", "host"] },
  "waf-burst": { start: "address", entities: ["waf_event", "url", "domain", "signature"] },
  "firewall-beacon": { start: "host", entities: ["hash", "address", "mac", "rule", "process_guid"] },
};

test("the stack catalogue loads with no problems, and its types are the nineteen of the stack and the queue, and source", () => {
  expect(registry.problems).toEqual([]);
  expect(types.length).toBe(19);
  expect(types).toEqual(expect.arrayContaining(["alert", "change"]));
});

test("every single-goal plan between two distinct types is complete at five hops", () => {
  const stopped: string[] = [];
  let worst = 0;
  for (const a of types) {
    for (const b of types) {
      if (a === b) continue;
      const plan = explore(registry, observables, { starts: [{ type: a }], goals: [goal(b)], window, limits: { max_hops: 5 } });
      worst = Math.max(worst, plan.steps);
      if (!plan.complete) stopped.push(`${a}->${b}`);
      expect({ pair: `${a}->${b}`, routes: plan.routes.length > 0 }).toEqual({ pair: `${a}->${b}`, routes: true });
    }
  }
  expect(stopped).toEqual([]);
  expect(worst).toBeLessThan(EXPLORE_CAPS.max_steps);
  // the README states the worst plan's steps at five hops
  expect(readFileSync(join(SYNTH_CATALOGUE_STACK, "README.md"), "utf8")).toContain(`worst single-goal plan at five hops takes ${worst.toLocaleString("en-US")} steps`);
});

test("at the default limits every pair still returns a route; the plans the step cap stops say so, and the README records how many", () => {
  const stopped: string[] = [];
  for (const a of types) {
    for (const b of types) {
      if (a === b) continue;
      const plan = explore(registry, observables, { starts: [{ type: a }], goals: [goal(b)], window });
      expect({ pair: `${a}->${b}`, routes: plan.routes.length > 0 }).toEqual({ pair: `${a}->${b}`, routes: true });
      if (!plan.complete) {
        stopped.push(`${a}->${b}`);
        expect(plan.steps).toBe(EXPLORE_CAPS.max_steps);
      }
    }
  }
  // ruling C1: the cap at six hops is accepted and recorded, not hidden
  const pairs = types.length * (types.length - 1);
  expect(readFileSync(join(SYNTH_CATALOGUE_STACK, "README.md"), "utf8")).toContain(`at six hops ${stopped.length} of ${pairs} single-goal plans stop at the step cap`);
});

test("each stack storyline's start, with its truth entities' types as goals, is complete at five hops", () => {
  for (const [id, s] of Object.entries(STORYLINES)) {
    const plan = explore(registry, observables, { starts: [{ type: s.start }], goals: s.entities.map(goal), window, limits: { max_hops: 5 } });
    expect({ id, complete: plan.complete }).toEqual({ id, complete: true });
    for (const g of plan.goals) expect({ id, goal: g.key, routes: g.routes.length > 0 }).toEqual({ id, goal: g.key, routes: true });
  }
});

test("a queue item's alert, with what triage asks of it as goals, is complete at five hops; the change is two free-ended hops away", () => {
  const goals = ["host", "address", "rule", "technique", "change", "account"].map(goal);
  const plan = explore(registry, observables, { starts: [{ type: "alert" }], goals, window, limits: { max_hops: 5 } });
  expect(plan.complete).toBe(true);
  for (const g of plan.goals) expect({ goal: g.key, routes: g.routes.length > 0 }).toEqual({ goal: g.key, routes: true });
  expect(plan.goals.find((g) => g.key === "type:host")!.routes[0]).toBe("alert_to_details");
  expect(plan.goals.find((g) => g.key === "type:change")!.routes[0]).toBe("alert_to_details>host_to_changes");
  // the enrichment a triage plans as free steps: from the item's host, the CI, its changes and the account's changes
  const host = explore(registry, observables, { starts: [{ type: "host" }], goals: [goal("change")], window, limits: { max_hops: 1 } });
  expect(host.goals[0]!.routes).toEqual(["host_to_changes"]);
  const account = explore(registry, observables, { starts: [{ type: "account" }], goals: [goal("change")], window, limits: { max_hops: 1 } });
  expect(account.goals[0]!.routes).toEqual(["account_to_changes"]);
});
