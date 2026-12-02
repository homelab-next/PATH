// SPDX-License-Identifier: Apache-2.0
// Slice 24, Task 1 (rulings R4, R13): every evidence count has a per-table cap and a total cap, tested at the cap and one over; a build over a cap is refused
// before anything is made; the counts are upper bounds the real rows never pass.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, SynthRefused } from "../../../src/synth/build";
import { makeCompany } from "../../../src/synth/company";
import { DEFAULT_PARAMS, TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { BACKGROUND_EXHIBIT_HOSTS, COPIES_PER_EXHIBIT, EVIDENCE_LIMITS, EVIDENCE_TOTAL_MAX, EXHIBITS_PER_HOST_MAX, evidenceCapProblem, evidenceCounts, evidenceRefusal, STORY_EXHIBIT_ROWS, type EvidenceCounts } from "../../../src/synth/evidence/limits";
import { EVIDENCE_TABLES } from "../../../src/synth/evidence/tables";
import { evidenceNoise } from "../../../src/synth/evidence/noise";

const DEFAULT: SynthParams = { ...DEFAULT_PARAMS, layout: "stack", org: true, evidence: true };
const ZERO: EvidenceCounts = { remote_sessions: 0, host_artifacts: 0, exhibits: 0 };

test("the caps are the ruling's", () => {
  expect({ ...EVIDENCE_LIMITS }).toEqual({ remote_sessions: 40000, host_artifacts: 20000, exhibits: 64 });
  expect(EVIDENCE_TOTAL_MAX).toBe(50_000);
  expect(COPIES_PER_EXHIBIT).toBe(2);
  expect(EXHIBITS_PER_HOST_MAX).toBe(2);
});

for (const k of Object.keys(EVIDENCE_LIMITS) as (keyof typeof EVIDENCE_LIMITS)[]) {
  test(`${k}: at the cap is allowed (alone), one over is refused with a sentence naming the table and the cap`, () => {
    expect(EVIDENCE_LIMITS[k]).toBeGreaterThan(0);
    expect(evidenceCapProblem({ ...ZERO, [k]: EVIDENCE_LIMITS[k] })).toBeNull();
    const over = evidenceCapProblem({ ...ZERO, [k]: EVIDENCE_LIMITS[k] + 1 });
    expect(over).toContain(k);
    expect(over).toContain(String(EVIDENCE_LIMITS[k]));
  });
}

test("the total cap: at it is allowed, one more row anywhere is refused", () => {
  expect(evidenceCapProblem({ remote_sessions: 40000, host_artifacts: 9936, exhibits: 64 })).toBeNull();
  const more = evidenceCapProblem({ remote_sessions: 40000, host_artifacts: 9937, exhibits: 64 });
  expect(more).toContain("total");
  expect(more).toContain(String(EVIDENCE_TOTAL_MAX));
  expect(evidenceCapProblem({ remote_sessions: 40000, host_artifacts: 9936, exhibits: 65 })).toContain("exhibits");
});

test("the default evidence build is inside every cap, and the exhibit table keeps room for the storylines' own rows", () => {
  const c = evidenceCounts(DEFAULT);
  expect(evidenceCapProblem(c)).toBeNull();
  expect(c.exhibits).toBeGreaterThan(0);
  expect(c.exhibits).toBeLessThanOrEqual(EVIDENCE_LIMITS.exhibits);
  expect(BACKGROUND_EXHIBIT_HOSTS(DEFAULT) * EXHIBITS_PER_HOST_MAX * COPIES_PER_EXHIBIT + STORY_EXHIBIT_ROWS).toBeLessThanOrEqual(EVIDENCE_LIMITS.exhibits);
  expect(evidenceRefusal(DEFAULT)).toBeNull();
});

test("evidenceRefusal is null without evidence, and a sentence for parameters whose tables would pass a cap", () => {
  expect(evidenceRefusal({ ...DEFAULT, evidence: undefined } as SynthParams)).toBeNull();
  expect(evidenceRefusal({ ...DEFAULT, users: 2000, hosts: 3000, days: 90, volume: 4 })).toMatch(/remote_sessions|host_artifacts|total/);
});

test("a build over a cap is refused before anything is made", () => {
  const base = mkdtempSync(join(tmpdir(), "pivot-evidence-limits-"));
  try {
    const dir = join(base, "big");
    expect(() => buildSynth(dir, { ...DEFAULT, users: 2000, hosts: 3000, days: 90, volume: 4 })).toThrow(SynthRefused);
    expect(existsSync(dir)).toBe(false);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("the counts are upper bounds: the rows the background draws never pass them (tiny, mid and default)", () => {
  const seeds = [{ ...TINY_PARAMS, seed: 7 }, { ...TINY_PARAMS, seed: 7, days: 12, users: 60, hosts: 40, sites: 3, volume: 4 }, { ...DEFAULT, seed: 7, volume: 3 }];
  for (const p of [{ ...TINY_PARAMS, layout: "stack", org: true, evidence: true }, { ...TINY_PARAMS, days: 12, users: 60, hosts: 40, sites: 3, volume: 0.1, layout: "stack", org: true, evidence: true }, DEFAULT, ...seeds.map((x) => ({ ...x, layout: "stack", org: true, evidence: true }))] as SynthParams[]) {
    const c = evidenceCounts(p);
    const company = makeCompany(p);
    expect(EVIDENCE_TABLES.length).toBe(3);
    for (const t of EVIDENCE_TABLES) {
      const rows = Array.from({ length: t.partitioned ? p.days : 1 }, (_, d) => evidenceNoise(t, d, company)).flat();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThanOrEqual(c[t.name as keyof EvidenceCounts]);
    }
  }
});
