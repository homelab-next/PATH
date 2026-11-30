// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { makeApi } from "../../src/web/api";
import { Store, draftHopOf, exploreRequestOf, refLabel, withRefsChanged } from "../../src/web/store";

test("the store's explorer fields start empty, with the defaults", () => {
  const s = new Store().state;
  expect(s.xgraph).toBeNull(); expect(s.refs).toEqual({ starts: [], goals: [] });
  expect(s.filters).toEqual({ max_cost: "XL", min_evidence: "weak" });
  expect(s.found).toBeNull(); expect(s.stale).toBe(false);
  expect(s.draft).toEqual({ starts: [], goals: [], picks: [] });
  expect([s.view, s.depth, s.pathShows, s.field]).toEqual(["all", 1, "found", false]);
  expect(s.node).toBeNull(); expect(s.situation).toBe("");
});

test("exploreRequestOf sends types as {type,value:null} and columns as {column,value:null}, 20 routes, and allow_unconfirmed only at floor weak", () => {
  const st = new Store();
  st.update({ refs: { starts: [{ kind: "type", type: "ip" }, { kind: "column", column: "cloud.ec2_ips.public_ip" }], goals: [{ kind: "type", type: "domain" }, { kind: "column", column: "crm.customers.email" }, { kind: "inventory", inventory: "actor_kb" }] } });
  const r = exploreRequestOf(st.state);
  expect(r.starts).toEqual([{ type: "ip", value: null }, { column: "cloud.ec2_ips.public_ip", value: null }]);
  expect(r.goals).toEqual([{ kind: "type", type: "domain" }, { kind: "column", column: "crm.customers.email" }, { kind: "inventory", inventory: "actor_kb" }]);
  expect(r.sort).toBe("hops");
  expect(r.limits).toEqual({ max_routes: 20, allow_unconfirmed: true });
  expect(r.filters).toEqual({ max_cost: "XL", min_evidence: "weak" });
  st.update({ filters: { max_cost: "S", min_evidence: "api-model" } });
  expect(exploreRequestOf(st.state).limits).toEqual({ max_routes: 20, allow_unconfirmed: false });
  expect(exploreRequestOf(st.state).filters).toEqual({ max_cost: "S", min_evidence: "api-model" });
});

test("withRefsChanged marks the paths stale only on a real change", () => {
  const st = new Store();
  expect(withRefsChanged(st.state, { refs: { starts: [{ kind: "type", type: "ip" }], goals: [] } }).stale).toBe(true);
  expect(withRefsChanged(st.state, { refs: { starts: [], goals: [] } }).stale).toBeUndefined();
  expect(withRefsChanged(st.state, { filters: { max_cost: "M", min_evidence: "weak" } }).stale).toBe(true);
  expect(withRefsChanged(st.state, { view: "path" }).stale).toBeUndefined();
});

test("refLabel and draftHopOf", () => {
  expect(refLabel({ kind: "type", type: "ip" })).toBe("ip");
  expect(refLabel({ kind: "column", column: "a.b.c" })).toBe("a.b.c");
  expect(refLabel({ kind: "inventory", inventory: "kb" })).toBe("inventory kb");
  const hop = { pivot: "p", title: "T", source: "s", from: "ip", to: "x", reaches: ["x"], new: ["x"], pivot_hash: "h", evidence: "api-model", cost_class: "M", gate: ["costly"], in_columns: ["s.t.a"], out_columns: ["s.t.b"], weight: 0.5, unit: "USD", needs_window: false, row: "r" } as never;
  expect(draftHopOf(hop)).toEqual({ pivot: "p", title: "T", pivot_hash: "h", source: "s", from: "ip", reaches: ["x"], in_columns: ["s.t.a"], out_columns: ["s.t.b"], evidence: "api-model", cost_class: "M", weight: 0.5, unit: "USD", needs_window: false, gate: ["costly"] });
});

test("api.graph gets /v1/graph; api.exploreV2 posts to /v1/explore", async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const api = makeApi(async (url, init) => { seen.push({ url, init }); return new Response(JSON.stringify({ ok: true, format: "path-graph" }), { status: 200 }); });
  await api.graph();
  await api.exploreV2({ starts: [{ column: "a.b.c", value: null }], goals: [], window: { from: null, to: null }, filters: { max_cost: "XL", min_evidence: "weak" } });
  expect(seen.map((x) => `${x.init.method} ${x.url}`)).toEqual(["GET /v1/graph", "POST /v1/explore"]);
});
