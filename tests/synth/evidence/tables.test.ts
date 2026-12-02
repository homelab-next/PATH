// SPDX-License-Identifier: Apache-2.0
// Slice 24, Task 1: the three modelled tables an evidence build adds (remote_sessions, host_artifacts, exhibits): their shape, that the background's rows agree
// with the company (its hosts, accounts and documentation-range addresses), that a build holds them only with `evidence`, and that adding them moves nothing else.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../../src/synth/build";
import { makeCompany, type Company } from "../../../src/synth/company";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import type { Row } from "../../../src/synth/tables";
import { exhibitHash, exhibitRows } from "../../../src/synth/evidence/exhibit";
import { ARTIFACT_KINDS, EVIDENCE_TABLE_CAPS, EVIDENCE_TABLE_NAMES, EVIDENCE_TABLES, EVIDENCE_VALUES, evidenceProjectedBytes } from "../../../src/synth/evidence/tables";
import { evidenceNoise, remoteSessionSources } from "../../../src/synth/evidence/noise";
import { treeHash } from "../../helpers/tree-hash";

const MID: SynthParams = { ...TINY_PARAMS, days: 12, users: 60, hosts: 40, sites: 3, volume: 0.1, layout: "stack", org: true };
const TS = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const NAMES = ["exhibits", "host_artifacts", "remote_sessions"];

test("the three tables, in name order, with their sources, time columns and caps", () => {
  expect(EVIDENCE_TABLES.map((t) => t.name)).toEqual(NAMES);
  expect([...EVIDENCE_TABLE_NAMES].sort()).toEqual(NAMES);
  const by = Object.fromEntries(EVIDENCE_TABLES.map((t) => [t.name, t]));
  expect(by.remote_sessions).toMatchObject({ source: "remote-sessions", partitioned: true, time: "start", dt: false });
  expect(by.host_artifacts).toMatchObject({ source: "host-artifacts", partitioned: true, dt: false });
  expect(by.exhibits).toMatchObject({ source: "exhibit-register", partitioned: false, dt: false });
  expect(by.remote_sessions!.columns.map((c) => c.name)).toEqual(["start", "end", "src_account", "dst_host", "src_address", "src_class", "protocol", "auth_result"]);
  expect(by.host_artifacts!.columns.map((c) => c.name)).toEqual(["ts", "host", "kind", "name", "location_class", "account", "detail"]);
  expect(by.exhibits!.columns.map((c) => c.name)).toEqual(["exhibit_id", "host", "acquired_at", "method", "condition", "copy_no", "claimed_hash", "bytes", "row_count", "custodian_account"]);
  expect({ ...EVIDENCE_TABLE_CAPS }).toEqual({ remote_sessions: 40000, host_artifacts: 20000, exhibits: 64 });
  expect(ARTIFACT_KINDS).toEqual(["autorun", "scheduled_task", "service", "log_clear", "new_account", "file_drop"]);
});

test("a build without evidence projects no evidence bytes, one with it projects some", () => {
  expect(evidenceProjectedBytes(MID)).toBe(0);
  expect(evidenceProjectedBytes({ ...MID, evidence: true })).toBeGreaterThan(0);
});

let company: Company;
const rows = new Map<string, Row[]>();
beforeAll(() => {
  company = makeCompany({ ...MID, evidence: true });
  for (const t of EVIDENCE_TABLES) rows.set(t.name, Array.from({ length: t.partitioned ? MID.days : 1 }, (_, d) => evidenceNoise(t, d, company)).flat());
});

const DOC = /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$/;
test("remote_sessions: valid rows that agree with the company", () => {
  const rs = rows.get("remote_sessions")!;
  expect(rs.length).toBeGreaterThan(20);
  const accounts = new Set(company.users.map((u) => u.account));
  const hostIp = new Map(company.hosts.map((h) => [h.name, h.ip]));
  for (const r of rs) {
    expect(String(r.start)).toMatch(TS);
    expect(String(r.end)).toMatch(TS);
    expect(String(r.end) >= String(r.start)).toBe(true);
    expect(accounts.has(String(r.src_account))).toBe(true);
    expect(hostIp.has(String(r.dst_host))).toBe(true);
    if (r.src_class === "outside") expect(String(r.src_address)).toMatch(DOC);
    else expect([...hostIp.values()]).toContain(String(r.src_address));
    for (const col of ["protocol", "auth_result", "src_class"]) expect(EVIDENCE_VALUES[`remote_sessions.${col}`]).toContain(String(r[col]));
  }
  // the day a row is filed under is the day of its start
  const day = (d: number): string => new Date(Date.parse(`${MID.start}T00:00:00.000Z`) + d * 86_400_000).toISOString().slice(0, 10);
  const t = EVIDENCE_TABLES.find((x) => x.name === "remote_sessions")!;
  for (let d = 0; d < MID.days; d++) for (const r of evidenceNoise(t, d, company)) expect(String(r.start).slice(0, 10)).toBe(day(d));
  expect(new Set(remoteSessionSources(company)).size).toBeGreaterThanOrEqual(10);
  for (const a of remoteSessionSources(company)) expect(a).toMatch(DOC);
});

test("host_artifacts: valid rows that agree with the company, each kind in its own value lists", () => {
  const ha = rows.get("host_artifacts")!;
  expect(ha.length).toBeGreaterThan(20);
  const accounts = new Set(company.users.map((u) => u.account));
  const hosts = new Set(company.hosts.map((h) => h.name));
  for (const r of ha) {
    expect(String(r.ts)).toMatch(TS);
    expect(hosts.has(String(r.host))).toBe(true);
    expect(ARTIFACT_KINDS).toContain(String(r.kind));
    expect(EVIDENCE_VALUES["host_artifacts.location_class"]).toContain(String(r.location_class));
    expect(EVIDENCE_VALUES["host_artifacts.detail"]).toContain(String(r.detail));
    expect(accounts.has(String(r.account)) || String(r.kind) === "new_account").toBe(true);
    expect(String(r.name).length).toBeGreaterThan(0);
  }
});

