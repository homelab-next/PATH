// SPDX-License-Identifier: Apache-2.0
// Hardening phase 1: the generic tells sweep of the eleven stack storylines, over a BUILT lake (a 14-day, 100-user stack company that places all eleven).
// No query over the lake may separate a storyline's rows or actors from the background's except the INTENDED_SIGNALS (tests/helpers/stack-intended.ts):
// value collision (literals and enumerated values, also inside the JSON cells), rule ids, time of day / minute / second, lags, per-actor counts and fan-out,
// id sequences, cadence (fixed intervals, exact sizes), queue item size and shape, and the joins the storylines create (tests/helpers/stack-tells.ts).
//
// The sweep takes the build mode. Against a DEFAULT build it is not asserted: default builds keep their tells (this file proves the detector is live on one).
// Against a `hardened: true` build it is asserted: phase 2b adds the count, fanout, cadence, size, time and lag classes (the repeating events' numbers drawn from natural ranges, decoys spread over other hosts and users);
// phase 2a asserts the VALUE class (every value a hardened storyline writes is also written by the background of its
// column, at the floor: the "value" and "rule" tells) for each storyline hardened so far (HARDENED_STORYLINES), always; the full sweep over every class is gated so the
// default suite stays green while phases 2b and 2c are open:
//   HARDENED_SWEEP=1 bun test tests/synth/stack/hardening-sweep.test.ts
// runs it (one test per storyline plus the red list printed once); phase 2c turns it green and drops the gate.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../../src/synth/build";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { INTENDED_SIGNALS } from "../../helpers/stack-intended";
import { HARDENED_STORYLINES } from "../../../src/synth/stack/hardened";
import { labelLake, redList, sweep, type Cls, type Labeled, type Tell } from "../../helpers/stack-tells";

export const ELEVEN = ["backup-job", "crypto-miner", "firewall-beacon", "insider-exfil", "it-admin", "password-spray", "phish-chain", "smart-tv", "ssh-key", "travel-ssh", "waf-burst"];
const P: SynthParams = { ...TINY_PARAMS, days: 14, users: 100, hosts: 60, sites: 3, volume: 0.5, layout: "stack" };
type Mode = "default" | "hardened";

let base = "";
const labelled = new Map<Mode, { build: SynthBuild; L: Labeled; tells: Tell[] }>();
/** Builds the company in a mode, labels its rows and runs the sweep. */
function buildAndSweep(mode: Mode): { build: SynthBuild; L: Labeled; tells: Tell[] } {
  const build = buildSynth(join(base, mode), mode === "hardened" ? { ...P, hardened: true } : P);
  const L = labelLake(build.dir);
  const got = { build, L, tells: sweep(L) };
  labelled.set(mode, got);
  return got;
}
const HARD = process.env.HARDENED_SWEEP === "1";

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-hardening-sweep-"));
  buildAndSweep("default");
  buildAndSweep("hardened");
}, 240_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

const def = () => labelled.get("default")!;

describe("the sweep's own guards", () => {
  test("the company places all eleven storylines, none left out, and the lake's rows are labelled", () => {
    expect(def().build.left_out).toEqual([]);
    expect(def().L.storylines).toEqual(ELEVEN);
    expect(def().L.foundRows / def().L.placedRows).toBeGreaterThan(0.9);
  });

  test("the detector is live on the default build: every storyline shows at least one tell, across at least eight classes (default builds keep their tells; not asserted)", () => {
    const by = new Map<string, Tell[]>();
    for (const t of def().tells) by.set(t.storyline, [...(by.get(t.storyline) ?? []), t]);
    for (const id of ELEVEN) expect(by.get(id)?.length ?? 0, `${id} shows no tell on the default build`).toBeGreaterThanOrEqual(1);
    const classes = new Set<Cls>(def().tells.map((t) => t.cls));
    expect(classes.size).toBeGreaterThanOrEqual(8);
  });

  test("with every label removed the background alone shows no tell (no false alarm from the background)", () => {
    const blank: Labeled = { ...def().L, tables: new Map([...def().L.tables].map(([k, v]) => [k, v.map((l) => ({ r: l.r, sid: null, cells: l.cells }))])), queue: def().L.queue.map((q) => ({ ...q, storyline: null })) };
    expect(sweep(blank)).toEqual([]);
  });

  test("a row planted with a value the background never writes is caught, and one carrying a background value is not", () => {
    const tables = new Map([...def().L.tables].map(([k, v]) => [k, v.map((l) => ({ r: { ...l.r }, sid: null as string | null }))]));
    const waf = tables.get("waf_requests")!;
    waf[0]!.r.user_agent = "ZZ-unique-agent/9.9"; waf[0]!.sid = "planted";
    waf[1]!.sid = "planted"; // its own values are the background's
    const tells = sweep({ ...def().L, tables, queue: [] }, { only: ["value"] }).filter((t) => t.storyline === "planted");
    expect(tells.some((t) => t.key.includes("waf_requests.user_agent|ZZ-unique-agent/9.9"))).toBe(true);
    expect(tells.filter((t) => t.key.includes("waf_requests.user_agent") && !t.key.includes("ZZ-unique")).length).toBe(0);
  });

  test("a planted block of consecutive ids and a fixed 600-second cadence are caught as id and cadence tells", () => {
    const tables = new Map([...def().L.tables].map(([k, v]) => [k, v.map((l) => ({ r: { ...l.r }, sid: null as string | null }))]));
    const sl = tables.get("safeline_attack_events")!;
    const top = Math.max(...sl.map((l) => Number(l.r.id)));
    const base0 = Date.parse("2026-10-05T03:00:00.000Z");
    for (let i = 0; i < 5; i++) sl.push({ r: { ...sl[0]!.r, id: top + 1 + i, event_time: new Date(base0 + i * 600_000).toISOString(), ip: "192.0.2.250" }, sid: "planted" });
    const tells = sweep({ ...def().L, tables, queue: [] }, { only: ["id", "cadence"] }).filter((t) => t.storyline === "planted");
    expect(tells.some((t) => t.cls === "id" && t.key.startsWith("id:contiguous-block|safeline_attack_events.id"))).toBe(true);
    expect(tells.some((t) => t.cls === "cadence")).toBe(true);
  });
});

