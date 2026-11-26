// SPDX-License-Identifier: Apache-2.0
import { Database } from "bun:sqlite";
import { chmodSync } from "node:fs";
import { canonical } from "../base/canonical";
import type { Json } from "../base/canonical";
import { GENESIS, sha256Hex } from "../base/hash";

export type LogType = "log.opened" | "query.issued" | "query.result" | "query.failed";
export interface LogEntry {
  seq: number;
  ts: string;
  type: LogType;
  payload: Record<string, Json>;
  prev_hash: string;
  hash: string;
}

export class LogBusyError extends Error {
  constructor(message = "another process holds the run log") {
    super(message);
    this.name = "LogBusyError";
  }
}

export const INTERRUPTED = "the service stopped before the answer was recorded";

/** sha256Hex(prev_hash + "\n" + canonical({ seq, ts, type, payload })) */
export function entryHash(e: Omit<LogEntry, "hash">): string {
  return sha256Hex(e.prev_hash + "\n" + canonical({ seq: e.seq, ts: e.ts, type: e.type, payload: e.payload }));
}

interface Row {
  seq: number;
  ts: string;
  type: string;
  payload: string;
  prev_hash: string;
  hash: string;
}

function toEntry(r: Row): LogEntry {
  return { seq: r.seq, ts: r.ts, type: r.type as LogType, payload: JSON.parse(r.payload) as Record<string, Json>, prev_hash: r.prev_hash, hash: r.hash };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS entries(seq INTEGER PRIMARY KEY, ts TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS entries_no_update BEFORE UPDATE ON entries BEGIN SELECT RAISE(ABORT, 'the log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS entries_no_delete BEFORE DELETE ON entries BEGIN SELECT RAISE(ABORT, 'the log is append-only'); END;
`;

function isBusy(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code ?? "";
  const msg = err instanceof Error ? err.message : "";
  return code.startsWith("SQLITE_BUSY") || code.startsWith("SQLITE_LOCKED") || /database is locked|busy/i.test(msg);
}

export class RunLog {
  private constructor(
    private readonly db: Database,
    private readonly now: () => Date,
  ) {}

  /** Opens or creates the file, holds the writer lock, closes every issued query that has no result or failure with query.failed (INTERRUPTED), then appends log.opened with `opened`. Throws LogBusyError when another process holds the lock. */
  static open(path: string, opened: Record<string, Json>, opts: { now?: () => Date } = {}): RunLog {
    canonical(opened); // refuse a payload that is not plain JSON before the file is touched
    const db = new Database(path, { create: true });
    chmodSync(path, 0o600); // the queries, values and whys are the owner's alone, whatever the folder allows; journals take this mode
    const log = new RunLog(db, opts.now ?? (() => new Date()));
    try {
      db.run("PRAGMA busy_timeout = 0");
      db.run("PRAGMA locking_mode = EXCLUSIVE");
      db.run("BEGIN IMMEDIATE");
      try {
        db.exec(SCHEMA);
        const open = db
          .query(
            `SELECT seq FROM entries i WHERE type = 'query.issued' AND NOT EXISTS
             (SELECT 1 FROM entries c WHERE c.type IN ('query.result','query.failed') AND json_extract(c.payload, '$.query') = 'Q-' || i.seq) ORDER BY seq`,
          )
          .all() as { seq: number }[];
        for (const q of open) log.insert("query.failed", { query: `Q-${q.seq}`, error: INTERRUPTED });
        log.insert("log.opened", opened);
        db.run("COMMIT");
      } catch (err) {
        try {
          db.run("ROLLBACK");
        } catch {
          // no transaction was begun
        }
        throw err;
      }
    } catch (err) {
      try {
        db.close();
      } catch {
        // already closed
      }
      if (isBusy(err)) throw new LogBusyError();
      throw err;
    }
    return log;
  }

  private insert(type: LogType, payload: Record<string, Json>): LogEntry {
    const last = this.db.query("SELECT seq, hash FROM entries ORDER BY seq DESC LIMIT 1").get() as { seq: number; hash: string } | null;
    const base = { seq: (last?.seq ?? 0) + 1, ts: this.now().toISOString(), type, payload, prev_hash: last?.hash ?? GENESIS };
    const hash = entryHash(base); // throws on a payload that is not plain JSON, before any write
    this.db.run("INSERT INTO entries(seq, ts, type, payload, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?)", [
      base.seq,
      base.ts,
      base.type,
      canonical(payload),
      base.prev_hash,
      hash,
    ]);
    return { ...base, hash };
  }

  append(type: Exclude<LogType, "log.opened">, payload: Record<string, Json>): LogEntry {
    canonical(payload);
    this.db.run("BEGIN IMMEDIATE");
    try {
      const e = this.insert(type, payload);
      this.db.run("COMMIT");
      return e;
    } catch (err) {
      this.db.run("ROLLBACK");
      throw err;
    }
  }

  read(from = 1, limit = 1_000_000): LogEntry[] {
    return (this.db.query("SELECT * FROM entries WHERE seq >= ? ORDER BY seq LIMIT ?").all(from, limit) as Row[]).map(toEntry);
  }

  head(): { entries: number; head: string } {
    const r = this.db.query("SELECT COUNT(*) AS n, (SELECT hash FROM entries ORDER BY seq DESC LIMIT 1) AS h FROM entries").get() as { n: number; h: string | null };
    return { entries: r.n, head: r.h ?? GENESIS };
  }

  close(): void {
    this.db.close();
  }
}
