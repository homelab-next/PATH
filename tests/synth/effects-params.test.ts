// SPDX-License-Identifier: Apache-2.0
// The `effects` option (slice 25): stack only, true or false and nothing else, recorded only when true, with the refusals of its caps; no other option's params move.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, SynthRefused } from "../../src/synth/build";
import { EFFECTS_LIMITS, EFFECTS_MAX_LAKE_BYTES, effectsRefusal } from "../../src/synth/effects/limits";
import { checkParams, DEFAULT_PARAMS, TINY_PARAMS, type SynthParams } from "../../src/synth/params";

const STACK = { layout: "stack" as const };
const check = (given: Record<string, unknown>): SynthParams | string => checkParams(given as never);

test("effects: true on the stack layout is accepted and recorded last", () => {
  const p = check({ ...STACK, effects: true });
  expect(typeof p).toBe("object");
  expect((p as SynthParams).effects).toBe(true);
  expect(Object.keys(p as SynthParams).at(-1)).toBe("effects");
  const all = check({ ...STACK, org: true, variants: 2, insider: true, evidence: true, hardened: true, effects: true }) as SynthParams;
  expect(Object.keys(all).slice(-2)).toEqual(["hardened", "effects"]);
});

test("effects absent, undefined or false is not recorded", () => {
  for (const given of [{ ...STACK }, { ...STACK, effects: undefined }, { ...STACK, effects: false }]) {
    const p = check(given) as SynthParams;
    expect(Object.keys(p)).not.toContain("effects");
  }
  expect(check({ ...STACK, effects: false })).toEqual(check({ ...STACK }));
});

test("effects must be exactly true or false", () => {
  for (const bad of ["true", "false", 1, 0, null, "yes", [], {}, [true]]) {
    expect(check({ ...STACK, effects: bad })).toBe(`effects must be true or false, not ${typeof bad === "number" ? String(bad) : JSON.stringify(bad)}`);
  }
});

test("effects needs the stack layout, named in the sentence, for true only", () => {
  expect(check({ effects: true })).toBe('effects needs the stack layout (layout: "stack"); the effect table and the response_actions table are the stack\'s');
  expect(check({ layout: "generic", effects: true })).toBe('effects needs the stack layout (layout: "stack"); the effect table and the response_actions table are the stack\'s');
  const p = check({ effects: false }) as SynthParams;
  expect(Object.keys(p)).not.toContain("effects");
});

test("every other option's params are unchanged by the new key", () => {
  expect(check({})).toEqual(DEFAULT_PARAMS);
  const org = check({ ...STACK, org: true, variants: 3, insider: true }) as SynthParams;
  expect(Object.keys(org)).toEqual(["seed", "start", "days", "users", "hosts", "sites", "volume", "scale", "layout", "org", "variants", "insider"]);
  expect((check({ ...STACK, hardened: true }) as SynthParams).hardened).toBe(true);
});

test("a refused effects build writes nothing", () => {
  const base = mkdtempSync(join(tmpdir(), "pivot-effects-params-"));
  try {
    const dir = join(base, "out");
    expect(() => buildSynth(dir, { ...TINY_PARAMS, effects: true } as never)).toThrow(SynthRefused);
    expect(existsSync(dir)).toBe(false);
    expect(() => buildSynth(dir, { ...TINY_PARAMS, layout: "stack", effects: "true" } as never)).toThrow(/effects must be true or false, not "true"/);
    expect(existsSync(dir)).toBe(false);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("the lake-size cap: a build projected at the cap passes, one byte over is refused with a sentence naming the doubled disk", () => {
  const p = check({ ...STACK, effects: true }) as SynthParams;
  expect(effectsRefusal(p, EFFECTS_MAX_LAKE_BYTES)).toBeNull();
  const over = effectsRefusal(p, EFFECTS_MAX_LAKE_BYTES + 1);
  expect(over).toContain("effects");
  expect(over).toContain(String(EFFECTS_MAX_LAKE_BYTES));
  expect(over).toContain("twice");
  expect(effectsRefusal(check({ ...STACK }) as SynthParams, EFFECTS_MAX_LAKE_BYTES * 10)).toBeNull();
  expect(EFFECTS_MAX_LAKE_BYTES).toBe(1_200_000_000);
});

test("the effects caps are the ruled numbers", () => {
  expect(EFFECTS_LIMITS).toEqual({ beats_per_storyline: 8, rows_per_beat: 2000, stops_per_beat: 4, file_bytes: 262144, storylines: 32 });
});

test("effectsRefusal also refuses a SynthParams handed over without the stack layout", () => {
  const p = { ...TINY_PARAMS, effects: true } as SynthParams;
  expect(effectsRefusal(p, 1)).toBe('effects needs the stack layout (layout: "stack")');
});
