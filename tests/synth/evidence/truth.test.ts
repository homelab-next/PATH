// SPDX-License-Identifier: Apache-2.0
// Slice 24, Task 2: the timeline scorer, the `referral` label field and a truth's `statements`, written BEFORE they exist. CASE must add the same scorer, field, list and
// limits (an equality test there, as for `category`); old truths read as before.
import { expect, test } from "bun:test";
import { PART_FIELDS, PART_LIMITS, PART_SCORERS, REFERRALS, TIMELINE_LIMITS, STATEMENT_LIMITS, partProblem, partsProblem, readGroundTruth, type GroundTruth, type TruthPart } from "../../../src/synth/truth";

const base: GroundTruth = {
  format: 2, storyline: "s", title: "t", malicious: false, seed: 1,
  task: { storyline: "s", case_type: "cybercrime-matter", title: "a", question: "b x", starting: [{ type: "host", value: "x" }], window: { from: "2026-10-01T00:00:00.000Z", to: "2026-10-02T00:00:00.000Z" }, want: "host", seed_route: ["host_to_logons"] },
  summary: "s", entities: [], findings: [{ claim: "c", likelihood: "likely", confidence: "high" }], events: [{ table: "remote_sessions", rows: 1, first: "2026-10-01T00:00:00.000Z", last: "2026-10-01T00:00:00.000Z" }],
  kind: "storyline", parts: [], claims_weight: 60,
};
const enc = (x: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(x));
const at = "2026-10-01T02:05:17.000Z";
const timeline = { id: "timeline", scorer: "timeline", field: "timeline", weight: 20, truth: [{ key: "first-session", at }, { key: "persistence", at: "2026-10-01T02:20:09.000Z" }], skew_ms: 600_000 };

test("the lists and limits are fixed (CASE holds the same ones)", () => {
  expect([...REFERRALS]).toEqual(["refer", "hold", "decline"]);
  expect([...PART_SCORERS]).toEqual(["label", "set", "interval", "metric", "forbid", "cost", "timeline", "calibration"]);
  expect([...PART_FIELDS]).toEqual(["verdict", "entities", "window", "items", "coverage", "disposition", "route", "category", "inquiry", "deconfliction", "notify", "referral", "timeline", "claims", "judgments"]);
  expect({ ...TIMELINE_LIMITS }).toEqual({ items: 64, skew_ms: 3_600_000 });
  expect({ ...STATEMENT_LIMITS }).toEqual({ items: 32, text: 300, id: 32 });
});

const label = { id: "referral", scorer: "label", field: "referral", weight: 20, truth: "refer" };
test("referral: a label with credit and a forbid over its values; a value outside, a bad credit key and a scorer that cannot read it are refused with their sentence", () => {
  expect(partProblem(label, 0)).toBeNull();
  expect(partProblem({ ...label, credit: { hold: 400 } }, 0)).toBeNull();
  expect(partProblem({ id: "f", scorer: "forbid", field: "referral", values: ["decline"] }, 0)).toBeNull();
  for (const v of ["refer", "hold", "decline"]) expect(partProblem({ ...label, truth: v }, 0)).toBeNull();
  expect(partProblem({ ...label, truth: "other" }, 0)).toBe("parts[0]'s truth must be one of refer, hold, decline");
  expect(partProblem({ ...label, truth: "Refer" }, 0)).toBe("parts[0]'s truth must be one of refer, hold, decline");
  expect(partProblem({ ...label, truth: " refer" }, 0)).toBe("parts[0]'s truth must be one of refer, hold, decline");
  expect(partProblem({ ...label, credit: { other: 10 } }, 0)).toBe("parts[0]'s credit must map referral outcomes to whole numbers from 0 to 1000");
  expect(partProblem({ id: "f", scorer: "forbid", field: "referral", values: ["other"] }, 0)).toBe("parts[0]'s values must be referral outcomes (refer, hold, decline)");
  expect(partProblem({ id: "s", scorer: "set", field: "referral", weight: 5, truth: [] }, 0)).toBe("parts[0]: the set scorer does not read referral (it reads entities, items)");
  expect(partProblem({ id: "m", scorer: "metric", field: "referral", weight: 5, truth: 1, tolerance: 0 }, 0)).toMatch(/does not read/);
  const t = { ...base, parts: [label as TruthPart] };
  expect(readGroundTruth(enc(t))).toEqual(t);
  expect(readGroundTruth(enc({ ...base, parts: [{ ...label, truth: "other" }] }))).toBeNull();
});