describe("the count and fan-out judgement (phase 2b)", () => {
  /** One table of actor rows: `peers` actors with the given row counts (the background's), a planted actor with `n` rows. */
  const lake = (peers: number[], n: number): Labeled => {
    const rows: { r: Record<string, unknown>; sid: string | null }[] = [];
    peers.forEach((c, i) => { for (let k = 0; k < c; k++) rows.push({ r: { agent_name: `peer-${i}`, agent_ip: `192.0.2.${i}` }, sid: null }); });
    for (let k = 0; k < n; k++) rows.push({ r: { agent_name: "planted-host", agent_ip: "198.51.100.1" }, sid: "planted" });
    return { tables: new Map([["wazuh_alerts", rows as never]]), queue: [], storylines: ["planted"], placedRows: n, foundRows: n };
  };
  const counts = (L: Labeled) => sweep(L, { only: ["count"] }).filter((x) => x.storyline === "planted" && x.key.startsWith("count:wazuh_alerts.agent_name"));
  const PEERS = [1, 1, 1, 2, 2, 3, 3, 4, 5, 6, 8, 100];

  test("a storyline actor larger than every peer is a count tell; one no larger than the largest peer is not, though no peer shares its bucket", () => {
    expect(counts(lake(PEERS, 400)).length).toBe(1);
    expect(counts(lake(PEERS, 20)).length).toBe(0); // the 13-25 bucket has no peer, but a peer has 100
    expect(counts(lake(PEERS, 5)).length).toBe(0);
  });

  test("an actor the storyline does not move out of its bucket is the background's own", () => {
    // the planted row lands on a peer that already has 90 rows: the bucket is the same with and without them
    const L = lake(PEERS.slice(0, -1), 0);
    for (let k = 0; k < 90; k++) L.tables.get("wazuh_alerts")!.push({ r: { agent_name: "busy", agent_ip: "192.0.2.99" }, sid: null } as never);
    L.tables.get("wazuh_alerts")!.push({ r: { agent_name: "busy", agent_ip: "192.0.2.99" }, sid: "planted" } as never);
    expect(counts(L).length).toBe(0);
  });

  test("a column with no more actors than a floor-sized peer set (a resolver, the WAF) is a service endpoint: its count is not judged", () => {
    expect(counts(lake([5, 5], 300)).length).toBe(0);
    expect(counts(lake([5, 5, 5, 5], 300)).length).toBe(1);
  });
});

describe("INTENDED_SIGNALS", () => {
  test("every entry names real storylines, a feature prefix and a one-line reason", () => {
    for (const s of INTENDED_SIGNALS) {
      expect(s.storylines.length).toBeGreaterThan(0);
      for (const id of s.storylines) expect([...ELEVEN, "contain-takes", "did-not-take", "contain-collateral"]).toContain(id);
      expect(s.feature).toMatch(/^(cadence:|relation:|join:|lag:|id:|count:|fanout:|size:|time:|value:|queue:)/);
      expect(s.reason.length).toBeGreaterThan(20);
      expect(s.reason).not.toContain("\n");
    }
  });

  test("an intended signal is a relation or a feature's existence, never a literal value (no tool name, path, host, account or domain)", () => {
    for (const s of INTENDED_SIGNALS) expect(s.feature, s.feature).not.toMatch(/(\.exe|\.example|\/opt\/|\/tmp\/|s\.deploy|updsvc|scriptrun|backupd|tv-lounge|SampleScanner)/);
  });

  test("a relation entry is stated as a relation of two things", () => {
    for (const s of INTENDED_SIGNALS.filter((x) => x.feature.startsWith("relation:"))) expect(s.feature).toMatch(/^relation:[a-z-]+$/);
  });
});

