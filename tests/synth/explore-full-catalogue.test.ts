// SPDX-License-Identifier: Apache-2.0
// Catalogue completeness (slice 25), part c: the explorer page's config takes several roots, so the stack catalogue, the org overlay and the
// insider overlay folders can be loaded together as the page's catalogue. The roots merge (no file clashes), /v1/graph carries the overlays'
// types and pivots, and the explorer routes from an address to an entitlement or a unit and from an account to file activity and a badge.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { explore } from "../../src/plan/explore";
import { startService } from "../../src/service/app";
import { loadConfig } from "../../src/service/config";
import type { PivotConfig } from "../../src/service/config";
import { SYNTH_CATALOGUE_STACK, SYNTH_CATALOGUE_STACK_ORG, SYNTH_CATALOGUE_STACK_ORG_INSIDER } from "../../src/synth/paths";

const FOLDERS = [SYNTH_CATALOGUE_STACK, SYNTH_CATALOGUE_STACK_ORG, SYNTH_CATALOGUE_STACK_ORG_INSIDER];
const ROOTS = FOLDERS.map((path) => ({ path, trusted: true, credentials: [] as string[] }));
const TOKEN = "p".repeat(40);
const window = { from: "2026-10-01T00:00:00.000Z", to: "2026-10-05T00:00:00.000Z" };

let dir: string;
let service: ReturnType<typeof startService>;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "path-full-catalogue-"));
  const base = loadConfig({ env: {}, home: join(dir, "home") });
  const config: PivotConfig = {
    ...base, data_dir: join(dir, "data-dir"), roots: ROOTS,
    server: { ...base.server, port: 0, tokens: [{ name: "planner", env: "PIVOT_TOKEN_PLANNER", run: false }] },
    run: { ...base.run, enabled: false },
  };
  service = startService(config, { env: { PIVOT_TOKEN_PLANNER: TOKEN } });
});
afterAll(async () => { await service.stop(); rmSync(dir, { recursive: true, force: true }); });

const call = async (path: string, body?: unknown): Promise<any> => {
  const res = await fetch(`${service.url}${path}`, {
    method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return res.json();
};

test("three roots of one config load and merge with no problem: every type and pivot of the three folders is there once", () => {
  const registry = Registry.load(ROOTS);
  expect(registry.problems).toEqual([]);
  const alone = FOLDERS.map((path) => Registry.load([{ path, trusted: true, credentials: [] }]));
  const ids = (xs: { id: string }[]): string[] => xs.map((x) => x.id);
  expect(ids(registry.types()).length).toBe(new Set(ids(registry.types())).size);
  for (const r of alone) {
    for (const t of ids(r.types())) expect(ids(registry.types())).toContain(t);
    for (const p of ids(r.pivots())) expect(ids(registry.pivots())).toContain(p);
  }
  expect(ids(registry.types())).toEqual(expect.arrayContaining(["address", "account", "unit", "ticket", "entitlement", "team", "badge", "share"]));
});

test("/v1/graph over the three roots carries the overlays' types, sources and pivots", async () => {
  const g = await call("/v1/graph");
  expect(g.ok).toBe(true);
  expect(g.types.map((t: { id: string }) => t.id)).toEqual(expect.arrayContaining(["entitlement", "team", "badge", "share", "unit", "ticket"]));
  expect(g.sources.map((s: { id: string }) => s.id)).toEqual(expect.arrayContaining(["org-hr", "entitlements", "helpdesk", "org-assets", "badge", "file-audit", "data-inventory", "person-data"]));
  expect(g.pivots.map((p: { id: string }) => p.id)).toEqual(expect.arrayContaining(["entitlement_to_accounts", "unit_to_people", "account_to_file_activity", "account_to_badge_days", "account_to_badges", "badge_to_accounts"]));
});

test("/v1/explore routes an address to an entitlement and to a unit, and an account to file activity and to a badge", async () => {
  const body = (start: string, goal: unknown): unknown => ({ starts: [{ type: start }], goals: [goal], window, filters: {}, limits: { max_hops: 6 } });
  const route = async (start: string, goal: unknown): Promise<string[]> => {
    const a = await call("/v1/explore", body(start, goal));
    expect(a.ok).toBe(true);
    expect(a.goals[0].routes.length).toBeGreaterThan(0);
    return a.goals[0].routes[0].split(">");
  };
  expect((await route("address", { kind: "type", type: "entitlement" })).at(-1)).toBe("account_to_entitlements");
  expect((await route("address", { kind: "type", type: "unit" })).at(-1)).toBe("host_to_unit");
  expect(await route("account", { kind: "type", type: "share" })).toEqual(["account_to_shares"]);
  expect(await route("account", { kind: "column", column: "file-audit.file_access.host" })).toEqual(["account_to_file_activity"]);
  expect(await route("account", { kind: "type", type: "badge" })).toEqual(["account_to_badges"]);
});

test("the same routes through the planner directly, so the page and the library agree", () => {
  const registry = Registry.load(ROOTS);
  const observables = new Observables(registry.types());
  for (const [start, goal] of [["address", "entitlement"], ["address", "unit"], ["account", "badge"], ["account", "share"]] as const) {
    const plan = explore(registry, observables, { starts: [{ type: start }], goals: [{ kind: "type", type: goal }], window, limits: { max_hops: 6 } });
    expect({ pair: `${start}->${goal}`, routes: plan.routes.length > 0 }).toEqual({ pair: `${start}->${goal}`, routes: true });
  }
});