test("exhibits: valid rows that agree with the company", () => {
  const ex = rows.get("exhibits")!;
  expect(ex.length).toBeGreaterThan(0);
  const accounts = new Set(company.users.map((u) => u.account));
  const hosts = new Set(company.hosts.map((h) => h.name));
  for (const r of ex) {
    expect(String(r.acquired_at)).toMatch(TS);
    expect(hosts.has(String(r.host))).toBe(true);
    expect(accounts.has(String(r.custodian_account))).toBe(true);
    expect(String(r.exhibit_id)).toMatch(/^EX-\d{4}$/);
    expect(String(r.claimed_hash)).toMatch(/^[0-9a-f]{64}$/);
    expect(Number.isSafeInteger(r.bytes) && Number(r.bytes) > 0).toBe(true);
    for (const col of ["method", "condition"]) expect(EVIDENCE_VALUES[`exhibits.${col}`]).toContain(String(r[col]));
    expect(EVIDENCE_VALUES["exhibits.copy_no"]).toContain(String(r.copy_no));
  }
});

test("no analyst-visible value names a storyline, a verdict or what the exhibits are for", () => {
  const bad = /storyline|intrusion|tamper|cybercrime|evidence|malicious|attacker|violation|forged|planted/i;
  for (const rs of rows.values()) for (const r of rs) for (const v of Object.values(r)) expect(String(v)).not.toMatch(bad);
});

test("the rows are a pure function of the parameters", () => {
  const again = makeCompany({ ...MID, evidence: true });
  for (const t of EVIDENCE_TABLES) {
    const a = Array.from({ length: t.partitioned ? MID.days : 1 }, (_, d) => evidenceNoise(t, d, again)).flat();
    expect(a).toEqual(rows.get(t.name)!);
  }
});

test("the evidence rows do not depend on insider", () => {
  const ins = makeCompany({ ...MID, insider: true, evidence: true });
  for (const t of EVIDENCE_TABLES) {
    const a = Array.from({ length: t.partitioned ? MID.days : 1 }, (_, d) => evidenceNoise(t, d, ins)).flat();
    expect(a, t.name).toEqual(rows.get(t.name)!);
  }
});

let base = "";
let plain: SynthBuild, withEv: SynthBuild | undefined;
let err: string | null = null;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-evidence-tables-"));
  plain = buildSynth(join(base, "org"), MID);
  try { withEv = buildSynth(join(base, "ev"), { ...MID, evidence: true }); } catch (e) { err = (e as Error).message; }
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

const tablesIn = (b: SynthBuild): string[] => { const db = new Database(b.lake, { readonly: true }); try { return (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name).sort(); } finally { db.close(); } };
const rowsOf = (b: SynthBuild, table: string): string => { const db = new Database(b.lake, { readonly: true }); try { return (db.query(`SELECT * FROM "${table}" ORDER BY rowid`).all() as object[]).map((r) => JSON.stringify(r)).join("\n"); } finally { db.close(); } };

test("an evidence build holds the three tables and an org build does not; the params record evidence", () => {
  expect(err).toBeNull();
  const have = tablesIn(plain);
  for (const n of NAMES) expect(have).not.toContain(n);
  expect(tablesIn(withEv!)).toEqual([...have, ...NAMES].sort());
  expect(withEv!.params).toMatchObject({ org: true, evidence: true });
  expect(withEv!.tables.filter((t) => NAMES.includes(t.name)).map((t) => t.name).sort()).toEqual(NAMES);
  for (const t of withEv!.tables.filter((x) => NAMES.includes(x.name))) expect(t.rows).toBeGreaterThan(0);
});

test("adding evidence moves nothing else: every other table's rows and the whole truth folder are the org build's", () => {
  expect(err).toBeNull();
  for (const n of tablesIn(plain).filter((x) => !x.startsWith("_"))) expect(rowsOf(withEv!, n), n).toBe(rowsOf(plain, n));
  expect(treeHash(withEv!.truth)).toBe(treeHash(plain.truth));
});

test("an evidence build is reproducible: the same parameters in a new folder give the same digest", () => {
  expect(err).toBeNull();
  const again = buildSynth(join(base, "ev2"), { ...MID, evidence: true });
  expect(again.digest).toBe(withEv!.digest);
});

test("replay equals live: the rows of the built lake hash to every exhibit's claimed hash (nothing between the noise and the lake changed a row)", () => {
  expect(err).toBeNull();
  const db = new Database(withEv!.lake, { readonly: true });
  try {
    const artifacts = db.query("SELECT * FROM host_artifacts").all() as Row[];
    const exhibits = db.query("SELECT * FROM exhibits ORDER BY exhibit_id, copy_no").all() as Row[];
    expect(exhibits.length).toBeGreaterThan(0);
    expect(artifacts.length).toBe(Array.from({ length: MID.days }, (_, d) => evidenceNoise(EVIDENCE_TABLES.find((t) => t.name === "host_artifacts")!, d, company)).flat().length);
    for (const e of exhibits) {
      const rows = exhibitRows(artifacts, String(e.host), String(e.acquired_at));
      expect(e.claimed_hash, String(e.exhibit_id)).toBe(exhibitHash(rows));
      expect(e.row_count).toBe(rows.length);
    }
  } finally { db.close(); }
});
