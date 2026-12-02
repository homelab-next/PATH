// SPDX-License-Identifier: Apache-2.0
// Slice 25, task 2: the tells sweep of the effects storylines. The three storylines are placed with the eleven of the stack in the sweep company (14 days, 100 users,
// hardened, effects) and judged by the hardening sweep's detector over the lakes an analyst of an effects setup queries (tests/helpers/effects-world.ts applies the
// ruled effect rule): the pristine lake the generator writes, the world with no action taken (the response rows hidden), and a world after actions (the stopped
// beats cut after the action, the response rows shown). INTENDED_SIGNALS (tests/helpers/stack-intended.ts) names what an analyst is meant to find; any other
// separation of a storyline's rows from the background's is a tell.  Default: seeds 15, 21, 42.  EFFECTS_SEEDS=3,7,11: other seeds (the longer run of the release: 3, 7, 11, 17, 33, 99).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth } from "../../src/synth/build";
import { TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { labelLake, persistent, sweep, type Cls, type Tell } from "../helpers/stack-tells";
import { readTable, worldOf, type Act } from "../helpers/effects-world";

const NEW = ["contain-takes", "did-not-take", "contain-collateral"];
const ASSERTED: Cls[] = ["value", "rule", "time", "lag", "cadence", "count", "fanout", "size", "id", "queue", "join"];
const P = (seed: number, hardened: boolean): SynthParams => ({ ...TINY_PARAMS, days: 14, users: 100, hosts: 60, sites: 3, volume: 0.5, layout: "stack", seed, effects: true, ...(hardened ? { hardened: true } : {}) } as SynthParams);
const SEEDS = process.env.EFFECTS_SEEDS !== undefined ? process.env.EFFECTS_SEEDS.split(",").map((x) => Number(x)) : [15, 21, 42];

let base = "";
const worlds = new Map<string, { seed: number; tells: Tell[] }[]>();
const rowChecks: { seed: number; decoyTagged: number; adjacency: number; harmRows: number }[] = [];
const left: { seed: number; out: unknown[]; stories: number }[] = [];
let plain: Tell[] = [];

/** The actions of one seed's world: the right one for each storyline, early in its beat (a person acting on the first alert), and the wrong one for the stolen session. */
function actsOf(dir: string): Act[] {
  const t = readTable(dir);
  const harm = (id: string, i = 0) => t.beats.filter((b) => b.storyline === id && b.role === "harm")[i]!;
  const early = (b: { rows: { ts: string }[] }, n: number) => b.rows.map((r) => r.ts).sort()[n]!;
  const take = harm("contain-takes");
  const tok = harm("did-not-take", 0), own = harm("did-not-take", 1);
  const col = harm("contain-collateral");
  return [
    { kind: "isolate_host", target: take.stops[0]!.target.value, at: early(take, 20) },
    { kind: "disable_account", target: own.stops[0]!.target.value, at: early(own, 3) },
    { kind: "disable_account", target: col.stops[0]!.target.value, at: early(col, 6) },
  ];
}
/** The other containments: the relay isolated (it takes), the backup host isolated (the backup is cut too). */
function acts2Of(dir: string): Act[] {
  const t = readTable(dir);
  const harm = (id: string, i = 0) => t.beats.filter((b) => b.storyline === id && b.role === "harm")[i]!;
  const early = (b: { rows: { ts: string }[] }, n: number) => b.rows.map((r) => r.ts).sort()[n]!;
  const tok = harm("did-not-take", 0), col = harm("contain-collateral");
  return [
    { kind: "isolate_host", target: tok.stops[0]!.target.value, at: early(tok, 12) },
    { kind: "isolate_host", target: col.stops[1]!.target.value, at: early(col, 6) },
  ];
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-effects-sweep-"));
  for (const seed of SEEDS) {
    const dir = join(base, `b${seed}`);
    const b = buildSynth(dir, P(seed, true) as never);
    left.push({ seed, out: b.left_out, stories: b.storylines.length });
    const table = readTable(b.dir);
    // no tagged row is a hardened decoy's: every tagged row is a row of its own storyline's placement (rowid = position in the table's file, rows are never deleted)
    const L = labelLake(b.dir);
    let decoy = 0;
    const db = new Database(b.lake, { readonly: true });
    let adj = 0, adjN = 0, harmRows = 0;
    try {
      for (const bt of table.beats) {
        if (bt.role === "harm") harmRows += bt.rows.length;
        for (const r of bt.rows) {
          const lab = L.tables.get(r.table)?.[r.rowid - 1];
          if (lab === undefined || lab.sid !== bt.storyline) decoy++;
        }
      }
      // interleaving: the biggest tagged table's tagged rows are not a block of the file
      const per = new Map<string, number[]>();
      for (const bt of table.beats) for (const r of bt.rows) per.set(r.table, [...(per.get(r.table) ?? []), r.rowid]);
      const ids = [...per].sort((x, y) => y[1].length - x[1].length)[0]![1];
      const s = [...ids].sort((x, y) => x - y);
      adjN = s.length; adj = s.slice(1).filter((x, i) => x === s[i]! + 1).length;
    } finally { db.close(); }
    rowChecks.push({ seed, decoyTagged: decoy, adjacency: adjN === 0 ? 0 : adj / adjN, harmRows });
    const acts = actsOf(b.dir);
    const runs: [string, string][] = [["pristine", b.dir], ["none", worldOf(b.dir, join(base, `n${seed}`), [])], ["acts", worldOf(b.dir, join(base, `a${seed}`), acts)], ["acts2", worldOf(b.dir, join(base, `c${seed}`), acts2Of(b.dir))]];
    for (const [name, d] of runs) {
      const tells = sweep(name === "pristine" ? L : labelLake(d)).filter((t) => NEW.includes(t.storyline) && ASSERTED.includes(t.cls));
      worlds.set(name, [...(worlds.get(name) ?? []), { seed, tells }]);
    }
    for (const d of [`n${seed}`, `a${seed}`, `c${seed}`, `b${seed}`]) rmSync(join(base, d), { recursive: true, force: true });
  }
  // the detector is live on this lake: the effects storylines of a build that is not hardened show tells
  const pb = buildSynth(join(base, "plain"), P(SEEDS[0]!, false) as never);
  plain = sweep(labelLake(pb.dir)).filter((t) => NEW.includes(t.storyline));
  rmSync(join(base, "plain"), { recursive: true, force: true });
}, 280_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

describe("the effects storylines in the sweep company, hardened", () => {
  test("all fourteen are placed on every seed, none left out", () => {
    for (const l of left) { expect(l.out, `seed ${l.seed}`).toEqual([]); expect(l.stories, `seed ${l.seed}`).toBe(14); }
  });
  test("no tagged row is a decoy's, harm beats are not empty, and the tagged rows are interleaved with other rows of the file", () => {
    for (const r of rowChecks) { expect(r.decoyTagged, `seed ${r.seed}`).toBe(0); expect(r.harmRows, `seed ${r.seed}`).toBeGreaterThan(50); expect(r.adjacency, `seed ${r.seed}: tagged rows next to each other`).toBeLessThan(0.6); }
  });
  for (const world of ["pristine", "none", "acts", "acts2"]) {
    for (const id of NEW) {
      test(`${id}: no structural tell on any seed, no statistical tell on two (${world === "pristine" ? "the generator's lake" : world === "none" ? "the world with no action taken" : world === "acts" ? "the world after the first actions" : "the world after the other actions"})`, () => {
        const mine = persistent(worlds.get(world)!.map((r) => ({ seed: r.seed, tells: r.tells.filter((t) => t.storyline === id) })));
        expect(mine.map((t) => `${t.cls} ${t.key} seeds ${t.seeds.join(",")} (${t.detail})`).slice(0, 40), id).toEqual([]);
      });
    }
  }
  test("the detector is live on a build that is not hardened: the storylines show tells there (not asserted elsewhere)", () => {
    for (const id of NEW) expect(plain.filter((t) => t.storyline === id).length, id).toBeGreaterThan(0);
  });
});
