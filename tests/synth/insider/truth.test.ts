// SPDX-License-Identifier: Apache-2.0
// Slice 23, Task 2: the three label part fields (inquiry, deconfliction, notify), written BEFORE they exist. Each is a label (and a forbid) over a fixed list, like `category`;
// old truths read as before. CASE must add the same fields and lists (an equality test there, as for `category`).
import { expect, test } from "bun:test";
import { DECONFLICTIONS, INQUIRIES, NOTIFY_OUTCOMES, PART_FIELDS, partProblem, partsProblem, readGroundTruth, type GroundTruth, type TruthPart } from "../../../src/synth/truth";

const base: GroundTruth = {
  format: 2, storyline: "s", title: "t", malicious: false, seed: 1,
  task: { storyline: "s", case_type: "file-activity", title: "a", question: "b x", starting: [{ type: "account", value: "x" }], window: { from: "2026-10-01T00:00:00.000Z", to: "2026-10-02T00:00:00.000Z" }, want: "account", seed_route: ["account_to_hr_events"] },
  summary: "s", entities: [], findings: [{ claim: "c", likelihood: "likely", confidence: "high" }], events: [{ table: "file_access", rows: 1, first: "2026-10-01T00:00:00.000Z", last: "2026-10-01T00:00:00.000Z" }],
  kind: "storyline", parts: [], claims_weight: 60,
};
const enc = (x: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(x));

const FIELDS: [string, readonly string[], string, string][] = [
  ["inquiry", ["violation", "authorised", "compromised"], "inquiry outcomes", "violation"],
  ["deconfliction", ["exercise", "not-exercise", "partial"], "deconfliction outcomes", "not-exercise"],
  ["notify", ["notify", "no-notify"], "notify outcomes", "notify"],
];

test("the three lists are fixed and in this order (CASE holds the same ones)", () => {
  expect([...INQUIRIES]).toEqual(["violation", "authorised", "compromised"]);
  expect([...DECONFLICTIONS]).toEqual(["exercise", "not-exercise", "partial"]);
  expect([...NOTIFY_OUTCOMES]).toEqual(["notify", "no-notify"]);
  for (const [f] of FIELDS) expect([...PART_FIELDS] as string[]).toContain(f);
});

for (const [field, values, plural, truth] of FIELDS) {
  const label = { id: field, scorer: "label", field, weight: 20, truth };
  test(`${field}: a label with credit and a forbid over its values; a value outside, a bad credit key and a scorer that cannot read it are refused with their sentence`, () => {
    expect(partProblem(label, 0)).toBeNull();
    expect(partProblem({ ...label, credit: { [values[values.length - 1]!]: 250 } }, 0)).toBeNull();
    expect(partProblem({ id: "f", scorer: "forbid", field, values: [values[0]!] }, 0)).toBeNull();
    for (const v of values) expect(partProblem({ ...label, truth: v }, 0)).toBeNull();
    expect(partProblem({ ...label, truth: "other" }, 0)).toBe(`parts[0]'s truth must be one of ${values.join(", ")}`);
    expect(partProblem({ ...label, credit: { other: 10 } }, 0)).toBe(`parts[0]'s credit must map ${plural} to whole numbers from 0 to 1000`);
    expect(partProblem({ id: "f", scorer: "forbid", field, values: ["other"] }, 0)).toBe(`parts[0]'s values must be ${plural} (${values.join(", ")})`);
    expect(partProblem({ id: "s", scorer: "set", field, weight: 5, truth: [] }, 0)).toBe(`parts[0]: the set scorer does not read ${field} (it reads entities, items)`);
    expect(partProblem({ id: "m", scorer: "metric", field, weight: 5, truth: 1, tolerance: 0 }, 0)).toMatch(/does not read/);
    expect(partsProblem([label, { ...label }])).toBe(`parts[1]'s id ${field} is used twice`);
  });
  test(`${field}: a truth that holds it is read back; an unknown value is not`, () => {
    const t = { ...base, parts: [label as TruthPart] };
    expect(readGroundTruth(enc(t))).toEqual(t);
    expect(readGroundTruth(enc({ ...base, parts: [{ ...label, truth: "other" }] }))).toBeNull();
  });
}

test("old fields and old truths read as before; the part limit still holds (eight)", () => {
  expect(readGroundTruth(enc({ ...base, parts: [{ id: "verdict", scorer: "label", field: "verdict", weight: 10, truth: "benign" }, { id: "category", scorer: "label", field: "category", weight: 10, truth: "path" }] }))).not.toBeNull();
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, scorer: "label", field: "inquiry", weight: 1, truth: "violation" }));
  expect(partsProblem(many.slice(0, 8))).toBeNull();
  expect(partsProblem(many)).toBe("there are 9 parts, more than 8");
});
