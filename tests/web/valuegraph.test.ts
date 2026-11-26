// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import type { Observed } from "../../src/types";
import { addObserved, emptyValues, valueKey } from "../../src/web/valuegraph";

const A = { type: "address", value: "192.0.2.10" };
const sighting = (type: string, value: string): Observed["found"][number] => ({ type, value, first: null, last: null, count: null, points: [] });
const observed = (pivot: string, from: { type: string; value: string }, ...found: [string, string][]): Observed => ({
  pivot, from, span: { first: null, last: null, count: null }, found: found.map(([t, v]) => sighting(t, v)), more: 0, unread: 0,
});
const O = observed("address_to_asset", A, ["address", "192.0.2.10"], ["asset", "ws-10.example.net"]);

test("starts are the first nodes, and starting", () => {
  const g = emptyValues([A]);
  expect(g.nodes).toEqual([{ key: valueKey("address", "192.0.2.10"), type: "address", value: "192.0.2.10", starting: true, queries: [] }]);
  expect(g.edges).toEqual([]);
});

test("observed values become nodes linked from the value the pivot ran on", () => {
  const g = addObserved(emptyValues([A]), O, "Q-2");
  expect(g.nodes.map((n) => n.value)).toEqual(["192.0.2.10", "ws-10.example.net"]);
  expect(g.edges).toHaveLength(1);
  expect(g.edges[0]).toMatchObject({ from: valueKey("address", "192.0.2.10"), to: valueKey("asset", "ws-10.example.net") });
  expect(g.edges[0]!.via).toEqual([{ pivot: "address_to_asset", query: "Q-2" }]);
  expect(g.nodes[1]!.starting).toBe(false);
  expect(g.nodes[1]!.queries).toEqual(["Q-2"]);
});

test("the same link found twice is one edge with two vias; a value found twice is one node", () => {
  let g = addObserved(emptyValues([A]), O, "Q-2");
  g = addObserved(g, O, "Q-3");
  expect(g.nodes).toHaveLength(2);
  expect(g.edges).toHaveLength(1);
  expect(g.edges[0]!.via).toEqual([{ pivot: "address_to_asset", query: "Q-2" }, { pivot: "address_to_asset", query: "Q-3" }]);
  const again = addObserved(g, observed("address_to_asset_by_lease", A, ["asset", "ws-10.example.net"]), "Q-3");
  expect(again.edges).toHaveLength(1);
  expect(again.edges[0]!.via).toHaveLength(3);
  expect(again.nodes[1]!.queries).toEqual(["Q-2", "Q-3"]);
});

test("a value the run was on that is not yet a node is added", () => {
  const g = addObserved(emptyValues([]), observed("asset_to_accounts", { type: "asset", value: "ws-10.example.net" }, ["account", "a.person"]), "Q-1");
  expect(g.nodes.map((n) => n.value)).toEqual(["ws-10.example.net", "a.person"]);
});

test("addObserved does not change the graph it was given", () => {
  const before = emptyValues([A]);
  const snapshot = JSON.parse(JSON.stringify(before));
  const after = addObserved(before, O, "Q-2");
  expect(before).toEqual(snapshot);
  expect(after).not.toBe(before);
  const twice = addObserved(after, O, "Q-3");
  expect(after.edges[0]!.via).toHaveLength(1);
  expect(twice.edges[0]!.via).toHaveLength(2);
});
