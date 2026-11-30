// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 11: the ranked paths per goal, each hop naming its real fields, to add to the plan.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { makePaths } from "../../src/web/views/paths";
import { dom } from "../helpers/dom";
import type { Dom } from "../helpers/dom";
import { v2Api, v2Page, v2Store } from "../helpers/v2-page";
import type { V2Page } from "../helpers/v2-page";

let p: V2Page;
beforeAll(() => { p = v2Page(); });
afterAll(() => p.close());
let d: Dom;
afterEach(async () => { await d.close(); });

function mount() {
  d = dom();
  const store = v2Store(p, true);
  const api = v2Api(p);
  d.root.append(makePaths(d.h, d.s, store, api));
  return { store, api };
}

test("a div.goal-paths per goal with its status and routes; the first route of each goal is the expected one", () => {
  mount();
  expect(d.all("div.goal-paths").map((g) => g.getAttribute("data-goal"))).toEqual(["type:domain", "type:url", "type:aws_account", "type:actor", "type:retail_customer"]);
  const first = (goal: string): string => d.q(`div.goal-paths[data-goal="${goal}"] li.path`).getAttribute("data-route")!;
  expect(first("type:domain")).toBe("ip_to_aws_account>aws_account_to_domain");
  expect(first("type:url")).toBe("email_to_actor");
  expect(first("type:retail_customer")).toBe("email_to_customer");
});

test("each hop shows from to reaches, the real fields, the grade, cost with weight and unit, and the gate", () => {
  mount();
  const li = d.q(`div.goal-paths[data-goal="type:domain"] li.path`);
  const text = li.textContent!;
  expect(text).toContain("ip → aws_account");
  expect(text).toContain("cloud.ec2_ips.public_ip → cloud.ec2_ips.account_id");
  expect(text).toContain("api-model");
  expect(text).toContain("cost M (0.5 USD)");
  expect(text).toContain("⚠ gate");
  expect(text).toContain("tool-name");
  expect(text).toContain("cost free");
});

test("add to plan appends a route pick for that goal, once; add hop appends a waypoint", () => {
  const { store } = mount();
  const li = d.q(`div.goal-paths[data-goal="type:domain"] li.path`);
  d.click(li.querySelector(`button[data-action="add-route"]`)!);
  expect(store.state.draft.picks.map((x) => [x.goal, x.hops.map((h) => h.pivot)])).toEqual([["type:domain", ["ip_to_aws_account", "aws_account_to_domain"]]]);
  expect(store.state.draft.picks[0]!.hops[0]!.out_columns).toEqual(["cloud.ec2_ips.account_id"]);
  d.click(d.q(`div.goal-paths[data-goal="type:domain"] li.path button[data-action="add-route"]`));
  expect(store.state.draft.picks.length).toBe(1);
  d.click(d.q(`div.goal-paths[data-goal="type:aws_account"] li.path button[data-action="add-hop"]`));
  expect(store.state.draft.picks[1]).toMatchObject({ goal: null });
  expect(store.state.draft.picks[1]!.hops.length).toBe(1);
});

test("at most 5 routes per goal, and show all N reveals the rest", () => {
  const { store } = mount();
  const goal = store.state.found!.goals[0]!;
  const many = Array.from({ length: 7 }, (_, i) => ({ ...store.state.found!.routes.find((r) => r.id === goal.routes[0])!, id: `r${i}` }));
  store.update({ found: { ...store.state.found!, routes: [...store.state.found!.routes, ...many], goals: store.state.found!.goals.map((g, i) => (i === 0 ? { ...g, routes: many.map((m) => m.id) } : g)) } });
  const g0 = `div.goal-paths[data-goal="${goal.key}"]`;
  expect(d.all(`${g0} li.path`).length).toBe(5);
  d.click(d.q(`${g0} button[data-action="show-all"]`));
  expect(d.all(`${g0} li.path`).length).toBe(7);
  expect(d.q(`${g0} button[data-action="show-all"]`).textContent).toBe("show fewer");
});

test("a goal with no route shows its reason; a held or reached goal its status", () => {
  const store = (mount(), d && v2Store(p, true));
  void store;
  d.root.textContent = "";
  const s2 = v2Store(p, true);
  s2.update({ found: { ...s2.state.found!, goals: [{ goal: { kind: "type", type: "domain" }, key: "type:domain", status: "open", by: null, routes: [], reason: "the only routes have a hop costlier than S" }, { goal: { kind: "type", type: "ip" }, key: "type:ip", status: "held", by: null, routes: [], reason: null }] } });
  d.root.append(makePaths(d.h, d.s, s2, v2Api(p)));
  expect(d.q(`div.goal-paths[data-goal="type:domain"]`).textContent).toContain("the only routes have a hop costlier than S");
  expect(d.q(`div.goal-paths[data-goal="type:ip"]`).textContent).toContain("held");
});

test("stale paths carry the class stale; an error shows its sentence; no answer shows a prompt", () => {
  const { store } = mount();
  expect(d.q("section.paths").getAttribute("class")).not.toContain("stale");
  store.update({ stale: true });
  expect(d.q("section.paths").getAttribute("class")).toContain("stale");
  store.update({ found: null, foundError: "start 1: unknown column nope" });
  expect(d.text()).toContain("start 1: unknown column nope");
  store.update({ foundError: null });
  expect(d.text()).toContain("Find paths");
});

test("hostile text from the catalogue is text; no run, follow, render or take", () => {
  const { store } = mount();
  const f = store.state.found!;
  store.update({ found: { ...f, routes: f.routes.map((r) => ({ ...r, hops: r.hops.map((h) => ({ ...h, title: "<img src=x onerror=alert(1)>" })) })) } });
  expect(d.root.querySelector("img")).toBeNull();
  expect(d.text()).not.toMatch(/\b(run|follow|render|take)\b/i);
});
