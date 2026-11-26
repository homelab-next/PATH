// SPDX-License-Identifier: Apache-2.0
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical } from "../../src/base/canonical";
import type { Json } from "../../src/base/canonical";
import { GENESIS, sha256Hex } from "../../src/base/hash";
import { entryHash, RunLog } from "../../src/run/log";
import { verifyLog } from "../../src/run/verify";

let dir = "";
let path = "";
let results = "";
const RAW = "raw result bytes";
const RAW_HASH = sha256Hex(RAW);

/** Five entries: opened, issued Q-2, result Q-2, issued Q-4, failed Q-4. */
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "verifylog-"));
  path = join(dir, "run-log.sqlite");
  results = join(dir, "results");
  mkdirSync(results);
  writeFileSync(join(results, RAW_HASH), RAW);
  const log = RunLog.open(path, { version: "0.1.0" });
  log.append("query.issued", { pivot: "p" });
  log.append("query.result", { query: "Q-2", result: { sha256: RAW_HASH, bytes: RAW.length } });
  log.append("query.issued", { pivot: "p" });
  log.append("query.failed", { query: "Q-4", error: "boom" });
  log.close();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function raw(fn: (db: Database) => void): void {
  const db = new Database(path);
  db.run("drop trigger entries_no_update");
  db.run("drop trigger entries_no_delete");
  fn(db);
  db.close();
}
/** Rewrites seq 5 as a correctly chained entry with the given type and payload. */
function forgeLast(type: string, payload: Record<string, Json>): void {
  raw((db) => {
    const p = db.query("select hash from entries where seq = 4").get() as { hash: string };
    const e = { seq: 5, ts: "2026-01-01T00:00:00.000Z", type: type as never, payload, prev_hash: p.hash };
    db.run("update entries set ts=?, type=?, payload=?, prev_hash=?, hash=? where seq=5", [e.ts, e.type, canonical(payload), e.prev_hash, entryHash(e)]);
  });
}

test("an untouched log verifies", () => {
  expect(verifyLog(path)).toMatchObject({ ok: true, entries: 5, first_bad: null });
  expect(verifyLog(path).line).toMatch(/^5 entries, chain intact, head [0-9a-f]{12}$/);
});
test("a changed payload is found at its seq", () => {
  raw((db) => db.run(`update entries set payload = '{"pivot":"x"}' where seq = 3`));
  expect(verifyLog(path).first_bad).toEqual({ seq: 3, reason: "the entry's hash does not match its content" });
});
test("a removed entry is found as a gap", () => {
  raw((db) => db.run("delete from entries where seq = 3"));
  const r = verifyLog(path);
  expect(r.first_bad).toEqual({ seq: 4, reason: "seq 3 is missing" });
  expect(r.line).toBe("entry 4: seq 3 is missing");
  expect(r.ok).toBe(false);
});
test("a result recorded twice for one query is found", () => {
  forgeLast("query.result", { query: "Q-2" });
  expect(verifyLog(path).first_bad?.reason).toBe("query Q-2 is closed twice");
});
test("a result for a query that was never issued is found", () => {
  forgeLast("query.result", { query: "Q-9" });
  expect(verifyLog(path).first_bad?.reason).toBe("query Q-9 was never issued");
});
test("a kept head that is no longer in the log is reported", () => {
  expect(verifyLog(path, { head: "f".repeat(64) })).toMatchObject({ ok: false, head_found: false });
});
test("a kept head that is in the log is found, even when the log has grown", () => {
  const head = verifyLog(path).head;
  const log = RunLog.open(path, {});
  log.close();
  expect(verifyLog(path, { head })).toMatchObject({ ok: true, head_found: true });
  expect(verifyLog(path).head_found).toBeNull();
});
test("a kept result whose bytes changed is listed", () => {
  writeFileSync(join(results, RAW_HASH), "other");
  expect(verifyLog(path, { results }).bad_results).toEqual([{ query: "Q-2", state: "differs" }]);
  expect(verifyLog(path, { results }).ok).toBe(false);
});
test("a kept result that is gone is listed, and a good one is not", () => {
  expect(verifyLog(path, { results }).bad_results).toEqual([]);
  rmSync(join(results, RAW_HASH));
  expect(verifyLog(path, { results }).bad_results).toEqual([{ query: "Q-2", state: "missing" }]);
});
test("a first entry that does not start at GENESIS is found", () => {
  raw((db) => db.run(`update entries set prev_hash = '${"1".repeat(64)}' where seq = 1`));
  expect(verifyLog(path).first_bad?.seq).toBe(1);
  expect(GENESIS).toHaveLength(64);
});
test("verify does not write, and runs while a RunLog holds the file", () => {
  const log = RunLog.open(path, {});
  const before = readFileSync(path);
  const r = verifyLog(path);
  expect(r).toMatchObject({ ok: true, entries: 6 });
  expect(Buffer.compare(before, readFileSync(path))).toBe(0);
  log.close();
});
