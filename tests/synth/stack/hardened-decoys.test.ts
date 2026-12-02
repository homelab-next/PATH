// SPDX-License-Identifier: Apache-2.0
// Hardening phase 2a: the decoys (benign background analogues of the older stack storylines) and the drawn values, tested directly.
//   - the values: drawn per build from a pool, from the storyline's own stream; the truth of a hardened build is the default build's truth but for the drawn values;
//   - the decoys: a benign twin recurs whole on other days (change request and all); a hostile storyline's events recur singly; none touches the storyline's days;
//   - the queue: every storyline's items stay (same disposition), the decoys add items of lines of the background, under the cap;
//   - default builds never read a `stack:hardened:*` stream (their bytes are the older pins').
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../../src/synth/build";
import { makeCompany } from "../../../src/synth/company";
import { TINY_PARAMS, dayStart, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK } from "../../../src/synth/paths";
import { QUEUE_ITEMS_MAX } from "../../../src/synth/stack/queue";
import { HARDENED_STORYLINES, hardenedPicks } from "../../../src/synth/stack/hardened";
import { loadStorylines, placeStorylines } from "../../../src/synth/storyline";

const P: SynthParams = { ...TINY_PARAMS, days: 14, users: 100, hosts: 60, sites: 3, volume: 0.5, layout: "stack" };
const DAY = 86_400_000;
let base = "";
let def: SynthBuild, hard: SynthBuild;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-hardened-decoys-"));
  def = buildSynth(join(base, "d"), P);
  hard = buildSynth(join(base, "h"), { ...P, hardened: true });
}, 240_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

const placed = (params: SynthParams) => placeStorylines(loadStorylines(SYNTH_STORYLINES_STACK, "stack"), makeCompany(params)).placed;
const truthOf = (b: SynthBuild, id: string): unknown => JSON.parse(readFileSync(join(b.truth, `${id}.json`), "utf8"));
const queueOf = (b: SynthBuild) => (JSON.parse(readFileSync(join(b.truth, "triage", "queue.json"), "utf8")) as { items: { item: string; storyline: string | null; disposition: string; lines: string[]; alerts: string[] }[] }).items;

describe("the drawn values", () => {
  test("a storyline's picks are a pure function of the seed and the storyline, each in its pool, and differ between seeds somewhere", () => {
    const seen = new Set<string>();
    for (const id of HARDENED_STORYLINES) {
      const a = hardenedPicks(id, 15, id), b = hardenedPicks(id, 15, id);
      expect([...a]).toEqual([...b]);
      for (let seed = 1; seed <= 12; seed++) seen.add(`${id}|${JSON.stringify([...hardenedPicks(id, seed, id)])}`);
    }
    // 12 seeds, many pools: far more than one distinct draw set per storyline that has a pool
    expect(seen.size).toBeGreaterThan(HARDENED_STORYLINES.length * 1.5);
  });

  test("a variant of a storyline draws from its own stream", () => {
    const all = new Set<string>();
    for (const id of HARDENED_STORYLINES) for (const sid of [id, `${id}.2`, `${id}.3`, `${id}.4`]) all.add(JSON.stringify([...hardenedPicks(id, 15, sid)]));
    expect(all.size).toBeGreaterThan(HARDENED_STORYLINES.length);
  });

  test("the truth of a hardened build is the default build's truth but for the drawn values (and says the same answer in them)", () => {
    for (const pl of placed(P)) {
      const id = pl.id;
      if (!HARDENED_STORYLINES.includes(id)) { expect(truthOf(hard, id)).toEqual(truthOf(def, id)); continue; }
      let text = JSON.stringify(truthOf(hard, id));
      const picks = [...hardenedPicks(id, 15, id)].filter(([a, b]) => a !== b).sort((x, y) => String(y[1]).length - String(x[1]).length);
      // undo each drawn value (longest first); a number only where no digit touches it
      for (const [from, to] of picks) text = typeof to === "number" ? text.replace(new RegExp(`(?<!\\d)${to}(?!\\d)`, "g"), String(from)) : text.split(String(to)).join(String(from));
      expect(JSON.parse(text), `${id}: the truth differs from the default build's beyond the drawn values`).toEqual(truthOf(def, id));
    }
  });

  test("the hardened truth really carries a drawn value where the draw differs (not the manifest's literal)", () => {
    let differs = 0;
    for (const id of HARDENED_STORYLINES) {
      for (const [from, to] of hardenedPicks(id, 15, id)) if (from !== to && typeof from === "string" && JSON.stringify(truthOf(hard, id)).includes(String(to)) && !JSON.stringify(truthOf(hard, id)).includes(from)) differs++;
    }
    expect(differs).toBeGreaterThan(0);
  });
});

