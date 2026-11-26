// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sampleRegistry } from "../helpers/sample-root";

test("the sample loads with no problems", () => {
  const { registry } = sampleRegistry(mkdtempSync(join(tmpdir(), "pv-")));
  expect(registry.problems).toEqual([]);
  expect(registry.sources().map((s) => s.id).sort()).toEqual(["assets", "dns-logs", "flows", "leases", "reputation", "signins"]);
  expect(registry.pivots()).toHaveLength(8);
  expect(registry.inventory("assets")?.complete).toBe(true);
  expect(registry.pivot("address_to_asset")?.empty_means).toBe("proven-negative");
  expect(registry.pivot("address_to_asset_by_lease")?.empty_means).toBe("not-seen");
});
