// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "../../src/base/canonical";
import { Observables } from "../../src/catalogue/observables";
import { catalogueOf } from "../../src/catalogue/views";
import { extractObservables } from "../../src/plan/observe";
import { makeSampleData } from "../../scripts/make-sample-data";
import { sampleRegistry } from "../helpers/sample-root";

test("the sample loads with no problems", () => {
  const { registry } = sampleRegistry(mkdtempSync(join(tmpdir(), "pv-")));
  expect(registry.problems).toEqual([]);
  expect(registry.sources().map((s) => s.id).sort()).toEqual(["assets", "dns-logs", "flows", "leases", "reputation", "signins", "wifi"]);
  expect(registry.pivots()).toHaveLength(8);
  expect(registry.inventory("assets")?.complete).toBe(true);
  expect(registry.pivot("address_to_asset")?.empty_means).toBe("proven-negative");
  expect(registry.pivot("address_to_asset_by_lease")?.empty_means).toBe("not-seen");
});

test("the wifi message says what it reveals, and its rules extract the device and the access point", () => {
  const dir = mkdtempSync(join(tmpdir(), "pv-wifi-"));
  try {
    const { root, registry } = sampleRegistry(dir);
    makeSampleData(join(root, "data"));
    const message = registry.source("wifi")!.tables[0]!.columns.find((c) => c.name === "message")!;
    expect(message.reveals).toContain("host name");
    expect(message.extract!.map((r) => `${r.id}:${r.type}`)).toEqual(["device:asset", "access_point:host"]);
    const field = catalogueOf(registry).adapters.find((a) => a.id === "wifi")!.fields.find((f) => f.name === "message")!;
    expect(field.extract).toEqual([{ id: "device", type: "asset", leads: ["asset_to_accounts"] }, { id: "access_point", type: "host", leads: [] }]);

    const objects = readFileSync(join(root, "data", "wifi.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, Json>);
    const columns = ["ts", "address", "message"];
    const rows = objects.map((o) => columns.map((c) => o[c] ?? null));
    const found = extractObservables(columns, rows, { message: { extract: message.extract! } }, new Observables(registry.types()));
    const of = (rule: string): string[] => found.filter((e) => e.rule === rule).map((e) => e.value).sort();
    expect(of("device")).toEqual(Array.from({ length: 10 }, (_, i) => `ws-${10 + i}.example.net`));
    expect(of("access_point")).toEqual(["ap-1", "ap-2", "ap-3", "ap-4", "ap-9"]);
    expect(found.every((e) => (e.rule === "device" ? e.type === "asset" : e.type === "host") && e.column === "message")).toBe(true);
    // the planted association: the beaconing workstation joined the lobby access point just before the sign-in from outside
    const lobby = found.find((e) => e.value === "ap-9")!;
    expect(objects[lobby.row]).toMatchObject({ ts: "2026-11-20T03:05:00.000Z", address: "192.0.2.17" });
    expect(String(objects[lobby.row]!.message)).toStartWith("ws-17.example.net ");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