// ---- phase 2a: the value class of the hardened build, asserted for every storyline hardened so far
describe("the hardened build: no value a storyline writes is only the storyline's (phase 2a)", () => {
  for (const id of HARDENED_STORYLINES) {
    test(`${id}: every value and rule text it writes is also in the background's rows of the column, at the floor`, () => {
      const mine = labelled.get("hardened")!.tells.filter((t) => t.storyline === id && (t.cls === "value" || t.cls === "rule"));
      expect(mine.map((t) => `${t.cls} ${t.key} (${t.detail})`).slice(0, 40), id).toEqual([]);
    });
  }
  test("the value class is red on the default build for every storyline of the list (the detector sees what the decoys remove)", () => {
    for (const id of HARDENED_STORYLINES) expect(def().tells.filter((t) => t.storyline === id && (t.cls === "value" || t.cls === "rule")).length, id).toBeGreaterThan(0);
  });
});

// ---- phase 2b: the cadence, count, fan-out, size, time and lag classes of the hardened build, asserted for every storyline hardened so far
const PHASE_2B: Cls[] = ["count", "fanout", "cadence", "size", "time", "lag"];
describe("the hardened build: counts, fan-out, cadence, sizes, times and lags are the background's (phase 2b)", () => {
  for (const id of HARDENED_STORYLINES) {
    test(`${id}: no count, fan-out, cadence, size, time or lag separates it from the background`, () => {
      const mine = labelled.get("hardened")!.tells.filter((t) => t.storyline === id && PHASE_2B.includes(t.cls));
      expect(mine.map((t) => `${t.cls} ${t.key} (${t.detail})`).slice(0, 40), id).toEqual([]);
    });
  }
  test("the classes are red on the default build for most storylines (the detector sees what the decoys and the draws remove)", () => {
    const red = HARDENED_STORYLINES.filter((id) => def().tells.some((t) => t.storyline === id && PHASE_2B.includes(t.cls)));
    expect(red.length).toBeGreaterThanOrEqual(9);
  });
});

// ---- phase 2c: the queue, id and join classes of the hardened build (seed 15; hardening-seeds.test.ts holds the other seeds)
const PHASE_2C: Cls[] = ["queue", "id", "join"];
describe("the hardened build: the queue, the ids and the joins are the background's (phase 2c)", () => {
  for (const id of HARDENED_STORYLINES) {
    test(`${id}: no queue item, id or cross-table relation separates it from the background`, () => {
      const mine = labelled.get("hardened")!.tells.filter((t) => t.storyline === id && PHASE_2C.includes(t.cls));
      expect(mine.map((t) => `${t.cls} ${t.key} (${t.detail})`).slice(0, 40), id).toEqual([]);
    });
  }
  test("the queue stays under its cap", () => { expect(labelled.get("hardened")!.L.queue.length).toBeLessThan(1000); });
});

// ---- the gated suite: the sweep against a hardened build (every class, seed 15; zero tells since phase 2c).
describe.skipIf(!HARD)("the hardened build shows no tell (HARDENED_SWEEP=1)", () => {
  beforeAll(() => {
    const h = labelled.get("hardened")!;
    console.log(`HARDENED SWEEP RED LIST (${h.tells.length} tells)\n${redList(h.tells)}`);
  });
  test("the hardened build places all eleven, none left out", () => {
    expect(labelled.get("hardened")!.build.left_out).toEqual([]);
    expect(labelled.get("hardened")!.build.params.hardened).toBe(true);
  });
  for (const id of ELEVEN) {
    test(`${id}: no query over the hardened lake separates it from the background`, () => {
      const mine = labelled.get("hardened")!.tells.filter((t) => t.storyline === id);
      const byClass = new Map<string, number>();
      for (const t of mine) byClass.set(t.cls, (byClass.get(t.cls) ?? 0) + 1);
      expect(mine.map((t) => `${t.cls} ${t.key} (${t.detail})`).slice(0, 60), `${id}: ${[...byClass].map(([c, n]) => `${c} ${n}`).join(", ")}`).toEqual([]);
    });
  }
});
