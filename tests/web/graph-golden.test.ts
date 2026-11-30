// SPDX-License-Identifier: Apache-2.0
// The graph models the workbench imports, pinned before explorer v2: typeGraph, reachGraph and layoutGraph. The literals were
// computed on unmodified v0.7.0 code (7d87f48); no later change edits them.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical } from "../../src/base/canonical";
import type { Json } from "../../src/base/canonical";
import { sha256Hex } from "../../src/base/hash";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { catalogueOf } from "../../src/catalogue/views";
import type { Catalogue } from "../../src/catalogue/views";
import { explore } from "../../src/plan/explore";
import { layoutGraph } from "../../src/web/graphlayout";
import { reachGraph, typeGraph } from "../../src/web/typegraph";
import { writeExplorerFixture } from "../helpers/explorer-fixture";

const pin = (x: unknown): string => sha256Hex(canonical(JSON.parse(JSON.stringify(x)) as Json));
let dir: string;
let registry: Registry;
let catalogue: Catalogue;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "graph-golden-"));
  registry = Registry.load([{ path: writeExplorerFixture(join(dir, "fx")), trusted: true, credentials: [] }]);
  expect(registry.problems).toEqual([]);
  catalogue = catalogueOf(registry);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("typeGraph, reachGraph and layoutGraph keep their bytes", () => {
  const name = { kind: "type", type: "name" } as const;
  const account = { kind: "type", type: "account" } as const;
  const plan = explore(registry, new Observables(registry.types()), { starts: [{ type: "host" }], goals: [name], window: { from: null, to: null } });
  const route = plan.routes[0]!;
  const tg = typeGraph(catalogue, [{ type: "address", value: "192.0.2.10" }], [account, name], null);
  const rg = reachGraph(catalogue, [{ type: "host" }], [name], route, plan.reached);
  const got = {
    typeGraph: pin(tg),
    reachGraph: pin(rg),
    reachGraphNoRoute: pin(reachGraph(catalogue, [{ type: "address" }], [account], null, [{ type: "address" }])),
    layoutWide: pin(layoutGraph(tg, { dir: "wide", types: null, focus: null })),
    layoutTall: pin(layoutGraph(rg, { dir: "tall", types: null, focus: null })),
    layoutFocus: pin(layoutGraph(rg, { dir: "wide", types: new Set(["host", "account", "email", "name"]), focus: "account" })),
  };
  expect(got).toEqual(PINS);
});

const PINS = {
  typeGraph: "f9788128691ef8f3b6bafc2a88761dd85597e9c9b012bcafa627ff51d8ecd02d",
  reachGraph: "9e1d9ce3d23f39e2babc7c32f518df441b385b521869ac2363a9f3a601fcd68c",
  reachGraphNoRoute: "f4e91c2b493965bea5c5fd483e87e86254949ba36716c5a59cb47ca70be22120",
  layoutWide: "ac1eb3a61d1855ce66aff64bc8eb38350e3ed130aef59274024a3d0fcde3d9b1",
  layoutTall: "d93299ac3183c5806e5c42908cfaffe9c81820bb6a0b13d58bda837cbf08f86d",
  layoutFocus: "2abdba1cf5d107059c6ed56a8ce6822c70fa04323d2e7843ac24987e0c37f5a2",
};
