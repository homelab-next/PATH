// SPDX-License-Identifier: Apache-2.0
// Hardening phase 2c: the sweep over several seeds. The sweep passes on one seed only by luck if a tell is a draw; a generator that writes a shape the background
// does not shows it on most seeds. The tolerance (tests/helpers/stack-tells.ts `persistent`): a structural tell (value, rule, id, join) counts on any seed; a
// statistical one (count, fanout, time, lag, cadence, size, queue) counts when the same tell is on at least two of the seeds.
//   default suite: three seeds (7, 21, 42) of the sweep company (the 14-day, 100-user stack company); seed 15 is hardening-sweep.test.ts's
//   HARDENED_SWEEP=1: seeds 3, 7, 11, 15, 21, 42 of it, and two seeds of the 30-day, 200-user company (about 75 s a build; its queue and id classes: the gigabyte lake does not fit the whole sweep in memory)
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth } from "../../../src/synth/build";
import { DEFAULT_PARAMS, TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { labelLake, persistent, redList, STATISTICAL, sweep, type Cls, type Lab, type Labeled, type QueueItem, type Tell } from "../../helpers/stack-tells";

const ELEVEN = ["backup-job", "crypto-miner", "firewall-beacon", "insider-exfil", "it-admin", "password-spray", "phish-chain", "smart-tv", "ssh-key", "travel-ssh", "waf-burst"];
const P: SynthParams = { ...TINY_PARAMS, days: 14, users: 100, hosts: 60, sites: 3, volume: 0.5, layout: "stack" };
const BIG: SynthParams = { ...DEFAULT_PARAMS, layout: "stack" };
const HARD = process.env.HARDENED_SWEEP === "1";
/** The classes asserted over the seeds (queue and id from commit 1 and 2 of phase 2c; every class once the seeds are clean). */
export const ASSERTED: Cls[] = ["value", "rule", "time", "lag", "cadence", "count", "fanout", "size", "id", "queue", "join"];

let base = "";
const runs: { label: string; seed: number; tells: Tell[]; queue: number }[] = [];
/** The 30-day, 200-user lake is a gigabyte: the whole sweep would not fit in memory, so its queue and id classes (the alert index, SafeLine, the WAF and the ITSM) are judged. */
const BIG_TABLES = ["wazuh_alerts", "safeline_attack_events", "waf_requests", "itsm_change_request"];
const BIG_CLASSES: Cls[] = ["queue", "id"];
function run(label: string, params: SynthParams, seed: number, only?: readonly string[], classes?: readonly Cls[]): void {
  const dir = join(base, `${label}-${seed}`);
  const build = buildSynth(dir, { ...params, seed, hardened: true });
  expect(build.left_out).toEqual([]);
  const L = labelLake(build.dir, only);
  runs.push({ label, seed, tells: sweep(L, classes === undefined ? {} : { only: [...classes] }), queue: L.queue.length });
  rmSync(dir, { recursive: true, force: true });
}
const SEEDS = HARD ? [3, 7, 11, 15, 21, 42] : [7, 21, 42];
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-hardening-seeds-"));
  for (const s of SEEDS) run("sweep", P, s);
}, 280_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

const counted = (label: string) => persistent(runs.filter((r) => r.label === label).map((r) => ({ seed: r.seed, tells: r.tells.filter((t) => ASSERTED.includes(t.cls)) })));

describe("the hardened build over several seeds (the sweep company)", () => {
  for (const id of ELEVEN) {
    test(`${id}: no structural tell on any seed, no statistical tell on two`, () => {
      const mine = counted("sweep").filter((t) => t.storyline === id);
      expect(mine.map((t) => `${t.cls} ${t.key} seeds ${t.seeds.join(",")} (${t.detail})`).slice(0, 40), id).toEqual([]);
    });
  }
  test("the red list per seed", () => {
    for (const r of runs) console.log(`seed ${r.seed}: ${r.tells.length} tells, ${r.tells.filter((t) => STATISTICAL.includes(t.cls)).length} statistical, queue ${r.queue}\n${redList(r.tells)}`);
    expect(runs.length).toBe(SEEDS.length);
  });
});

