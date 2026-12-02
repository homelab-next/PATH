// SPDX-License-Identifier: Apache-2.0
// Slice 24, Task 1: the `evidence` parameter. Recorded only when true and only with org (so every old build records the params it did before); anything
// else, and every other spelling of "true", is refused with a sentence before anything is made.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, SynthRefused } from "../../../src/synth/build";
import { checkParams, TINY_PARAMS } from "../../../src/synth/params";

const NEEDS_ORG = "evidence needs org: the modelled sessions, artifacts and exhibits belong to the org's people (org: true)";

test("evidence with org is kept, recorded after org, variants and insider", () => {
  expect(checkParams({ layout: "stack", org: true, evidence: true } as never)).toMatchObject({ layout: "stack", org: true, evidence: true });
  const p = checkParams({ layout: "stack", org: true, variants: 2, insider: true, evidence: true } as never) as unknown as Record<string, unknown>;
  expect(Object.keys(p).slice(-4)).toEqual(["org", "variants", "insider", "evidence"]);
});

test("evidence false or absent leaves no key, so every old build records the params it did before", () => {
  for (const given of [{ layout: "stack", org: true }, { layout: "stack", org: true, evidence: false }, { layout: "stack", org: true, insider: true, evidence: false }, { layout: "stack" }, {}]) {
    expect(Object.keys(checkParams(given as never) as object)).not.toContain("evidence");
  }
  expect(checkParams({ layout: "stack", org: true, evidence: false } as never)).toEqual(checkParams({ layout: "stack", org: true }));
});

test("evidence without org, with the generic layout, or not a boolean is refused with a sentence", () => {
  expect(checkParams({ layout: "stack", evidence: true } as never)).toBe(NEEDS_ORG);
  expect(checkParams({ evidence: true } as never)).toBe(NEEDS_ORG);
  expect(checkParams({ layout: "generic", org: true, evidence: true } as never)).toBe('org needs the stack layout (layout: "stack"); the generic layout has no org chart');
  for (const bad of ["yes", "true", 1, 0, null, [], {}]) {
    expect(checkParams({ layout: "stack", org: true, evidence: bad } as never)).toBe(`evidence must be true or false, not ${JSON.stringify(bad)}`);
  }
});

test("evidence together with insider is allowed, evidence alone with org is allowed, and neither needs the other", () => {
  expect(typeof checkParams({ layout: "stack", org: true, evidence: true } as never)).toBe("object");
  expect(typeof checkParams({ layout: "stack", org: true, insider: true, evidence: true } as never)).toBe("object");
});

test("a build with evidence but no org, or on the generic layout, is refused and writes nothing", () => {
  const base = mkdtempSync(join(tmpdir(), "pivot-evidence-params-"));
  try {
    for (const given of [{ ...TINY_PARAMS, layout: "stack", evidence: true }, { ...TINY_PARAMS, evidence: true }]) {
      const dir = join(base, "x");
      expect(() => buildSynth(dir, given as never)).toThrow(SynthRefused);
      expect(existsSync(dir)).toBe(false);
    }
  } finally { rmSync(base, { recursive: true, force: true }); }
});
