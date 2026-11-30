// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 2: an evidence grade with its basis, a cost class and the gate reasons for every pivot (R4, R6, R8, C3).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import { costClassOf, costRank, gateOf, gradeOf, gradeRank, highest, paidSource, weakest } from "../../src/plan/grade";
import { sampleRegistry } from "../helpers/sample-root";
import { writeExplorerV2Fixture } from "../helpers/explorer-v2-fixture";

let dir: string;
let fx: Registry;
let sample: Registry;
const load = (root: string): Registry => Registry.load([{ path: root, trusted: true, credentials: [] }]);
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "grade-"));
  fx = load(writeExplorerV2Fixture(join(dir, "fx"), { noData: true }));
  expect(fx.problems).toEqual([]);
  sample = sampleRegistry(dir).registry;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const grade = (r: Registry, id: string) => gradeOf(r, r.pivot(id)!);

test("gradeOf: the four rules on the fixture", () => {
  expect(grade(fx, "actor_to_urls")).toEqual({ evidence: "verified", basis: "complete-inventory" });
  expect(grade(fx, "ip_to_aws_account")).toEqual({ evidence: "api-model", basis: "confirmed-source" });
  expect(grade(fx, "aws_account_to_domain")).toEqual({ evidence: "tool-name", basis: "declared" });
  expect(grade(fx, "email_to_actor")).toEqual({ evidence: "weak", basis: "unconfirmed-source" });
});
test("an unconfirmed source caps a declared grade (R4)", () => {
  const capped = load(writeExplorerV2Fixture(join(dir, "capped"), { noData: true, edit: { email_to_actor: (t) => t.replace("    yields:", "    evidence: verified\n    yields:") } }));
  expect(capped.problems).toEqual([]);
  expect(capped.pivot("email_to_actor")!.evidence).toBe("verified");
  expect(grade(capped, "email_to_actor")).toEqual({ evidence: "weak", basis: "unconfirmed-source" });
});
test("on the sample: a complete inventory verifies, an unconfirmed source is weak", () => {
  expect(grade(sample, "address_to_asset")).toEqual({ evidence: "verified", basis: "complete-inventory" });
  expect(grade(sample, "address_to_asset_by_lease")).toEqual({ evidence: "weak", basis: "unconfirmed-source" });
});
test("costClassOf: the fixed bounds (R6)", () => {
  const got = [0, 0.001, 0.01, 0.010001, 0.5, 1, 1.5, 10, 10.5, 1e9].map(costClassOf);
  expect(got).toEqual(["free", "S", "S", "M", "M", "M", "L", "L", "XL", "XL"]);
});
test("gateOf: costly when the class is not free, unconfirmed when the source is, and paid when the source bills (C3)", () => {
  expect(gateOf("free", true)).toEqual([]);
  expect(gateOf("M", false)).toEqual(["costly", "unconfirmed"]);
  expect(gateOf("free", false)).toEqual(["unconfirmed"]);
  expect(gateOf("free", true, true)).toEqual(["costly"]);
  expect(gateOf("S", true, true)).toEqual(["costly"]);
  expect(paidSource({ cost: { weight: 0, unit: "rows" } })).toBe(false);
  expect(paidSource({ cost: { weight: 0, unit: "rows", per_tb: 5 } })).toBe(true);
  expect(paidSource({ cost: { weight: 0, unit: "rows", per_lookup: 0.001 } })).toBe(true);
});
test("order helpers: weakest, highest and the ranks; an empty list throws", () => {
  expect(weakest(["api-model", "weak", "verified"])).toBe("weak");
  expect(weakest(["verified", "api-model"])).toBe("api-model");
  expect(highest(["free", "L", "S"])).toBe("L");
  expect(() => weakest([])).toThrow(new RangeError("no grade given"));
  expect(() => highest([])).toThrow(new RangeError("no cost class given"));
  expect(gradeRank("verified")).toBe(0);
  expect(gradeRank("weak")).toBe(3);
  expect(costRank("free")).toBe(0);
  expect(costRank("XL")).toBe(4);
});
test("pure: a source with no data folder still grades", () => {
  expect(fx.pivots().map((p) => gradeOf(fx, p).evidence).sort()).toEqual(["api-model", "api-model", "api-model", "api-model", "tool-name", "verified", "weak"]);
});
