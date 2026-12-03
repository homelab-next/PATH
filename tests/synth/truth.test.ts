// SPDX-License-Identifier: Apache-2.0
// The ground truth of a placed storyline: rendered, bounded, and read back only when it is one.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, type Json } from "../../src/base/canonical";
import { buildSynth } from "../../src/synth/build";
import { makeCompany } from "../../src/synth/company";
import { TINY_PARAMS } from "../../src/synth/params";
import { parseStoryline, placeStorylines } from "../../src/synth/storyline";
import {
  DISPOSITIONS, GROUND_TRUTH_FORMAT, LIKELIHOOD_TERMS, PART_FIELDS, PART_LIMITS, PART_SCORERS, partProblem, partsProblem, readGroundTruth, RESERVED_PART_FIELDS,
  ROUTE_ALLOWED, ROUTES, TRIAGE_COSTS, TRUTH_KINDS, TRUTH_LIMITS, type GroundTruth, type TruthPart,
} from "../../src/synth/truth";

const FIXTURES = join(import.meta.dir, "fixtures");
const list = ["fixture-device", "fixture-spray"].map((f) => parseStoryline(readFileSync(join(FIXTURES, `${f}.yaml`), "utf8")));
const company = makeCompany(TINY_PARAMS);
const { placed } = placeStorylines(list, company);
const bytes = (x: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(x));

test("the truth is rendered: no {{ is left in it, its task window holds every event, and its events count the rows", () => {
  expect(placed.length).toBe(2);
  for (const p of placed) {
    const t = p.truth;
    expect(JSON.stringify(t)).not.toContain("{{");
    expect(t.format).toBe(GROUND_TRUTH_FORMAT);
    expect(t.storyline).toBe(p.storyline.id);
    expect(t.task.storyline).toBe(p.storyline.id);
    expect(t.title).toBe(p.storyline.title);
    expect(t.malicious).toBe(p.storyline.malicious);
    expect(t.seed).toBe(TINY_PARAMS.seed);
    expect(t.task.case_type).toBe(p.storyline.case_type);
    expect(t.task.question).toContain(t.task.starting[0]!.value);
    const from = Date.parse(t.task.window.from!), to = Date.parse(t.task.window.to!);
    expect(from % 86_400_000).toBe(0);
    expect(to % 86_400_000).toBe(0);
    let total = 0;
    for (const [table, rows] of p.rows) {
      const e = t.events.find((x) => x.table === table)!;
      expect(e.rows).toBe(rows.length);
      total += rows.length;
      const times = rows.map((r) => r.ts as string).sort();
      expect([e.first, e.last]).toEqual([times[0]!, times[times.length - 1]!]);
      for (const ts of times) {
        expect(Date.parse(ts)).toBeGreaterThanOrEqual(from);
        expect(Date.parse(ts)).toBeLessThan(to);
      }
    }
    expect(t.events.reduce((s, e) => s + e.rows, 0)).toBe(total);
    expect(t.events.map((e) => e.table)).toEqual([...t.events.map((e) => e.table)].sort());
  }
  const spray = placed.find((p) => p.storyline.id === "fixture-spray")!.truth;
  expect(spray.events).toEqual([
    { table: "process_start", rows: 1, first: spray.events[0]!.first, last: spray.events[0]!.first },
    { table: "signins", rows: 6, first: spray.events[1]!.first, last: spray.events[1]!.last },
  ]);
  // One day either side of the storyline's own day.
  const day = Date.parse(spray.events[1]!.first.slice(0, 10));
  expect(spray.task.window).toEqual({ from: new Date(day - 86_400_000).toISOString(), to: new Date(day + 2 * 86_400_000).toISOString() });
  expect(spray.findings[0]).toEqual({ claim: `${spray.task.starting[0]!.value} made failed sign-ins to many accounts in a few minutes`, likelihood: "almost certain", confidence: "high" });
  expect(spray.task.seed_route).toEqual(["address_to_asset"]);
  expect(spray.task.want).toBe("account");
});

