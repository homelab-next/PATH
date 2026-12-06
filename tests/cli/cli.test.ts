// SPDX-License-Identifier: Apache-2.0
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeSampleData } from "../../scripts/make-sample-data";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { explore } from "../../src/plan/explore";
import type { ExploreInput } from "../../src/plan/explore";
import { planRoutes } from "../../src/plan/search";
import { cleanEnv } from "../helpers/clean-env";
import { writeExplorerFixture } from "../helpers/explorer-fixture";
import { copySample } from "../helpers/sample-root";

const REPO = join(import.meta.dir, "../..");
let dir: string;

/** A home whose config points at a copy of the sample in this test's folder, with run on or off. */
function makeHome(name: string, run: boolean, extra = ""): string {
  const home = join(dir, name);
  const sample = join(home, "sample");
  copySample(sample);
  makeSampleData(join(sample, "data"));
  mkdirSync(join(home, ".config", "pivot"), { recursive: true });
  writeFileSync(
    join(home, ".config", "pivot", "config.yaml"),
    `data_dir: ${join(home, "data")}\nroots:\n  - path: ${sample}\n    trusted: true\nrun:\n  enabled: ${run}\n${extra}`,
  );
  return home;
}

function pivot(home: string, ...args: string[]): { code: number; out: string; err: string } {
  const r = Bun.spawnSync(["bun", "run", "src/cli/pivot.ts", ...args], { cwd: REPO, env: cleanEnv(home), stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode ?? -1, out: r.stdout.toString(), err: r.stderr.toString() };
}

beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "cli-")); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