describe.skipIf(!HARD)("the hardened build of the 30-day, 200-user company: queue and ids (HARDENED_SWEEP=1)", () => {
  // built inside the first test (a beforeAll of a skipped describe still runs under bun)
  test("the two builds", () => { for (const s of [15, 42]) run("big", BIG, s, BIG_TABLES, BIG_CLASSES); expect(runs.filter((r) => r.label === "big").length).toBe(2); }, 900_000);
  for (const id of ELEVEN) {
    test(`${id}: no structural tell on either seed, no statistical tell on both`, () => {
      const mine = counted("big").filter((t) => t.storyline === id);
      expect(mine.map((t) => `${t.cls} ${t.key} seeds ${t.seeds.join(",")} (${t.detail})`).slice(0, 40), id).toEqual([]);
    });
  }
  test("the queue stays under its cap", () => {
    for (const r of runs.filter((x) => x.label === "big")) { console.log(`big seed ${r.seed}: queue ${r.queue}`); expect(r.queue).toBeLessThan(1000); }
  });
});

// ---- the tolerance and the detector's phase 2c judgements, each shown with a planted tell that is still caught
const tellsOf = (L: Labeled, cls: Cls) => sweep(L, { only: [cls] }).filter((t) => t.storyline === "planted");
const empty = (tables: Map<string, Lab[]>, queue: QueueItem[] = []): Labeled => ({ tables, queue, storylines: ["planted"], placedRows: 0, foundRows: 0 });
const item = (i: number, span: number, sid: string | null, disposition = "fp", lines: string[] = ["bg"]): QueueItem => {
  const first = Date.parse("2026-10-05T10:00:00Z") + i * 86_400_000 % (20 * 86_400_000);
  return { item: `q-${i}`, first: new Date(first).toISOString(), last: new Date(first + span * 1000).toISOString(), entity: { type: "host", value: `h${i % 7}` }, alerts: ["a"], rules: ["100310"], disposition, storyline: sid, lines };
};

describe("the tolerance over seeds", () => {
  const t = (storyline: string, cls: Cls, key: string): Tell => ({ storyline, cls, key, detail: "" });
  test("a structural tell counts on one seed; a statistical one only when it is on two", () => {
    const got = persistent([
      { seed: 1, tells: [t("a", "value", "value:x|1"), t("a", "time", "time:y|tod3=0"), t("a", "count", "count:z|4-6")] },
      { seed: 2, tells: [t("a", "time", "time:y|tod3=0"), t("a", "count", "count:z|7-12")] },
      { seed: 3, tells: [] },
    ]);
    expect(got.map((x) => `${x.cls} ${x.key} ${x.seeds}`)).toEqual(["time time:y|tod3=0 1,2", "value value:x|1 1"]);
  });
  test("the same tell on one seed twice counts once", () => {
    expect(persistent([{ seed: 1, tells: [t("a", "lag", "k"), t("a", "lag", "k")] }, { seed: 2, tells: [] }])).toEqual([]);
  });
});