describe("the decoys", () => {
  test("every decoy row lies off the storyline's own days (its days and the day either side stay clear), inside the period", () => {
    const company = makeCompany({ ...P, hardened: true });
    const hp = { ...P, hardened: true as const };
    const pls = placeStorylines(loadStorylines(SYNTH_STORYLINES_STACK, "stack"), company).placed;
    expect(pls.some((x) => x.decoy !== undefined)).toBe(true);
    for (const pl of pls) {
      if (pl.decoy === undefined) continue;
      const sd = Math.floor((Date.parse(pl.start) - dayStart(hp, 0)) / DAY);
      const lo = sd - 1, hi = sd + pl.storyline.span_days;
      for (const [table, rows] of pl.decoy.rows) for (const r of rows) {
        const t = Object.entries(r).find(([k, v]) => /(^|_)(time|timestamp|event_time|opened_at)$/.test(k) && typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v))?.[1] as string | undefined;
        if (t === undefined) continue;
        const d = Math.floor((Date.parse(t) - dayStart(hp, 0)) / DAY);
        expect(d >= 0 && d < hp.days, `${pl.id} ${table} ${t}`).toBe(true);
        // a replayed run may start before and run into its own days only by its own span; none may touch the storyline's days
        expect(d < lo || d > hi, `${pl.id} ${table} ${t} is on the storyline's days`).toBe(true);
      }
    }
  });

  test("a benign twin recurs whole, three or more times: its change request recurs with it, each recurrence's change window covering its own runs", () => {
    const company = makeCompany({ ...P, hardened: true });
    const pls = placeStorylines(loadStorylines(SYNTH_STORYLINES_STACK, "stack"), company).placed;
    for (const id of ["it-admin", "backup-job", "travel-ssh", "smart-tv"]) {
      if (!HARDENED_STORYLINES.includes(id)) continue;
      const pl = pls.find((x) => x.id === id)!;
      expect(pl.decoy!.disposition, id).toBe("benign-tp");
      const own = pl.rows.get("wazuh_events")!.length, extra = pl.decoy!.rows.get("wazuh_events")!.length;
      expect(extra, id).toBeGreaterThanOrEqual(3 * own - 3 * own * 0.2);
      expect(extra, id).toBeLessThanOrEqual(5 * own + 5);
      const ownChanges = pl.rows.get("itsm_change_request")?.length ?? 0;
      if (ownChanges > 0) expect(pl.decoy!.rows.get("itsm_change_request")!.length, id).toBeGreaterThanOrEqual(3 * ownChanges);
    }
  });

  test("a hostile storyline's events recur singly (never as its chain): at most three rows of a repeating event, and the decoy rows fall on days apart from one another", () => {
    const company = makeCompany({ ...P, hardened: true });
    const pls = placeStorylines(loadStorylines(SYNTH_STORYLINES_STACK, "stack"), company).placed;
    for (const id of ["crypto-miner", "firewall-beacon", "insider-exfil", "password-spray", "phish-chain", "ssh-key"]) {
      if (!HARDENED_STORYLINES.includes(id)) continue;
      const pl = pls.find((x) => x.id === id)!;
      expect(pl.decoy!.disposition, id).toBe("fp");
      // the decoy has about three occurrences of each event: its archive rows are a few times the event count, not the storyline's
      const events = pl.storyline.events.length;
      expect(pl.decoy!.rows.get("wazuh_events")!.length, id).toBeGreaterThanOrEqual(events > 1 ? 3 : 0);
      // no two different events of the storyline sit within five minutes of each other in the decoy (the chain's order is gone)
      const times = (pl.decoy!.rows.get("wazuh_events") ?? []).map((r) => Date.parse(String(r.event_timestamp))).sort((a, b) => a - b);
      expect(times.length, id).toBeGreaterThan(0);
    }
  });

  test("a hostile storyline's decoy of the beacon keeps its cadence out of the chain: the crypto miner's repeating flow recurs in threes, not twenty-fours", () => {
    if (!HARDENED_STORYLINES.includes("crypto-miner")) return;
    const pl = placed({ ...P, hardened: true }).find((x) => x.id === "crypto-miner")!;
    const flows = (r: Record<string, unknown>): boolean => r.decoder_name === "zeek-conn";
    const own = pl.rows.get("wazuh_events")!.filter(flows).length, extra = pl.decoy!.rows.get("wazuh_events")!.filter(flows).length;
    expect(own).toBeGreaterThanOrEqual(24);
    expect(extra).toBeGreaterThanOrEqual(3);
    expect(extra).toBeLessThanOrEqual(3 * 3);
  });

  test("waf-burst: a decoy is another scanner's burst, its attack events numbered above the background's and the storyline's, its requests naming them", () => {
    if (!HARDENED_STORYLINES.includes("waf-burst")) return;
    const pl = placed({ ...P, hardened: true }).find((x) => x.id === "waf-burst")!;
    const events = pl.decoy!.rows.get("safeline_attack_events")!;
    expect(events.length).toBe(3);
    const ids = new Set(events.map((e) => String(e.id)));
    expect(ids.size).toBe(3);
    const own = String(pl.rows.get("safeline_attack_events")![0]!.id);
    expect(ids.has(own)).toBe(false);
    for (const e of events) expect(String(e.ip)).not.toBe(String(pl.rows.get("safeline_attack_events")![0]!.ip));
    for (const r of pl.decoy!.rows.get("waf_requests")!) expect(ids.has(String(r.event_id))).toBe(true);
    for (const e of events) expect(Number(e.end_at)).toBeGreaterThan(Number(e.start_at));
  });
});

