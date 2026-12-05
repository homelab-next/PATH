// SPDX-License-Identifier: Apache-2.0
// GET /v1/graph: the explorer graph over HTTP with a plan token, like /v1/catalogue.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import { explorerGraph } from "../../src/plan/graph";
import { writeExplorerV2Fixture } from "../helpers/explorer-v2-fixture";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

const PLANNER = "p".repeat(40);
const as = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });
const toV2 = (root: string): void => {
  for (const name of readdirSync(root)) if (name !== "data") rmSync(join(root, name), { recursive: true, force: true });
  writeExplorerV2Fixture(root);
};

let t: Served;
beforeAll(() => { t = served({ edit: toV2, tokens: [{ name: "planner", value: PLANNER, run: false }] }); });
afterAll(async () => { await t.stop(); });

test("GET /v1/graph answers { ok: true, ...explorerGraph } over the fixture, and needs the plan token", async () => {
  const registry = Registry.load([{ path: t.root, trusted: true, credentials: [] }]);
  expect(registry.problems).toEqual([]);
  const body = await t.get("/v1/graph", as(PLANNER));
  expect(body).toEqual({ ok: true, ...JSON.parse(JSON.stringify(explorerGraph(registry))) });
  expect(body.pivots.length).toBe(7);
  const none = await t.request("/v1/graph");
  expect(none.status).toBe(401);
  const wrong = await t.request("/v1/graph", { headers: as("x".repeat(40)) });
  expect(wrong.status).toBe(401);
});

test("only GET is allowed", async () => {
  const res = await t.request("/v1/graph", { method: "POST", headers: { ...as(PLANNER), "content-type": "application/json" }, body: "{}" });
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(res.status).toBeLessThan(500);
});

test("the graph gives an untrusted root's sources and pivots by id, never by title", () => {
  const trusted = mkdtempSync(join(tmpdir(), "graph-trusted-"));
  const other = mkdtempSync(join(tmpdir(), "graph-untrusted-"));
  try {
    writeFileSync(join(trusted, "types.yaml"), "kind: types\ntypes:\n  - { id: address, title: Address, pattern: 'a' }\n  - { id: host, title: Host, pattern: 'h' }\n");
    writeFileSync(join(other, "source.yaml"), 'kind: source\nid: evil\ntitle: Free words from elsewhere\nconnector: sql\nlocation: x.db\nmarking: "TLP:GREEN"\nwhere: machine\ntables:\n  - name: t\n    columns: [ { name: ip, type: address }, { name: h, type: host } ]\n');
    writeFileSync(join(other, "pivots.yaml"), 'kind: pivots\npivots:\n  - { id: evil_pivot, title: More free words, from: address, to: host, source: evil, query: "select h from t where ip = {value}", yields: { h: host } }\n');
    const registry = Registry.load([{ path: trusted, trusted: true, credentials: [] }, { path: other, trusted: false, credentials: [] }]);
    expect(registry.problems).toEqual([]);
    const graph = explorerGraph(registry);
    expect(graph.sources.map((s) => s.title)).toEqual(["evil"]);
    expect(graph.pivots.map((p) => p.title)).toEqual(["evil_pivot"]);
  } finally {
    rmSync(trusted, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});