test("catalogue prints the sample's catalogue", () => {
  const home = makeHome("catalogue", false);
  const r = pivot(home, "catalogue");
  expect(r.code).toBe(0);
  const out = JSON.parse(r.out);
  expect(out.adapters).toHaveLength(7);
  const check = pivot(home, "check");
  expect(check.code).toBe(0);
  expect(JSON.parse(check.out)).toMatchObject({ ok: true, problems: [], warnings: [] });
});
test("catalogue --json prints the snapshot, takes a date, and exits 3 when a manifest was refused", () => {
  const home = makeHome("snapshot", false);
  const r = pivot(home, "catalogue", "--json", "--date", "2026-01-31");
  expect(r.code).toBe(0);
  const doc = JSON.parse(r.out);
  expect(doc).toMatchObject({ schema: "library-catalogue/1", library: "path", taken: "2026-01-31" });
  expect(r.out).not.toContain(home);
  const bad = pivot(home, "catalogue", "--json", "--date", "soon");
  expect([bad.code, bad.out]).toEqual([2, ""]);
  expect(pivot(home, "catalogue", "--date", "2026-01-31").code).toBe(2);
  writeFileSync(join(home, "sample", "broken.yaml"), "kind: source\nid: broken\n");
  const part = pivot(home, "catalogue", "--json");
  expect(part.code).toBe(3);
  expect(JSON.parse(part.out).items).toEqual(doc.items);
  expect(part.out).not.toContain("broken");
});
test("catalogue --json exits 3 and names an id two items hold", () => {
  const home = makeHome("clash", false);
  writeFileSync(join(home, "sample", "clash.yaml"), "kind: playbook\nid: address_to_asset\ntitle: Same name\ninputs:\n  - { name: address, type: address }\n"
    + "steps:\n  - { id: one, pivot: address_to_asset, from: input.address }\nend: [one]\n");
  const r = pivot(home, "catalogue", "--json");
  expect(r.code).toBe(3);
  expect(r.err).toContain("address_to_asset");
  const ids = JSON.parse(r.out).items.map((i: { id: string }) => i.id);
  expect(ids).not.toContain("address_to_asset");
  expect(ids).toContain("address_to_domains");
});
test("describe --json lists the schemas, commands and words, and reads no configuration", () => {
  const r = pivot(join(dir, "no-such-home"), "describe", "--json", "--config", join(dir, "no-such-config.yaml"));
  expect(r.code).toBe(0);
  const doc = JSON.parse(r.out);
  expect(doc).toMatchObject({ schema: "library-describe/1", contract: 1, library: "path" });
  expect(doc.vocab.kinds).toEqual(["inventory", "pivot", "playbook"]);
  expect(doc.schemas["library-catalogue/1"]).toEqual({ private: true, hash: { field: "content_sha256", without: ["content_sha256", "taken"] } });
  expect(doc.commands.map((c: { name: string }) => c.name)).toEqual(["serve", "catalogue", "describe", "check", "routes", "render", "goals", "run", "follow", "verify"]);
  for (const c of doc.commands as { emits: string | null }[]) if (c.emits !== null) expect(Object.keys(doc.schemas)).toContain(c.emits);
  expect(doc.vocab.run_status.map((s: { word: string }) => s.word)).toEqual(["done", "refused", "failed", "needs_budget"]);
  expect(doc.vocab.action_effect).toEqual(["read-only"]);
});
test("routes takes many starts and goals", () => {
  const r = pivot(makeHome("routes", false), "routes", "--start", "address=192.0.2.10", "--goal", "account", "--goal", "inventory:assets");
  expect(r.code).toBe(0);
  const out = JSON.parse(r.out);
  expect(out.goals).toHaveLength(2);
  expect(out.goals.map((g: { key: string }) => g.key)).toEqual(["type:account", "inventory:assets"]);
  for (const g of out.goals) expect(g.routes.length).toBeGreaterThan(0);
});
test("render exits 1 with the reasons on a wrong value", () => {
  const home = makeHome("render", false);
  const bad = pivot(home, "render", "--pivot", "address_to_asset", "--value", "not-an-address");
  expect(bad.code).toBe(1);
  expect(bad.err).toContain("the value given is not one");
  const good = pivot(home, "render", "--pivot", "address_to_asset", "--value", "192.0.2.10");
  expect(good.code).toBe(0);
  expect(JSON.parse(good.out)).toMatchObject({ ok: true, pivot: "address_to_asset" });
});
test("run is refused with exit 2 unless run.enabled", () => {
  const home = makeHome("off", false);
  for (const args of [["run", "--pivot", "address_to_asset", "--value", "192.0.2.10", "--why", "t"], ["follow", "--start", "address=192.0.2.10", "--goal", "account", "--why", "t"]]) {
    const r = pivot(home, ...args);
    expect(r.code).toBe(2);
    expect(r.err).toContain("run is not enabled");
  }
});
test("with run enabled, run then verify: one line, exit 0", () => {
  const home = makeHome("on", true);
  const r = pivot(home, "run", "--pivot", "address_to_asset", "--value", "192.0.2.10", "--why", "is it ours");
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out)).toMatchObject({ ok: true, status: "done" });
  const v = pivot(home, "verify");
  expect(v.code).toBe(0);
  expect(v.out.trim()).toMatch(/^3 entries, chain intact, head [0-9a-f]{12}$/);
  const f = pivot(home, "follow", "--start", "address=192.0.2.10", "--goal", "inventory:assets", "--why", "triage");
  expect(f.code).toBe(0);
  expect(JSON.parse(f.out).goals[0]).toMatchObject({ key: "inventory:assets", outcome: "answered" });
  expect(pivot(home, "verify").code).toBe(0);
});
test("verify exits 1 on a log edited behind its back", () => {
  const home = makeHome("edited", true);
  expect(pivot(home, "run", "--pivot", "address_to_asset", "--value", "192.0.2.10", "--why", "t").code).toBe(0);
  const db = new Database(join(home, "data", "run-log.sqlite"));
  db.run("DROP TRIGGER entries_no_update");
  db.run("UPDATE entries SET payload = replace(payload, '192.0.2.10', '192.0.2.11') WHERE type = 'query.issued'");
  db.close();
  const v = pivot(home, "verify");
  expect(v.code).toBe(1);
  expect(v.out).not.toContain("chain intact");
  expect(v.out).toContain("entry 2");
});
test("an unknown command or option is exit 2 with usage", () => {
  const home = makeHome("usage", false);
  for (const args of [["frobnicate"], [], ["catalogue", "--nope"], ["render", "--pivot"], ["routes", "--start", "noequals"], ["goals"]]) {
    const r = pivot(home, ...args);
    expect(r.code).toBe(2);
    expect(r.err).toContain("usage:");
  }
});
test("a command reads its configuration from the given HOME", () => {
  const home = makeHome("badkey", false);
  writeFileSync(join(home, ".config", "pivot", "config.yaml"), "bogus_key: 1\n");
  const r = pivot(home, "catalogue");
  expect(r.code).toBe(2);
  expect(r.err).toContain("bogus_key");
});

