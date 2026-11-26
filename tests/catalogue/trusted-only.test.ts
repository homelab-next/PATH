// SPDX-License-Identifier: Apache-2.0
// The seam the workbench's switch-over relies on: a Registry.load that forgets the option still refuses every trusted-only kind.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PIVOT_TRUSTED_ONLY, Registry, TRUSTED_ONLY_KINDS } from "../../src/catalogue/registry";
import * as lib from "../../src/index";

/** The workbench's list as it stands at the switch-over; pivot's default must hold every one. */
const WORKBENCH_KINDS = [
  "model", "script", "check", "stage", "profile", "rules", "persona", "procedure", "skill", "gate", "playbook", "inventory", "reference", "objective", "framework", "standard", "schema",
];

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "trusted-only-"));
  mkdirSync(join(dir, "free"));
  for (const kind of WORKBENCH_KINDS) writeFileSync(join(dir, "free", `${kind}.yaml`), `kind: ${kind}\nid: a_${kind}\ntitle: A ${kind}\n`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const refusedKinds = (r: Registry): string[] =>
  r.problems.filter((p) => /manifest is accepted only from a trusted root/.test(p.error)).map((p) => p.path.replace(/^.*\//, "").replace(/\.yaml$/, "")).sort();

test("the default list holds every kind the workbench keeps to trusted roots, and is exported by name", () => {
  for (const k of WORKBENCH_KINDS) expect(TRUSTED_ONLY_KINDS).toContain(k);
  for (const k of PIVOT_TRUSTED_ONLY) expect(TRUSTED_ONLY_KINDS).toContain(k);
  expect(lib.TRUSTED_ONLY_KINDS).toBe(TRUSTED_ONLY_KINDS);
});

test("Registry.load with no option refuses every trusted-only kind from an untrusted root", () => {
  const r = Registry.load([{ path: join(dir, "free"), trusted: false, credentials: [] }]);
  expect(refusedKinds(r)).toEqual([...WORKBENCH_KINDS].sort());
  expect(r.manifests()).toEqual([]);
});

test("a narrower list passed as the option cannot let one through: the option only adds kinds", () => {
  const r = Registry.load([{ path: join(dir, "free"), trusted: false, credentials: [] }], { trustedOnlyKinds: ["playbook"] });
  expect(refusedKinds(r)).toEqual([...WORKBENCH_KINDS].sort());
  writeFileSync(join(dir, "free", "extra.yaml"), "kind: extra\nid: an_extra\ntitle: An extra\n");
  try {
    const more = Registry.load([{ path: join(dir, "free"), trusted: false, credentials: [] }], { trustedOnlyKinds: ["extra"] });
    expect(refusedKinds(more)).toContain("extra");
  } finally {
    rmSync(join(dir, "free", "extra.yaml"));
  }
});

test("a trusted root is not refused for the kind (a playbook or inventory here may still fail its own schema)", () => {
  const r = Registry.load([{ path: join(dir, "free"), trusted: true, credentials: [] }]);
  expect(refusedKinds(r)).toEqual([]);
});
