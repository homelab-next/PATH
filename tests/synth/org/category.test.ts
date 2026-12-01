// SPDX-License-Identifier: Apache-2.0
// Slice 22, Task 2: the `category` part field, a label (and forbid) over the fault a connectivity case names. Old truths still read.
import { expect, test } from "bun:test";
import { CATEGORIES, PART_FIELDS, partProblem, partsProblem, readGroundTruth, type GroundTruth, type TruthPart } from "../../../src/synth/truth";

const label = { id: "category", scorer: "label", field: "category", weight: 40, truth: "firewall" };
const base: GroundTruth = {
  format: 2, storyline: "s", title: "t", malicious: false, seed: 1,
  task: { storyline: "s", case_type: "connectivity-issue", title: "a", question: "b x", starting: [{ type: "host", value: "x" }], window: { from: "2026-10-01T00:00:00.000Z", to: "2026-10-02T00:00:00.000Z" }, want: "assessment", seed_route: ["host_to_tickets"] },
  summary: "s", entities: [], findings: [{ claim: "c", likelihood: "likely", confidence: "high" }], events: [{ table: "helpdesk_tickets", rows: 1, first: "2026-10-01T00:00:00.000Z", last: "2026-10-01T00:00:00.000Z" }],
  kind: "storyline", parts: [], claims_weight: 60,
};
const enc = (x: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(x));

test("category is a part field with its six values, read by a label and a forbid", () => {
  expect(PART_FIELDS).toContain("category");
  expect([...CATEGORIES]).toEqual(["firewall", "name-resolution", "path", "service", "client", "none"]);
  expect(partProblem(label, 0)).toBeNull();
  expect(partProblem({ ...label, credit: { path: 300, none: 0 } }, 0)).toBeNull();
  expect(partProblem({ id: "no-cat", scorer: "forbid", field: "category", values: ["client"] }, 0)).toBeNull();
});

test("a category part is refused with its sentence: a value outside the six, a credit key outside them, a scorer that cannot read it", () => {
  expect(partProblem({ ...label, truth: "wifi" }, 0)).toBe("parts[0]'s truth must be one of firewall, name-resolution, path, service, client, none");
  expect(partProblem({ ...label, credit: { wifi: 10 } }, 0)).toBe("parts[0]'s credit must map categories to whole numbers from 0 to 1000");
  expect(partProblem({ id: "f", scorer: "forbid", field: "category", values: ["wifi"] }, 0)).toBe("parts[0]'s values must be categories (firewall, name-resolution, path, service, client, none)");
  expect(partProblem({ id: "s", scorer: "set", field: "category", weight: 5, truth: [] }, 0)).toBe("parts[0]: the set scorer does not read category (it reads entities, items)");
  expect(partsProblem([label, { ...label }])).toBe("parts[1]'s id category is used twice");
});

test("a truth with a category part is read back; the old fields and truths read as before", () => {
  const t = { ...base, parts: [label as TruthPart] };
  expect(readGroundTruth(enc(t))).toEqual(t);
  expect(readGroundTruth(enc({ ...base, parts: [{ ...label, truth: "wifi" }] }))).toBeNull();
  expect(readGroundTruth(enc({ ...base, parts: [{ id: "verdict", scorer: "label", field: "verdict", weight: 10, truth: "benign" }] }))).not.toBeNull();
});
