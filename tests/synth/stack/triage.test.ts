// SPDX-License-Identifier: Apache-2.0
// The stack's L1 queue's ground truth (slice 18): a stack build writes, beside the root, one triage truth per queue item and the
// queue's index, labelled from where each alert's archive row came from (a storyline, or a line of the background) and never
// from a lake row. Built once per file in fresh temporary folders: TINY and a 6-day, 40-host, 0.1-volume stack company, a TINY
// generic company and a TINY stack company with the test seam `{ queue: false }`; three more seeds at TINY for the final-lake
// rule check. Everything in it is synthetic.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, type Json } from "../../../src/base/canonical";
import { sha256Hex } from "../../../src/base/hash";
import { buildSynth, type SynthBuild } from "../../../src/synth/build";
import { makeCompany } from "../../../src/synth/company";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK } from "../../../src/synth/paths";
import { loadStorylines, placeStorylines } from "../../../src/synth/storyline";
import { RULES } from "../../../src/synth/stack/kinds";
import { worldOf } from "../../../src/synth/stack/noise";
import { groupQueue, itemTask, QUEUE_LEVEL, queueEntity, type QueueAlert } from "../../../src/synth/stack/queue";
import { QUEUE_LINES } from "../../../src/synth/stack/queue-noise";
import { TRIAGE_COSTS, readGroundTruth, type GroundTruth, type TruthPart } from "../../../src/synth/truth";

const TINY: SynthParams = { ...TINY_PARAMS, layout: "stack" };
const SIX: SynthParams = { ...TINY_PARAMS, layout: "stack", days: 6, hosts: 40, volume: 0.1 };
const HOSTILE = ["crypto-miner", "firewall-beacon", "insider-exfil", "password-spray", "phish-chain", "ssh-key"];
const BENIGN = ["backup-job", "it-admin", "travel-ssh"];
const NO_ITEM = ["smart-tv", "waf-burst"];
const RANK: Record<string, number> = { fp: 0, "benign-tp": 1, "tp-escalate": 2 };
const LINE_DISPOSITION = new Map(QUEUE_LINES.map((l) => [l.name, l.disposition]));
/** The top-level truth files a v0.6.2 stack build wrote, TINY and 6-day alike (recorded on 4f648f3). */
const V062_TRUTH_FILES = ["backup-job.json", "crypto-miner.json", "firewall-beacon.json", "insider-exfil.json", "it-admin.json", "mess.json", "password-spray.json", "phish-chain.json", "smart-tv.json", "source-health-1.json", "ssh-key.json", "travel-ssh.json", "waf-burst.json"];
/**
 * sha256 of canonical({ summary, findings, entities, parts, claims_weight, task }) of each storyline's investigation truth, as
 * v0.6.2 placed it (recorded on v0.6.2 from a source tree of the tag): only `events` may grow.
 */
