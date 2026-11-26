// SPDX-License-Identifier: Apache-2.0
import { cpSync } from "node:fs";
import { join } from "node:path";
import { Registry } from "../../src/catalogue/registry";

const REPO_SAMPLE = join(import.meta.dir, "..", "..", "sample");

/** A copy of the sample's manifests (without data/ and fixture/). */
export function copySample(into: string): void {
  cpSync(REPO_SAMPLE, into, { recursive: true, filter: (p) => !/[\\/]sample[\\/](?:data|fixture)(?:[\\/]|$)/.test(p) });
}

/** The sample as a trusted root in `dir`, registry loaded. */
export function sampleRegistry(dir: string): { root: string; registry: Registry } {
  const root = join(dir, "sample");
  copySample(root);
  return { root, registry: Registry.load([{ path: root, trusted: true, credentials: [] }]) };
}
