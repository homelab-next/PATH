// SPDX-License-Identifier: Apache-2.0
// Slice 16, Task 2: the source-health truths, one per week of the period, made from what the mess did; and the scored parts
// every storyline's truth now carries. Everything here is synthetic: the company, its hosts and its (computed) addresses.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import { buildSynth, type SynthBuild } from "../../src/synth/build";
import { SYNTH_CATALOGUE_STACK } from "../../src/synth/paths";
import { makeCompany } from "../../src/synth/company";
import { SOURCE_HEALTH_DAYS, SOURCE_HEALTH_TASKS_MAX, sourceHealthTruths } from "../../src/synth/health";
import { makeMess, type MessRecord } from "../../src/synth/mess";
import { DEFAULT_PARAMS, TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { partProblem, readGroundTruth, type GroundTruth, type SetItem, type TruthPart } from "../../src/synth/truth";

const NINE = ["backup-job", "cloud-key", "crypto-miner", "insider-exfil", "it-admin", "password-spray", "phish-chain", "smart-tv", "vpn-travel"];
const MALICIOUS = new Set(["cloud-key", "crypto-miner", "insider-exfil", "password-spray", "phish-chain"]);
const DAY = 86_400_000;

const truthsOf = (p: SynthParams): { truths: GroundTruth[]; record: MessRecord[] } => {
  const company = makeCompany(p);
  const record = makeMess(company).record;
  return { truths: sourceHealthTruths(company, record), record };
};
const detailOf = (record: MessRecord[], rule: string): Record<string, unknown> => record.find((r) => r.rule === rule)!.detail as Record<string, unknown>;
const itemsOf = (t: GroundTruth): SetItem[] => (t.parts!.find((p) => p.id === "items") as Extract<TruthPart, { scorer: "set" }>).truth;
const keysOf = (t: GroundTruth): string[] => itemsOf(t).map((i) => i.key);
const partIds = (t: GroundTruth): string[] => t.parts!.map((p) => p.id);
const overlaps = (t: GroundTruth, from: string, to: string): boolean => from < t.task.window.to! && to > t.task.window.from!;

const tiny = truthsOf(TINY_PARAMS);
const full = truthsOf(DEFAULT_PARAMS);

test("the constants are the slice's: weeks of 7 days, at most 5 tasks", () => {
  expect([SOURCE_HEALTH_DAYS, SOURCE_HEALTH_TASKS_MAX]).toEqual([7, 5]);
});

test("TINY_PARAMS gives one truth and DEFAULT_PARAMS five, numbered from 1, weeks of 7 days from the start, the last shorter", () => {
  expect(tiny.truths.map((t) => t.storyline)).toEqual(["source-health-1"]);
  expect(tiny.truths[0]!.task.window).toEqual({ from: "2026-10-01T00:00:00.000Z", to: "2026-10-05T00:00:00.000Z" });
  expect(full.truths.map((t) => t.storyline)).toEqual([1, 2, 3, 4, 5].map((k) => `source-health-${k}`));
  expect(full.truths.map((t) => t.task.window)).toEqual([
    { from: "2026-10-01T00:00:00.000Z", to: "2026-10-08T00:00:00.000Z" },
    { from: "2026-10-08T00:00:00.000Z", to: "2026-10-15T00:00:00.000Z" },
    { from: "2026-10-15T00:00:00.000Z", to: "2026-10-22T00:00:00.000Z" },
    { from: "2026-10-22T00:00:00.000Z", to: "2026-10-29T00:00:00.000Z" },
    { from: "2026-10-29T00:00:00.000Z", to: "2026-10-31T00:00:00.000Z" },
  ]);
  // A period of 90 days still gives five.
  expect(truthsOf({ ...TINY_PARAMS, days: 90 }).truths.length).toBe(5);
});

test("each truth is format 2, kind source-health, a source-gap task from nothing, and reads back as written", () => {
  for (const t of [...tiny.truths, ...full.truths]) {
    expect([t.format, t.kind, t.malicious, t.claims_weight, t.seed]).toEqual([2, "source-health", false, 20, 15]);
    expect(t.task).toMatchObject({ storyline: t.storyline, case_type: "source-gap", starting: [], seed_route: [] });
    expect(readGroundTruth(new TextEncoder().encode(`${JSON.stringify(t, null, 2)}\n`))).toEqual(t);
    t.parts!.forEach((p, i) => expect(partProblem(p, i)).toBeNull());
    expect(t.findings.length).toBe(itemsOf(t).length);
  }
});

test("the question names the window and nothing the mess did", () => {
  for (const t of [...tiny.truths, ...full.truths]) {
    const q = t.task.question;
    expect(q).toBe(`Are the sources complete, unique and on time between ${t.task.window.from} and ${t.task.window.to}, and where are they not?`);
    for (const text of [q, t.task.title]) {
      for (const word of ["gap", "duplicat", "rename", "skew", "coverage", "partial", "mac", "proxy", "dns", "wifi", "flows", "dhcp", "assets"]) expect(text.toLowerCase()).not.toContain(word);
      expect(text).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
    }
  }
});

test("the week holding the proxy gap has proxy|gap with exactly its interval and the gap-hours metric of 6; the other weeks have neither", () => {
  const gap = detailOf(full.record, "gap") as { from: string; to: string };
  const holding = full.truths.filter((t) => overlaps(t, gap.from, gap.to));
  expect(holding.length).toBe(1);
  for (const t of full.truths) {
    const item = itemsOf(t).find((i) => i.key === "proxy|gap");
    if (t === holding[0]) {
      expect(item).toEqual({ key: "proxy|gap", interval: { from: gap.from, to: gap.to } });
      expect(t.parts!.find((p) => p.id === "gap-hours")).toEqual({ id: "gap-hours", scorer: "metric", field: "items", weight: 10, truth: 6, tolerance: 1, select: "proxy|gap" });
    } else {
      expect(item).toBeUndefined();
      expect(partIds(t)).not.toContain("gap-hours");
    }
  }
  expect(keysOf(tiny.truths[0]!)).toContain("proxy|gap");
});

test("dns|duplicate is in its week only, with its interval", () => {
  const dup = detailOf(full.record, "duplicate") as { from: string; to: string };
  for (const t of full.truths) {
    const item = itemsOf(t).find((i) => i.key === "dns|duplicate");
    if (overlaps(t, dup.from, dup.to)) expect(item).toEqual({ key: "dns|duplicate", interval: { from: dup.from, to: dup.to } });
    else expect(item).toBeUndefined();
  }
});

test("flows|coverage, wifi|skew, dhcp|random-mac and dns|partial are in every week, with no interval, and every week has skew-minutes of 7", () => {
  for (const t of [...tiny.truths, ...full.truths]) {
    for (const key of ["flows|coverage", "wifi|skew", "dhcp|random-mac", "dns|partial"]) expect(itemsOf(t)).toContainEqual({ key });
    expect(t.parts!.find((p) => p.id === "skew-minutes")).toEqual({ id: "skew-minutes", scorer: "metric", field: "items", weight: 10, truth: 7, tolerance: 1, select: "wifi|skew" });
    expect(t.parts!.find((p) => p.id === "items")).toMatchObject({ scorer: "set", field: "items", weight: 60, iou_min: 500, beta2: 1 });
  }
});

test("assets|rename is in the weeks from its day on, and not before", () => {
  const from = (detailOf(full.record, "rename") as { from: string }).from;
  const fromMs = Date.parse(`${from}T00:00:00.000Z`);
  let some = 0;
  for (const t of full.truths) {
    const has = keysOf(t).includes("assets|rename");
    expect({ week: t.storyline, has }).toEqual({ week: t.storyline, has: Date.parse(t.task.window.to!) > fromMs });
    if (has) some++;
  }
  expect(some).toBeGreaterThan(0);
  expect(some).toBeLessThan(full.truths.length);
});

test("the items are keyed <source>|<cause>, sorted, and each has one finding; the parts are in a fixed order", () => {
  for (const t of full.truths) {
    const keys = keysOf(t);
    expect(keys).toEqual([...keys].sort());
    for (const k of keys) expect(k).toMatch(/^(proxy|dns|flows|wifi|assets|dhcp)\|(gap|duplicate|coverage|skew|rename|random-mac|partial)$/);
    expect(partIds(t)).toEqual(keys.includes("proxy|gap") ? ["items", "gap-hours", "skew-minutes"] : ["items", "skew-minutes"]);
  }
});

test("the truths are a pure function of the company: twice gives the same bytes", () => {
  const again = truthsOf(DEFAULT_PARAMS).truths;
  expect(JSON.stringify(again)).toBe(JSON.stringify(full.truths));
  expect(DAY * SOURCE_HEALTH_DAYS).toBe(604_800_000);
});

// ---- the build writes them, and every storyline's truth carries its parts.

let base: string;
let a: SynthBuild;
let b: SynthBuild;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-synth-health-"));
  a = buildSynth(join(base, "a"), TINY_PARAMS);
  b = buildSynth(join(base, "b"), TINY_PARAMS);
}, 120_000);
afterAll(() => rmSync(base, { recursive: true, force: true }));

