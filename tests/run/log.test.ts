// SPDX-License-Identifier: Apache-2.0
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GENESIS } from "../../src/base/hash";
import { entryHash, INTERRUPTED, LogBusyError, RunLog } from "../../src/run/log";
import { verifyLog } from "../../src/run/verify";

let dir = "";
let path = "";
let tick = 0;
const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "runlog-"));
  path = join(dir, "run-log.sqlite");
  tick = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("entries chain from GENESIS and read back as written", () => {
  const log = RunLog.open(path, { version: "0.1.0" }, { now });
  const a = log.append("query.issued", { pivot: "p", text: "select 1" });
  expect(a.seq).toBe(2);
  expect(log.read()[0]!.prev_hash).toBe(GENESIS);
  expect(a.prev_hash).toBe(log.read()[0]!.hash);
  expect(a.hash).toBe(entryHash({ seq: a.seq, ts: a.ts, type: a.type, payload: a.payload, prev_hash: a.prev_hash }));
  expect(log.head()).toEqual({ entries: 2, head: a.hash });
  log.close();
});
test("a second writer is refused", () => {
  const log = RunLog.open(path, {});
  expect(() => RunLog.open(path, {})).toThrow(LogBusyError);
  log.close();
});
test("rows cannot be changed or removed through SQL", () => {
  RunLog.open(path, {}).close();
  const db = new Database(path);
  expect(() => db.run("update entries set ts = 'x'")).toThrow("append-only");
  expect(() => db.run("delete from entries")).toThrow("append-only");
  db.close();
});
test("a query left open by a dead process is closed as failed at the next open", () => {
  const first = RunLog.open(path, {});
  const issued = first.append("query.issued", { pivot: "p" });
  first.close();
  const second = RunLog.open(path, {});
  const closed = second.read().find((e) => e.type === "query.failed")!;
  expect(closed.payload).toEqual({ query: `Q-${issued.seq}`, error: INTERRUPTED });
  expect(verifyLog(path).ok).toBe(true);
  second.close();
});
test("a payload that is not plain JSON is refused and nothing is written", () => {
  const log = RunLog.open(path, {});
  expect(() => log.append("query.issued", { n: Number.NaN } as never)).toThrow();
  expect(log.head().entries).toBe(1);
  log.close();
});
test("a query already closed is not closed again at the next open", () => {
  const first = RunLog.open(path, {});
  const q = first.append("query.issued", { pivot: "p" });
  first.append("query.result", { query: `Q-${q.seq}` });
  first.close();
  const second = RunLog.open(path, {});
  expect(second.read().filter((e) => e.type === "query.failed")).toEqual([]);
  second.close();
});
test("entries survive a reopen and keep the chain", () => {
  RunLog.open(path, { a: 1 }).close();
  const log = RunLog.open(path, { a: 2 });
  expect(log.head().entries).toBe(2);
  expect(verifyLog(path)).toMatchObject({ ok: true, entries: 2 });
  log.close();
});

test("the log file is readable by its owner only, even in a folder others may read", () => {
  chmodSync(dir, 0o755);
  const log = RunLog.open(path, { version: "test" }, { now });
  try {
    expect(statSync(path).mode & 0o777).toBe(0o600);
  } finally {
    log.close();
  }
});