test("the truth round-trips through readGroundTruth, and a truth with a thirteenth finding or an unknown term is not one", () => {
  for (const p of placed) expect(readGroundTruth(bytes(p.truth))).toEqual(p.truth);
  const t: GroundTruth = placed[1]!.truth;
  const f = t.findings[0]!;
  expect(readGroundTruth(bytes({ ...t, findings: Array.from({ length: TRUTH_LIMITS.findings + 1 }, () => f) }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, findings: Array.from({ length: TRUTH_LIMITS.findings }, () => f) }))).not.toBeNull();
  expect(readGroundTruth(bytes({ ...t, findings: [{ ...f, likelihood: "probable" }] }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, findings: [{ ...f, confidence: "total" }] }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, findings: [{ ...f, claim: "x".repeat(TRUTH_LIMITS.claim + 1) }] }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, summary: "x".repeat(TRUTH_LIMITS.summary + 1) }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, format: 3 }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, extra: 1 }))).toBeNull();
  const { task: _task, ...noTask } = t;
  expect(readGroundTruth(bytes(noTask))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, task: { ...t.task, starting: [] } }))).toBeNull();
  expect(readGroundTruth(new TextEncoder().encode("not json"))).toBeNull();
  expect(readGroundTruth(new Uint8Array([0xff, 0xfe]))).toBeNull();
  expect(LIKELIHOOD_TERMS.length).toBe(7);
  // The written form is canonical JSON, and reads back to the same truth.
  expect(readGroundTruth(new TextEncoder().encode(canonical(t as unknown as Json)))).toEqual(t);
});

// ---- format 2: kind, parts, claims_weight.

/** A format 1 truth exactly as slice 15 wrote it: the placed truth without what format 2 adds. */
const formatOne = (t: GroundTruth): Record<string, unknown> => {
  const { kind: _k, parts: _p, claims_weight: _c, ...rest } = t;
  return { ...rest, format: 1 };
};
const PARTS: TruthPart[] = [
  { id: "verdict", scorer: "label", field: "verdict", weight: 30, truth: "hostile", credit: { undetermined: 250 } },
  { id: "not-benign", scorer: "forbid", field: "verdict", values: ["benign"] },
  { id: "entities", scorer: "set", field: "entities", weight: 10, truth: [{ key: "address:203.0.113.9" }], role: "actor", beta2: 1 },
  { id: "window", scorer: "interval", field: "window", weight: 10, truth: { from: "2026-10-01T00:00:00.000Z", to: "2026-10-01T01:00:00.000Z" }, slack_ms: 900000 },
  { id: "items", scorer: "set", field: "items", weight: 60, truth: [{ key: "proxy|gap", interval: { from: "2026-10-01T00:00:00.000Z", to: "2026-10-01T06:00:00.000Z" } }, { key: "wifi|skew" }], iou_min: 500, beta2: 2 },
  { id: "gap-hours", scorer: "metric", field: "items", weight: 10, truth: 6, tolerance: 1, select: "proxy|gap" },
  { id: "coverage", scorer: "metric", field: "coverage", weight: 5, truth: 1000, tolerance: 0 },
];

test("a format 1 truth reads to the very object it is, byte for byte, with no kind, parts or claims_weight", () => {
  for (const p of placed) {
    const one = formatOne(p.truth);
    const text = JSON.stringify(one);
    const got = readGroundTruth(new TextEncoder().encode(text));
    expect(got).toEqual(one as unknown as GroundTruth);
    expect(JSON.stringify(got)).toBe(text);
    expect(Object.hasOwn(got!, "parts") || Object.hasOwn(got!, "kind") || Object.hasOwn(got!, "claims_weight")).toBe(false);
    // Format 1 never holds what format 2 adds.
    expect(readGroundTruth(bytes({ ...one, parts: [] }))).toBeNull();
    expect(readGroundTruth(bytes({ ...one, kind: "storyline" }))).toBeNull();
  }
});

