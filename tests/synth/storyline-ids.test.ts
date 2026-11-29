// SPDX-License-Identifier: Apache-2.0
// pivot v0.6.2: a storyline's id is never a case type. A case record names its case type, so a storyline id equal to any case
// type (its own or another storyline's) would let a case record name a storyline, and a blind reader could tell the answer.
import { expect, test } from "bun:test";
import { SYNTH_STORYLINES, SYNTH_STORYLINES_STACK } from "../../src/synth/paths";
import { loadStorylines } from "../../src/synth/storyline";

const generic = loadStorylines(SYNTH_STORYLINES);
const stack = loadStorylines(SYNTH_STORYLINES_STACK, "stack");
const caseTypes = new Set([...generic, ...stack].map((s) => s.case_type));

test("no generic or stack storyline id equals a case type any storyline uses", () => {
  expect(generic.length).toBe(9);
  expect(stack.length).toBe(11);
  const clash = [...generic, ...stack].map((s) => s.id).filter((id) => caseTypes.has(id));
  expect(clash).toEqual([]);
});

test("the stack's WAF storyline is waf-burst, of case type web-attack", () => {
  const waf = stack.find((s) => s.id === "waf-burst");
  expect(waf?.case_type).toBe("web-attack");
  expect(stack.some((s) => s.id === "web-attack")).toBe(false);
});
