// SPDX-License-Identifier: Apache-2.0
// Slice 22, Task 1: the `org` and `variants` parameters.
import { expect, test } from "bun:test";
import { checkParams, DEFAULT_PARAMS, VARIANT_LIMITS } from "../../src/synth/params";

test("org is kept only when set, with the stack layout; variants only with org", () => {
  expect(checkParams({ layout: "stack", org: true })).toEqual({ ...DEFAULT_PARAMS, layout: "stack", org: true });
  expect(checkParams({ layout: "stack", org: true, variants: 3 })).toEqual({ ...DEFAULT_PARAMS, layout: "stack", org: true, variants: 3 });
  expect(checkParams({ layout: "stack", org: false })).toEqual({ ...DEFAULT_PARAMS, layout: "stack" });
  expect(Object.keys(checkParams({ layout: "stack", org: false }) as object)).not.toContain("org");
  expect(VARIANT_LIMITS).toEqual([2, 4]);
});

test("each refusal has its sentence", () => {
  expect(checkParams({ org: true })).toBe('org needs the stack layout (layout: "stack"); the generic layout has no org chart');
  expect(checkParams({ layout: "generic", org: true })).toBe('org needs the stack layout (layout: "stack"); the generic layout has no org chart');
  expect(checkParams({ layout: "stack", variants: 2 })).toBe("variants needs org: it is how many times each storyline is placed in an org build");
  expect(checkParams({ layout: "stack", org: true, variants: 1 })).toBe("variants must be a whole number from 2 to 4, not 1");
  expect(checkParams({ layout: "stack", org: true, variants: 5 })).toBe("variants must be a whole number from 2 to 4, not 5");
  expect(checkParams({ layout: "stack", org: true, variants: 2.5 })).toBe("variants must be a whole number from 2 to 4, not 2.5");
  expect(checkParams({ layout: "stack", org: "yes" } as never)).toBe('org must be true or false, not "yes"');
});

test("the unknown-key sentence is the one it was", () => {
  expect(checkParams({ colour: 1 } as never)).toBe("colour is not a parameter (seed, start, days, users, hosts, sites, volume, scale)");
});