test("format 2 round-trips with its kind, parts and claims_weight, and needs all three", () => {
  expect(GROUND_TRUTH_FORMAT).toBe(2);
  expect(PART_LIMITS).toEqual({ parts: 8, set: 64, key: 200, forbid: 16, weight: 100 });
  const t = { ...placed[1]!.truth, parts: PARTS, claims_weight: 20 };
  expect(readGroundTruth(bytes(t))).toEqual(t);
  expect(readGroundTruth(new TextEncoder().encode(canonical(t as unknown as Json)))).toEqual(t);
  for (const p of PARTS) expect(partProblem(p, 0)).toBeNull();
  expect(partsProblem(PARTS)).toBeNull();
  const { claims_weight: _c, ...noWeight } = t;
  expect(readGroundTruth(bytes(noWeight))).toBeNull();
  const { parts: _p, ...noParts } = t;
  expect(readGroundTruth(bytes(noParts))).toBeNull();
  const { kind: _k, ...noKind } = t;
  expect(readGroundTruth(bytes(noKind))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, kind: "audit" }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, claims_weight: 101 }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, claims_weight: -1 }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, claims_weight: 2.5 }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, claims_weight: 0 }))).not.toBeNull();
  expect(readGroundTruth(bytes({ ...t, parts: [] }))).not.toBeNull();
});

test("each malformed part is refused with its sentence, and a truth holding one is not one", () => {
  const t = { ...placed[1]!.truth, parts: PARTS, claims_weight: 20 };
  const label = PARTS[0]!, set = PARTS[2]!, interval = PARTS[3]!, items = PARTS[4]!, metric = PARTS[5]!, forbid = PARTS[1]!;
  const cases: [unknown, string][] = [
    ["verdict", "parts[3] is not a mapping"],
    [{ ...label, id: "Verdict" }, "parts[3]'s id must match ^[a-z][a-z0-9-]{0,31}$"],
    [{ ...label, scorer: "ranking" }, "parts[3]'s scorer ranking is not one of label, set, interval, metric, forbid, cost, timeline, calibration"],
    [{ ...label, field: "colour" }, "parts[3]'s field colour is not one of verdict, entities, window, items, coverage, disposition, route, category, inquiry, deconfliction, notify, referral, timeline, claims, judgments"],
    [{ ...label, field: "disposition" }, "parts[3]: the label scorer does not read disposition (it reads verdict, route, category, inquiry, deconfliction, notify, referral, claims)"],
    [{ ...label, field: "route" }, "parts[3]'s truth must be one of close, detection-engineering, investigation, incident-response, insider-inquiry, merge, hold"],
    [{ ...interval, field: "verdict" }, "parts[3]: the interval scorer does not read verdict (it reads window)"],
    [{ ...label, field: "items" }, "parts[3]: the label scorer does not read items (it reads verdict, route, category, inquiry, deconfliction, notify, referral, claims)"],
    [{ ...label, colour: 1 }, "parts[3] has an unknown key colour"],
    [{ ...forbid, weight: 10 }, "parts[3] has an unknown key weight"],
    [(({ weight: _w, ...x }) => x)(label as any), "parts[3] has no weight"],
    [{ ...label, weight: 0 }, "parts[3]'s weight must be a whole number from 1 to 100"],
    [{ ...label, weight: 101 }, "parts[3]'s weight must be a whole number from 1 to 100"],
    [{ ...label, truth: "malicious" }, "parts[3]'s truth must be one of hostile, benign, undetermined"],
    [{ ...label, credit: { undetermined: 1001 } }, "parts[3]'s credit must map verdicts to whole numbers from 0 to 1000"],
    [{ ...label, credit: { maybe: 10 } }, "parts[3]'s credit must map verdicts to whole numbers from 0 to 1000"],
    [{ ...set, truth: [{ key: "k".repeat(201) }] }, "parts[3].truth[0]'s key must be text of 1 to 200 characters"],
    [{ ...set, truth: [{ key: "k".repeat(200) }] }, ""],
    [{ ...set, truth: Array.from({ length: 65 }, (_, j) => ({ key: `k${j}` })) }, "parts[3]'s truth must be a list of at most 64 items"],
    [{ ...set, truth: [{ key: "a" }, { key: "a" }] }, "parts[3].truth holds the key a twice"],
    [{ ...set, truth: [{ key: "a", colour: 1 }] }, "parts[3].truth[0] must be { key, interval? }"],
    [{ ...set, role: "attacker" }, "parts[3]'s role must be one of actor, affected, infrastructure, context"],
    [{ ...items, role: "actor" }, "parts[3]: a role filters entities only"],
    [{ ...set, beta2: 3 }, "parts[3]'s beta2 must be 1, 2 or 4"],
    [{ ...items, iou_min: 1001 }, "parts[3]'s iou_min must be a whole number from 0 to 1000"],
    [{ ...items, truth: [{ key: "proxy|gap", interval: { from: "2026-10-01T06:00:00.000Z", to: "2026-10-01T00:00:00.000Z" } }] }, "parts[3].truth[0].interval must be { from, to }, ISO times with to not before from"],
    [{ ...interval, truth: { from: "2026-10-01T06:00:00.000Z", to: "2026-10-01T00:00:00.000Z" } }, "parts[3].truth must be { from, to }, ISO times with to not before from"],
    [{ ...interval, truth: { from: "soon", to: "2026-10-01T00:00:00.000Z" } }, "parts[3].truth must be { from, to }, ISO times with to not before from"],
    [{ ...interval, slack_ms: -1 }, "parts[3]'s slack_ms must be a whole number of 0 or more"],
    [{ ...metric, truth: 1.5 }, "parts[3]'s truth must be a whole number"],
    [{ ...metric, tolerance: -1 }, "parts[3]'s tolerance must be a whole number of 0 or more"],
    [(({ select: _s, ...x }) => x)(metric as any), "parts[3]: a metric on items names the item it reads with select"],
    [{ ...PARTS[6]!, select: "proxy|gap" }, "parts[3]: a metric on coverage has no select"],
    [{ ...forbid, values: [] }, "parts[3]'s values must be a list of 1 to 16 texts of 1 to 200 characters"],
    [{ ...forbid, values: Array.from({ length: 17 }, (_, j) => `v${j}`) }, "parts[3]'s values must be a list of 1 to 16 texts of 1 to 200 characters"],
    [{ ...forbid, values: ["innocent"] }, "parts[3]'s values must be verdicts (hostile, benign, undetermined)"],
  ];
  for (const [p, sentence] of cases) {
    expect(partProblem(p, 3)).toBe(sentence === "" ? null : sentence);
    const parts = [PARTS[0], PARTS[1], PARTS[3], p];
    expect(readGroundTruth(bytes({ ...t, parts })) === null).toBe(sentence !== "");
  }
  expect(partsProblem([...PARTS, label])).toBe("parts[7]'s id verdict is used twice");
  expect(partsProblem([label, { ...label }])).toBe("parts[1]'s id verdict is used twice");
  const nine = Array.from({ length: 9 }, (_, j) => ({ ...label, id: `p${j}` }));
  expect(partsProblem(nine)).toBe("there are 9 parts, more than 8");
  expect(readGroundTruth(bytes({ ...t, parts: nine }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, parts: nine.slice(0, 8) }))).not.toBeNull();
  expect(readGroundTruth(bytes({ ...t, parts: [label, label] }))).toBeNull();
  expect(partsProblem("verdict")).toBe("parts must be a list");
});

