// SPDX-License-Identifier: Apache-2.0
// Slice 23, Task 1 (ruling R13): every insider count has a per-table cap and a total cap, tested at the cap and one over; a build over a cap is
// refused before anything is made; the counts are upper bounds the real rows never pass.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, SynthRefused } from "../../../src/synth/build";
import { makeCompany } from "../../../src/synth/company";
import { noiseRows } from "../../../src/synth/noise";
import { DEFAULT_PARAMS, TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { INSIDER_LIMITS, INSIDER_TOTAL_MAX, insiderCapProblem, insiderCounts, insiderRefusal, type InsiderCounts } from "../../../src/synth/insider/limits";
import { INSIDER_TABLES } from "../../../src/synth/insider/tables";

const DEFAULT: SynthParams = { ...DEFAULT_PARAMS, layout: "stack", org: true, insider: true };
const ZERO: InsiderCounts = { badge_events: 0, file_access: 0, data_inventory: 0, exercise_registry: 0 };

test("the caps are the ruling's", () => {
  expect({ ...INSIDER_LIMITS }).toEqual({ badge_events: 40000, file_access: 60000, data_inventory: 200, exercise_registry: 12 });
  expect(INSIDER_TOTAL_MAX).toBe(100_000);
});

for (const k of Object.keys(INSIDER_LIMITS) as (keyof typeof INSIDER_LIMITS)[]) {
  test(`${k}: at the cap is allowed, one over is refused with a sentence naming the table and the cap`, () => {
    expect(insiderCapProblem({ ...ZERO, [k]: INSIDER_LIMITS[k] })).toBeNull();
    const over = insiderCapProblem({ ...ZERO, [k]: INSIDER_LIMITS[k] + 1 });
    expect(over).toContain(k);
    expect(over).toContain(String(INSIDER_LIMITS[k]));
  });
}

test("the total cap: the two big tables at their caps are allowed, one more row anywhere is refused", () => {
  expect(insiderCapProblem({ ...ZERO, badge_events: 40000, file_access: 60000 })).toBeNull();
  const over = insiderCapProblem({ ...ZERO, badge_events: 40000, file_access: 60000, data_inventory: 1 });
  expect(over).toContain("total");
  expect(over).toContain(String(INSIDER_TOTAL_MAX));
  expect(insiderCapProblem({ ...ZERO, badge_events: 40000, file_access: 60000, exercise_registry: 1 })).toContain("total");
});

test("the default insider build is inside every cap, and the registry keeps room for the storylines' own exercises", () => {
  const c = insiderCounts(DEFAULT);
  expect(insiderCapProblem(c)).toBeNull();
  expect(c.exercise_registry).toBeLessThanOrEqual(12);
  expect(c.data_inventory).toBeLessThanOrEqual(200);
  expect(insiderRefusal(DEFAULT)).toBeNull();
});

test("insiderRefusal is null without insider, and a sentence for parameters whose tables would pass a cap", () => {
  expect(insiderRefusal({ ...DEFAULT, insider: undefined } as SynthParams)).toBeNull();
  const big: SynthParams = { ...DEFAULT, users: 2000, days: 90, volume: 0.2 };
  expect(insiderRefusal(big)).toContain("badge_events");
});

test("a build over a cap is refused before anything is made", () => {
  const base = mkdtempSync(join(tmpdir(), "pivot-insider-limits-"));
  try {
    const dir = join(base, "big");
    expect(() => buildSynth(dir, { ...DEFAULT, users: 2000, days: 90, volume: 0.2 })).toThrow(SynthRefused);
    expect(existsSync(dir)).toBe(false);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("the counts are upper bounds: the rows the background draws never pass them (tiny, mid and default)", () => {
  for (const p of [{ ...TINY_PARAMS, layout: "stack", org: true, insider: true }, { ...TINY_PARAMS, days: 12, users: 60, hosts: 40, sites: 3, volume: 0.1, layout: "stack", org: true, insider: true }, DEFAULT] as SynthParams[]) {
    const c = insiderCounts(p);
    const company = makeCompany(p);
    expect(INSIDER_TABLES.length).toBe(4);
    for (const t of INSIDER_TABLES) {
      const rows = Array.from({ length: t.partitioned ? p.days : 1 }, (_, d) => noiseRows(t, d, company)).flat();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThanOrEqual(c[t.name as keyof InsiderCounts]);
    }
  }
});
