// SPDX-License-Identifier: Apache-2.0
// Hardening phases 2a and 2b: the decoys (benign background analogues of the older stack storylines, spread over other hosts and users) and the drawn values and shapes, tested directly.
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
import { HARDENED_STORYLINES, hardenedPicks, hardenedTexts } from "../../../src/synth/stack/hardened";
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

  test("the truth of a hardened build is the default build's truth but for the drawn values and shapes (and says the same answer in them)", () => {
    const hardPlaced = placed({ ...P, hardened: true });
    // a truth's times as offsets from its storyline's start (a whole-day time as its day's number from the start's): a hardened storyline starts a few minutes off the hour, and on a weekday where it holds a scheduled scan
    const canon = (truth: unknown, start: string): unknown => {
      const s0 = Date.parse(start), day0 = Math.floor(s0 / DAY) * DAY;
      const walk = (x: unknown): unknown => {
        if (typeof x === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(x)) { const m = Date.parse(x); return m % DAY === 0 ? `day ${(m - day0) / DAY}` : `+${m - s0}`; }
        if (Array.isArray(x)) return x.map((y) => walk(y));
        if (x !== null && typeof x === "object") {
          const o = x as Record<string, unknown>;
          // the drawn shape moves the end of the window, the rows of an event and its last time (not what the truth says happened)
          if (o.scorer === "interval") return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, k === "truth" ? { from: walk((v as { from: string }).from) } : walk(v)]));
          if (typeof o.table === "string" && typeof o.rows === "number") return { table: o.table };
          return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, walk(v)]));
        }
        return x;
      };
      return walk(truth);
    };
    const manifests = new Map(loadStorylines(SYNTH_STORYLINES_STACK, "stack").map((s) => [s.id, s]));
    for (const pl of placed(P)) {
      const id = pl.id;
      if (!HARDENED_STORYLINES.includes(id)) { expect(truthOf(hard, id)).toEqual(truthOf(def, id)); continue; }
      const hp = hardPlaced.find((x) => x.id === id)!;
      const want = canon(truthOf(def, id), pl.start);
      let text = JSON.stringify(canon(truthOf(hard, id), hp.start));
      // undo what the shape draw wrote into the sentences (drawn counts, intervals and sizes), then each drawn value (longest first); a number only where no digit touches it
      for (const [from, to] of hardenedTexts(manifests.get(id)!, 15, id)) text = text.split(JSON.stringify(to).slice(1, -1)).join(JSON.stringify(from).slice(1, -1));
      const picks = [...hardenedPicks(id, 15, id)].filter(([a, b]) => a !== b).sort((x, y) => String(y[1]).length - String(x[1]).length);
      for (const [from, to] of picks) text = typeof to === "number" ? text.replace(new RegExp(`(?<!\\d)${to}(?!\\d)`, "g"), String(from)) : text.split(String(to)).join(String(from));
      expect(JSON.parse(text), `${id}: the truth differs from the default build's beyond the drawn values and shapes`).toEqual(want);
    }
  });

  test("a storyline's repeating events are drawn per build: counts, intervals and sizes differ from the manifest's, no two flows of a series are the same size, and a beacon keeps a jittered period", () => {
    const hardPlaced = placed({ ...P, hardened: true });
    const defPlaced = placed(P);
    let drawn = 0;
    for (const h of hardPlaced) {
      const d = defPlaced.find((x) => x.id === h.id)!;
      const flows = (pl: typeof h) => pl.storyline.events.filter((e) => "kind" in e && e.kind === "sensor.connection");
      const hf = flows(h), df = flows(d);
      if (hf.length !== df.length) drawn++;
      // no two flows of one event kind share an outgoing size to the byte
      const sizes = hf.map((e) => JSON.stringify((e as { fields: Record<string, unknown> }).fields.bytes_out));
      if (hf.length > 3) expect(new Set(sizes).size, `${h.id}: flows of one size`).toBe(sizes.length);
    }
    expect(drawn).toBeGreaterThanOrEqual(3);
    const fb = hardPlaced.find((x) => x.id === "firewall-beacon")!;
    const ts = fb.storyline.events.filter((e) => "kind" in e && e.kind === "unifi.blocked");
    expect(ts.length).toBe(1);
    const rp = (ts[0] as { repeat: { count: number; every_s: number; jitter_s: number } }).repeat;
    expect(rp.jitter_s).toBeGreaterThan(1);
    expect(rp.count !== 24 || rp.every_s !== 300).toBe(true);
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
  const hp = { ...P, hardened: true as const };
  const cast = (pl: ReturnType<typeof placed>[number]): Set<string> => new Set(Object.values(pl.cast).flat().flatMap((m) => [m.name, m.host, m.account, m.address].filter((v): v is string => v !== undefined)));

  test("every decoy row lies inside the period, and a storyline has a population of them (more than its own rows by a wide margin)", () => {
    const pls = placed(hp);
    expect(pls.some((x) => x.decoy !== undefined)).toBe(true);
    for (const pl of pls) {
      if (pl.decoy === undefined) continue;
      for (const [table, rows] of pl.decoy.rows) for (const r of rows) {
        const t = Object.entries(r).find(([k, v]) => /(^|_)(time|timestamp|event_time|opened_at)$/.test(k) && typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v))?.[1] as string | undefined;
        if (t === undefined) continue;
        const d = Math.floor((Date.parse(t) - dayStart(hp, 0)) / DAY);
        expect(d >= 0 && d < hp.days, `${pl.id} ${table} ${t}`).toBe(true);
      }
    }
  });

  test("the decoys sit on other hosts and users: the storyline's own host has no more than a few rows of its decoys (the covers), the rest are on many others, none on another storyline's cast", () => {
    const pls = placed(hp);
    for (const pl of pls) {
      if (pl.decoy === undefined) continue;
      const mine = cast(pl);
      const others = new Set(pls.filter((x) => x !== pl).flatMap((x) => [...cast(x)].filter((v) => /^(ws|dev)-/.test(v))));
      const wz = pl.decoy.rows.get("wazuh_events") ?? [];
      const by = new Map<string, number>();
      for (const r of wz) by.set(String(r.agent_name), (by.get(String(r.agent_name)) ?? 0) + 1);
      const own = [...by].filter(([k]) => mine.has(k)).reduce((a, [, n]) => a + n, 0);
      const total = [...by.values()].reduce((a, n) => a + n, 0);
      if (total === 0) continue;
      // a host the storyline's cast holds carries at most the covers' share of the decoys
      expect(own / total, `${pl.id}: ${own} of ${total} decoy archive rows are on the storyline's own cast`).toBeLessThanOrEqual(0.45);
      for (const [k] of by) if (others.has(k) && !mine.has(k)) throw new Error(`${pl.id}: a decoy sits on ${k}, which another storyline's cast holds`);
    }
    // the workstation storylines spread their decoys over many hosts
    for (const id of ["firewall-beacon", "phish-chain", "insider-exfil"]) {
      const pl = pls.find((x) => x.id === id)!;
      const hosts = new Set((pl.decoy!.rows.get("wazuh_events") ?? []).map((r) => String(r.agent_name)));
      expect(hosts.size, id).toBeGreaterThanOrEqual(8);
    }
  });

  test("a benign twin recurs whole, many times over: its change request recurs with it", () => {
    const pls = placed(hp);
    for (const id of ["it-admin", "backup-job", "travel-ssh", "smart-tv"]) {
      const pl = pls.find((x) => x.id === id)!;
      expect(pl.decoy!.disposition, id).toBe("benign-tp");
      const own = pl.rows.get("wazuh_events")!.length, extra = pl.decoy!.rows.get("wazuh_events")!.length;
      expect(extra, id).toBeGreaterThanOrEqual(5 * own);
      const ownChanges = pl.rows.get("itsm_change_request")?.length ?? 0;
      if (ownChanges > 0) expect(pl.decoy!.rows.get("itsm_change_request")!.length, id).toBeGreaterThanOrEqual(5 * ownChanges);
    }
  });

  test("a hostile storyline's covers keep its series to three on its own host, and no decoy host-day carries the whole chain", () => {
    const pls = placed(hp);
    for (const id of ["crypto-miner", "firewall-beacon", "insider-exfil", "password-spray", "phish-chain", "ssh-key"]) {
      const pl = pls.find((x) => x.id === id)!;
      expect(pl.decoy!.disposition, id).toBe("fp");
      expect((pl.decoy!.rows.get("wazuh_events") ?? []).length, id).toBeGreaterThan(0);
    }
    const cm = pls.find((x) => x.id === "crypto-miner")!;
    const host = String(cm.cast.srv![0]!.name);
    const flowsOn = (rows: Record<string, unknown>[]) => rows.filter((r) => r.decoder_name === "zeek-conn" && r.agent_name !== undefined).length;
    expect(flowsOn(cm.rows.get("wazuh_events")!)).toBeGreaterThanOrEqual(15);
    // the storyline's own sensor sees the covers' flows (three of each of four covers at most), not its beacon again
    const ownSide = (cm.decoy!.rows.get("wazuh_events") ?? []).filter((r) => r.decoder_name === "zeek-conn" && String(r.data_json).includes(String(cm.cast.srv![0]!.ip)));
    expect(ownSide.length, host).toBeLessThanOrEqual(12); // four covers (phase 2c) of three flows each
    // the chain is never whole in one decoy day: the file written, the pool looked up and the series' flows are not all on one host's day
    const days = new Map<string, Set<string>>();
    for (const r of cm.decoy!.rows.get("wazuh_events") ?? []) {
      const kind = r.decoder_name === "zeek-conn" ? "flow" : r.decoder_name === "zeek-dns" ? "dns" : r.decoder_name === "auditd" ? "exec" : r.decoder_name === "syscheck_new_entry" ? "file" : "";
      if (kind === "") continue;
      const k = `${String(r.agent_name)}|${String(r.event_timestamp).slice(0, 10)}`;
      days.set(k, (days.get(k) ?? new Set()).add(kind));
    }
    for (const [k, kinds] of days) expect(kinds.size >= 4 && kinds.has("flow") && kinds.has("file"), `a decoy host-day holds the chain: ${k} ${[...kinds].join(",")}`).toBe(false);
  });

  test("waf-burst: each decoy is another scanner's burst, its attack events numbered above the background's and the storyline's, its requests naming them", () => {
    const pl = placed(hp).find((x) => x.id === "waf-burst")!;
    const events = pl.decoy!.rows.get("safeline_attack_events")!;
    expect(events.length).toBeGreaterThanOrEqual(5);
    const ids = new Set(events.map((e) => String(e.id)));
    expect(ids.size).toBe(events.length);
    const own = String(pl.rows.get("safeline_attack_events")![0]!.id);
    expect(ids.has(own)).toBe(false);
    // the first cover is the storyline's own scanner back on another night (its address is the background's too), every other burst another scanner's
    const mine = String(pl.rows.get("safeline_attack_events")![0]!.ip);
    expect(events.filter((e) => String(e.ip) === mine).length).toBeGreaterThanOrEqual(1);
    expect(events.filter((e) => String(e.ip) !== mine).length).toBeGreaterThanOrEqual(3);
    // numbered as the day's series goes on (no hole): the decoys' numbers sit within a few of the storyline's day's
    for (const e of events) expect(Number(e.id) % 1000).toBeLessThan(40);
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
    // the decoys add items (a benign twin's runs recur on other hosts, a hostile storyline's alerts recur): the queue stays far under the cap (257 to 691 items on a 30-day 200-user company)
    expect(h.length - d.length).toBeLessThanOrEqual(8 * d.length + 40);
    for (const x of decoyItems) expect(["fp", "benign-tp"]).toContain(x.disposition);
    for (const x of readdirSync(join(hard.truth, "triage"))) expect(x).toMatch(/^(queue|.+)\.json$/);
  });

  test("a hardened build's lake holds the default build's rows and more: decoys only add rows to the tables storylines write, under two thirds on this small company (1.8% on a default-size one)", () => {
    const rows = (b: SynthBuild) => new Map(b.tables.map((t) => [t.name, t.rows]));
    const a = rows(def), h = rows(hard);
    let added = 0, total = 0;
    for (const [name, n] of a) { expect(h.get(name)!, name).toBeGreaterThanOrEqual(n); added += h.get(name)! - n; total += n; }
    expect(added).toBeGreaterThan(0);
    expect(added / total).toBeLessThan(0.6);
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