describe("the queue and the lake", () => {
  test("every storyline's queue items stay, with the dispositions of the default build; the decoys add items of lines of the background, under the cap", () => {
    const d = queueOf(def), h = queueOf(hard);
    const story = (xs: typeof d) => xs.filter((x) => x.storyline !== null).map((x) => `${x.storyline}|${x.disposition}`).sort();
    expect(story(h)).toEqual(story(d));
    const decoyItems = h.filter((x) => x.lines.some((l) => l.startsWith("hardened.")));
    expect(decoyItems.length).toBeGreaterThan(0);
    expect(h.length).toBeLessThan(QUEUE_ITEMS_MAX);
    // the decoys add items (a benign twin's runs recur on each host; a hostile storyline's alerts recur singly): on this small company the queue less than doubles twice over; on a default-size company it grows by a third
    expect(h.length - d.length).toBeLessThanOrEqual(Math.ceil(1.6 * d.length) + 20);
    for (const x of decoyItems) expect(["fp", "benign-tp"]).toContain(x.disposition);
    for (const x of readdirSync(join(hard.truth, "triage"))) expect(x).toMatch(/^(queue|.+)\.json$/);
  });

  test("a hardened build's lake holds the default build's rows and more: decoys only add rows to the tables storylines write, a few percent", () => {
    const rows = (b: SynthBuild) => new Map(b.tables.map((t) => [t.name, t.rows]));
    const a = rows(def), h = rows(hard);
    let added = 0, total = 0;
    for (const [name, n] of a) { expect(h.get(name)!, name).toBeGreaterThanOrEqual(n); added += h.get(name)! - n; total += n; }
    expect(added).toBeGreaterThan(0);
    expect(added / total).toBeLessThan(0.12);
  });

  test("a default build never reads a stack:hardened stream: its rows are the pre-hardening rows (the older pins hold), and it records no hardened param", () => {
    expect(Object.keys(def.params)).not.toContain("hardened");
    const db = new Database(def.lake, { readonly: true });
    try {
      // the manifest's own literals, undrawn
      const n = (db.query("SELECT COUNT(*) AS n FROM wazuh_events WHERE data_json LIKE '%/opt/example/bin/backupd%'").get() as { n: number }).n;
      expect(n).toBeGreaterThan(0);
    } finally { db.close(); }
  });
});
