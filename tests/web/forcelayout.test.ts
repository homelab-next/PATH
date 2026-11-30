// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { FORCE, forceLayout, satellites } from "../../src/web/forcelayout";

type N = { key: string; kind: "type" | "column" | "source" };
const types = ["ip", "email", "file_hash", "domain", "url", "aws_account", "actor", "retail_customer"];
const nodes: N[] = types.map((key) => ({ key, kind: "type" }));
const edges = [["ip", "aws_account"], ["aws_account", "domain"], ["aws_account", "retail_customer"], ["email", "retail_customer"], ["email", "actor"], ["email", "url"], ["file_hash", "actor"], ["actor", "url"]].map(([from, to]) => ({ from: from!, to: to! }));

const decimals = (n: number): boolean => Math.round(n * 100) / 100 === n;

test("the same nodes and edges in reversed and shuffled order give identical output", () => {
  const a = forceLayout(nodes, edges);
  const b = forceLayout([...nodes].reverse(), [...edges].reverse());
  const c = forceLayout([nodes[3]!, nodes[0]!, nodes[7]!, nodes[1]!, nodes[5]!, nodes[2]!, nodes[6]!, nodes[4]!], [edges[4]!, edges[1]!, edges[7]!, edges[0]!, edges[5]!, edges[2]!, edges[6]!, edges[3]!]);
  expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  expect(JSON.stringify(c)).toBe(JSON.stringify(a));
  expect(Object.keys(a).sort()).toEqual([...types].sort());
});

test("every position is inside the box with at most two decimals, and two runs are equal", () => {
  const a = forceLayout(nodes, edges);
  for (const [x, y] of Object.values(a)) {
    expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(FORCE.width);
    expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(FORCE.height);
    expect(decimals(x) && decimals(y)).toBe(true);
  }
  expect(forceLayout(nodes, edges)).toEqual(a);
});

test("connected nodes end closer than the mean pair distance", () => {
  const p = forceLayout(nodes, edges);
  const d = (a: string, b: string): number => Math.hypot(p[a]![0] - p[b]![0], p[a]![1] - p[b]![1]);
  let all = 0, n = 0;
  for (let i = 0; i < types.length; i++) for (let j = i + 1; j < types.length; j++) { all += d(types[i]!, types[j]!); n++; }
  const linked = edges.reduce((s, e) => s + d(e.from, e.to), 0) / edges.length;
  expect(linked).toBeLessThan(all / n);
});

test("an edge to an unknown node is ignored; no nodes give an empty layout", () => {
  expect(Object.keys(forceLayout(nodes, [...edges, { from: "ip", to: "nope" }, { from: "ip", to: "ip" }])).sort()).toEqual([...types].sort());
  expect(forceLayout([], [])).toEqual({});
});

test("200 column nodes plus 21 types finish", () => {
  const many: N[] = [...Array.from({ length: 21 }, (_, i) => ({ key: `t${i}`, kind: "type" as const })), ...Array.from({ length: 200 }, (_, i) => ({ key: `s.t.c${i}`, kind: "column" as const }))];
  const links = many.slice(21).map((c, i) => ({ from: c.key, to: `t${i % 21}` }));
  expect(Object.keys(forceLayout(many, links)).length).toBe(221);
});

test("satellites: 29 keys give 12 and a more-node, the first at angle -pi/2", () => {
  const keys = Array.from({ length: 29 }, (_, i) => `netlog.zone_${String(29 - i).padStart(2, "0")}.client_ip`);
  const sat = satellites([100, 100], keys);
  expect(sat.length).toBe(13);
  expect(sat.slice(0, 12).map((s) => s.key)).toEqual([...keys].sort().slice(0, 12));
  expect(sat[12]!.key).toBe("more:17");
  expect(sat[0]!.at).toEqual([100, 100 - FORCE.orbit]);
  for (const s of sat) expect(Math.round(Math.hypot(s.at[0] - 100, s.at[1] - 100) * 100) / 100).toBe(FORCE.orbit);
});

test("satellites: 5 keys give 5 and no more-node", () => {
  const sat = satellites([0, 0], ["e", "d", "c", "b", "a"]);
  expect(sat.map((s) => s.key)).toEqual(["a", "b", "c", "d", "e"]);
});
