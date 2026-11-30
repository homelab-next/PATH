// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 5: the Layers view's rings out from the starts (R20).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { layersOf } from "../../src/plan/layers";
import type { ExplorerGraph, NodeRef } from "../../src/plan/explorer-types";
import { V2_GRAPH } from "./v2-graph-literal";

const T = (type: string): NodeRef => ({ kind: "type", type });
const C = (column: string): NodeRef => ({ kind: "column", column });
const DEFAULTS = { max_cost: "XL", min_evidence: "weak" } as const;
const types = (l: Record<string, number>, n: number): string[] => Object.keys(l).filter((k) => k.startsWith("type:") && l[k] === n).map((k) => k.slice(5));
const three = [T("ip"), T("email"), T("file_hash")];

test("the rings of R18: layer 0 ip, email, file_hash; 1 actor, aws_account, retail_customer, url; 2 domain", () => {
  const { layer, max } = layersOf(V2_GRAPH, three, DEFAULTS, true);
  expect(types(layer, 0)).toEqual(["email", "file_hash", "ip"]);
  expect(types(layer, 1)).toEqual(["actor", "aws_account", "retail_customer", "url"]);
  expect(types(layer, 2)).toEqual(["domain"]);
  expect(max).toBe(2);
});
test("unconfirmed sources are left out unless allowed", () => {
  const { layer } = layersOf(V2_GRAPH, three, DEFAULTS, false);
  expect(types(layer, 1)).toEqual(["actor", "aws_account", "retail_customer"]);
  expect(layer["type:url"]).toBe(2);
});
test("a column start puts the column and its type at layer 0", () => {
  const { layer, max } = layersOf(V2_GRAPH, [C("cloud.ec2_ips.public_ip")], DEFAULTS, true);
  expect(layer["column:cloud.ec2_ips.public_ip"]).toBe(0);
  expect(layer["type:ip"]).toBe(0);
  expect(layer["type:aws_account"]).toBe(1);
  expect(layer["type:domain"]).toBe(2);
  expect(max).toBe(2);
});
test("at floor api-model url moves to layer 2, and domain is out", () => {
  const { layer } = layersOf(V2_GRAPH, three, { max_cost: "XL", min_evidence: "api-model" }, false);
  expect(layer["type:url"]).toBe(2);
  expect(layer["type:actor"]).toBe(1);
  expect(layer["type:domain"]).toBeUndefined();
});
test("at ceiling free, aws_account and domain are absent", () => {
  const { layer } = layersOf(V2_GRAPH, three, { max_cost: "free", min_evidence: "weak" }, true);
  expect(layer["type:aws_account"]).toBeUndefined();
  expect(layer["type:domain"]).toBeUndefined();
  expect(layer["type:retail_customer"]).toBe(1);
});
test("columns take their type's layer; a source the least of its columns'", () => {
  const { layer } = layersOf(V2_GRAPH, three, DEFAULTS, true);
  expect(layer["column:cloud.ec2_ips.public_ip"]).toBe(0);
  expect(layer["column:cloud.ec2_ips.account_id"]).toBe(1);
  expect(layer["column:dnsdb.account_domains.domain"]).toBe(2);
  expect(layer["source:cloud"]).toBe(0);
  expect(layer["source:dnsdb"]).toBe(1);
  expect(layer["source:intel"]).toBe(0);
  expect(layer["source:actor_kb"]).toBe(1);
  expect(layer["source:netlog"]).toBe(0);
});
test("only starts: max is 0; an unreached type is absent", () => {
  const { layer, max } = layersOf(V2_GRAPH, [T("domain")], DEFAULTS, true);
  expect(max).toBe(0);
  expect(layer).toEqual({ "type:domain": 0, "column:dnsdb.account_domains.domain": 0, "source:dnsdb": 0 });
});
test("the hops are capped at layer 6", () => {
  const chain: ExplorerGraph = {
    ...V2_GRAPH, columns: [], sources: [], types: [],
    pivots: Array.from({ length: 8 }, (_, i) => ({ ...V2_GRAPH.pivots[1]!, id: `p${i}`, from: `n${i}`, to: `n${i + 1}`, reaches: [`n${i + 1}`] })),
  };
  const { layer, max } = layersOf(chain, [T("n0")], DEFAULTS, true);
  expect(layer["type:n6"]).toBe(6);
  expect(layer["type:n7"]).toBeUndefined();
  expect(max).toBe(6);
});
test("node keys come out in code-unit order whatever the input order", () => {
  const shuffled: ExplorerGraph = { ...V2_GRAPH, types: [...V2_GRAPH.types].reverse(), columns: [...V2_GRAPH.columns].reverse(), sources: [...V2_GRAPH.sources].reverse(), pivots: [...V2_GRAPH.pivots].reverse() };
  const a = layersOf(V2_GRAPH, three, DEFAULTS, true);
  const b = layersOf(shuffled, [...three].reverse(), DEFAULTS, true);
  expect(Object.keys(b.layer)).toEqual(Object.keys(a.layer));
  expect(Object.keys(a.layer)).toEqual([...Object.keys(a.layer)].sort());
  expect(b).toEqual(a);
});
test("layers.ts imports only types and ./explorer-types", () => {
  const src = readFileSync(join(import.meta.dir, "..", "..", "src", "plan", "layers.ts"), "utf8");
  const imports = [...src.matchAll(/^import\s+(type\s+)?[^;]*?from\s+"([^"]+)";/gm)].filter((m) => m[1] === undefined).map((m) => m[2]);
  expect(imports.filter((i) => i !== "./explorer-types")).toEqual([]);
});