describe("the detector's phase 2c judgements", () => {
  test("queue: the truth's fields (disposition, lines) are not features of an item; a span no background item has is a tell, one next to the background's is not", () => {
    const bg = Array.from({ length: 40 }, (_, i) => item(i, i % 10 === 0 ? 64 : 0, null));
    const near = [item(100, 130, "planted", "tp-escalate", [])];       // 2^7 next to the background's 2^6
    expect(tellsOf(empty(new Map(), [...bg, ...near]), "queue")).toEqual([]);
    const far = [item(100, 4000, "planted", "tp-escalate", [])];       // 2^11: nothing near
    expect(tellsOf(empty(new Map(), [...bg, ...far]), "queue").map((x) => x.key)).toEqual(["queue:span|2^11"]);
  });
  test("queue: an item covered by an approved change is a tell when no background item is", () => {
    const bg = Array.from({ length: 40 }, (_, i) => item(i, 0, null));
    const change: Lab = { r: { approval: "approved", cmdb_ci: "h-covered", start_date: "2026-10-05T09:00:00.000Z", end_date: "2026-10-05T12:00:00.000Z" }, sid: null };
    const mine: QueueItem = { ...item(100, 0, "planted"), entity: { type: "host", value: "h-covered" }, first: "2026-10-05T10:30:00.000Z", last: "2026-10-05T10:30:00.000Z" };
    expect(tellsOf(empty(new Map([["itsm_change_request", [change]]]), [...bg, mine]), "queue").map((x) => x.key)).toContain("queue:covered|true");
  });
  test("id: a wazuh alert's id is its own second and the day's index, ordered by the whole id (the index restarts every day); an id out of time order is a tell", () => {
    const day = (d: number, n: number): Lab[] => Array.from({ length: n }, (_, k) => { const ms = Date.parse("2026-10-01T00:00:00Z") + d * 86_400_000 + (k + 1) * 3_600_000; return { r: { timestamp: new Date(ms).toISOString(), id: `${Math.floor(ms / 1000)}.${String(k).padStart(6, "0")}` }, sid: null }; });
    const bg = [...day(0, 10), ...day(1, 10), ...day(2, 10)];
    const plant = (ms: number, id: string): Lab => ({ r: { timestamp: new Date(ms).toISOString(), id }, sid: "planted" });
    const at = Date.parse("2026-10-02T05:30:00Z");
    const ok = plant(at, `${Math.floor(at / 1000)}.000004`);
    expect(tellsOf(empty(new Map([["wazuh_alerts", [...bg, ok]]])), "id")).toEqual([]);
    const bad = plant(at, "9999999999.000001");
    expect(tellsOf(empty(new Map([["wazuh_alerts", [...bg, bad]]])), "id").map((x) => x.key)).toEqual(["id:in-time-order|wazuh_alerts.id|false"]);
  });
  test("id: a block of storyline ids next to each other in a numbering that is not time (SafeLine's) is a tell; a wazuh alert burst is not", () => {
    const sl = (id: number, i: number, sid: string | null): Lab => ({ r: { id, event_time: new Date(Date.parse("2026-10-05T00:00:00Z") + i * 3_600_000).toISOString() }, sid });
    const bg = Array.from({ length: 20 }, (_, i) => sl(100 + i, i, null));
    const block = [0, 1, 2, 3].map((k) => sl(200 + k, 10 + k * 0.01, "planted"));
    expect(tellsOf(empty(new Map([["safeline_attack_events", [...bg, ...block]]])), "id").map((x) => x.key)).toContain("id:contiguous-block|safeline_attack_events.id");
    const al = (ms: number, sid: string | null): Lab => ({ r: { timestamp: new Date(ms).toISOString(), id: `${Math.floor(ms / 1000)}.000001` }, sid });
    const t0 = Date.parse("2026-10-05T00:00:00Z");
    const burst = [0, 1, 2, 3].map((k) => al(t0 + 5 * 3_600_000 + k * 1000, "planted"));
    expect(tellsOf(empty(new Map([["wazuh_alerts", [...Array.from({ length: 20 }, (_, i) => al(t0 + i * 3_600_000, null)), ...burst]]])), "id").filter((x) => x.key.startsWith("id:contiguous"))).toEqual([]);
  });
  test("count: an actor the storyline lifts over the largest background-only actor by a quarter or less is the background's own; by more is a tell", () => {
    const rows = (peers: number[], busy: number, plus: number): Labeled => {
      const r: { r: Record<string, unknown>; sid: string | null }[] = [];
      peers.forEach((c, i) => { for (let k = 0; k < c; k++) r.push({ r: { agent_name: `peer-${i}` }, sid: null }); });
      for (let k = 0; k < busy; k++) r.push({ r: { agent_name: "busy" }, sid: null });
      for (let k = 0; k < plus; k++) r.push({ r: { agent_name: "busy" }, sid: "planted" });
      return { tables: new Map([["wazuh_alerts", r as never]]), queue: [], storylines: ["planted"], placedRows: plus, foundRows: plus };
    };
    const peers = [1, 1, 2, 2, 3, 3, 4, 5, 6, 8];
    const names = (L: Labeled) => sweep(L, { only: ["count"] }).filter((x) => x.storyline === "planted" && x.key.startsWith("count:wazuh_alerts.agent_name"));
    expect(names(rows(peers, 98, 3)).length).toBe(0);   // 98 -> 101: the 100+ bucket's edge
    expect(names(rows(peers, 98, 60)).length).toBe(1);  // 98 -> 158
  });
});