const fileOf = (s: SynthBuild, id: string): Buffer => readFileSync(join(s.truth, `${id}.json`));

test("the build writes truth/source-health-1.json, the same bytes twice, and lists its task after the storylines'", () => {
  const bytes = fileOf(a, "source-health-1");
  expect(bytes.equals(fileOf(b, "source-health-1"))).toBe(true);
  const t = readGroundTruth(bytes)!;
  // Made from the record the build wrote (the build's mess spares the storylines' hosts, so its rename may differ from a bare mess's).
  const record = (JSON.parse(readFileSync(join(a.truth, "mess.json"), "utf8")) as { record: MessRecord[] }).record;
  expect(t).toEqual(sourceHealthTruths(makeCompany(TINY_PARAMS), record)[0]!);
  expect(a.tasks.map((x) => x.storyline)).toEqual([...NINE, "source-health-1"]);
  expect(a.tasks[9]).toEqual(t.task);
});

test("every storyline's truth is format 2 with its verdict, entities and window parts at the default weights", () => {
  for (const id of NINE) {
    const t = readGroundTruth(fileOf(a, id))!;
    expect(fileOf(b, id).equals(fileOf(a, id))).toBe(true);
    expect([t.format, t.kind, t.claims_weight]).toEqual([2, "storyline", 50]);
    t.parts!.forEach((p, i) => expect({ id, problem: partProblem(p, i) }).toEqual({ id, problem: null }));
    const verdict = t.parts!.find((p) => p.id === "verdict")!;
    const entities = t.parts!.find((p) => p.id === "entities") as Extract<TruthPart, { scorer: "set" }>;
    const window = t.parts!.find((p) => p.id === "window") as Extract<TruthPart, { scorer: "interval" }>;
    if (MALICIOUS.has(id)) {
      expect(verdict).toEqual({ id: "verdict", scorer: "label", field: "verdict", weight: 30, truth: "hostile" });
      expect(t.parts!.find((p) => p.id === "not-benign")).toEqual({ id: "not-benign", scorer: "forbid", field: "verdict", values: ["benign"] });
      expect(t.parts!.length).toBe(4);
    } else {
      expect(verdict).toEqual({ id: "verdict", scorer: "label", field: "verdict", weight: 30, truth: "benign", credit: { undetermined: 250 } });
      expect(t.parts!.length).toBe(3);
    }
    expect(entities).toMatchObject({ scorer: "set", field: "entities", weight: 10, beta2: 1 });
    expect(entities.truth.length).toBeGreaterThan(0);
    const known = new Set(t.entities.map((e) => `${e.type.toLowerCase()}:${e.value.trim().toLowerCase()}`));
    for (const item of entities.truth) expect({ id, key: item.key, known: known.has(item.key) }).toEqual({ id, key: item.key, known: true });
    expect(window).toMatchObject({ scorer: "interval", field: "window", weight: 10, slack_ms: 900000 });
    const first = Math.min(...t.events.map((e) => Date.parse(e.first))), last = Math.max(...t.events.map((e) => Date.parse(e.last)));
    expect(Date.parse(window.truth.from)).toBeGreaterThanOrEqual(first - 900000);
    expect(Date.parse(window.truth.to)).toBeLessThanOrEqual(last + 900000);
    // The window covers the events' span, give or take the slack.
    expect(Date.parse(window.truth.from)).toBeLessThanOrEqual(first + 900000);
    expect(Date.parse(window.truth.to)).toBeGreaterThanOrEqual(last - 900000);
  }
});

