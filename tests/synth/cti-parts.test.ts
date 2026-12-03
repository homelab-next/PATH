// SPDX-License-Identifier: Apache-2.0
// The two part fields and the scorer PATH 0.14.0 adds for the cti option: `claims` (a verdict per claim id, a forbid on accepting one) and `judgments` (a likelihood band per topic, read by `calibration`).
// The workbench holds the same lists (a test there keeps them equal).
import { expect, test } from "bun:test";
import { CLAIM_VERDICTS, JUDGMENT_LIMITS, PART_FIELDS, PART_SCORERS, partProblem, partsProblem } from "../../src/synth/truth";

const label = { id: "c", scorer: "label", field: "claims", weight: 6, select: "CL-0a1b2c", truth: "rejected", credit: { unverified: 500 } };
const forbid = { id: "f", scorer: "forbid", field: "claims", values: ["CL-0a1b2c"] };
const topic = { topic: "one-operator", low: "likely", high: "very likely", unknowable: false };
const judg = { id: "j", scorer: "calibration", field: "judgments", weight: 20, truth: [topic] };
const at = (p: unknown): string | null => partProblem(p, 0);

test("the lists end with the new scorer and the two new fields", () => {
  expect([...PART_SCORERS] as string[]).toEqual(["label", "set", "interval", "metric", "forbid", "cost", "timeline", "calibration"]);
  expect([...PART_FIELDS].slice(-3) as string[]).toEqual(["timeline", "claims", "judgments"]);
  expect([...(CLAIM_VERDICTS ?? [])] as string[]).toEqual(["accepted", "rejected", "unverified"]);
  expect(JUDGMENT_LIMITS?.items).toBe(8);
});

test("a claims label, a claims forbid and a calibration part are parts", () => {
  expect(at(label)).toBeNull();
  expect(at(forbid)).toBeNull();
  expect(at(judg)).toBeNull();
  expect(partsProblem([label, forbid, judg])).toBeNull();
});

test("a claims label names its claim and a claim verdict; select is for claims alone", () => {
  const { select: _s, ...noSelect } = label;
  expect(at(noSelect)).toBe("parts[0]: a label on claims names the claim it reads with select");
  expect(at({ ...label, truth: "hostile" })).toBe("parts[0]'s truth must be one of accepted, rejected, unverified");
  expect(at({ ...label, select: "" })).toBe("parts[0]'s select must be text of 1 to 200 characters");
  expect(at({ ...label, credit: { maybe: 1 } })).toBe("parts[0]'s credit must map claim verdicts to whole numbers from 0 to 1000");
  expect(at({ id: "v", scorer: "label", field: "verdict", weight: 5, truth: "hostile", select: "x" })).toBe("parts[0]: only a label on claims has a select");
});

test("calibration reads judgments alone, and a judgment is exactly { topic, low, high, unknowable }", () => {
  expect(at({ ...judg, field: "claims" })).toBe("parts[0]: the calibration scorer does not read claims (it reads judgments)");
  expect(at({ ...judg, scorer: "label", truth: "likely" })).toBe("parts[0]: the label scorer does not read judgments (it reads verdict, route, category, inquiry, deconfliction, notify, referral, claims)");
  const bad = (t: unknown): string | null => at({ ...judg, truth: t });
  expect(bad([])).toBe("parts[0]'s truth must be a list of 1 to 8 judgments");
  expect(bad(Array.from({ length: 8 }, (_, i) => ({ ...topic, topic: `t${i}` })))).toBeNull();
  expect(bad(Array.from({ length: 9 }, (_, i) => ({ ...topic, topic: `t${i}` })))).toBe("parts[0]'s truth must be a list of 1 to 8 judgments");
  expect(bad([{ ...topic, extra: 1 }])).toBe("parts[0].truth[0] must be { topic, low, high, unknowable }");
  expect(bad([{ ...topic, topic: "One Operator" }])).toBe("parts[0].truth[0]'s topic must be text of 1 to 200 characters from a-z, 0-9, dot, dash and underscore, starting with a letter or a digit");
  expect(bad([topic, topic])).toBe("parts[0].truth holds the topic one-operator twice");
  expect(bad([{ ...topic, low: "Likely" }])).toBe("parts[0].truth[0]'s low and high must be likelihood terms, low not above high");
  expect(bad([{ ...topic, low: "almost certain", high: "unlikely" }])).toBe("parts[0].truth[0]'s low and high must be likelihood terms, low not above high");
  expect(bad([{ ...topic, unknowable: "no" }])).toBe("parts[0].truth[0]'s unknowable must be true or false");
  expect(at({ ...judg, weight: 0 })).toBe("parts[0]'s weight must be a whole number from 1 to 100");
});

test("a claims forbid takes claim ids only as keys", () => {
  expect(at({ ...forbid, values: [] })).toBe("parts[0]'s values must be a list of 1 to 16 texts of 1 to 200 characters");
});
