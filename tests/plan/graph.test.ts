// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 7: the explorer graph. One value holds what the page draws: types with their metadata and columns, the columns,
// the sources and every non-profile pivot, graded, classed and gated.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import { explorerGraph } from "../../src/plan/graph";
import { SYNTH_CATALOGUE, SYNTH_CATALOGUE_STACK } from "../../src/synth/paths";
import { writeExplorerV2Fixture } from "../helpers/explorer-v2-fixture";
import { sampleRegistry } from "../helpers/sample-root";
import { V2_GRAPH } from "./v2-graph-literal";

let dir: string;
let fx: Registry;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "graph-"));
  fx = Registry.load([{ path: writeExplorerV2Fixture(join(dir, "fx")), trusted: true, credentials: [] }]);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("the fixture: types with their metadata and columns, pivots graded, classed and gated", () => {
  const g = explorerGraph(fx);
  expect([g.format, g.version, g.notes]).toEqual(["path-graph", 1, []]);
  const ip = g.types.find((t) => t.id === "ip")!;
  expect([ip.title, ip.normalise, ip.stix, ip.tags, ip.columns.length]).toEqual(["IP address", "dotted quad, no leading zeros", ["ipv4-addr"], ["network", "time-sensitive"], 29]);
  const p = (id: string) => g.pivots.find((x) => x.id === id)!;
  expect([p("aws_account_to_domain").evidence, p("aws_account_to_domain").evidence_basis, p("aws_account_to_domain").cost_class, p("aws_account_to_domain").gate]).toEqual(["tool-name", "declared", "free", []]);
  expect([p("ip_to_aws_account").cost_class, p("ip_to_aws_account").gate, p("ip_to_aws_account").weight, p("ip_to_aws_account").unit]).toEqual(["M", ["costly"], 0.5, "USD"]);
  expect([p("email_to_actor").gate, p("email_to_actor").evidence, p("email_to_actor").confirmed]).toEqual([["unconfirmed"], "weak", false]);
  expect([p("actor_to_urls").evidence, p("actor_to_urls").inventory, p("actor_to_urls").cost_class]).toEqual(["verified", "actor_kb", "L"]);
  expect(g.sources.find((s) => s.id === "cloud")!.columns).toEqual(["cloud.ec2_ips.account_id", "cloud.ec2_ips.public_ip"]);
  expect(g.sources.find((s) => s.id === "netlog")!.columns.length).toBe(28);
});

test("task 5's hand-written literal equals the builder's output on the fields it holds", () => {
  const g = explorerGraph(fx);
  expect(g.types).toEqual(V2_GRAPH.types);
  expect(g.columns).toEqual(V2_GRAPH.columns);
  expect(g.sources).toEqual(V2_GRAPH.sources);
  expect(g.notes).toEqual(V2_GRAPH.notes);
  const strip = (x: { title: string; hash: string }): Record<string, unknown> => { const { title: _t, hash: _h, ...rest } = x; return rest; };
  expect(g.pivots.map(strip)).toEqual(V2_GRAPH.pivots.map(strip));
  expect(g.pivots.every((x) => /^[0-9a-f]{64}$/.test(x.hash))).toBe(true);
});

test("profile pivots are not in the graph", () => {
  const stack = Registry.load([{ path: SYNTH_CATALOGUE_STACK, trusted: true, credentials: [] }]);
  const profiles = stack.pivots().filter((p) => p.profile === true).map((p) => p.id);
  expect(profiles.length).toBeGreaterThan(0);
  const ids = explorerGraph(stack).pivots.map((p) => p.id);
  for (const id of profiles) expect(ids).not.toContain(id);
  expect(ids.length).toBe(stack.pivots().length - profiles.length);
});

test("the three shipped catalogues build: every pivot graded, no notes, and the stack's types carry their metadata", () => {
  const roots = [sampleRegistry(dir).registry, Registry.load([{ path: SYNTH_CATALOGUE, trusted: true, credentials: [] }]), Registry.load([{ path: SYNTH_CATALOGUE_STACK, trusted: true, credentials: [] }])];
  roots.forEach((r, i) => {
    const g = explorerGraph(r);
    expect([i, g.notes]).toEqual([i, []]);
    expect(g.pivots.length).toBeGreaterThan(0);
    for (const p of g.pivots) expect([p.id, ["verified", "api-model", "tool-name", "weak"].includes(p.evidence), p.in_columns.length > 0 || p.out_columns.length >= 0]).toEqual([p.id, true, true]);
    expect(g.types.map((t) => t.id)).toEqual(r.types().map((t) => t.id).sort());
    if (i === 2) for (const t of g.types) expect([t.id, t.normalise !== "", t.tags.length > 0]).toEqual([t.id, true, true]);
  });
});

test("an untrusted root's column meanings are withheld (types come only from trusted roots); tags, stix, ids and titles are shown", () => {
  const full = writeExplorerV2Fixture(join(dir, "fx-split"));
  const trustedRoot = join(dir, "split-trusted");
  const untrustedRoot = join(dir, "split-untrusted");
  mkdirSync(join(untrustedRoot, "sources"), { recursive: true });
  mkdirSync(trustedRoot, { recursive: true });
  cpSync(join(full, "types.yaml"), join(trustedRoot, "types.yaml"));
  cpSync(join(full, "sources", "dnsdb"), join(untrustedRoot, "sources", "dnsdb"), { recursive: true });
  const r = Registry.load([{ path: trustedRoot, trusted: true, credentials: [] }, { path: untrustedRoot, trusted: false, credentials: [] }]);
  expect(r.problems).toEqual([]);
  const g = explorerGraph(r);
  const ip = g.types.find((t) => t.id === "ip")!;
  expect([ip.normalise, ip.title, ip.stix, ip.tags]).toEqual(["dotted quad, no leading zeros", "IP address", ["ipv4-addr"], ["network", "time-sensitive"]]);
  expect(g.columns.map((c) => [c.key, c.meaning])).toEqual([["dnsdb.account_domains.account_id", ""], ["dnsdb.account_domains.domain", ""]]);
  expect(explorerGraph(fx).columns.every((c) => c.meaning !== "")).toBe(true);
});

test("determinism: the pivot files loaded in reverse order give the same bytes", () => {
  const rev = Registry.load([{ path: writeExplorerV2Fixture(join(dir, "fx-rev"), { reverse: true }), trusted: true, credentials: [] }]);
  expect(JSON.stringify(explorerGraph(rev))).toBe(JSON.stringify(explorerGraph(fx)));
});