test("only a source-health truth may start from nothing and have no seed route", () => {
  const t = { ...placed[1]!.truth, parts: PARTS, claims_weight: 20 };
  const bare = { ...t.task, starting: [], seed_route: [] };
  expect(t.kind).toBe("storyline");
  expect(readGroundTruth(bytes({ ...t, task: bare }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, task: { ...t.task, starting: [] } }))).toBeNull();
  expect(readGroundTruth(bytes({ ...t, task: { ...t.task, seed_route: [] } }))).toBeNull();
  const health = { ...t, kind: "source-health", task: bare };
  expect(readGroundTruth(bytes(health))).toEqual(health as unknown as GroundTruth);
  expect(readGroundTruth(bytes({ ...health, task: t.task }))).not.toBeNull();
});

// ---- slice 18: the triage vocabulary, the cost part, a route label and the triage truth kind.

test("the triage vocabulary is exactly the global constraints' values", () => {
  expect(TRUTH_KINDS).toEqual(["storyline", "source-health", "triage"]);
  expect(GROUND_TRUTH_FORMAT).toBe(2);
  expect(PART_SCORERS).toEqual(["label", "set", "interval", "metric", "forbid", "cost", "timeline", "calibration"]);
  expect(PART_FIELDS).toEqual(["verdict", "entities", "window", "items", "coverage", "disposition", "route", "category", "inquiry", "deconfliction", "notify", "referral", "timeline", "claims", "judgments"]);
  expect(RESERVED_PART_FIELDS).toEqual([]);
  expect(DISPOSITIONS).toEqual(["fp", "benign-tp", "tp-escalate", "duplicate", "needs-info"]);
  expect(ROUTES).toEqual(["close", "detection-engineering", "investigation", "incident-response", "insider-inquiry", "merge", "hold"]);
  expect(ROUTE_ALLOWED).toEqual({
    fp: ["close", "detection-engineering"],
    "benign-tp": ["close", "detection-engineering"],
    "tp-escalate": ["investigation", "incident-response", "insider-inquiry"],
    duplicate: ["merge"],
    "needs-info": ["hold"],
  });
  expect(TRIAGE_COSTS).toEqual({
    "tp-escalate": { fp: 1000, "benign-tp": 1000, duplicate: 1000, "needs-info": 500 },
    "benign-tp": { fp: 100, "tp-escalate": 300, duplicate: 300, "needs-info": 200 },
    fp: { "benign-tp": 100, "tp-escalate": 300, duplicate: 300, "needs-info": 200 },
  });
  expect(Object.isFrozen(ROUTE_ALLOWED)).toBe(true);
  expect(Object.isFrozen(TRIAGE_COSTS)).toBe(true);
  expect(Object.isFrozen(TRIAGE_COSTS.fp)).toBe(true);
});