const V062_TRUTHS: Record<"tiny" | "six", Record<string, string>> = {
  tiny: {
    "backup-job": "ff3f4f12b16a24b2a0610a8e2da57a84c29b04f647dce3f352006fe8ab9324ab", "crypto-miner": "465e1056d269dda86c87fc523ef5c42abdd5f05b7c262e64710a12e0118f710b",
    "firewall-beacon": "9fecbeb62a6a1ca768176f3c54d945ef937b06b057223297825f1f79bc33b763", "insider-exfil": "1cdf7a764d7f24a76bfe6468e3ede734369d25cfb5abc3ddf844022f14b7fb2a",
    "it-admin": "c94c695d92181c40cbf2e1c55be2f6336173f68f51a27cfaaa0e7a4a26b7b575", "password-spray": "c7a6c1bac35419f08f92ecf5f34c81c473777ce63a66891dd37b055f11a26750",
    "phish-chain": "f38bf18370b03c0335135beb35e1a66c5288007c86fd0dfb5c7e30a11310bd7c", "smart-tv": "ae4fb93992c55049226ce928a519a221b0c05bedac5ed3645a1fa22a862d6032",
    "ssh-key": "54654850c9e6b34c46ab13dbbbfa9e6e94951e107ede0091a1f618c9fc8e71f7", "travel-ssh": "5daaa2a21e35cd13dee07ba2f55c172e48975dfd2f18f12bc05ffb2164ea18eb",
    "waf-burst": "b68fb7071c488bb4387704998aaf48c8ecb04b2683b1773c89e581546c7425bf",
  },
  six: {
    "backup-job": "ff3f4f12b16a24b2a0610a8e2da57a84c29b04f647dce3f352006fe8ab9324ab", "crypto-miner": "18343906422cd721c2747f6abc92949cfb32485573a0d57a94ce7b18a390a637",
    "firewall-beacon": "e5cf32903729a39cdde75a2bcced79ebc66ef3d60ced88d0cf567d5636250621", "insider-exfil": "bc3e061f3645a5247ba476c459a2ff8bf3cff810882047942fb03a711212c7f6",
    "it-admin": "d89451ddccdaac631e1f517bfa9f93262cd1104c2db96707467f3e8f9fc44a31", "password-spray": "f856b3c64e961031a82cc4c7ef25c5dfd5789ab3382f62f4284c69ed4ba179ed",
    "phish-chain": "9a5137e2b256c58b10212407702754584e744f20294feb1f2dd2cba8d061d835", "smart-tv": "e590081a6ee9ae891a4f6a6ef2db2ff64e23b913be6a6e903ee43dcf16ac1cd6",
    "ssh-key": "a6e4096e0c13b4f72d89a00402213acf8dd3640a7b437541936e2358f61bee58", "travel-ssh": "e7e1a10fc3ced9ce84181937ac070dcfad8fee5f8e8588c3a2b73f5fee1b30f7",
    "waf-burst": "8123633ea0b00ce091c84baae292d6306cedfc608b85ee774aebce0613fab38a",
  },
};

interface IndexItem { item: string; first: string; last: string; entity: { type: "host" | "address"; value: string }; alerts: string[]; rules: string[]; disposition: string; storyline: string | null; lines: string[] }
interface Built { name: "tiny" | "six"; b: SynthBuild; db: Database; index: { format: number; items: IndexItem[] }; truths: Map<string, GroundTruth> }

let base: string;
const built: Built[] = [];
let generic: SynthBuild;
let seam: SynthBuild;
const seeds: { seed: number; b: SynthBuild }[] = [];

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-triage-"));
  for (const [name, p] of [["tiny", TINY], ["six", SIX]] as const) {
    const b = buildSynth(join(base, name), p);
    const dir = join(b.truth, "triage");
    const index = JSON.parse(readFileSync(join(dir, "queue.json"), "utf8")) as Built["index"];
    const truths = new Map<string, GroundTruth>();
    for (const it of index.items) {
      const t = readGroundTruth(readFileSync(join(dir, `${it.item}.json`)));
      if (t === null) throw new Error(`${name}: ${it.item}.json does not read back`);
      truths.set(it.item, t);
    }
    built.push({ name, b, db: new Database(b.lake, { readonly: true }), index, truths });
  }
  generic = buildSynth(join(base, "generic"), TINY_PARAMS);
  seam = buildSynth(join(base, "seam"), TINY, { queue: false });
  for (const seed of [1, 2, 3]) seeds.push({ seed, b: buildSynth(join(base, `seed-${seed}`), { ...TINY, seed }) });
});
afterAll(() => {
  for (const x of built) x.db.close();
  if (base !== undefined) rmSync(base, { recursive: true, force: true });
});

type R = Record<string, string | number | null>;
const all = (db: Database, sql: string, ...args: (string | number)[]): R[] => db.query(sql).all(...args) as R[];
const queueAlerts = (x: Built): R[] => all(x.db, `SELECT * FROM wazuh_alerts WHERE rule_level >= ${QUEUE_LEVEL} ORDER BY timestamp, id`);

