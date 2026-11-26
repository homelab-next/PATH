// SPDX-License-Identifier: Apache-2.0
import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonical } from "../base/canonical";
import type { Json } from "../base/canonical";
import { GENESIS, sha256Hex } from "../base/hash";
import { entryHash } from "./log";
import type { LogEntry } from "./log";

export interface VerifyReport {
  ok: boolean;
  entries: number;
  head: string;
  first_bad: { seq: number; reason: string } | null;
  bad_results: { query: string; state: "missing" | "differs" }[];
  head_found: boolean | null;
  line: string;
}

interface Row {
  seq: number;
  ts: string;
  type: string;
  payload: string;
  prev_hash: string;
  hash: string;
}

const TYPES = ["log.opened", "query.issued", "query.result", "query.failed"];

/**
 * Read-only. `results` is the folder of kept raw results (null: not checked). `head` is a hash the caller kept earlier.
 * The file is read as bytes and opened in memory, so a writer holding it exclusively does not block this and nothing is written.
 * The limits that follow from that: the whole log is held in memory, and a copy read while a commit is under way, or after a crash
 * left a hot journal beside the file, can be torn and fail; run it again once the writer is idle or the log has been reopened.
 */
export function verifyLog(path: string, opts: { results?: string | null; head?: string | null } = {}): VerifyReport {
  const rows = (Database.deserialize(readFileSync(path), true).query("SELECT * FROM entries ORDER BY seq").all() as Row[]);
  let firstBad: { seq: number; reason: string } | null = null;
  const bad = (seq: number, reason: string): void => {
    firstBad ??= { seq, reason };
  };
  let prev = GENESIS;
  let expected = 1;
  const issued = new Set<string>();
  const closed = new Set<string>();
  const results: { query: string; sha256: string }[] = [];
  const hashes = new Set<string>();
  for (const r of rows) {
    hashes.add(r.hash);
    if (firstBad) continue;
    if (r.seq !== expected) {
      bad(r.seq, r.seq > expected ? `seq ${expected} is missing` : `seq ${r.seq} is out of order`);
      continue;
    }
    expected++;
    let payload: Json;
    try {
      payload = JSON.parse(r.payload) as Json;
      if (typeof payload !== "object" || payload === null || Array.isArray(payload)) throw new Error("not an object");
    } catch {
      bad(r.seq, "the entry's payload is not a JSON object");
      continue;
    }
    if (!TYPES.includes(r.type)) {
      bad(r.seq, `unknown entry type ${r.type}`);
      continue;
    }
    if (r.prev_hash !== prev) {
      bad(r.seq, "the entry does not follow the one before it");
      continue;
    }
    let ok = false;
    try {
      const e: Omit<LogEntry, "hash"> = { seq: r.seq, ts: r.ts, type: r.type as LogEntry["type"], payload, prev_hash: r.prev_hash };
      ok = entryHash(e) === r.hash && canonical(payload) === r.payload;
    } catch {
      ok = false;
    }
    if (!ok) {
      bad(r.seq, "the entry's hash does not match its content");
      continue;
    }
    prev = r.hash;
    if (r.type === "query.issued") issued.add(`Q-${r.seq}`);
    else if (r.type === "query.result" || r.type === "query.failed") {
      const q = (payload as Record<string, Json>).query;
      if (typeof q !== "string" || !issued.has(q)) bad(r.seq, `query ${String(q)} was never issued`);
      else if (closed.has(q)) bad(r.seq, `query ${q} is closed twice`);
      else {
        closed.add(q);
        const res = (payload as Record<string, Json>).result;
        if (r.type === "query.result" && res && typeof res === "object" && !Array.isArray(res) && typeof res.sha256 === "string") results.push({ query: q, sha256: res.sha256 });
      }
    }
  }
  const badResults: VerifyReport["bad_results"] = [];
  if (opts.results) {
    for (const k of results) {
      const f = join(opts.results, k.sha256);
      if (!existsSync(f)) badResults.push({ query: k.query, state: "missing" });
      else if (sha256Hex(readFileSync(f)) !== k.sha256) badResults.push({ query: k.query, state: "differs" });
    }
  }
  const head = rows.length ? rows[rows.length - 1]!.hash : GENESIS;
  const headFound = opts.head == null ? null : opts.head === GENESIS || hashes.has(opts.head);
  const ok = firstBad === null && badResults.length === 0 && headFound !== false;
  let line: string;
  if (firstBad) line = `entry ${(firstBad as { seq: number }).seq}: ${(firstBad as { reason: string }).reason}`;
  else if (badResults.length) line = `result of ${badResults[0]!.query} is ${badResults[0]!.state}`;
  else if (headFound === false) line = "the kept head is not in the log";
  else line = `${rows.length} entries, chain intact, head ${head.slice(0, 12)}`;
  return { ok, entries: rows.length, head, first_bad: firstBad, bad_results: badResults, head_found: headFound, line };
}
