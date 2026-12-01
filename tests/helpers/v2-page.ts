// SPDX-License-Identifier: Apache-2.0
// What the explorer page's view tests share: the R18 fixture's registry, its explorer graph, the explorer's answer for the screenshot's
// scenario (starts ip, email, file_hash; goals domain, url, aws_account, actor, retail_customer), and a store filled with them.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { explore } from "../../src/plan/explore";
import type { ExplorePlan } from "../../src/plan/explore";
import type { ExplorerGraph, NodeRef } from "../../src/plan/explorer-types";
import { explorerGraph } from "../../src/plan/graph";
import type { Api, ExploreRequestV2, GoalRef } from "../../src/web/api";
import { Store, exploreRequestOf } from "../../src/web/store";
import { writeExplorerV2Fixture } from "./explorer-v2-fixture";

export const STARTS: NodeRef[] = ["ip", "email", "file_hash"].map((type) => ({ kind: "type", type }));
export const GOALS: GoalRef[] = ["domain", "url", "aws_account", "actor", "retail_customer"].map((type) => ({ kind: "type", type }));

export interface V2Page { dir: string; registry: Registry; graph: ExplorerGraph; observables: Observables; close(): void }
export function v2Page(): V2Page {
  const dir = mkdtempSync(join(tmpdir(), "v2page-"));
  const registry = Registry.load([{ path: writeExplorerV2Fixture(join(dir, "fx")), trusted: true, credentials: [] }]);
  return { dir, registry, graph: explorerGraph(registry), observables: new Observables(registry.types()), close: () => rmSync(dir, { recursive: true, force: true }) };
}

/** The explorer's answer for a request, as the service would send it. */
export function answerOf(p: V2Page, req: ExploreRequestV2): ExplorePlan {
  return JSON.parse(JSON.stringify(explore(p.registry, p.observables, req as never))) as ExplorePlan;
}

/** A store holding the graph; with `asked`, the screenshot's refs and the explorer's answer for them. */
export function v2Store(p: V2Page, asked = false): Store {
  const store = new Store();
  store.update({ xgraph: p.graph });
  if (asked) {
    store.update({ refs: { starts: STARTS, goals: GOALS } });
    store.update({ found: answerOf(p, exploreRequestOf(store.state)) });
  }
  return store;
}

/** An api whose explorer is the real planner over the fixture; run, render and follow throw if ever called. */
export function v2Api(p: V2Page, over: Partial<Api> = {}): Api & { calls: { name: string; args: unknown }[] } {
  const calls: { name: string; args: unknown }[] = [];
  const no = (what: string) => async (): Promise<never> => { throw new Error(`the page called ${what}`); };
  const base: Api = {
    health: async () => ({ ok: true, version: "0.10.0", run_enabled: false, goals_enabled: false, problems: 0 }),
    catalogue: no("catalogue"), recognise: no("recognise"), routes: no("routes"), explore: no("explore"), planGoals: no("planGoals"),
    graph: async () => p.graph,
    exploreV2: async (req) => answerOf(p, req),
    render: no("render"), run: no("run"), setToken: () => {},
  };
  const api = { ...base, ...over } as Record<string, unknown>;
  for (const name of Object.keys(api)) {
    const f = api[name] as (...a: unknown[]) => unknown;
    api[name] = (...args: unknown[]) => { calls.push({ name, args: args[0] }); return f(...args); };
  }
  return Object.assign(api as unknown as Api, { calls });
}