test("the hostile storylines each have a tp-escalate item, the benign look-alikes a benign-tp one, waf-burst and smart-tv none", () => {
  for (const x of built) {
    const of = (id: string): IndexItem[] => x.index.items.filter((i) => i.storyline === id);
    for (const id of HOSTILE) expect({ b: x.name, id, items: of(id).length > 0, all: of(id).every((i) => i.disposition === "tp-escalate") }).toEqual({ b: x.name, id, items: true, all: true });
    for (const id of BENIGN) expect({ b: x.name, id, items: of(id).length > 0, all: of(id).every((i) => i.disposition === "benign-tp") }).toEqual({ b: x.name, id, items: true, all: true });
    for (const id of NO_ITEM) expect({ b: x.name, id, items: of(id).length }).toEqual({ b: x.name, id, items: 0 });
  }
});

test("every other item takes the highest of its lines' dispositions (a v0.6.2 line's is fp)", () => {
  for (const x of built) {
    const others = x.index.items.filter((i) => i.storyline === null);
    expect(others.length).toBeGreaterThan(0);
    for (const i of others) {
      expect(i.lines.length).toBeGreaterThan(0);
      const want = i.lines.map((l) => LINE_DISPOSITION.get(l) ?? "fp").reduce((a, b) => (RANK[b]! > RANK[a]! ? b : a), "fp");
      expect({ b: x.name, item: i.item, disposition: i.disposition }).toEqual({ b: x.name, item: i.item, disposition: want });
    }
    // both classes of the background are in the queue
    expect(new Set(others.map((i) => i.disposition))).toEqual(new Set(["fp", "benign-tp"]));
  }
});

test("the index is the public grouping of the lake's queue alerts, every one in exactly one item, by first", () => {
  for (const x of built) {
    expect(x.index.format).toBe(1);
    const w = worldOf(makeCompany(x.b.params));
    const ctx = { hosts: w.hosts, sensors: w.sensors.map((s) => s.name) };
    const alerts: QueueAlert[] = queueAlerts(x).map((r) => ({
      id: String(r.id), timestamp: String(r.timestamp), rule_id: String(r.rule_id), rule_description: String(r.rule_description), entity: queueEntity(r, ctx), key: String(r.id),
    }));
    const items = groupQueue(alerts);
    expect(x.index.items.map((i) => ({ item: i.item, first: i.first, last: i.last, entity: i.entity, alerts: i.alerts })))
      .toEqual(items.map((i) => ({ item: i.item, first: i.first, last: i.last, entity: i.entity, alerts: i.alerts.map((a) => a.id) })));
    for (const [n, i] of x.index.items.entries()) {
      expect(Object.keys(i).sort()).toEqual(["alerts", "disposition", "entity", "first", "item", "last", "lines", "rules", "storyline"]);
      expect(i.rules).toEqual([...new Set(items[n]!.alerts.map((a) => a.rule_id))]);
      expect(x.truths.get(i.item)!.task).toEqual(itemTask(items[n]!));
    }
    const ids = x.index.items.flatMap((i) => i.alerts);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(alerts.length);
    const order = x.index.items.map((i) => `${i.first}|${i.item}`);
    expect(order).toEqual([...order].sort());
  }
});

