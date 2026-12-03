// SPDX-License-Identifier: Apache-2.0
// The tells sweep of the cti option (docs/cti.md). Two questions, over several seeds. (1) In intel_reports and ioc_feed, can the rows of the operator the rollups ask about be told from the other operators'
// rows by anything but what they say? Every value of every descriptive column, the publication timing, the counts and the id order are compared. (2) Does linking the three storylines open a structural tell
// in the lake, judged by the hardening sweep's detector (tests/helpers/stack-tells.ts)? The relations an analyst is meant to find are listed in INTENDED_SIGNALS (written before the generator).
// Default: seeds 15 to 22 for the tables and 15, 21, 42 for the lake. CTI_SEEDS=3,7,11 reads other seeds.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth } from "../../src/synth/build";
import { TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { labelLake, persistent, sweep, type Cls, type Tell } from "../helpers/stack-tells";
import { INTENDED_SIGNALS } from "../helpers/stack-intended";

const OTHER = process.env.CTI_SEEDS?.split(",").map((x) => Number(x));
const SEEDS = OTHER ?? [15, 16, 17, 18, 19, 20, 21, 22];
const LAKE_SEEDS = OTHER ?? [15, 21, 42];
const MEMBERS = ["crypto-miner", "password-spray", "phish-chain"];
const ASSERTED: Cls[] = ["value", "rule", "time", "lag", "cadence", "count", "fanout", "size", "id", "queue", "join"];

type R = Record<string, string>;
interface Seen { seed: number; actor: string; reports: R[]; feed: R[] }
const seen: Seen[] = [];
const lakeTells: { seed: number; tells: Tell[] }[] = [];
let base = "";

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-cti-sweep-"));
  for (const seed of SEEDS) {
    const b = buildSynth(join(base, `t${seed}`), { ...TINY_PARAMS, layout: "stack", seed, cti: true } as SynthParams);
    const db = new Database(b.lake, { readonly: true });
    try {
      const names = (db.query("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map((r) => r.name);
      const rows = (t: string): R[] => (names.includes(t) ? (db.query(`select * from ${t} order by rowid`).all() as R[]) : []);
      let actor = "";
      try { actor = JSON.parse(readFileSync(join(b.truth, "intel-actor.json"), "utf8")).task.starting[0].value; } catch { /* no option yet */ }
      seen.push({ seed, actor, reports: rows("intel_reports"), feed: rows("ioc_feed") });
    } finally { db.close(); }
    rmSync(join(base, `t${seed}`), { recursive: true, force: true });
  }
  for (const seed of LAKE_SEEDS) {
    const dir = join(base, `l${seed}`);
    const b = buildSynth(dir, { ...TINY_PARAMS, days: 14, users: 100, hosts: 60, sites: 3, volume: 0.5, layout: "stack", seed, hardened: true, cti: true } as SynthParams);
    lakeTells.push({ seed, tells: sweep(labelLake(b.dir)).filter((t) => MEMBERS.includes(t.storyline) && ASSERTED.includes(t.cls)) });
    rmSync(dir, { recursive: true, force: true });
  }
}, 280_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

/** The operator of each feed row: the actor whose reports name its indicator, or "" for a row no operator's report names. */
const feedOwner = (s: Seen): Map<R, string> => {
  const by = new Map<string, string>();
  for (const r of s.reports) if (r.indicator !== "" && r.actor !== "") by.set(r.indicator!, r.actor!);
  return new Map(s.feed.map((f) => [f, by.get(f.indicator!) ?? ""]));
};
const actorsOf = (s: Seen): string[] => [...new Set(s.reports.map((r) => r.actor!).filter((a) => a !== ""))].sort();
const hourBand = (t: string): string => String(Math.floor(Number(t.slice(11, 13)) / 6));
const dayAfter = (a: string, b: string): number => Math.floor((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** The descriptive features of one row: none of them names who the row is about. */
const reportFeatures = (r: R): [string, string][] => [
  ["vendor", r.vendor!], ["relation", r.relation!], ["likelihood", r.likelihood!], ["indicator_type", r.indicator_type!], ["based", r.based_on === "" ? "own" : "based"],
  ["hour", hourBand(r.published!)], ["weekday", String(new Date(r.published!).getUTCDay())], ["ms", r.published!.slice(19)], ["has_cve", r.cve === "" ? "no" : "yes"], ["has_nation", r.nation === "" ? "no" : "yes"],
];
const feedFeatures = (f: R): [string, string][] => [
  ["type", f.type!], ["confidence", f.confidence!], ["reliability", f.reliability!], ["source", f.source!], ["tag", f.tag!], ["span", String(Math.min(4, Math.floor(dayAfter(f.first_seen!, f.last_seen!) / 7)))],
  ["hour", hourBand(f.first_seen!)], ["ms", f.first_seen!.slice(19)],
];

/** For each `column=value`: the share of the asked-about operator's rows with it and of the other operators', pooled over the seeds. */
function shares(rows: (s: Seen) => { mine: [string, string][][]; others: [string, string][][] }): Map<string, { mine: number; others: number; n: number; limit: number }> {
  const count = new Map<string, { m: number; o: number }>();
  let m = 0, o = 0;
  for (const s of seen) {
    const x = rows(s);
    m += x.mine.length; o += x.others.length;
    for (const [side, list] of [["m", x.mine], ["o", x.others]] as const) {
      for (const features of list) for (const [k, v] of features) { const key = `${k}=${v}`; const c = count.get(key) ?? { m: 0, o: 0 }; c[side]++; count.set(key, c); }
    }
  }
  // a gap is a tell past 0.08 AND past three standard errors of two samples this size (the values are drawn alike, so chance alone reaches two)
  return new Map([...count].map(([k, c]) => { const pooled = (c.m + c.o) / Math.max(1, m + o); return [k, { mine: c.m / Math.max(1, m), others: c.o / Math.max(1, o), n: c.m + c.o, limit: Math.max(0.08, 3 * Math.sqrt(pooled * (1 - pooled) * (1 / Math.max(1, m) + 1 / Math.max(1, o)))) }]; }));
}
const apart = (all: Map<string, { mine: number; others: number; n: number; limit: number }>): string[] =>
  [...all].filter(([, c]) => Math.abs(c.mine - c.others) > c.limit || (c.n >= 10 && (c.mine === 0 || c.others === 0))).map(([k, c]) => `${k} ${c.mine.toFixed(2)} against ${c.others.toFixed(2)} (${c.n} rows)`);

describe("the open-source tables", () => {
  test("every seed has four or more other operators, and the one asked about changes with the seed", () => {
    for (const s of seen) expect(actorsOf(s).length, `seed ${s.seed}`).toBeGreaterThanOrEqual(5);
    expect(new Set(seen.map((s) => s.actor)).size).toBeGreaterThanOrEqual(3);
    // nor is it always at one place of the alphabet
    expect(new Set(seen.map((s) => actorsOf(s).indexOf(s.actor))).size).toBeGreaterThanOrEqual(3);
  });
  test("no value of a descriptive column, hour, weekday or form sets the asked-about operator's report rows apart", () => {
    const all = shares((s) => ({ mine: s.reports.filter((r) => r.actor === s.actor).map(reportFeatures), others: s.reports.filter((r) => r.actor !== s.actor && r.actor !== "").map(reportFeatures) }));
    expect(all.size).toBeGreaterThan(20);
    expect(apart(all)).toEqual([]);
  });
  test("nor its feed rows", () => {
    const all = shares((s) => { const owner = feedOwner(s); return { mine: s.feed.filter((f) => owner.get(f) === s.actor).map(feedFeatures), others: s.feed.filter((f) => owner.get(f) !== s.actor && owner.get(f) !== "").map(feedFeatures) }; });
    expect(all.size).toBeGreaterThan(15);
    expect(apart(all)).toEqual([]);
  });
  test("counts: the asked-about operator has no more and no fewer reports, claims, indicators or feed rows than the others do", () => {
    for (const s of seen) {
      const owner = feedOwner(s);
      for (const [what, of] of Object.entries({
        claims: (a: string) => s.reports.filter((r) => r.actor === a).length,
        reports: (a: string) => new Set(s.reports.filter((r) => r.actor === a).map((r) => r.report_id)).size,
        indicators: (a: string) => new Set(s.reports.filter((r) => r.actor === a && r.indicator !== "").map((r) => r.indicator)).size,
        feed: (a: string) => s.feed.filter((f) => owner.get(f) === a).length,
      })) {
        const others = actorsOf(s).filter((a) => a !== s.actor).map(of);
        const mine = of(s.actor);
        expect(mine, `seed ${s.seed} ${what}`).toBeGreaterThanOrEqual(Math.min(...others) - 2);
        expect(mine, `seed ${s.seed} ${what}`).toBeLessThanOrEqual(Math.max(...others) + 2);
      }
    }
  });
  test("ids are not a block: the asked-about operator's claim and report ids, in id order, lie among the others'", () => {
    for (const column of ["claim_id", "report_id"]) {
      let adjacent = 0, n = 0;
      for (const s of seen) {
        const ids = [...new Map(s.reports.map((r) => [r[column]!, r.actor === s.actor])).entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1));
        ids.forEach(([, mine], i) => { if (mine) { n++; if (ids[i + 1]?.[1] === true) adjacent++; } });
      }
      expect(n).toBeGreaterThan(40);
      expect(adjacent / n, column).toBeLessThan(0.4);
    }
  });
  test("some other operator shows each of the reporting patterns on every seed", () => {
    for (const s of seen) {
      const others = s.reports.filter((r) => r.actor !== s.actor);
      const owner = feedOwner(s);
      const to = Date.parse(`${TINY_PARAMS.start}T00:00:00Z`) + (TINY_PARAMS.days + 1) * 86_400_000;
      expect(others.some((r) => r.based_on !== ""), `seed ${s.seed} chain`).toBe(true);
      expect(others.some((r) => r.likelihood === "almost certain" && r.relation === "expected-next"), `seed ${s.seed} certain`).toBe(true);
      expect(s.feed.some((f) => f.tag === "shared-hosting" && owner.get(f) !== s.actor), `seed ${s.seed} shared`).toBe(true);
      expect(s.feed.some((f) => Date.parse(f.first_seen!) >= to && owner.get(f) !== s.actor), `seed ${s.seed} later`).toBe(true);
    }
  });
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