test("the bin can be executed: a shebang for bun, then the SPDX line, and the file is executable", () => {
  const file = join(REPO, "src", "cli", "pivot.ts");
  const lines = readFileSync(file, "utf8").split("\n");
  expect(lines[0]).toBe("#!/usr/bin/env bun");
  expect(lines[1]).toBe("// SPDX-License-Identifier: Apache-2.0");
  expect(statSync(file).mode & 0o111).not.toBe(0);
  const mode = Bun.spawnSync(["git", "ls-files", "-s", "src/cli/pivot.ts"], { cwd: REPO, stdout: "pipe" }).stdout.toString();
  if (mode !== "") expect(mode).toStartWith("100755");
});

// pivot routes plans from types alone (v0.5.0): the explorer's plan under `explore`.
function makeFixtureHome(name: string): { home: string; root: string } {
  const home = join(dir, name);
  const root = writeExplorerFixture(join(home, "fixture"));
  mkdirSync(join(home, ".config", "pivot"), { recursive: true });
  writeFileSync(join(home, ".config", "pivot", "config.yaml"), `data_dir: ${join(home, "data")}\nroots:\n  - path: ${root}\n    trusted: true\nrun:\n  enabled: false\n`);
  return { home, root };
}
const exploreIn = (root: string, input: Omit<ExploreInput, "window"> & { window?: ExploreInput["window"] }): unknown => {
  const registry = Registry.load([{ path: root, trusted: true, credentials: [] }]);
  return JSON.parse(JSON.stringify(explore(registry, new Observables(registry.types()), { window: { from: null, to: null }, ...input })));
};