test("one triage truth per item, and the index, in truth/triage; each reads back with its disposition's parts", () => {
  for (const x of built) {
    const dir = join(x.b.truth, "triage");
    expect(readdirSync(dir).sort()).toEqual([...x.index.items.map((i) => `${i.item}.json`), "queue.json"].sort());
    const cmdb = new Map(all(x.db, "SELECT name, business_criticality FROM itsm_cmdb_ci").map((r) => [String(r.name), String(r.business_criticality)]));
    const storyTruth = (id: string): GroundTruth => readGroundTruth(readFileSync(join(x.b.truth, `${id}.json`)))!;
    for (const i of x.index.items) {
      const t = x.truths.get(i.item)!;
      const d = i.disposition as "fp" | "benign-tp" | "tp-escalate";
      expect({ kind: t.kind, storyline: t.storyline, format: t.format, malicious: t.malicious, seed: t.seed, title: t.title })
        .toEqual({ kind: "triage", storyline: i.item, format: 2, malicious: d === "tp-escalate", seed: x.b.params.seed, title: t.task.title });
      const cost: TruthPart = { id: "disposition", scorer: "cost", field: "disposition", truth: d, costs: { ...TRIAGE_COSTS[d] } };
      if (d === "tp-escalate") {
        const crit = i.entity.type === "host" ? cmdb.get(i.entity.value) ?? "" : "";
        const route = /^[12] /.test(crit) ? "incident-response" : "investigation";
        const other = route === "incident-response" ? "investigation" : "incident-response";
        const story = storyTruth(i.storyline!);
        const keys = (story.parts!.find((p) => p.scorer === "set" && p.field === "entities") as Extract<TruthPart, { scorer: "set" }>).truth.map((k) => ({ key: k.key }));
        expect({ item: i.item, cw: t.claims_weight, parts: t.parts }).toEqual({ item: i.item, cw: 20, parts: [
          cost,
          { id: "route", scorer: "label", field: "route", weight: 20, truth: route, credit: { [other]: 800 } },
          { id: "entities", scorer: "set", field: "entities", weight: 60, beta2: 2, truth: keys },
        ] });
      } else {
        const [route, other] = d === "fp" ? ["detection-engineering", "close"] : ["close", "detection-engineering"];
        expect({ item: i.item, cw: t.claims_weight, parts: t.parts }).toEqual({ item: i.item, cw: 50, parts: [
          cost, { id: "route", scorer: "label", field: "route", weight: 50, truth: route, credit: { [other]: 800 } },
        ] });
      }
      // the events: the item's alerts, and for a benign one the change rows that cover it
      expect(t.events[0]).toEqual({ table: "wazuh_alerts", rows: i.alerts.length, first: i.first, last: i.last });
      if (d === "benign-tp") expect({ item: i.item, change: t.events[1]?.table }).toEqual({ item: i.item, change: "itsm_change_request" });
      else expect({ item: i.item, events: t.events.length }).toEqual({ item: i.item, events: 1 });
      if (i.storyline !== null) {
        const story = storyTruth(i.storyline);
        expect(t.summary).toBe(story.summary);
        expect(t.findings.slice(0, -1)).toEqual(story.findings);
        expect(t.findings.length).toBe(story.findings.length + 1);
        expect(t.entities).toEqual(story.entities);
      } else {
        expect(t.summary.length).toBeLessThanOrEqual(300);
        expect(t.findings.length).toBe(1);
        expect({ likelihood: t.findings[0]!.likelihood, confidence: t.findings[0]!.confidence }).toEqual({ likelihood: "likely", confidence: "moderate" });
      }
    }
    // a hostile item on a host of criticality 1 or 2 routes to incident response at least once in the six-day company or TINY
  }
  const routes = built.flatMap((x) => [...x.truths.values()].filter((t) => t.malicious).map((t) => (t.parts!.find((p) => p.id === "route") as { truth: string }).truth));
  expect(new Set(routes)).toEqual(new Set(["incident-response", "investigation"]));
});

