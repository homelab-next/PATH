// SPDX-License-Identifier: Apache-2.0
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { catalogueOf } from "../../src/catalogue/views";
import type { Catalogue } from "../../src/catalogue/views";
import { explore } from "../../src/plan/explore";
import type { ExploreHop, ExplorePlan, ExploreRoute } from "../../src/plan/explore";
import type { Api } from "../../src/web/api";
import { Store } from "../../src/web/store";
import { edgeKey, reachGraph, typeGraph } from "../../src/web/typegraph";
import { makeGraph } from "../../src/web/views/graph";
import { dom } from "../helpers/dom";
import type { Dom } from "../helpers/dom";
import { writeExplorerFixture } from "../helpers/explorer-fixture";

let dir: string;
let registry: Registry;
let catalogue: Catalogue;
const account = { kind: "type", type: "account" } as const;
const name = { kind: "type", type: "name" } as const;
// the explorer's answers are written out here, so this test does not depend on the planner (tests/plan/explore.test.ts covers it)
const hop = (pivot: string, from: string, to: string, reaches: string[], fresh: string[]): ExploreHop =>
  ({ pivot, from, to, source: "", free: true, weight: 0, unit: "rows", needs_window: false, reaches, new: fresh }) as unknown as ExploreHop;
const routeOf = (hops: ExploreHop[]): ExploreRoute =>
  ({ id: hops.map((h) => h.pivot).join(">"), hops, hop_count: hops.length, weight: 0, costs: [], free: true, needs_window: false, reaches: [], goals: ["type:name"], proof: {}, caveats: [] }) as unknown as ExploreRoute;
const viaMail = routeOf([hop("address_to_host", "address", "host", ["account", "host"], ["account", "host"]), hop("account_to_email", "account", "email", ["email"], ["email"]), hop("email_to_user", "email", "account", ["account", "name"], ["name"])]);
const fromAccount = routeOf([hop("account_to_email", "account", "email", ["email"], ["email"]), hop("email_to_user", "email", "account", ["account", "name"], ["name"])]);
const run = (taken: string[]): ExplorePlan => ({
  reached: taken.length === 0 ? [{ type: "address", by: null }] : [{ type: "address", by: null }, { type: "account", by: "address_to_host" }, { type: "host", by: "address_to_host" }],
  routes: taken.length === 0 ? [viaMail] : [fromAccount],
}) as unknown as ExplorePlan;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "reachgraph-"));
  registry = Registry.load([{ path: writeExplorerFixture(join(dir, "fx")), trusted: true, credentials: [] }]);
  expect(registry.problems).toEqual([]);
  catalogue = JSON.parse(JSON.stringify(catalogueOf(registry))) as Catalogue;
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

test("a yields type that is not the pivot's to adds an also edge, read from the adapters' out", () => {
  const g = reachGraph(catalogue, [{ type: "address" }], [account], null, []);
  const also = g.edges.filter((e) => e.also).map((e) => e.key).sort();
  // address_to_host yields account beside host; email_to_user yields name beside account
  expect(also).toContain(edgeKey("address", "account"));
  expect(also).toContain(edgeKey("email", "name"));
  expect(g.edges.find((e) => e.key === edgeKey("address", "account"))!.pivots).toEqual(["address_to_host"]);
  // the to edges are there and are not also
  const toEdge = g.edges.find((e) => e.key === edgeKey("address", "host"))!;
  expect(toEdge.also).toBe(false);
  expect(new Set(g.edges.map((e) => e.key)).size).toBe(g.edges.length);
  expect(g.edges.some((e) => e.from === e.to)).toBe(false);
});

