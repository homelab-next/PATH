// SPDX-License-Identifier: Apache-2.0
// The tells sweep of the cti option (docs/cti.md). Two questions, over several seeds. (1) In intel_reports and ioc_feed, can the rows of the operator the rollups ask about be told from the other operators'
// rows by anything but what they say? Every value of every descriptive column, the publication timing, the counts and the id order are compared. (2) Does linking the three storylines open a structural tell
// in the lake, judged by the hardening sweep's detector (tests/helpers/stack-tells.ts)? The relations an analyst is meant to find are listed in INTENDED_SIGNALS (written before the generator).
// For (1) the SEED is the unit: each feature gives, per seed, one number for each of the five operators, and a relabelling permutation test (tests/helpers/exact-tests.ts) asks whether the asked-about one
// differs from what any of them would give; Holm's correction over every feature tested, family level 0.05, no tolerance floor. Position within a partition is cti-position.test.ts's.
// Default: 200 seeds for the tables (CTI_TABLE_SEEDS=n) and 15, 21, 42 for the lake (CTI_SEEDS=3,7,11 reads other seeds).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth } from "../../src/synth/build";
import { TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { labelLake, persistent, sweep, type Cls, type Tell } from "../helpers/stack-tells";
import { INTENDED_SIGNALS } from "../helpers/stack-intended";
import { generate, type Gen, type R } from "../helpers/cti-gen";
import { holm, relabelP } from "../helpers/exact-tests";

const OTHER = process.env.CTI_SEEDS?.split(",").map((x) => Number(x));
const N = Number(process.env.CTI_TABLE_SEEDS ?? 200);
const LAKE_SEEDS = OTHER ?? [15, 21, 42];
const MEMBERS = ["crypto-miner", "password-spray", "phish-chain"];
const ASSERTED: Cls[] = ["value", "rule", "time", "lag", "cadence", "count", "fanout", "size", "id", "queue", "join"];

let seen: Gen[] = [];
const lakeTells: { seed: number; tells: Tell[] }[] = [];
let base = "";

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-cti-sweep-"));
  seen = Array.from({ length: N }, (_, i) => generate(5000 + i));
  for (const seed of LAKE_SEEDS) {
    const dir = join(base, `l${seed}`);
    const b = buildSynth(dir, { ...TINY_PARAMS, days: 14, users: 100, hosts: 60, sites: 3, volume: 0.5, layout: "stack", seed, hardened: true, cti: true } as SynthParams);
    lakeTells.push({ seed, tells: sweep(labelLake(b.dir)).filter((t) => MEMBERS.includes(t.storyline) && ASSERTED.includes(t.cls)) });
    rmSync(dir, { recursive: true, force: true });
  }
}, 280_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