test("it-admin, travel-ssh and backup-job carry change rows that cover their hosts in their windows, numbered and shaped as the background's", () => {
  for (const x of built) {
    const rows = all(x.db, "SELECT * FROM itsm_change_request ORDER BY opened_at, number");
    // numbered CHG0010001 onward with no hole, in the order the changes opened
    const firstOpen = new Map<string, string>();
    for (const r of rows) { expect(String(r.number)).toMatch(/^CHG\d{7}$/); if (!firstOpen.has(String(r.number))) firstOpen.set(String(r.number), String(r.opened_at)); }
    const numbers = [...firstOpen.keys()].sort();
    expect(numbers).toEqual(numbers.map((_, n) => `CHG${String(10_001 + n).padStart(7, "0")}`));
    const opens = numbers.map((n) => firstOpen.get(n)!);
    expect(opens).toEqual([...opens].sort());
    for (const id of BENIGN) {
      const t = readGroundTruth(readFileSync(join(x.b.truth, `${id}.json`)))!;
      expect({ b: x.name, id, change: t.events.some((e) => e.table === "itsm_change_request") }).toEqual({ b: x.name, id, change: true });
      for (const i of x.index.items.filter((it) => it.storyline === id)) {
        const at = (a: string): string => String(all(x.db, "SELECT timestamp FROM wazuh_alerts WHERE id = ?", a)[0]!.timestamp);
        for (const a of i.alerts) {
          const cover = all(x.db, "SELECT * FROM itsm_change_request WHERE cmdb_ci = ? AND approval = 'approved' AND start_date <= ? AND ? < end_date", i.entity.value, at(a), at(a));
          expect({ b: x.name, id, alert: a, covered: cover.length > 0 }).toEqual({ b: x.name, id, alert: a, covered: true });
        }
      }
    }
    // every change row has its values from the global constraints' lists and the background's nulls
    for (const r of rows) {
      expect(["standard", "normal", "emergency"]).toContain(String(r.type));
      expect(["scheduled", "implement", "review", "closed", "canceled"]).toContain(String(r.state));
      expect(["approved", "requested", "rejected"]).toContain(String(r.approval));
      expect({ number: r.number, closed: r.closed_at !== null }).toEqual({ number: r.number, closed: r.state === "closed" });
      for (const c of ["opened_at", "start_date", "end_date"]) expect(String(r[c])).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/);
    }
  }
});

test("every storyline's investigation truth keeps v0.6.2's summary, findings, entities, parts, claims weight and task; only events may grow", () => {
  for (const x of built) {
    const got: Record<string, string> = {};
    for (const s of x.b.storylines) {
      const t = readGroundTruth(readFileSync(join(x.b.truth, `${s.id}.json`)))!;
      got[s.id] = sha256Hex(canonical({ summary: t.summary, findings: t.findings, entities: t.entities, parts: t.parts, claims_weight: t.claims_weight, task: t.task } as unknown as Json));
    }
    expect({ b: x.name, got }).toEqual({ b: x.name, got: V062_TRUTHS[x.name] });
    expect(readdirSync(x.b.truth).filter((f) => f !== "triage").sort()).toEqual(V062_TRUTH_FILES);
  }
});