test("an also edge is not drawn twice over a to edge between the same pair", () => {
  // host_to_users goes host → account; give another pivot from host a yield of account and the pair stays one to edge
  const c = JSON.parse(JSON.stringify(catalogue)) as Catalogue;
  const hostPivot = c.pivots.find((p) => p.id === "host_to_users")!;
  c.pivots.push({ ...hostPivot, id: "host_other", to: "email" });
  c.adapters[0]!.out.push({ pivot: "host_other", column: "user", type: "account", role: "yield", meaning: "" });
  const g = reachGraph(c, [], [], null, []);
  const pair = g.edges.filter((e) => e.key === edgeKey("host", "account"));
  expect(pair.length).toBe(1);
  expect(pair[0]!.also).toBe(false);
  expect(pair[0]!.pivots).toEqual(["host_other", "host_to_users"]);
});

test("a time or count column, and a column with no type, adds no edge", () => {
  const c = JSON.parse(JSON.stringify(catalogue)) as Catalogue;
  c.adapters[0]!.out.push({ pivot: "address_to_host", column: "ts", type: "email", role: "time", meaning: "" });
  c.adapters[0]!.out.push({ pivot: "address_to_host", column: "n", type: "email", role: "count", meaning: "" });
  c.adapters[0]!.out.push({ pivot: "address_to_host", column: "x", type: null, role: "yield", meaning: "" });
  const g = reachGraph(c, [], [], null, []);
  expect(g.edges.some((e) => e.key === edgeKey("address", "email"))).toBe(false);
});

test("the reached types are marked, and the chosen route walks from each hop's from to every type it reaches", () => {
  const p = run([]);
  const route = p.routes[0]!;
  const g = reachGraph(catalogue, [{ type: "address" }], [name], route, p.reached);
  expect(g.nodes.filter((n) => n.reached).map((n) => n.key)).toEqual(["address"]);
  const want: string[] = [];
  for (const h of route.hops) for (const t of h.reaches) if (t !== h.from && !want.includes(edgeKey(h.from, t))) want.push(edgeKey(h.from, t));
  expect(g.onRoute).toEqual(want);
  expect(g.onRoute).toContain(edgeKey("address", "account"));
  for (const k of g.onRoute) expect(g.edges.map((e) => e.key)).toContain(k);

  expect(g.onRoute).toEqual([edgeKey("address", "account"), edgeKey("address", "host"), edgeKey("account", "email"), edgeKey("email", "account"), edgeKey("email", "name")]);
  const taken = run(["address_to_host"]);
  const g2 = reachGraph(catalogue, [{ type: "address" }], [name], null, taken.reached);
  expect(g2.nodes.filter((n) => n.reached).map((n) => n.key).sort()).toEqual(["account", "address", "host"]);
  expect(g2.onRoute).toEqual([]);
  expect(g2.nodes.find((n) => n.key === "address")!.starting).toBe(true);
  expect(g2.goals).toEqual(["name"]);
});

test("typeGraph is unchanged: it draws no also edge", () => {
  const g = typeGraph(catalogue, [{ type: "address", value: "192.0.2.10" }], [account], null);
  expect(g.edges.some((e) => e.key === edgeKey("address", "account"))).toBe(false);
  expect(g.edges.every((e) => !("also" in e))).toBe(true);
  expect(g.nodes.every((n) => !("reached" in n))).toBe(true);
});

let d: Dom | null = null;
afterEach(async () => { await d?.close(); d = null; });
const noApi = {} as Api;

test("the graph view draws the also edges, the reached nodes and the chosen route", () => {
  d = dom();
  const store = new Store();
  const p = run(["address_to_host"]);
  store.update({ catalogue, startTypes: ["address"], goals: [name], explore: p });
  d.root.append(makeGraph(d.h, d.s, store, noApi));
  expect(d.all("g.edge.also").length).toBe(2);
  expect(d.all("g.node.reached").map((n) => n.getAttribute("data-key")).sort()).toEqual(["account", "address", "host"]);
  expect(d.all("g.node.starting").map((n) => n.getAttribute("data-key"))).toEqual(["address"]);
  expect(d.all("g.edge.on-route").length).toBe(0);
  const route = p.routes[0]!;
  store.update({ chosen: route.id });
  const want = new Set<string>();
  for (const h of route.hops) for (const t of h.reaches) if (t !== h.from) want.add(edgeKey(h.from, t));
  expect(d.all("g.edge.on-route").length).toBe(want.size);
  store.update({ chosen: "no such route" });
  expect(d.all("g.edge.on-route").length).toBe(0);
});