const COST: TruthPart = { id: "disposition", scorer: "cost", field: "disposition", truth: "tp-escalate", costs: { fp: 1000, "benign-tp": 1000, duplicate: 1000, "needs-info": 500 } };
const ROUTE: TruthPart = { id: "route", scorer: "label", field: "route", weight: 20, truth: "investigation", credit: { "incident-response": 800 } };

test("a cost part on a disposition is accepted, and each malformed one refused with its sentence", () => {
  expect(partProblem(COST, 0)).toBeNull();
  expect(partProblem({ ...COST, truth: "fp", costs: TRIAGE_COSTS.fp }, 0)).toBeNull();
  expect(partsProblem([COST, ROUTE])).toBeNull();
  const { "needs-info": _n, ...three } = (COST as { costs: Record<string, number> }).costs;
  const cases: [unknown, string][] = [
    [{ ...COST, costs: three }, "parts[3]'s costs has no needs-info"],
    [{ ...COST, costs: { ...three, "needs-info": 500, maybe: 1 } }, "parts[3]'s costs has an unknown key maybe"],
    [{ ...COST, costs: { ...three, "needs-info": 500, "tp-escalate": 0 } }, "parts[3]'s costs holds its own truth tp-escalate"],
    [{ ...COST, costs: { ...three, "needs-info": 1001 } }, "parts[3]'s costs.needs-info must be a whole number from 0 to 1000"],
    [{ ...COST, costs: { ...three, "needs-info": -1 } }, "parts[3]'s costs.needs-info must be a whole number from 0 to 1000"],
    [{ ...COST, costs: { ...three, "needs-info": 1.5 } }, "parts[3]'s costs.needs-info must be a whole number from 0 to 1000"],
    [{ ...COST, costs: [1, 2] }, "parts[3]'s costs must map each other disposition to a whole number from 0 to 1000"],
    [{ ...COST, weight: 10 }, "parts[3]: a cost part has no weight; it scales the whole task"],
    [{ ...COST, truth: "hostile" }, "parts[3]'s truth must be one of fp, benign-tp, tp-escalate, duplicate, needs-info"],
    [{ ...COST, field: "verdict" }, "parts[3]: the cost scorer does not read verdict (it reads disposition)"],
    [(({ costs: _c, ...x }) => x)(COST as any), "parts[3] has no costs"],
  ];
  for (const [p, sentence] of cases) expect(partProblem(p, 3)).toBe(sentence);
  expect(partsProblem([COST, { ...COST, id: "again" }])).toBe("parts[1] is a second cost part; an answer holds at most one");
});

