// SPDX-License-Identifier: Apache-2.0
// The ground truth of a placed storyline: rendered, bounded, and read back only when it is one.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonical, type Json } from "../../src/base/canonical";
import { makeCompany } from "../../src/synth/company";
import { TINY_PARAMS } from "../../src/synth/params";
import { parseStoryline, placeStorylines } from "../../src/synth/storyline";
import { GROUND_TRUTH_FORMAT, LIKELIHOOD_TERMS, readGroundTruth, TRUTH_LIMITS, type GroundTruth } from "../../src/synth/truth";

const FIXTURES = join(import.meta.dir, "fixtures");
const list = ["fixture-device", "fixture-spray"].map((f) => parseStoryline(readFileSync(join(FIXTURES, `${f}.yaml`), "utf8")));
const company = makeCompany(TINY_PARAMS);
const { placed } = placeStorylines(list, company);
const bytes = (x: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(x));

test("the truth is rendered: no {{ is left in it, its task window holds every event, and its events count the rows", () => {
  expect(placed.length).toBe(2);
  for (const p of placed) {
    const t = p.truth;
    expect(JSON.stringify(t)).not.toContain("{{");
    expect(t.format).toBe(GROUND_TRUTH_FORMAT);
    expect(t.storyline).toBe(p.storyline.id);
    expect(t.task.storyline).toBe(p.storyline.id);
    expect(t.title).toBe(p.storyline.title);
    expect(t.malicious).toBe(p.storyline.malicious);
    expect(t.seed).toBe(TINY_PARAMS.seed);
    expect(t.task.case_type).toBe(p.storyline.case_type);
    expect(t.task.question).toContain(t.task.starting[0]!.value);
    const from = Date.parse(t.task.window.from!), to = Date.parse(t.task.window.to!);
    expect(from % 86_400_000).toBe(0);
    expect(to % 86_400_000).toBe(0);
    let total = 0;
    for (const [table, rows] of p.rows) {
      const e = t.events.find((x) => x.table === table)!;
      expect(e.rows).toBe(rows.length);
      total += rows.length;
      const times = rows.map((r) => r.ts as string).sort();
      expect([e.first, e.last]).toEqual([times[0]!, times[times.length - 1]!]);
      for (const ts of times) {
        expect(Date.parse(ts)).toBeGreaterThanOrEqual(from);
        expect(Date.parse(ts)).toBeLessThan(to);
      }
    }
    expect(t.events.reduce((s, e) => s + e.rows, 0)).toBe(total);
    expect(t.events.map((e) => e.table)).toEqual([...t.events.map((e) => e.table)].sort());
  }
  const spray = placed.find((p) => p.storyline.id === "fixture-spray")!.truth;
  expect(spray.events).toEqual([
    { table: "process_start", rows: 1, first: spray.events[0]!.first, last: spray.events[0]!.first },
    { table: "signins", rows: 6, first: spray.events[1]!.first, last: spray.events[1]!.last },
  ]);
  // One day either side of the storyline's own day.
  const day = Date.parse(spray.events[1]!.first.slice(0, 10));
  expect(spray.task.window).toEqual({ from: new Date(day - 86_400_000).toISOString(), to: new Date(day + 2 * 86_400_000).toISOString() });
  expect(spray.findings[0]).toEqual({ claim: `${spray.task.starting[0]!.value} made failed sign-ins to many accounts in a few minutes`, likelihood: "almost certain", confidence: "high" });
  expect(spray.task.seed_route).toEqual(["address_to_asset"]);
  expect(spray.task.want).toBe("account");
});

test("the truth round-trips through readGroundTruth, and a truth with a thirteenth finding or an unknown term is not one", () => {
  for (const p of placed) expect(readGroundTruth(bytes(p.truth))).toEqual(p.truth);
  const t: GroundTruth = placed[1]!.truth;
  const f = t.findings[0]!;
  expect(readGroundTruth(bytes({ ...t, findings: Array.from({ length: TRUTH_LIMITS.findings + 1 }, () => f) }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, findings: Array.from({ length: TRUTH_LIMITS.findings }, () => f) }))).not.toBeNull();
  expect(readGroundTruth(bytes({ ...t, findings: [{ ...f, likelihood: "probable" }] }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, findings: [{ ...f, confidence: "total" }] }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, findings: [{ ...f, claim: "x".repeat(TRUTH_LIMITS.claim + 1) }] }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, summary: "x".repeat(TRUTH_LIMITS.summary + 1) }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, format: 2 }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, extra: 1 }))).toBeNull();
  const { task: _task, ...noTask } = t;
  expect(readGroundTruth(bytes(noTask))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, task: { ...t.task, starting: [] } }))).toBeNull();
  expect(readGroundTruth(new TextEncoder().encode("not json"))).toBeNull();
  expect(readGroundTruth(new Uint8Array([0xff, 0xfe]))).toBeNull();
  expect(LIKELIHOOD_TERMS.length).toBe(7);
  // The written form is canonical JSON, and reads back to the same truth.
  expect(readGroundTruth(new TextEncoder().encode(canonical(t as unknown as Json)))).toEqual(t);
});