/** The words of the storylines' titles an investigator could not otherwise read: four letters or more, in no rule's description. */
function titleWords(): string[] {
  const ruleWords = new Set(Object.values(RULES).flatMap((r) => r.description.toLowerCase().split(/[^a-z']+/)));
  const titles = loadStorylines(SYNTH_STORYLINES_STACK, "stack").map((s) => s.title.toLowerCase());
  return [...new Set(titles.flatMap((t) => t.split(/[^a-z']+/)).filter((w) => w.length >= 4 && !ruleWords.has(w)))];
}
const TITLE = /^Alerts on (\S+): (.+)$/;
const QUESTION = /^Is the alert group (q-\d{8}-\d{4}) on (\S+) \((\d+) alerts from (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z): (.+)\) malicious, and what should happen next\?$/;

test("no item's task says what is true of it: no storyline id, no storyline title word, no verdict word in what varies", () => {
  const ids = loadStorylines(SYNTH_STORYLINES_STACK, "stack").map((s) => s.id);
  const words = [...titleWords(), "benign", "malicious", "true", "false", "storyline", "hostile"];
  for (const x of built) {
    for (const t of x.truths.values()) {
      const title = TITLE.exec(t.task.title), question = QUESTION.exec(t.task.question);
      expect({ item: t.storyline, title: title !== null, question: question !== null }).toEqual({ item: t.storyline, title: true, question: true });
      const varies = [title![1], title![2], question![1], question![2], question![5], ...t.task.starting.map((s) => s.value), t.task.case_type, t.task.want, ...t.task.seed_route].join("\n");
      const said = ids.filter((id) => varies.includes(id)).concat(words.filter((w) => new RegExp(`\\b${w}\\b`, "i").test(varies)));
      expect({ item: t.storyline, said }).toEqual({ item: t.storyline, said: [] });
    }
  }
});

test("a true and a false item of one rule have tasks of the same keys and formats", () => {
  const shape = (t: GroundTruth): Json => ({
    keys: Object.keys(t.task).sort(), case_type: t.task.case_type, want: t.task.want, seed_route: t.task.seed_route,
    starting: t.task.starting.map((s) => (s.type === "alert" ? `alert:${/^\d{10}\.\d{6}$/.test(s.value)}` : s.type === "host" || s.type === "address" ? "entity" : s.type)).filter((v, i, a) => a.indexOf(v) === i),
    window: [t.task.window.from, t.task.window.to].map((v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(String(v))),
  });
  let pairs = 0;
  for (const x of built) {
    const byRule = new Map<string, { tp: GroundTruth[]; other: GroundTruth[] }>();
    for (const i of x.index.items) {
      const r = byRule.get(i.rules[0]!) ?? { tp: [], other: [] };
      (i.disposition === "tp-escalate" ? r.tp : r.other).push(x.truths.get(i.item)!);
      byRule.set(i.rules[0]!, r);
    }
    for (const [rule, { tp, other }] of byRule) {
      for (const a of tp) for (const b of other) { expect({ rule, shape: shape(a) }).toEqual({ rule, shape: shape(b) }); pairs++; }
    }
  }
  expect(pairs).toBeGreaterThan(0);
});

// A rule fires when it makes an alert (level 3 or more, ALERT_LEVEL); a level-0 rule only names a decoded event.
test("no rule fires only on storylines: on the final lake, every rule that alerts on a storyline row alerts on two background rows or more (TINY and three other seeds; ruling K5)", () => {
  const cols = (r: R): string => canonical(Object.fromEntries(Object.entries(r).filter(([k]) => k !== "ingested_at")) as Record<string, Json>);
  for (const { seed, b } of [{ seed: TINY.seed, b: built[0]!.b }, ...seeds]) {
    const company = makeCompany(b.params);
    const placed = placeStorylines(loadStorylines(SYNTH_STORYLINES_STACK, "stack"), company).placed;
    const archive = (placed.flatMap((pl) => pl.rows.get("wazuh_events") ?? []) as R[]);
    const own = new Set(archive.map((r) => cols({ ...Object.fromEntries(Object.keys(r).map((k) => [k, r[k] ?? null])) })));
    const db = new Database(b.lake, { readonly: true });
    try {
      const bg = new Map<string, number>();
      const story = new Set<string>();
      for (const r of all(db, "SELECT * FROM wazuh_events WHERE rule_level >= 3")) {
        if (own.has(cols(r))) story.add(String(r.rule_id));
        else bg.set(String(r.rule_id), (bg.get(String(r.rule_id)) ?? 0) + 1);
      }
      expect(story.size).toBeGreaterThan(0);
      const thin = [...story].filter((rule) => (bg.get(rule) ?? 0) < 2).map((rule) => `${rule}: ${bg.get(rule) ?? 0}`);
      expect({ seed, thin }).toEqual({ seed, thin: [] });
    } finally { db.close(); }
  }
});

test("the content rules give OCSF detection findings as the other custom rules do, background and storyline alike (ruling K4)", () => {
  const x = built[0]!;
  for (const rule of ["100213", "100404", "100702"]) {
    const archive = Number(all(x.db, "SELECT count(*) AS n FROM wazuh_events WHERE rule_id = ?", rule)[0]!.n);
    const findings = Number(all(x.db, "SELECT count(*) AS n FROM ocsf_detection_finding WHERE rule_id = ?", rule)[0]!.n);
    expect({ rule, archive: archive > 0, findings }).toEqual({ rule, archive: true, findings: archive });
  }
});

test("a generic build and a stack build with { queue: false } write no truth/triage; the top level of truth is v0.6.2's", () => {
  expect(existsSync(join(generic.truth, "triage"))).toBe(false);
  expect(existsSync(join(seam.truth, "triage"))).toBe(false);
  expect(readdirSync(seam.truth).sort()).toEqual(V062_TRUTH_FILES);
});
