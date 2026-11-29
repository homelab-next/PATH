// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import type { Json } from "../../src/base/canonical";
import type { GoalModel } from "../../src/goals/model";
import { verifyLog } from "../../src/run/verify";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

/** A goal model that always proposes the asset list as the goal; the start is the question's own value. */
const scripted: GoalModel = {
  id: "scripted",
  async ask(): Promise<Json> {
    return { goals: [{ kind: "inventory", id: "assets", why: "the asset list says what is ours" }], starts: [], start_types: [], note: "" };
  },
};

let s: Served;
beforeAll(() => { s = served({ run: true, goalModel: scripted }); });
afterAll(async () => { await s.stop(); });

async function answerQuestion(value: string): Promise<{ outcome: string; reached: { value: string }[]; proof: string }> {
  const goals = await s.post("/v1/plan-goals", { question: `is ${value} one of ours?` });
  expect(goals).toMatchObject({ ok: true, proposal: { goals: [{ key: "inventory:assets", reachable: true }], starts: [{ type: "address", value, from: "question" }] } });
  const { starts, goals: proposed } = goals.proposal as { starts: { type: string; value: string }[]; goals: { goal: Json }[] };
  const input = { starts: starts.map((x) => ({ type: x.type, value: x.value })), goals: proposed.map((g) => g.goal) }; // the default limits: every route is walked

  const plan = await s.post("/v1/routes", input);
  expect(plan.goals).toHaveLength(1);
  const routes = plan.goals[0].routes as { hops: { pivot: string }[]; proof: { empty: string } }[];
  const route = routes.find((r) => r.hops.length === 1 && r.hops[0]!.pivot === "address_to_asset")!;
  expect(route).toBeDefined();
  expect(route.proof.empty).toBe("proven-negative");

  const rendered = await s.post("/v1/render", { pivot: route.hops[0]!.pivot, value });
  expect(rendered).toMatchObject({ ok: true });

  const followed = await s.post("/v1/follow", { ...input, why: "is it ours" });
  expect(followed.ok).toBe(true);
  const g = followed.goals[0] as { outcome: string; reached: { value: string }[] };
  return { outcome: g.outcome, reached: g.reached, proof: route.proof.empty };
}

test("a question becomes goals, goals become routes, a route is followed, and the log verifies", async () => {
  const ours = await answerQuestion("192.0.2.10");
  expect(ours.outcome).toBe("answered");
  expect(ours.reached.map((r) => r.value)).toContain("ws-10.example.net");

  const not = await answerQuestion("203.0.113.250");
  expect(not.outcome).toBe("proven-negative");
  expect(not.reached).toEqual([]);

  const head = await s.get("/v1/log");
  const v = verifyLog(join(s.dataDir, "run-log.sqlite"), { results: join(s.dataDir, "results") });
  expect(v.ok).toBe(true);
  expect(head).toEqual({ ok: true, head: v.head, entries: v.entries });
});