/** The asked-about operator first, then the others. */
const actorsOf = (g: Gen): string[] => [g.actor, ...[...new Set(g.reports.map((r) => r.subject_actor!).filter((a) => a !== "" && a !== g.actor))].sort()];
const hourBand = (t: string): string => String(Math.floor(Number(t.slice(11, 13)) / 6));
const days = (a: string, b: string): number => Math.floor((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** The descriptive features of one row: none of them names who the row is about. */
function features(table: "reports" | "feed" | "history", r: R, reportSize: Map<string, number>): [string, string][] {
  if (table === "reports") {
    return [
      ["vendor", r.vendor!], ["relation", r.relation!], ["likelihood", r.likelihood!], ["indicator_type", r.indicator_type!], ["rests", r.rests_on === "" ? "own" : "rests"],
      ["hour", hourBand(r.published!)], ["weekday", String(new Date(r.published!).getUTCDay())], ["has_cve", r.cve === "" ? "no" : "yes"], ["has_nation", r.nation === "" ? "no" : "yes"],
      ["report_size", String(Math.min(5, reportSize.get(r.report_id!)!))], ["period_days", r.period_from === undefined || r.period_from === "" ? "none" : String(Math.floor(days(r.period_from, r.period_to!) / 3))],
    ];
  }
  if (table === "feed") {
    return [["type", r.type!], ["confidence", r.confidence!], ["reliability", r.reliability!], ["source", r.source!], ["tag", r.tag!], ["span", String(Math.min(4, Math.floor(days(r.first_seen!, r.last_seen!) / 7)))], ["hour", hourBand(r.first_seen!)]];
  }
  return [["state", r.state!], ["tenants", r.tenants === null || Number(r.tenants) === 0 ? "0" : Number(r.tenants) === 1 ? "1" : "many"], ["type", r.type!]];
}

/** Per feature, per seed: one number for each operator (the asked-about one first). */
function perSeed(): Map<string, number[][]> {
  const out = new Map<string, number[][]>();
  const put = (name: string, s: number, values: number[]): void => {
    let m = out.get(name);
    if (m === undefined) { m = Array.from({ length: seen.length }, () => []); out.set(name, m); }
    m[s] = values;
  };
  seen.forEach((g, s) => {
    const actors = actorsOf(g);
    const size = new Map<string, number>();
    for (const r of g.reports) size.set(r.report_id!, (size.get(r.report_id!) ?? 0) + 1);
    const of = (a: string): { reports: R[]; feed: R[]; history: R[] } => {
      const reports = g.reports.filter((r) => r.subject_actor === a);
      const named = new Set(reports.map((r) => r.indicator!).filter((x) => x !== ""));
      return { reports, feed: g.feed.filter((f) => named.has(f.indicator!)), history: g.history.filter((h) => named.has(h.indicator!)) };
    };
    const rows = actors.map(of);
    // which columns a claim leaves empty, together
    const pattern = (r: R): string => ["cve", "nation", "indicator", "indicator_type", "rests_on", "period_from"].filter((c) => r[c] === "").join("+") || "none";
    // pairs of descriptive features of one row
    const combos: Record<"reports" | "feed" | "history", [string, string][]> = {
      reports: [["relation", "likelihood"], ["relation", "indicator_type"], ["relation", "rests"], ["relation", "report_size"], ["relation", "period_days"], ["likelihood", "indicator_type"], ["likelihood", "rests"]],
      feed: [["type", "confidence"], ["type", "reliability"], ["type", "tag"]],
      history: [["type", "state"], ["state", "tenants"]],
    };
    const shares = (lists: string[][]): Map<string, number>[] => lists.map((list) => { const c = new Map<string, number>(); for (const k of list) c.set(k, (c.get(k) ?? 0) + 1); return new Map([...c].map(([k, n]) => [k, n / list.length])); });
    const group = (prefix: string, lists: string[][]): void => { const share = shares(lists); for (const key of new Set(share.flatMap((m) => [...m.keys()]))) put(`${prefix} ${key}`, s, share.map((m) => m.get(key) ?? 0)); };
    group("empty columns", rows.map((x) => x.reports.map(pattern)));
    for (const table of ["reports", "feed", "history"] as const) {
      group(`${table} pair`, rows.map((x) => x[table].flatMap((r) => { const f = new Map(features(table, r, size)); return combos[table].map(([a, b]) => `${a}=${f.get(a)} & ${b}=${f.get(b)}`); })));
    }
    // per indicator an operator's claims name: how many history rows it has, how many feed rows, how many claims
    const named = rows.map((x) => [...new Set(x.reports.map((r) => r.indicator!).filter((i) => i !== ""))]);
    group("history rows of an indicator", rows.map((x, a) => named[a]!.map((i) => String(Math.min(3, x.history.filter((h) => h.indicator === i).length)))));
    group("feed rows of an indicator", rows.map((x, a) => named[a]!.map((i) => String(Math.min(3, x.feed.filter((h) => h.indicator === i).length)))));
    group("claims of an indicator", rows.map((x, a) => named[a]!.map((i) => String(Math.min(5, x.reports.filter((r) => r.indicator === i).length)))));
    group("indicator type and history rows", rows.map((x, a) => named[a]!.map((i) => `${x.reports.find((r) => r.indicator === i)!.indicator_type} ${Math.min(3, x.history.filter((h) => h.indicator === i).length)}`)));
    for (const table of ["reports", "feed", "history"] as const) {
      const share = rows.map((x) => { const c = new Map<string, number>(); for (const r of x[table]) for (const [k, v] of features(table, r, size)) c.set(`${k}=${v}`, (c.get(`${k}=${v}`) ?? 0) + 1); return new Map([...c].map(([k, n]) => [k, n / x[table].length])); });
      for (const key of new Set(share.flatMap((m) => [...m.keys()]))) put(`${table} ${key}`, s, share.map((m) => m.get(key) ?? 0));
    }
    put("count claims", s, rows.map((x) => x.reports.length));
    put("count reports", s, rows.map((x) => new Set(x.reports.map((r) => r.report_id)).size));
    put("count indicators", s, rows.map((x) => new Set(x.reports.map((r) => r.indicator)).size));
    put("count feed rows", s, rows.map((x) => x.feed.length));
    put("count history rows", s, rows.map((x) => x.history.length));
    for (const column of ["claim_id", "report_id", "published"]) {
      const order = [...g.reports].sort((a, b) => (a[column]! < b[column]! ? -1 : a[column]! > b[column]! ? 1 : 0));
      const at = new Map(order.map((r, i) => [r, i / order.length]));
      put(`mean rank by ${column}`, s, rows.map((x) => x.reports.reduce((a, r) => a + at.get(r)!, 0) / x.reports.length));
    }
  });
  // a value no row of a seed holds is a share of 0 for every operator of that seed
  for (const m of out.values()) for (let s = 0; s < m.length; s++) if (m[s] === undefined || m[s]!.length === 0) m[s] = [0, 0, 0, 0, 0];
  return out;
}

describe("the open-source tables", () => {
  test("every seed has five operators, and the one asked about changes with the seed, in name and in place in the alphabet", () => {
    for (const g of seen) expect(actorsOf(g).length, `seed ${g.seed}`).toBe(5);
    expect(new Set(seen.map((g) => g.actor)).size).toBeGreaterThanOrEqual(5);
    expect(new Set(seen.map((g) => actorsOf(g).sort().indexOf(g.actor))).size).toBe(5);
  });
  test(`no feature of its rows, counts or ids sets the asked-about operator apart (${N} seeds, relabelling test, Holm)`, () => {
    const tests = [...perSeed()].map(([name, m]) => { let x = relabelP(m); if (x.p < 0.005) x = relabelP(m, 400_000); return { name: `${name} gap ${x.gap.toFixed(3)}`, p: x.p }; });
    expect(tests.length).toBeGreaterThan(200);
    const out = holm(tests);
    const least = [...tests].sort((a, b) => a.p - b.p)[0]!;
    console.log(`table sweep: ${N} seeds, ${tests.length} features, ${out.length} rejected, smallest p ${least.p.toExponential(1)} (${least.name}), Holm first threshold ${(0.05 / tests.length).toExponential(1)}`);
    expect(out).toEqual([]);
  }, 200_000);
  test("the test sees a gap it is given: one vendor's name on a tenth more of the asked-about operator's rows is rejected", () => {
    const m = perSeed();
    const vendor = [...m].find(([k]) => k.startsWith("reports vendor="))![1];
    expect(relabelP(vendor.map((x) => [x[0]! + 0.1, ...x.slice(1)]), 400_000).p).toBeLessThan(0.05 / m.size);
  }, 200_000);
});

describe("the lake with the three storylines linked, hardened", () => {
  test("the relations meant to be found are listed", () => {
    expect(INTENDED_SIGNALS.filter((s) => s.feature.startsWith("relation:") && s.storylines.join() === MEMBERS.join()).length).toBeGreaterThanOrEqual(6);
  });
  for (const id of MEMBERS) {
    test(`${id}: no structural tell on any seed, no statistical tell on two`, () => {
      const mine = persistent(lakeTells.map((r) => ({ seed: r.seed, tells: r.tells.filter((t) => t.storyline === id) })));
      expect(mine.map((t) => `${t.cls} ${t.key} seeds ${t.seeds.join(",")} (${t.detail})`).slice(0, 40), id).toEqual([]);
    });
  }
});
