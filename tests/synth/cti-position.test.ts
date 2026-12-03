// SPDX-License-Identifier: Apache-2.0
// Where a graded claim sits says nothing about it. Over many seeds (the seed is the unit), for each graded part, in each partition an analyst might window over (the claim's operator, its report, its
// vulnerability, the whole table) and by each column that orders rows without saying what a claim says, the graded claim's ordinal (from the start and from the end), its normalised rank and the size of
// its report are compared with a claim drawn at random from the same partition. Exact tests, Holm's correction over all of them. CTI_POSITION_SEEDS=n changes the number of seeds.
import { beforeAll, expect, test } from "bun:test";
import { generate, graded, type Gen, type R } from "../helpers/cti-gen";
import { holm, poissonBinomialP } from "../helpers/exact-tests";

const N = Number(process.env.CTI_POSITION_SEEDS ?? 400);
const ORDINALS = 20;
/** Columns that order rows without stating the claim. `rowid` is the lake's own order (the rows sorted by their canonical text). relation, likelihood, statement, indicator, rests_on and the like ARE the claim and are left out. */
const COLUMNS = ["rowid", "published", "period_from", "period_to", "report_id", "claim_id", "vendor"];
const PARTITIONS: Record<string, string> = { actor: "subject_actor", report: "report_id", cve: "cve", table: "" };

let seeds: Gen[] = [];
beforeAll(() => { seeds = Array.from({ length: N }, (_, i) => generate(1000 + i)); }, 200_000);

const canonicalText = (r: R): string => JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]]));

interface Slot { hit: number; ps: number[] }
const slot = (m: Map<string, Slot>, k: string): Slot => { let s = m.get(k); if (s === undefined) { s = { hit: 0, ps: [] }; m.set(k, s); } return s; };

test(`no ordinal position, rank or report size predicts a graded claim (${N} seeds)`, () => {
  const slots = new Map<string, Slot>();
  /** per test name: each seed's normalised rank minus one half, and that rank's variance under a random pick */
  const ranks = new Map<string, { sum: number; variance: number; n: number }>();
  const columns = new Set<string>();
  const ids = new Set<string>();
  for (const g of seeds) {
    const lake = [...g.reports].map((r) => ({ r, key: canonicalText(r) })).sort((a, b) => (a.key < b.key ? -1 : 1)).map((x) => x.r);
    const rowid = new Map(lake.map((r, i) => [r, i]));
    const byClaim = new Map(g.reports.map((r) => [r.claim_id!, r]));
    const reportSize = new Map<string, number>();
    for (const r of g.reports) reportSize.set(r.report_id!, (reportSize.get(r.report_id!) ?? 0) + 1);
    const sorted = new Map<string, R[]>();
    for (const [part, claim] of graded(g)) {
      ids.add(part);
      const me = byClaim.get(claim)!;
      // the size of its report, against a claim of the same operator drawn at random
      const mine = g.reports.filter((r) => r.subject_actor === me.subject_actor);
      for (let k = 1; k <= 6; k++) {
        const s = slot(slots, `${part} report-size=${k}`);
        s.ps.push(mine.filter((r) => reportSize.get(r.report_id!) === k).length / mine.length);
        if (reportSize.get(me.report_id!) === k) s.hit++;
      }
      for (const [partition, key] of Object.entries(PARTITIONS)) {
        if (key !== "" && me[key] === "") continue;
        for (const column of COLUMNS) {
          if (column !== "rowid" && me[column] === undefined) continue;
          columns.add(column);
          const at = `${partition}|${key === "" ? "" : me[key]}|${column}`;
          let rows = sorted.get(at);
          if (rows === undefined) {
            rows = g.reports.filter((r) => key === "" || r[key] === me[key]).sort((a, b) => {
              if (column !== "rowid" && a[column] !== b[column]) return a[column]! < b[column]! ? -1 : 1;
              return rowid.get(a)! - rowid.get(b)!;
            });
            sorted.set(at, rows);
          }
          const n = rows.length, i = rows.indexOf(me);
          if (n < 2) continue;
          const name = `${part} ${partition} by ${column}`;
          for (let k = 1; k <= ORDINALS; k++) {
            const first = slot(slots, `${name} ordinal ${k}`), last = slot(slots, `${name} ordinal ${k} from the end`);
            const p = k <= n ? 1 / n : 0;
            first.ps.push(p); last.ps.push(p);
            if (i === k - 1) first.hit++;
            if (n - 1 - i === k - 1) last.hit++;
          }
          const rank = ranks.get(name) ?? { sum: 0, variance: 0, n: 0 };
          rank.sum += i / (n - 1) - 0.5; rank.variance += (n + 1) / (12 * (n - 1)); rank.n++;
          ranks.set(name, rank);
        }
      }
    }
  }
  expect([...ids].sort()).toHaveLength(6);
  expect(columns.size).toBeGreaterThanOrEqual(5);
  const erfc = (x: number): number => { const t = 1 / (1 + 0.5 * Math.abs(x)); const y = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))); return x >= 0 ? y : 2 - y; };
  const tests = [
    ...[...slots].filter(([, s]) => s.ps.some((p) => p > 0 && p < 1)).map(([name, s]) => ({ name: `${name} (${s.hit} of ${s.ps.length})`, p: poissonBinomialP(s.ps, s.hit) })),
    ...[...ranks].filter(([, r]) => r.n > 20).map(([name, r]) => ({ name: `${name} mean rank ${(0.5 + r.sum / r.n).toFixed(3)}`, p: erfc(Math.abs(r.sum) / Math.sqrt(2 * r.variance)) })),
  ];
  expect(tests.length).toBeGreaterThan(1000);
  const out = holm(tests);
  console.log(`position sweep: ${N} seeds, ${tests.length} tests, ${out.length} rejected, smallest p ${Math.min(...tests.map((t) => t.p)).toExponential(1)}, Holm first threshold ${(0.05 / tests.length).toExponential(1)}`);
  expect(out.slice(0, 20)).toEqual([]);
}, 240_000);
