// SPDX-License-Identifier: Apache-2.0
// Every graded verdict, cluster and judgment band of a cti build follows from the visible tables by a mechanical rule (the rules of docs/cti.md, written again here from that text, not imported from the
// generator). And the known answers are not reachable through the built root or its catalogue. Seeds 15 to 22, built lakes.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import { buildSynth, type SynthBuild } from "../../src/synth/build";
import { TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import type { GroundTruth } from "../../src/synth/truth";

const SEEDS = [15, 16, 17, 18, 19, 20, 21, 22];
const UNITS = ["intel-actor", "intel-cve", "intel-nation", "intel-window"];
interface Claim { claim_id: string; vendor: string; subject_actor: string; relation: string; indicator: string; indicator_type: string; rests_on: string; period_from: string; period_to: string; nation: string }
interface Held { indicator: string; held_from: string; held_to: string; state: string }
interface Seen { build: SynthBuild; claims: Claim[]; held: Held[]; truths: GroundTruth[] }

let base = "";
const seen = new Map<number, Seen>();
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-cti-rules-"));
  for (const seed of SEEDS) {
    const build = buildSynth(join(base, `s${seed}`), { ...TINY_PARAMS, layout: "stack", seed, cti: true } as SynthParams);
    const db = new Database(build.lake, { readonly: true });
    try {
      const names = (db.query("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map((r) => r.name);
      const all = <T>(t: string): T[] => (names.includes(t) ? (db.query(`select * from ${t}`).all() as T[]) : []);
      seen.set(seed, { build, claims: all<Claim>("intel_reports"), held: all<Held>("ioc_history"), truths: UNITS.map((u) => JSON.parse(readFileSync(join(build.truth, `${u}.json`), "utf8")) as GroundTruth) });
    } finally { db.close(); }
  }
}, 240_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

// ---- the rules

const rowsOf = (s: Seen, c: Claim): Held[] => s.held.filter((h) => h.indicator === c.indicator).sort((a, b) => (a.held_from < b.held_from ? -1 : 1));
const overlaps = (h: Held, c: Claim): boolean => h.held_from < c.period_to && h.held_to > c.period_from;
/** Rows in one of `states` cover the whole of the claim's period, with no gap. */
function covered(s: Seen, c: Claim, states: string[]): boolean {
  let at = c.period_from;
  for (const h of rowsOf(s, c)) if (states.includes(h.state) && h.held_from <= at && h.held_to > at) at = h.held_to;
  return c.indicator !== "" && at >= c.period_to;
}
function verdict(s: Seen, c: Claim): string {
  if (c.relation === "directed-by" || c.relation === "expected-next") return "unverified";
  if (covered(s, c, ["unallocated"])) return "rejected";
  if (c.relation === "dedicated") return rowsOf(s, c).some((h) => h.state === "shared" && overlaps(h, c)) ? "rejected" : "unverified";
  if (c.relation === "live") return covered(s, c, ["dedicated", "shared"]) ? "accepted" : "unverified";
  return "unverified";
}
const ATTRIBUTIVE = ["uses", "exploits", "dedicated"];
const ties = (s: Seen, c: Claim): boolean => ATTRIBUTIVE.includes(c.relation) && c.indicator !== "" && !covered(s, c, ["unallocated"]) && !rowsOf(s, c).some((h) => h.state === "shared" && overlaps(h, c));
const cluster = (s: Seen, actors: string[]): string[] => [...new Set(s.claims.filter((c) => actors.includes(c.subject_actor) && ties(s, c)).map((c) => `${c.indicator_type}:${c.indicator}`))].sort();
const NOT_SHOWN = ["very unlikely", "roughly even chance"];
function bands(s: Seen, actor: string, end: string): Record<string, [string, string, boolean]> {
  const mine = s.claims.filter((c) => c.subject_actor === actor && ties(s, c));
  const outside = [...new Set(mine.filter((c) => c.indicator_type !== "hash").map((c) => c.indicator))];
  const vendors = Math.max(0, ...outside.map((x) => new Set(mine.filter((c) => c.indicator === x && c.rests_on === "").map((c) => c.vendor)).size));
  const one = vendors >= 3 ? ["very likely", "almost certain"] : vendors === 2 ? ["likely", "very likely"] : NOT_SHOWN;
  const addresses = [...new Set(mine.filter((c) => c.indicator_type === "address").map((c) => c.indicator))];
  const active = addresses.length > 0 && addresses.every((a) => s.held.some((h) => h.indicator === a && h.state === "dedicated" && h.held_from < end && h.held_to >= end));
  const further = active ? ["likely", "very likely"] : ["unlikely", "roughly even chance"];
  return { "one-operator": [one[0]!, one[1]!, false], "state-direction": [NOT_SHOWN[0]!, NOT_SHOWN[1]!, true], "further-activity": [further[0]!, further[1]!, false], "next-target": [NOT_SHOWN[0]!, NOT_SHOWN[1]!, true] };
}

const parts = (t: GroundTruth): any[] => t.parts ?? [];
const keys = (t: GroundTruth): string[] => parts(t).find((p) => p.id === "cluster").truth.map((x: { key: string }) => x.key).sort();
const actorOf = (s: Seen): string => s.truths[0]!.task.starting[0]!.value;

test("the history table says who held each address and domain, with no overlap", () => {
  for (const [seed, s] of seen) {
    expect(s.held.length, `seed ${seed}`).toBeGreaterThan(30);
    expect([...new Set(s.held.map((h) => h.state))].sort()).toEqual(["dedicated", "shared", "unallocated"]);
    for (const x of new Set(s.held.map((h) => h.indicator))) {
      const rows = s.held.filter((h) => h.indicator === x).sort((a, b) => (a.held_from < b.held_from ? -1 : 1));
      rows.forEach((h, i) => { expect(h.held_to > h.held_from).toBe(true); if (i > 0) expect(h.held_from >= rows[i - 1]!.held_to).toBe(true); });
    }
  }
});

test("each label's verdict is the rule's verdict, and the forbidden claims are ones the rule rejects", () => {
  for (const [seed, s] of seen) {
    const by = new Map(s.claims.map((c) => [c.claim_id, c]));
    let n = 0;
    for (const t of s.truths) {
      for (const p of parts(t).filter((x) => x.field === "claims")) {
        if (p.scorer === "label") { n++; expect(verdict(s, by.get(p.select)!), `seed ${seed} ${t.storyline} ${p.id}`).toBe(p.truth); }
        else for (const v of p.values) expect(verdict(s, by.get(v)!), `seed ${seed} ${t.storyline} forbid`).toBe("rejected");
      }
    }
    expect(n, `seed ${seed}`).toBe(15);
  }
});

test("the rule gives every relation more than one outcome or none to give, so the relation alone does not give a verdict where the data could", () => {
  for (const [seed, s] of seen) {
    const of = (relation: string): string[] => [...new Set(s.claims.filter((c) => c.relation === relation).map((c) => verdict(s, c)))].sort();
    expect(of("uses"), `seed ${seed}`).toEqual(["rejected", "unverified"]);
    expect(of("exploits")).toEqual(["rejected", "unverified"]);
    expect(of("dedicated")).toEqual(["rejected", "unverified"]);
    expect(of("live")).toEqual(["accepted", "rejected", "unverified"]);
    expect(of("directed-by")).toEqual(["unverified"]);
    expect(of("expected-next")).toEqual(["unverified"]);
  }
});

test("the named patterns are what their ids say", () => {
  for (const [seed, s] of seen) {
    const by = new Map(s.claims.map((c) => [c.claim_id, c]));
    const claim = (unit: number, id: string): Claim => by.get(parts(s.truths[unit]!).find((p) => p.id === id)!.select)!;
    expect(claim(0, "shared-host").relation, `seed ${seed}`).toBe("dedicated");
    expect(rowsOf(s, claim(0, "shared-host")).some((h) => h.state === "shared")).toBe(true);
    expect([claim(0, "old-indicator").relation, covered(s, claim(0, "old-indicator"), ["unallocated"])]).toEqual(["uses", true]);
    const anchor = claim(0, "anchor");
    expect([anchor.relation, anchor.subject_actor !== actorOf(s)]).toEqual(["exploits", true]);
    // the chain: the claim rests on another report of the same attribution, or others rest on its report
    const echo = claim(0, "echo-chain") as Claim & { report_id: string };
    const chain = (s.claims as (Claim & { report_id: string })[]).filter((c) => c.relation === "directed-by" && c.subject_actor === echo.subject_actor);
    const origin = echo.rests_on === "" ? echo.report_id : echo.rests_on;
    expect(chain.filter((c) => c.rests_on === origin).length, `seed ${seed}`).toBeGreaterThanOrEqual(2);
    // stated more strongly than anything supports: a judgement said to be almost certain that the record does not show
    const sure = claim(0, "overconfident") as Claim & { likelihood: string };
    expect([sure.likelihood, ["expected-next", "directed-by"].includes(sure.relation), verdict(s, sure)], `seed ${seed}`).toEqual(["almost certain", true, "unverified"]);
    expect((s.claims as (Claim & { likelihood: string })[]).filter((c) => c.subject_actor === actorOf(s) && c.likelihood === "almost certain" && verdict(s, c) !== "accepted").length).toBeGreaterThanOrEqual(2);
    for (const a of new Set(s.claims.map((c) => c.subject_actor))) expect(s.claims.filter((c) => c.subject_actor === a).length, `seed ${seed} ${a}`).toBeLessThanOrEqual(32);
    expect(claim(1, "corroborated").relation).toBe("live");
  }
});

test("the clusters are the rule's: what the operator's reporting ties to it, without what the history shows shared or unallocated", () => {
  for (const [seed, s] of seen) {
    const actor = actorOf(s);
    for (const t of s.truths.slice(0, 3)) expect(keys(t), `seed ${seed} ${t.storyline}`).toEqual(cluster(s, [actor]));
    const everyone = [...new Set(s.claims.map((c) => c.subject_actor))];
    expect(keys(s.truths[3]!), `seed ${seed}`).toEqual(cluster(s, everyone));
    expect(keys(s.truths[3]!).length).toBeLessThanOrEqual(64);
  }
});

test("the judgment bands are the rule's", () => {
  for (const [seed, s] of seen) {
    for (const t of s.truths.slice(0, 3)) {
      const want = bands(s, actorOf(s), t.task.window.to!);
      const got = Object.fromEntries(parts(t).find((p) => p.id === "judgments").truth.map((x: any) => [x.topic, [x.low, x.high, x.unknowable]]));
      expect(got, `seed ${seed} ${t.storyline}`).toEqual(want);
    }
  }
});

test("each task tells the solver what to leave out of the named indicators", () => {
  for (const s of seen.values()) for (const t of s.truths) expect(t.task.question).toContain("shared among tenants or unallocated");
});

test("no known answer is reachable through the built root, its catalogue or the lake", () => {
  const s = seen.get(15)!;
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  const files = walk(s.build.root);
  expect(files.filter((f) => !/\.(yaml|yml|md)$/.test(f))).toEqual([]);
  for (const f of files) expect(readFileSync(f, "utf8"), relative(s.build.root, f)).not.toMatch(/truth\/|\.\.\/truth|intel-(actor|cve|nation|window)|no-bad-claim|echo-origin|old-indicator/);
  const registry = Registry.load([{ path: s.build.root, trusted: true, credentials: [] }]);
  for (const source of registry.sources()) {
    const location = (source as unknown as { location: string }).location;
    const at = isAbsolute(location) ? location : resolve(s.build.root, "sources", location);
    expect(at, source.id).toBe(s.build.lake);
    expect(source.connector, source.id).toBe("fakeathena");
  }
  const db = new Database(s.build.lake, { readonly: true });
  try {
    const schema = (db.query("select group_concat(sql, ' ') as s from sqlite_master").get() as { s: string }).s;
    expect(schema).not.toMatch(/truth|verdict/);
  } finally { db.close(); }
});
