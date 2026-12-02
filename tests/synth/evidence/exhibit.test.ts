// SPDX-License-Identifier: Apache-2.0
// Slice 24, Task 1: exhibitHash is a pure function of a host's artifact rows (sha256 of the key-sorted rows ordered by ts then name), the background's
// exhibits all hold two clean copies whose claimed hash is that hash, and a re-imaged host leaves an older exhibit under a different id.
import { beforeAll, expect, test } from "bun:test";
import { makeCompany, type Company } from "../../../src/synth/company";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import type { Row } from "../../../src/synth/tables";
import { COPIES_PER_EXHIBIT, EXHIBITS_PER_HOST_MAX } from "../../../src/synth/evidence/limits";
import { exhibitHash, exhibitRows } from "../../../src/synth/evidence/exhibit";
import { evidenceNoise, examinedHosts } from "../../../src/synth/evidence/noise";
import { EVIDENCE_TABLES } from "../../../src/synth/evidence/tables";

const P: SynthParams = { ...TINY_PARAMS, days: 30, users: 200, hosts: 150, sites: 3, volume: 1, layout: "stack", org: true, evidence: true };
const A: Row[] = [
  { host: "ws-1001", ts: "2026-10-02T10:00:00.000Z", kind: "autorun", name: "updater", location_class: "startup", account: "a.one", detail: "signed" },
  { host: "ws-1001", ts: "2026-10-02T09:00:00.000Z", kind: "service", name: "indexer", location_class: "system", account: "s.deploy", detail: "signed" },
];

test("exhibitHash is 64 hex digits, ignores the order of rows and of keys, and changes with any field of any row", () => {
  const h = exhibitHash(A);
  expect(h).toMatch(/^[0-9a-f]{64}$/);
  expect(exhibitHash([...A].reverse())).toBe(h);
  expect(exhibitHash(A.map((r) => Object.fromEntries(Object.entries(r).reverse())))).toBe(h);
  for (const key of Object.keys(A[0]!)) {
    expect(exhibitHash([{ ...A[0]!, [key]: `${String(A[0]![key])}x` }, A[1]!]), key).not.toBe(h);
  }
  expect(exhibitHash(A.slice(0, 1))).not.toBe(h);
  expect(exhibitHash([])).toMatch(/^[0-9a-f]{64}$/);
});

test("exhibitHash breaks a tie of ts and name by the rows' canonical text, so no order of the input moves it", () => {
  const x: Row = { ...A[0]!, name: "same", detail: "signed" }, y: Row = { ...A[0]!, name: "same", detail: "unsigned" };
  expect(exhibitHash([x, y])).toBe(exhibitHash([y, x]));
  expect(exhibitHash([x, y])).not.toBe(exhibitHash([x, x]));
});

test("exhibitRows takes the host's rows up to and including the acquisition time, and nothing of another host", () => {
  const rows = [...A, { ...A[0]!, host: "ws-2002" }, { ...A[0]!, ts: "2026-10-02T10:00:00.001Z", name: "later" }];
  expect(exhibitRows(rows, "ws-1001", "2026-10-02T10:00:00.000Z").map((r) => r.name).sort()).toEqual(["indexer", "updater"]);
  expect(exhibitRows(rows, "ws-1001", "2026-10-02T09:59:59.999Z").map((r) => r.name)).toEqual(["indexer"]);
  expect(exhibitRows(rows, "ws-9999", "2026-10-02T10:00:00.000Z")).toEqual([]);
});

let company: Company;
let artifacts: Row[] = [];
let exhibits: Row[] = [];
beforeAll(() => {
  company = makeCompany(P);
  const [exh, art] = [...EVIDENCE_TABLES].sort((a, b) => (a.name < b.name ? -1 : 1));
  artifacts = Array.from({ length: P.days }, (_, d) => evidenceNoise(art!, d, company)).flat();
  exhibits = evidenceNoise(exh!, 0, company);
});

test("the background holds many exhibits, each with exactly two copies numbered 1 and 2, the same host, time, method, bytes and rows", () => {
  expect(EVIDENCE_TABLES.length).toBe(3);
  const ids = [...new Set(exhibits.map((r) => String(r.exhibit_id)))];
  expect(ids.length).toBeGreaterThanOrEqual(8);
  for (const id of ids) {
    const copies = exhibits.filter((r) => r.exhibit_id === id).sort((a, b) => Number(a.copy_no) - Number(b.copy_no));
    expect(copies.length).toBe(COPIES_PER_EXHIBIT);
    expect(copies.map((r) => r.copy_no)).toEqual([1, 2]);
    for (const k of ["host", "acquired_at", "method", "condition", "bytes", "row_count", "claimed_hash", "custodian_account"]) expect(copies[0]![k], `${id}.${k}`).toEqual(copies[1]![k]);
  }
});

test("every background copy's claimed hash is exhibitHash of the host's artifact rows up to its acquisition, and its row_count is their number", () => {
  expect(exhibits.length).toBeGreaterThan(0);
  for (const e of exhibits) {
    const rows = exhibitRows(artifacts, String(e.host), String(e.acquired_at));
    expect(rows.length, String(e.exhibit_id)).toBeGreaterThan(0);
    expect(e.claimed_hash).toBe(exhibitHash(rows));
    expect(e.row_count).toBe(rows.length);
  }
});

test("a re-imaged host has an older exhibit and a newer one under different ids, whose hashes differ legitimately; no host has more than the per-host cap", () => {
  const byHost = new Map<string, Set<string>>();
  for (const e of exhibits) byHost.set(String(e.host), (byHost.get(String(e.host)) ?? new Set()).add(String(e.exhibit_id)));
  expect(Math.max(...[...byHost.values()].map((s) => s.size))).toBeLessThanOrEqual(EXHIBITS_PER_HOST_MAX);
  const twice = [...byHost].filter(([, s]) => s.size === 2);
  expect(twice.length).toBeGreaterThanOrEqual(2);
  for (const [host, ids] of twice) {
    const [x, y] = [...ids].map((id) => exhibits.find((r) => r.exhibit_id === id)!).sort((a, b) => (String(a.acquired_at) < String(b.acquired_at) ? -1 : 1));
    expect(x!.claimed_hash, host).not.toBe(y!.claimed_hash);
    expect(x!.condition).toBe("superseded");
    expect(y!.condition).toBe("re-imaged");
  }
});

test("the examined hosts are exactly the hosts of the exhibits, in name order", () => {
  expect(examinedHosts(company)).toEqual([...new Set(exhibits.map((r) => String(r.host)))].sort());
});