test("a real explore plan: a taken hop's types are reached, and the chosen route walks from each hop's from to every type it reaches", () => {
  const W = { from: null, to: null };
  const obs = new Observables(registry.types());
  const before = explore(registry, obs, { starts: [{ type: "host" }], goals: [name], window: W });
  const route = before.routes[0]!;
  expect(route.id).toBe("host_to_users>account_to_email>email_to_user");
  const g = reachGraph(catalogue, [{ type: "host" }], [name], route, before.reached);
  expect(g.nodes.filter((n) => n.reached).map((n) => n.key)).toEqual(["host"]);
  expect(g.onRoute).toEqual([edgeKey("host", "account"), edgeKey("account", "email"), edgeKey("email", "account"), edgeKey("email", "name")]);
  const after = explore(registry, obs, { starts: [{ type: "host" }], goals: [name], window: W, taken: ["host_to_users"] });
  const g2 = reachGraph(catalogue, [{ type: "host" }], [name], after.routes[0]!, after.reached);
  expect(g2.nodes.filter((n) => n.reached).map((n) => n.key).sort()).toEqual(["account", "host"]);
  expect(g2.onRoute).toEqual([edgeKey("account", "email"), edgeKey("email", "account"), edgeKey("email", "name")]);
});

test("the graph view marks only the chosen explore route: the old planner's route in the store is not drawn", () => {
  d = dom();
  const store = new Store();
  const plan = explore(registry, new Observables(registry.types()), { starts: [{ type: "address" }], goals: [account], window: { from: null, to: null } });
  const old = { goals: [{ goal: account, key: "type:account", reason: null, routes: [{ from: "address", hops: [{ pivot: "address_to_host", from: "address", to: "host" }], weight: 0, costs: [], proof: {}, caveats: [] }] }], starts: [], refused: [], caveats: [] };
  store.update({ catalogue, startTypes: ["address"], goals: [account], explore: plan, plan: old as never, route: { goal: "type:account", index: 0 } });
  d.root.append(makeGraph(d.h, d.s, store, noApi));
  expect(d.all("g.edge.on-route").length).toBe(0);
  store.update({ chosen: plan.routes[0]!.id });
  expect(d.all("g.edge.on-route").length).toBe(2);
});

test("a type reached only by a row's yields, and not yet a node, gets its node and its also edge, and is on the chosen route", () => {
  // the catalogue lists no name type: only email_to_user's row yields it
  const cat = { ...catalogue, types: catalogue.types.filter((t) => t.id !== "name") } as Catalogue;
  const g = reachGraph(cat, [{ type: "address" }], [name], viaMail, [{ type: "address" }]);
  const node = g.nodes.find((n) => n.key === "name");
  expect(node).toMatchObject({ key: "name", type: "name", starting: false, reached: false, pivots: [] });
  const also = g.edges.find((e) => e.key === edgeKey("email", "name"));
  expect(also).toMatchObject({ from: "email", to: "name", also: true, pivots: ["email_to_user"] });
  expect(g.onRoute).toContain(edgeKey("email", "name"));
  expect(g.goals).toContain("name");
  expect(new Set(g.nodes.map((n) => n.key)).size).toBe(g.nodes.length);
  // a route hop that reaches a type no adapter row names still draws it, from the hop's from-type
  const odd = routeOf([hop("address_to_host", "address", "host", ["account", "host", "widget"], ["account", "host", "widget"])]);
  const w = reachGraph(catalogue, [{ type: "address" }], [], odd, []);
  expect(w.nodes.some((n) => n.key === "widget")).toBe(true);
  expect(w.edges.find((e) => e.key === edgeKey("address", "widget"))).toMatchObject({ also: true });
  expect(w.onRoute).toContain(edgeKey("address", "widget"));
});
