// SPDX-License-Identifier: Apache-2.0
// Slice 23, Task 1: the `insider` parameter. It is kept only when set (so the recorded params of every old build are unchanged), it needs `org`
// (hence the stack layout), and anything else is refused with a sentence before anything is made.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, SynthRefused } from "../../../src/synth/build";
import { checkParams, TINY_PARAMS } from "../../../src/synth/params";

test("insider with org is kept, recorded after org and variants", () => {
  expect(checkParams({ layout: "stack", org: true, insider: true } as never)).toMatchObject({ layout: "stack", org: true, insider: true });
  const p = checkParams({ layout: "stack", org: true, variants: 2, insider: true } as never) as unknown as Record<string, unknown>;
  expect(Object.keys(p).slice(-3)).toEqual(["org", "variants", "insider"]);
});

test("insider false or absent leaves no key, so every old build records the params it did before", () => {
  for (const given of [{ layout: "stack", org: true }, { layout: "stack", org: true, insider: false }, { layout: "stack" }, {}]) {
    expect(Object.keys(checkParams(given as never) as object)).not.toContain("insider");
  }
  expect(checkParams({ layout: "stack", org: true, insider: false } as never)).toEqual(checkParams({ layout: "stack", org: true }));
});

test("insider without org, with the generic layout, or not a boolean is refused with a sentence", () => {
  expect(checkParams({ layout: "stack", insider: true } as never)).toBe("insider needs org: the person-level tables are the org's (org: true)");
  expect(checkParams({ insider: true } as never)).toBe("insider needs org: the person-level tables are the org's (org: true)");
  expect(checkParams({ layout: "generic", org: true, insider: true } as never)).toBe('org needs the stack layout (layout: "stack"); the generic layout has no org chart');
  expect(checkParams({ layout: "stack", org: true, insider: "yes" } as never)).toBe('insider must be true or false, not "yes"');
});

test("a build with insider but no org, or on the generic layout, is refused and writes nothing", () => {
  const base = mkdtempSync(join(tmpdir(), "pivot-insider-params-"));
  try {
    for (const given of [{ ...TINY_PARAMS, layout: "stack", insider: true }, { ...TINY_PARAMS, insider: true }]) {
      const dir = join(base, "x");
      expect(() => buildSynth(dir, given as never)).toThrow(SynthRefused);
      expect(existsSync(dir)).toBe(false);
    }
  } finally { rmSync(base, { recursive: true, force: true }); }
});
