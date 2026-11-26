// SPDX-License-Identifier: Apache-2.0
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Coverage, EmptyMeans } from "../../src/types";
import { emptyMeans, readingOf } from "../../src/plan/proof";
import { sampleRegistry } from "../helpers/sample-root";

const dir = mkdtempSync(join(tmpdir(), "proof-"));
const { registry } = sampleRegistry(dir);
const assets = registry.inventory("assets")!;
const leases = registry.inventory("leases")!;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test.each([
  ["proven-negative", { complete: true }, { kind: "full" }, 0, "proven-negative"],
  ["proven-negative", { complete: true }, { kind: "partial", reason: "row_limit" }, 0, "not-seen"],
  ["proven-negative", { complete: false }, { kind: "full" }, 0, "not-seen"],
  ["proven-negative", null, { kind: "full" }, 0, "proven-negative"],
  ["not-seen", { complete: true }, { kind: "full" }, 0, "not-seen"],
  ["proven-negative", { complete: true }, { kind: "full" }, 3, null],
] as const)("empty_means %s, inventory %j, coverage %j, %i rows → %s", (em, inv, cov, rows, want) => {
  expect(emptyMeans({ empty_means: em as EmptyMeans }, inv, cov as Coverage, rows)).toBe(want as EmptyMeans | null);
});

test("no pivot proves nothing", () => {
  expect(emptyMeans(null, null, { kind: "full" }, 0)).toBe("not-seen");
});

test("the reading says what the answer proves", () => {
  expect(readingOf(0, { kind: "full" }, "proven-negative", assets)).toBe("No rows · proven negative · not in Asset list, which is complete for internal hosts");
  expect(readingOf(0, { kind: "full" }, "not-seen", leases)).toBe("No rows · not seen (not proof of absence) · Lease records is not declared complete");
  expect(readingOf(2, { kind: "full" }, null, assets)).toBe("2 rows · in Asset list");
});

test("a partial reading says why", () => {
  expect(readingOf(5, { kind: "partial", reason: "row_limit", detail: "5 of more" } as Coverage, null, null)).toBe("5 rows · partial: row_limit (5 of more)");
});
