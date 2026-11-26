// SPDX-License-Identifier: Apache-2.0
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { ConnectorPool } from "../../src/connectors";
import type { PlanDeps } from "../../src/connectors/deps";
import { Secrets } from "../../src/secrets";
import { makeSampleData } from "../../scripts/make-sample-data";
import { startReputationFixture } from "../../sample/fixture/reputation-server";
import { sampleRegistry } from "./sample-root";

/** The sample in `dir` with its data generated and its reputation fixture on 127.0.0.1 (port 0), wired to a connector pool. */
export function sampleDeps(dir: string): { root: string; registry: Registry; deps: PlanDeps; fixture: { url: string; stop(): void }; close(): void } {
  const { root } = sampleRegistry(dir);
  makeSampleData(join(root, "data"));
  const fixture = startReputationFixture(join(root, "data"), 0);
  const file = join(root, "sources", "reputation.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replace(/location: http:\/\/127\.0\.0\.1:\d+/, `location: ${fixture.url}`));
  const registry = Registry.load([{ path: root, trusted: true, credentials: [] }]);
  const observables = new Observables(registry.types());
  const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
  return { root, registry, deps: { registry, pool, observables }, fixture, close: () => { pool.closeAll(); fixture.stop(); rmSync(join(root, "data"), { recursive: true, force: true }); } };
}
