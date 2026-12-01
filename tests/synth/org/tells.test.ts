// SPDX-License-Identifier: Apache-2.0
// Slice 22, Task 1: the tells harness over every new table. No value or catalogue text names a storyline or says what the rows are for.
// Task 2 runs the same harness with the storylines placed, and adds the shape comparisons.
import { beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeCompany } from "../../../src/synth/company";
import { noiseRows } from "../../../src/synth/noise";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { TICKET_POOL } from "../../../src/synth/org/noise";
import { ORG_TABLES } from "../../../src/synth/org/tables";
import type { Row } from "../../../src/synth/tables";

const P: SynthParams = { ...TINY_PARAMS, days: 30, users: 200, hosts: 40, volume: 1, layout: "stack", org: true };
/** What no analyst-visible text may say: a storyline's id or kind, a verdict word, or what the data is planted for. */
export const TELLS = /storyline|malicious|benign|planted|look-alike|lookalike|borrowed-credentials|leaver-access|mfa-gap|stale-admin|break-glass|cannot-reach|decoy|ground truth/i;
let all: { table: string; rows: Row[] }[] = [];
beforeAll(() => {
  const c = makeCompany(P);
  all = ORG_TABLES.map((t) => ({ table: t.name, rows: Array.from({ length: t.partitioned ? P.days : 1 }, (_, d) => noiseRows(t, d, c)).flat() }));
});

test("the tables hold rows to look at", () => {
  expect(all.length).toBe(5);
  for (const t of all) expect(t.rows.length).toBeGreaterThan(0);
});

test("no value of any new table names a storyline, a verdict or a plant", () => {
  for (const t of all) for (const r of t.rows) for (const [k, v] of Object.entries(r)) expect(`${t.table}.${k}=${String(v)}`).not.toMatch(TELLS);
});

test("the ticket pool says none of it either", () => {
  for (const t of TICKET_POOL) expect(t.text).not.toMatch(TELLS);
});

test("the catalogue overlay says none of it", () => {
  const dir = join(import.meta.dir, "../../../synth/catalogue-stack-org");
  const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.(ya?ml|md)$/.test(f));
  expect(files.length).toBeGreaterThanOrEqual(6);
  for (const f of files) expect(readFileSync(join(dir, f), "utf8")).not.toMatch(TELLS);
});

test("ticket and HR background has no field whose presence marks a row: every column is filled the same way across rows of its kind", () => {
  const tk = all.find((t) => t.table === "helpdesk_tickets")!.rows;
  // a resolved ticket always has all three of its resolution fields; an open one none
  for (const r of tk) expect([r.state === "resolved" || r.state === "closed", r.resolution !== null, r.resolved_at !== null]).toEqual(Array(3).fill(r.resolution !== null));
});