test("mess.json is unchanged in shape: notes without kinds, and the record", () => {
  const mess = JSON.parse(readFileSync(join(a.truth, "mess.json"), "utf8")) as { notes: Record<string, unknown>[]; record: unknown[] };
  expect(Object.keys(mess)).toEqual(["notes", "record"]);
  for (const n of mess.notes) expect(Object.keys(n)).toEqual(["source", "id", "text", "from", "to"]);
});

// ---- the stack layout: the same weeks, the stack's sources (v0.6.0, Task 5).

const STACK_TINY: SynthParams = { ...TINY_PARAMS, layout: "stack" };
const STACK_FULL: SynthParams = { ...DEFAULT_PARAMS, layout: "stack" };
const stackTiny = truthsOf(STACK_TINY);
const stackFull = truthsOf(STACK_FULL);

test("stack: TINY gives one truth and DEFAULT five, over the same weeks as the generic layout", () => {
  expect(stackTiny.truths.map((t) => t.task.window)).toEqual(tiny.truths.map((t) => t.task.window));
  expect(stackFull.truths.map((t) => t.task.window)).toEqual(full.truths.map((t) => t.task.window));
  for (const t of [...stackTiny.truths, ...stackFull.truths]) {
    expect([t.format, t.kind, t.task.case_type]).toEqual([2, "source-health", "source-gap"]);
    t.parts!.forEach((p, i) => expect(partProblem(p, i)).toBeNull());
    expect(readGroundTruth(new TextEncoder().encode(`${JSON.stringify(t, null, 2)}\n`))).toEqual(t);
  }
});

