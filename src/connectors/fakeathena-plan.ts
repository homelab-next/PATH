// SPDX-License-Identifier: Apache-2.0
// The tables a statement on the fake lake opens, read from SQLite's own plan (EXPLAIN), which compiles the statement and executes none of it.
// The text checks see what a statement names; the plan sees what it reads, whatever spelling named it (a string literal, a quoted name).
import type { Database } from "bun:sqlite";
import { ConnectorError } from "./types";

const OPENS = new Set(["OpenRead", "OpenWrite", "ReopenIdx"]);
const VIRTUAL = new Set(["VOpen", "VFilter", "VColumn"]);
const LEADING_EXPLAIN = /^\s*explain\b(?:\s+query\s+plan\b)?\s*/i;

/**
 * The lake tables the statement opens (an index counts as its table), in name order, and whether it opens anything that is no lake table:
 * the schema, the temp database, an attached one or a virtual table (pragma_*, json_each and the like). A statement SQLite cannot compile
 * is a ConnectorError, as running it would be.
 */
export function planTables(db: Database, sql: string): { tables: string[]; foreign: boolean } {
  const roots = new Map<number, string>();
  const schema = db.prepare("SELECT tbl_name, rootpage FROM main.sqlite_master WHERE rootpage > 0");
  try {
    for (const r of schema.all() as { tbl_name: string; rootpage: number }[]) roots.set(r.rootpage, r.tbl_name.toLowerCase());
  } finally {
    schema.finalize();
  }
  let ops: { opcode: string; p2: number; p3: number }[];
  try {
    const stmt = db.prepare(`EXPLAIN ${sql.replace(LEADING_EXPLAIN, "")}`);
    try {
      ops = stmt.all() as { opcode: string; p2: number; p3: number }[];
    } finally {
      stmt.finalize();
    }
  } catch (err) {
    throw new ConnectorError(`the source refused the query: ${(err as Error).message}`);
  }
  const tables = new Set<string>();
  let foreign = false;
  for (const op of ops) {
    if (VIRTUAL.has(op.opcode)) foreign = true;
    if (!OPENS.has(op.opcode)) continue;
    const name = op.p3 === 0 ? roots.get(op.p2) : undefined;
    if (name === undefined) foreign = true;
    else tables.add(name);
  }
  return { tables: [...tables].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), foreign };
}
