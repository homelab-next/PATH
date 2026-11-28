// SPDX-License-Identifier: Apache-2.0
// The thirteen tables of the synthetic lake: their columns, their keys, their rows a day and the file they project.
import { expect, test } from "bun:test";
import { DEFAULT_PARAMS, MAX_LAKE_BYTES, type SynthParams } from "../../src/synth/params";
import { projectedBytes, rowBytes, tableOf, TABLES } from "../../src/synth/tables";

const SOURCES: Record<string, string> = {
  assets: "assets", cloud_audit: "cloud", dhcp_leases: "dhcp", dns: "dns", email: "email", flows: "flows",
  group_members: "groups", process_start: "process", proxy: "proxy", reputation: "reputation", signins: "signins",
  vuln_findings: "vulns", wifi_events: "wifi",
};
const UNPARTITIONED = ["assets", "group_members", "reputation"];

test("there are thirteen tables, one a source, each event table with ts first and dt last", () => {
  expect(TABLES.length).toBe(13);
  const names = TABLES.map((t) => t.name);
  expect(names).toEqual([...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  expect(Object.fromEntries(TABLES.map((t) => [t.name, t.source]))).toEqual(SOURCES);
  expect(new Set(TABLES.map((t) => t.source)).size).toBe(13);
  for (const t of TABLES) {
    expect(tableOf(t.name)).toBe(t);
    const cols = t.columns.map((c) => c.name);
    expect(new Set(cols).size).toBe(cols.length);
    for (const k of t.keys) expect(cols).toContain(k);
    for (const c of t.columns) {
      expect(["TEXT", "INTEGER"]).toContain(c.sql);
      expect(Number.isInteger(c.width) && c.width > 0).toBe(true);
    }
    expect(rowBytes(t)).toBe(t.columns.reduce((s, c) => s + c.width, 0));
    expect(t.partitioned).toBe(!UNPARTITIONED.includes(t.name));
    if (t.partitioned) {
      expect(cols[0]).toBe("ts");
      expect(cols[cols.length - 1]).toBe("dt");
    } else {
      expect(cols).not.toContain("ts");
      expect(cols).not.toContain("dt");
    }
    expect(t.per_day(DEFAULT_PARAMS)).toBeGreaterThanOrEqual(1);
    expect(t.per_day({ ...DEFAULT_PARAMS, volume: 0.01, users: 8, hosts: 8 })).toBeGreaterThanOrEqual(1);
  }
  expect(tableOf("signins").columns.map((c) => c.name)).toEqual(["ts", "user", "src_ip", "user_agent", "mfa", "outcome", "country", "city", "app", "dt"]);
  expect(tableOf("wifi_events").columns.map((c) => c.name)).toEqual(["ts", "ip", "message", "controller", "dt"]);
  expect(tableOf("assets").columns.map((c) => c.name)).toEqual(["host", "ip", "mac", "owner", "site", "role", "os", "vendor"]);
  expect(tableOf("dns").keys).toEqual(["client_ip", "query", "answer"]);
  expect(tableOf("signins").per_day(DEFAULT_PARAMS)).toBe(6 * DEFAULT_PARAMS.users);
  expect(tableOf("process_start").per_day({ ...DEFAULT_PARAMS, volume: 0.5 })).toBe(30 * DEFAULT_PARAMS.hosts);
  expect(() => tableOf("nope")).toThrow(/nope/);
});

test("projectedBytes of the default parameters is under MAX_LAKE_BYTES, and of 3000 hosts for 90 days at volume 4 is over", () => {
  expect(projectedBytes(DEFAULT_PARAMS)).toBeLessThan(MAX_LAKE_BYTES);
  expect(projectedBytes(DEFAULT_PARAMS)).toBeGreaterThan(0);
  // A DEFAULT_PARAMS lake was measured at 1.08 GB on disk: the projection must never be under it (the overhead factor is 1.8).
  expect(projectedBytes(DEFAULT_PARAMS)).toBeGreaterThanOrEqual(1_080_000_000);
  const big: SynthParams = { ...DEFAULT_PARAMS, hosts: 3000, days: 90, volume: 4 };
  expect(projectedBytes(big)).toBeGreaterThan(MAX_LAKE_BYTES);
  expect(projectedBytes({ ...DEFAULT_PARAMS, days: 60 })).toBeGreaterThan(projectedBytes(DEFAULT_PARAMS));
  expect(projectedBytes({ ...DEFAULT_PARAMS, scale: 1 })).toBe(projectedBytes(DEFAULT_PARAMS));
});