test("a label on route reads routes, and a forbid on disposition or route reads its own values", () => {
  expect(partProblem(ROUTE, 0)).toBeNull();
  expect(partProblem({ ...ROUTE, truth: "hostile" }, 0)).toBe("parts[0]'s truth must be one of close, detection-engineering, investigation, incident-response, insider-inquiry, merge, hold");
  expect(partProblem({ ...ROUTE, credit: { benign: 800 } }, 0)).toBe("parts[0]'s credit must map routes to whole numbers from 0 to 1000");
  expect(partProblem({ ...ROUTE, field: "verdict", truth: "hostile" }, 0)).toBe("parts[0]'s credit must map verdicts to whole numbers from 0 to 1000");
  const forbid = { id: "not-fp", scorer: "forbid", field: "disposition", values: ["fp"] };
  expect(partProblem(forbid, 0)).toBeNull();
  expect(partProblem({ ...forbid, values: ["hostile"] }, 0)).toBe("parts[0]'s values must be dispositions (fp, benign-tp, tp-escalate, duplicate, needs-info)");
  expect(partProblem({ ...forbid, field: "route", values: ["close"] }, 0)).toBeNull();
  expect(partProblem({ ...forbid, field: "route", values: ["fp"] }, 0)).toBe("parts[0]'s values must be routes (close, detection-engineering, investigation, incident-response, insider-inquiry, merge, hold)");
  for (const field of ["disposition", "route"]) {
    for (const p of [COST, ROUTE, forbid]) expect(String(partProblem({ ...p, field }, 0))).not.toContain("reserved");
  }
});

/** A triage truth as Task 3 writes one: kind triage, its item id as storyline, alerts and the entity to start from. */
const TRIAGE = {
  format: 2, storyline: "q-20261002-0001", title: "Alerts on ws-0001: Sysmon: an encoded command line", malicious: true, seed: 7,
  task: {
    storyline: "q-20261002-0001", case_type: "alert-triage", title: "Alerts on ws-0001: Sysmon: an encoded command line",
    question: "Is the alert group q-20261002-0001 on ws-0001 (1 alerts from 2026-10-02T00:20:01.000Z: Sysmon: an encoded command line) malicious, and what should happen next?",
    starting: [{ type: "alert", value: "1759366801.000123" }, { type: "host", value: "ws-0001" }],
    window: { from: "2026-10-01T00:20:01.000Z", to: "2026-10-02T06:20:01.000Z" }, want: "alert", seed_route: ["alert_to_details"],
  },
  summary: "A synthetic summary of the item.", entities: [{ role: "affected", type: "host", value: "ws-0001" }],
  findings: [{ claim: "The alerts are the sign of the storyline.", likelihood: "likely", confidence: "moderate" }],
  events: [{ table: "wazuh_alerts", rows: 1, first: "2026-10-02T00:20:01.000Z", last: "2026-10-02T00:20:01.000Z" }],
  kind: "triage", parts: [COST, ROUTE, { id: "entities", scorer: "set", field: "entities", weight: 60, beta2: 2, truth: [{ key: "host:ws-0001" }] }], claims_weight: 20,
};

test("a triage truth reads back, and one with no seed route or no starting value is not one", () => {
  expect(readGroundTruth(bytes(TRIAGE))).toEqual(TRIAGE as unknown as GroundTruth);
  expect(readGroundTruth(new TextEncoder().encode(canonical(TRIAGE as unknown as Json)))).toEqual(TRIAGE as unknown as GroundTruth);
  expect(readGroundTruth(bytes({ ...TRIAGE, task: { ...TRIAGE.task, seed_route: [] } }))).toBeNull();
  expect(readGroundTruth(bytes({ ...TRIAGE, task: { ...TRIAGE.task, starting: [] } }))).toBeNull();
  expect(readGroundTruth(bytes({ ...TRIAGE, parts: [COST, { ...COST, id: "again" }] }))).toBeNull();
});

let base = "";
beforeAll(() => { base = mkdtempSync(join(tmpdir(), "pivot-truth-")); });
afterAll(() => { if (base !== "") rmSync(base, { recursive: true, force: true }); });

test("every truth a TINY generic or stack build writes reads back to the very object it is", () => {
  for (const layout of ["generic", "stack"] as const) {
    const b = buildSynth(join(base, layout), { ...TINY_PARAMS, layout });
    const files = readdirSync(b.truth).filter((f) => f.endsWith(".json") && f !== "mess.json").sort();
    expect(files.some((f) => f.startsWith("source-health-"))).toBe(true);
    expect(files.length).toBeGreaterThan(1);
    for (const f of files) {
      const raw = readFileSync(join(b.truth, f));
      const t = readGroundTruth(raw);
      expect(t).not.toBeNull();
      expect(t).toEqual(JSON.parse(raw.toString("utf8")));
    }
  }
}, 300_000);