test("routes from types alone prints exactly ok and explore", () => {
  const { home, root } = makeFixtureHome("types-only");
  const r = pivot(home, "routes", "--start", "address", "--start", "email", "--goal", "account");
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  const out = JSON.parse(r.out);
  expect(Object.keys(out)).toEqual(["ok", "explore"]);
  expect(out.ok).toBe(true);
  expect(out.explore).toEqual(exploreIn(root, { starts: [{ type: "address" }, { type: "email" }], goals: [{ kind: "type", type: "account" }] }));
  expect(out.explore.starts).toEqual([{ type: "address", values: [] }, { type: "email", values: [] }]);
  expect(out.explore.routes.length).toBeGreaterThan(0);
});
test("routes with values prints today's keys only; with --sort or --max, today's keys and values, then explore", () => {
  const home = makeHome("values-explore", false);
  const args = ["routes", "--start", "address=192.0.2.10", "--goal", "account"];
  expect(Object.keys(JSON.parse(pivot(home, ...args).out))).toEqual(["ok", "goals", "starts", "refused", "caveats"]);
  const withMax = JSON.parse(pivot(home, ...args, "--max", "20").out);
  expect(Object.keys(withMax)).toEqual(["ok", "goals", "starts", "refused", "caveats", "explore"]);
  const today = JSON.parse(pivot(home, ...args, "--sort", "hops").out);
  expect(Object.keys(today)).toEqual(["ok", "goals", "starts", "refused", "caveats", "explore"]);
  const { explore: plan, ...old } = today;
  expect(old.ok).toBe(true);
  const registry = Registry.load([{ path: join(home, "sample"), trusted: true, credentials: [] }]);
  const observables = new Observables(registry.types());
  const window = { from: null, to: null };
  expect(old).toEqual({ ok: true, ...JSON.parse(JSON.stringify(planRoutes(registry, observables, { starts: [{ type: "address", value: "192.0.2.10" }], goals: [{ kind: "type", type: "account" }], window }))) });
  expect(plan).toEqual(JSON.parse(JSON.stringify(explore(registry, observables, { starts: [{ type: "address", value: "192.0.2.10" }], goals: [{ kind: "type", type: "account" }], window }))));
  expect(plan.starts).toEqual([{ type: "address", values: ["192.0.2.10"] }]);
});
test("--sort cost changes only explore's order; --max 1 cuts per goal", () => {
  const { home, root } = makeFixtureHome("sort-max");
  const base = ["routes", "--start", "address", "--start", "email", "--goal", "account", "--goal", "name"];
  const hops = JSON.parse(pivot(home, ...base, "--sort", "hops").out).explore;
  const cost = JSON.parse(pivot(home, ...base, "--sort", "cost").out).explore;
  expect(hops.sort).toBe("hops");
  expect(cost.sort).toBe("cost");
  expect(cost).toEqual(exploreIn(root, { starts: [{ type: "address" }, { type: "email" }], goals: [{ kind: "type", type: "account" }, { kind: "type", type: "name" }], sort: "cost" }));
  expect([...cost.routes.map((x: { id: string }) => x.id)].sort()).toEqual([...hops.routes.map((x: { id: string }) => x.id)].sort());
  const one = JSON.parse(pivot(home, ...base, "--max", "1").out).explore;
  expect(one.limits.max_routes).toBe(1);
  for (const g of one.goals) expect(g.routes.length).toBeLessThanOrEqual(1);
  expect(one.goals.some((g: { routes: string[] }) => g.routes.length === 1)).toBe(true);
  // with values, --sort and --max touch only explore
  const sample = makeHome("sort-max-values", false);
  const v = ["routes", "--start", "address=192.0.2.10", "--goal", "account"];
  const plain = JSON.parse(pivot(sample, ...v, "--sort", "hops").out);
  const sorted = JSON.parse(pivot(sample, ...v, "--sort", "cost", "--max", "1").out);
  const { explore: _a, ...oldPlain } = plain;
  const { explore: e, ...oldSorted } = sorted;
  expect(oldSorted).toEqual(oldPlain);
  expect(e.sort).toBe("cost");
  expect(e.limits.max_routes).toBe(1);
});
test("--sort and --max usage errors exit 2 with the sentences", () => {
  const { home } = makeFixtureHome("sort-usage");
  const bad = pivot(home, "routes", "--start", "address", "--goal", "account", "--sort", "fast");
  expect(bad.code).toBe(2);
  expect(bad.err).toStartWith("--sort takes hops or cost\n");
  const max = pivot(home, "routes", "--start", "address", "--goal", "account", "--max", "x");
  expect(max.code).toBe(2);
  expect(max.err).toStartWith("--max must be a whole number\n");
  const big = pivot(home, "routes", "--start", "address", "--goal", "account", "--max", "21");
  expect(big.code).toBe(1);
  expect(big.err.trim()).toBe("max_routes must be a whole number from 1 to 20");
  // follow keeps its options and still requires values
  for (const args of [["follow", "--start", "address", "--goal", "account", "--why", "t"], ["follow", "--start", "address=192.0.2.10", "--goal", "account", "--why", "t", "--sort", "hops"]]) {
    expect(pivot(home, ...args).code).toBe(2);
  }
});
test("--max-hops over 6: clamped when every start has a value, refused when one has none", () => {
  const sample = makeHome("max-hops", false);
  const ok = pivot(sample, "routes", "--start", "address=192.0.2.10", "--goal", "account", "--max-hops", "9", "--sort", "hops");
  expect(ok.code).toBe(0);
  expect(JSON.parse(ok.out).explore.limits.max_hops).toBe(6);
  const mixed = pivot(sample, "routes", "--start", "address=192.0.2.10", "--start", "account", "--goal", "asset", "--max-hops", "9");
  expect(mixed.code).toBe(1);
  expect(mixed.err.trim()).toBe("max_hops must be a whole number from 1 to 6");
  const mixedOk = JSON.parse(pivot(sample, "routes", "--start", "address=192.0.2.10", "--start", "account", "--goal", "asset", "--max-hops", "3").out);
  expect(Object.keys(mixedOk)).toEqual(["ok", "explore"]);
  expect(mixedOk.explore.limits.max_hops).toBe(3);
  expect(mixedOk.explore.starts).toEqual([{ type: "address", values: ["192.0.2.10"] }, { type: "account", values: [] }]);
});
test("the usage text says --start <type>[=<value>]", () => {
  const r = pivot(makeHome("usage-text", false), "help");
  expect(r.code).toBe(0);
  expect(r.out).toContain("  routes     plan routes from --start <type>[=<value>] to --goal <type> or inventory:<id>\n");
});
