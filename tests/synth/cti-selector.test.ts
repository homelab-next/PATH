// SPDX-License-Identifier: Apache-2.0
// The wording alone picks no graded claim. For each graded part, every selector an analyst might write from one column value, or from two, over the rows the question is about (the asked-about operator's
// claims; for `anchor`, the claims about its vulnerability) is tried on every seed: how often does it return exactly the graded claim and nothing else? Chance (a vendor name that happens to leave one
// row) stays low; a pattern with a fixed slot is near 1. CTI_SELECTOR_SEEDS=n changes the number of seeds.
import { beforeAll, expect, test } from "bun:test";
import { generate, graded, type Gen, type R } from "../helpers/cti-gen";

const N = Number(process.env.CTI_SELECTOR_SEEDS ?? 400);
/** A selector may return exactly the graded claim on at most this share of the seeds. */
const MOST = 0.2;

let seeds: Gen[] = [];
beforeAll(() => { seeds = Array.from({ length: N }, (_, i) => generate(2000 + i)); }, 200_000);

/** The columns a selector may name, and what each row holds there. Ids and times are left out: their values differ in every seed (their order is cti-position.test.ts's). */
function columns(g: Gen): (r: R) => [string, string][] {
  const size = new Map<string, number>(), about = new Map<string, Set<string>>();
  for (const r of g.reports) { size.set(r.report_id!, (size.get(r.report_id!) ?? 0) + 1); about.set(r.report_id!, (about.get(r.report_id!) ?? new Set()).add(r.relation!)); }
  const cve = g.truths.find((t) => t.storyline === "intel-cve")!.task.starting[0]!.value;
  return (r) => [
    ["relation", r.relation!], ["likelihood", r.likelihood!], ["vendor", r.vendor!], ["indicator_type", r.indicator_type!], ["rests", r.rests_on === "" ? "own" : "rests"],
    ["subject", r.subject_actor === g.actor ? "asked" : "other"], ["nation", r.nation === "" ? "none" : "named"], ["cve", r.cve === "" ? "none" : r.cve === cve ? "asked" : "other"],
    ["report_size", String(size.get(r.report_id!))], ["report_kinds", [...about.get(r.report_id!)!].sort().join("+")],
  ];
}

test(`no one column value or pair of values returns just the graded claim, for any graded part (${N} seeds)`, () => {
  const exact = new Map<string, number>();
  const parts = new Set<string>();
  const fewest = new Map<string, number>();
  for (const g of seeds) {
    const of = columns(g);
    const cve = g.truths.find((t) => t.storyline === "intel-cve")!.task.starting[0]!.value;
    for (const [part, claim] of graded(g)) {
      parts.add(part);
      const rows = g.reports.filter((r) => (part === "anchor" ? r.cve === cve : r.subject_actor === g.actor));
      const matched = new Map<string, string[]>();
      for (const r of rows) {
        const f = of(r).map(([k, v]) => `${k}=${v}`);
        for (let i = 0; i < f.length; i++) for (let j = i; j < f.length; j++) {
          const name = i === j ? f[i]! : `${f[i]} & ${f[j]}`;
          const list = matched.get(name);
          if (list === undefined) matched.set(name, [r.claim_id!]); else list.push(r.claim_id!);
        }
      }
      for (const [name, ids] of matched) if (ids.length === 1 && ids[0] === claim) exact.set(`${part}: ${name}`, (exact.get(`${part}: ${name}`) ?? 0) + 1);
      // the claims that share the graded one's relation and likelihood
      const me = rows.find((r) => r.claim_id === claim)!;
      const alike = rows.filter((r) => r.relation === me.relation && r.likelihood === me.likelihood).length;
      fewest.set(part, (fewest.get(part) ?? 0) + (alike === 1 ? 1 : 0));
    }
  }
  expect([...parts].sort()).toHaveLength(6);
  const worst = [...exact].map(([name, n]) => ({ name, share: n / N })).sort((a, b) => b.share - a.share);
  console.log(`selector sweep: ${N} seeds, worst ${worst[0]!.share.toFixed(3)} (${worst[0]!.name}); graded alone in its relation and likelihood: ${[...fewest].map(([p, n]) => `${p} ${(n / N).toFixed(3)}`).join(", ")}`);
  expect(worst.filter((x) => x.share > MOST).map((x) => `${x.share.toFixed(3)} ${x.name}`).slice(0, 20)).toEqual([]);
}, 200_000);

test("\"almost certain\" is on claims the record shows, on graded and on ungraded ones; expectations vary in number and in likelihood", () => {
  const counts = new Set<number>(), terms = new Set<string>();
  let shown = 0, sure = 0;
  for (const g of seeds) {
    const mine = g.reports.filter((r) => r.subject_actor === g.actor);
    const next = mine.filter((r) => r.relation === "expected-next");
    counts.add(next.length);
    for (const r of next) terms.add(r.likelihood!);
    expect(next.filter((r) => r.likelihood === "almost certain").length, `seed ${g.seed}`).toBeGreaterThanOrEqual(2);
    sure += mine.filter((r) => r.likelihood === "almost certain").length;
    // a live claim of a value the record holds allocated for the whole period
    const live = mine.filter((r) => r.relation === "live" && r.likelihood === "almost certain");
    shown += live.filter((r) => g.history.some((h) => h.indicator === r.indicator && h.state !== "unallocated" && h.held_from! <= r.period_from! && h.held_to! >= r.period_to!)).length;
  }
  expect(counts.size).toBeGreaterThanOrEqual(3);
  expect(terms.size).toBeGreaterThanOrEqual(3);
  expect(shown).toBeGreaterThan(N / 2);
  expect(sure).toBeGreaterThan(5 * N);
}, 200_000);