test("timeline: valid parts pass; every wrong shape is refused with its sentence", () => {
  expect(partProblem(timeline, 0)).toBeNull();
  expect(partProblem({ ...timeline, truth: [] }, 0)).toBeNull();
  expect(partProblem({ ...timeline, skew_ms: 0 }, 0)).toBeNull();
  expect(partProblem({ ...timeline, skew_ms: 3_600_000 }, 0)).toBeNull();
  const skew = "parts[0]'s skew_ms must be a whole number from 0 to 3600000";
  for (const bad of [-1, 3_600_001, 1.5, "600000", null, Number.NaN, Infinity]) expect(partProblem({ ...timeline, skew_ms: bad }, 0), String(bad)).toBe(skew);
  const { skew_ms: _s, ...noSkew } = timeline;
  expect(partProblem(noSkew, 0)).toBe("parts[0] has no skew_ms");
  const { weight: _w, ...noWeight } = timeline;
  expect(partProblem(noWeight, 0)).toBe("parts[0] has no weight");
  expect(partProblem({ ...timeline, weight: 0 }, 0)).toBe("parts[0]'s weight must be a whole number from 1 to 100");
  expect(partProblem({ ...timeline, extra: 1 }, 0)).toBe("parts[0] has an unknown key extra");
  expect(partProblem({ ...timeline, truth: "x" }, 0)).toBe("parts[0]'s truth must be a list of at most 64 items");
  expect(partProblem({ ...timeline, truth: [{ key: "a" }] }, 0)).toBe("parts[0].truth[0] must be { key, at }");
  expect(partProblem({ ...timeline, truth: [{ key: "a", at, more: 1 }] }, 0)).toBe("parts[0].truth[0] must be { key, at }");
  expect(partProblem({ ...timeline, truth: ["a"] }, 0)).toBe("parts[0].truth[0] must be { key, at }");
  expect(partProblem({ ...timeline, truth: [{ key: "", at }] }, 0)).toMatch(/^parts\[0\]\.truth\[0\]'s key must be /);
  expect(partProblem({ ...timeline, truth: [{ key: "x".repeat(201), at }] }, 0)).toMatch(/^parts\[0\]\.truth\[0\]'s key must be /);
  expect(partProblem({ ...timeline, truth: [{ key: "Upper", at }] }, 0)).toMatch(/^parts\[0\]\.truth\[0\]'s key must be /);
  expect(partProblem({ ...timeline, truth: [{ key: " a", at }] }, 0)).toMatch(/^parts\[0\]\.truth\[0\]'s key must be /);
  expect(partProblem({ ...timeline, truth: [{ key: 5, at }] }, 0)).toMatch(/^parts\[0\]\.truth\[0\]'s key must be /);
  const atRule = "parts[0].truth[0]'s at must be an ISO time ending in Z";
  for (const bad of ["not a time", "2026-10-01", " 2026-10-01T02:05:17.000Z", "2026-10-01T02:05:17.000", "2026-13-01T02:05:17.000Z", 1790000000000, null]) expect(partProblem({ ...timeline, truth: [{ key: "a", at: bad }] }, 0), String(bad)).toBe(atRule);
});

test("timeline: keys are unique (also by case and spacing, which are refused as keys), at most 64 items, one more refused; a field it may not read", () => {
  expect(partProblem({ ...timeline, truth: [{ key: "a", at }, { key: "a", at }] }, 0)).toBe("parts[0].truth holds the key a twice");
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, at }));
  expect(partProblem({ ...timeline, truth: many(64) }, 0)).toBeNull();
  expect(partProblem({ ...timeline, truth: many(65) }, 0)).toBe("parts[0]'s truth must be a list of at most 64 items");
  expect(partProblem({ ...timeline, field: "items" }, 0)).toBe("parts[0]: the timeline scorer does not read items (it reads timeline)");
  expect(partProblem({ id: "l", scorer: "label", field: "timeline", weight: 1, truth: "refer" }, 0)).toBe("parts[0]: the label scorer does not read timeline (it reads verdict, route, category, inquiry, deconfliction, notify, referral, claims)");
  expect(partProblem({ id: "f", scorer: "forbid", field: "timeline", values: ["a"] }, 0)).toMatch(/does not read/);
  expect(partsProblem([timeline, { ...timeline }])).toBe("parts[1]'s id timeline is used twice");
  expect(partsProblem([timeline, { ...timeline, id: "t2" }])).toBeNull();
});

test("a truth that holds a timeline is read back; a forged one (bad skew, a repeated key, a lying time) is not", () => {
  const t = { ...base, parts: [timeline as TruthPart] };
  expect(readGroundTruth(enc(t))).toEqual(t);
  expect(readGroundTruth(enc({ ...t, parts: [{ ...timeline, skew_ms: 4_000_000 }] }))).toBeNull();
  expect(readGroundTruth(enc({ ...t, parts: [{ ...timeline, truth: [{ key: "a", at }, { key: "a", at: "2026-10-01T03:00:00.000Z" }] }] }))).toBeNull();
  expect(readGroundTruth(enc({ ...t, parts: [{ ...timeline, truth: [{ key: "a", at: "yesterday" }] }] }))).toBeNull();
});

const stmt = (id: string, contradicts: string | null = null, text = "I was at my desk then.") => ({ id, text, contradicts });
const withStatements = (statements: unknown, parts: unknown[] = [timeline]) => ({ ...base, parts, statements });
test("statements: a list of at most 32, each { id, text, contradicts } with a timeline key or null; absent is the old shape; every wrong shape is not read", () => {
  const ok = withStatements([stmt("s1", "first-session"), stmt("s2", null)]);
  expect(readGroundTruth(enc(ok))).toEqual(ok as unknown as GroundTruth);
  expect(readGroundTruth(enc(withStatements([])))).not.toBeNull();
  const n = (k: number) => Array.from({ length: k }, (_, i) => stmt(`s${i + 1}`, i % 2 === 0 ? "persistence" : null));
  expect(readGroundTruth(enc(withStatements(n(32)))), "32 statements").not.toBeNull();
  expect(readGroundTruth(enc(withStatements(n(33)))), "33 statements").toBeNull();
  const bad: [string, unknown][] = [
    ["not a list", { s1: stmt("s1") }],
    ["a string entry", ["s1"]],
    ["an extra key", [{ ...stmt("s1"), more: 1 }]],
    ["no contradicts", [{ id: "s1", text: "x" }]],
    ["a timeline key that is not in the truth", [stmt("s1", "never-happened")]],
    ["a contradicts with other case", [stmt("s1", "First-Session")]],
    ["a contradicts with a space", [stmt("s1", " first-session")]],
    ["a number for contradicts", [{ id: "s1", text: "x", contradicts: 3 }]],
    ["the same id twice", [stmt("s1"), stmt("s1")]],
    ["an empty text", [stmt("s1", null, "")]],
    ["a text of 301", [stmt("s1", null, "x".repeat(301))]],
    ["an id of 33", [stmt("a".repeat(33))]],
    ["an id with a space", [stmt("a b")]],
    ["an id with capitals", [stmt("S1")]],
    ["a numeric id", [{ id: 1, text: "x", contradicts: null }]],
    ["a numeric text", [{ id: "s1", text: 4, contradicts: null }]],
  ];
  for (const [what, v] of bad) expect(readGroundTruth(enc(withStatements(v))), what).toBeNull();
  expect(readGroundTruth(enc(withStatements([stmt("s1", null, "x".repeat(300))]))), "a text of 300").not.toBeNull();
  expect(readGroundTruth(enc(withStatements([stmt("a".repeat(32))]))), "an id of 32").not.toBeNull();
  // a contradiction with no timeline part at all
  expect(readGroundTruth(enc(withStatements([stmt("s1", "first-session")], [])))).toBeNull();
  // format 1 has no statements
  expect(readGroundTruth(enc({ ...base, format: 1, kind: undefined, parts: undefined, claims_weight: undefined, statements: [] }))).toBeNull();
});

test("old fields and old truths read as before; the part limit still holds (eight)", () => {
  expect(PART_LIMITS.parts).toBe(8);
  expect(readGroundTruth(enc({ ...base, parts: [{ id: "verdict", scorer: "label", field: "verdict", weight: 10, truth: "benign" }, { id: "category", scorer: "label", field: "category", weight: 10, truth: "path" }] }))).not.toBeNull();
  const many = Array.from({ length: 9 }, (_, i) => ({ ...timeline, id: `t${i}` }));
  expect(partsProblem(many.slice(0, 8))).toBeNull();
  expect(partsProblem(many)).toBe("there are 9 parts, more than 8");
});