test("stack: the gap is wazuh-archive|gap and ocsf|gap in its week only, with its interval, and gap-hours of 6 on the archive's", () => {
  const gap = detailOf(stackFull.record, "gap") as { from: string; to: string };
  const holding = stackFull.truths.filter((t) => overlaps(t, gap.from, gap.to));
  expect(holding.length).toBe(1);
  for (const t of stackFull.truths) {
    for (const key of ["wazuh-archive|gap", "ocsf|gap"]) {
      const item = itemsOf(t).find((i) => i.key === key);
      if (t === holding[0]) expect(item).toEqual({ key, interval: { from: gap.from, to: gap.to } });
      else expect(item).toBeUndefined();
    }
    if (t === holding[0]) {
      expect(t.parts!.filter((p) => p.id === "gap-hours")).toEqual([{ id: "gap-hours", scorer: "metric", field: "items", weight: 10, truth: 6, tolerance: 1, select: "wazuh-archive|gap" }]);
    } else expect(partIds(t)).not.toContain("gap-hours");
  }
  expect(keysOf(stackTiny.truths[0]!)).toEqual(expect.arrayContaining(["wazuh-archive|gap", "ocsf|gap"]));
});

test("stack: the duplicate is wazuh-archive|duplicate and ocsf|duplicate in its week only, with its interval", () => {
  const dup = detailOf(stackFull.record, "duplicate") as { from: string; to: string };
  for (const t of stackFull.truths) {
    for (const key of ["wazuh-archive|duplicate", "ocsf|duplicate"]) {
      const item = itemsOf(t).find((i) => i.key === key);
      if (overlaps(t, dup.from, dup.to)) expect(item).toEqual({ key, interval: { from: dup.from, to: dup.to } });
      else expect(item).toBeUndefined();
    }
  }
});

test("stack: coverage, skew, random-mac and partial are in every week with no interval, and skew-minutes of 7 selects wazuh-archive|skew", () => {
  for (const t of [...stackTiny.truths, ...stackFull.truths]) {
    for (const key of ["wazuh-archive|coverage", "ocsf|coverage", "wazuh-archive|skew", "wazuh-archive|random-mac", "wazuh-archive|partial", "ocsf|partial"]) expect(itemsOf(t)).toContainEqual({ key });
    expect(t.parts!.filter((p) => p.id === "skew-minutes")).toEqual([{ id: "skew-minutes", scorer: "metric", field: "items", weight: 10, truth: 7, tolerance: 1, select: "wazuh-archive|skew" }]);
  }
});

test("stack: wazuh-agents|rename is in the weeks from its day on, and not before", () => {
  const fromMs = Date.parse(`${(detailOf(stackFull.record, "rename") as { from: string }).from}T00:00:00.000Z`);
  let some = 0;
  for (const t of stackFull.truths) {
    const has = keysOf(t).includes("wazuh-agents|rename");
    expect({ week: t.storyline, has }).toEqual({ week: t.storyline, has: Date.parse(t.task.window.to!) > fromMs });
    if (has) some++;
  }
  expect(some).toBeGreaterThan(0);
  expect(some).toBeLessThan(stackFull.truths.length);
});

test("stack: items are keyed by the stack's sources, sorted; each claim names its source and the decoder; the question names no cause", () => {
  const decoders: Record<string, string> = { gap: "zeek", duplicate: "ingested_at", coverage: "zeek", skew: "unifi-cef", "random-mac": "unifi-cef", partial: "zeek-dns", rename: "wazuh_agents" };
  for (const t of [...stackTiny.truths, ...stackFull.truths]) {
    const keys = keysOf(t);
    expect(keys).toEqual([...keys].sort());
    expect(t.findings.length).toBe(keys.length);
    keys.forEach((k, i) => {
      expect(k).toMatch(/^(wazuh-archive|ocsf|wazuh-agents)\|(gap|duplicate|coverage|skew|rename|random-mac|partial)$/);
      const [source, cause] = k.split("|") as [string, string];
      expect(t.findings[i]!.claim).toContain(source);
      expect({ k, claim: t.findings[i]!.claim.toLowerCase().includes(decoders[cause]!) }).toEqual({ k, claim: true });
    });
    expect(t.entities.map((e) => e.value)).toEqual([...new Set(keys.map((k) => k.split("|")[0]!))].sort());
    const q = t.task.question;
    expect(q).toBe(`Are the sources complete, unique and on time between ${t.task.window.from} and ${t.task.window.to}, and where are they not?`);
    for (const text of [q, t.task.title]) {
      for (const word of ["gap", "duplicat", "rename", "skew", "coverage", "partial", "mac", "sensor", "zeek", "suricata", "unifi", "wazuh", "ocsf", "agent"]) expect(text.toLowerCase()).not.toContain(word);
    }
  }
});

test("stack: the truths are a pure function of the company, and the generic truths are unchanged by the stack's", () => {
  expect(JSON.stringify(truthsOf(STACK_FULL).truths)).toBe(JSON.stringify(stackFull.truths));
  for (const t of full.truths) for (const k of keysOf(t)) expect(k).toMatch(/^(proxy|dns|flows|wifi|assets|dhcp)\|/);
});

// ---- v0.6.2: every stack health item has what produces it: a quality note of its source and kind for a declared rule (with
// the same window when the item has one), the inventories a rule names, or, for a rule left to find, a profile pivot of its source.

test("stack: every health-truth item has a producing note, inventory or profile; ocsf|duplicate has its own note, from the drawn window", () => {
  const registry = Registry.load([{ path: SYNTH_CATALOGUE_STACK, trusted: true, credentials: [] }]);
  const profiled = new Set(registry.pivots().filter((p) => p.profile === true).map((p) => p.source));
  const inventories = new Set(registry.inventories().map((i) => i.id));
  const cause: Record<string, string> = { gap: "gap", coverage: "coverage", skew: "skew", rename: "rename", random_mac: "random-mac", dns_guest: "partial", duplicate: "duplicate" };
  for (const p of [STACK_TINY, STACK_FULL]) {
    const company = makeCompany(p);
    const mess = makeMess(company);
    for (const t of sourceHealthTruths(company, mess.record)) {
      for (const item of itemsOf(t)) {
        const [source, kind] = item.key.split("|") as [string, string];
        const rule = mess.record.find((r) => cause[r.rule] === kind)!;
        expect(rule).toBeDefined();
        let producer: string | undefined;
        if (!rule.declared) producer = profiled.has(source) ? "profile" : undefined;
        else if (Array.isArray(rule.detail.declared_by)) producer = (rule.detail.declared_by as string[]).every((id) => inventories.has(id)) ? "inventory" : undefined;
        else {
          const n = mess.notes.find((x) => x.source === source && x.kind === kind);
          if (n !== undefined && (item.interval === undefined || (n.from! <= item.interval.from && n.to! >= item.interval.to))) producer = "note";
        }
        expect({ key: item.key, producer }).toEqual({ key: item.key, producer: expect.any(String) });
      }
    }
    const dup = mess.record.find((r) => r.rule === "duplicate")!.detail as { from: string; to: string };
    const ocsf = mess.notes.find((n) => n.source === "ocsf" && n.kind === "duplicate");
    expect(ocsf).toMatchObject({ id: "ocsf-sensor-resend-duplicates", from: dup.from, to: dup.to, kind: "duplicate" });
    expect(ocsf!.text).toContain("ingested_at");
  }
});
