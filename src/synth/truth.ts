// SPDX-License-Identifier: Apache-2.0
// The ground truth of a storyline: what the analyst is asked, what really happened, and the rows that show it.
// Written to <synth>/truth/, never into the lake or the root; read back only when it is exactly one.
import { isPlainObject, parseJson } from "../base/canonical";
import type { Observable, TimeWindow } from "../types";

export const GROUND_TRUTH_FORMAT = 2;
/** What a format 2 truth is the truth of: a storyline's investigation, a week of the sources' health, or one queue item's triage. */
export const TRUTH_KINDS = ["storyline", "source-health", "triage"] as const;
export type TruthKind = (typeof TRUTH_KINDS)[number];
export const LIKELIHOOD_TERMS = ["almost no chance", "very unlikely", "unlikely", "roughly even chance", "likely", "very likely", "almost certain"] as const;
export const TRUTH_LIMITS = { summary: 600, findings: 12, claim: 300 } as const;
export const CONFIDENCES = ["low", "moderate", "high"] as const;

/** The scored parts of a truth: the same JSON as the workbench's AnswerPart. */
export const PART_LIMITS = { parts: 8, set: 64, key: 200, forbid: 16, weight: 100 } as const;
export const PART_SCORERS = ["label", "set", "interval", "metric", "forbid", "cost", "timeline", "calibration"] as const;
export const PART_FIELDS = ["verdict", "entities", "window", "items", "coverage", "disposition", "route", "category", "inquiry", "deconfliction", "notify", "referral", "timeline", "claims", "judgments"] as const;
/** Whether a matter is referred on (the `referral` label field): refer, hold the file, or decline. CASE must add the field and the list too. */
export const REFERRALS = ["refer", "hold", "decline"] as const;
/** What a product says of a claim of a report (the `claims` field). CASE must add the field and the list too. */
export const CLAIM_VERDICTS = ["accepted", "rejected", "unverified"] as const;
/** The `calibration` scorer's truth (the `judgments` field): at most `items` topics, each with the band of likelihood terms the evidence supports; `unknowable` marks a topic no evidence settles. CASE must add the scorer and these limits too. */
export const JUDGMENT_LIMITS = { items: 8 } as const;
/** A timeline part (slice 24): at most `items` {key, at} pairs, each time matched within the part's `skew_ms` (0 to `skew_ms`: the stack's own clock skew). CASE must add the scorer and these limits too. */
export const TIMELINE_LIMITS = { items: 64, skew_ms: 3_600_000 } as const;
/** A truth's `statements` (what a simulated witness may say, read only through the truth reader): at most `items`, an id of at most `id` characters, a text of at most `text`. */
export const STATEMENT_LIMITS = { items: 32, text: 300, id: 32 } as const;
/** Fields a later slice will define, refused until then. None is reserved now (a triage note's disposition and route are defined). */
export const RESERVED_PART_FIELDS: readonly string[] = [];
/** The faults a connectivity case names (the `category` label field); `none` is a case with no fault of the network (a user error, a change that covers the block). CASE must add the field too. */
export const CATEGORIES = ["firewall", "name-resolution", "path", "service", "client", "none"] as const;
export type Category = (typeof CATEGORIES)[number];
/** What an insider inquiry concludes (the `inquiry` label field): a policy violation, authorised activity, or an account used by someone else. CASE must add the field and the list too. */
export const INQUIRIES = ["violation", "authorised", "compromised"] as const;
/** What a deconfliction concludes (the `deconfliction` label field): activity the exercise register covers, activity it does not, or some of each. CASE must add the field and the list too. */
export const DECONFLICTIONS = ["exercise", "not-exercise", "partial"] as const;
/** Whether a data exposure is notified (the `notify` label field). CASE must add the field and the list too. */
export const NOTIFY_OUTCOMES = ["notify", "no-notify"] as const;
export const VERDICTS = ["hostile", "benign", "undetermined"] as const;
/** What a triage note says of a queue item, and where it sends it. */
export const DISPOSITIONS = ["fp", "benign-tp", "tp-escalate", "duplicate", "needs-info"] as const;
export const ROUTES = ["close", "detection-engineering", "investigation", "incident-response", "insider-inquiry", "merge", "hold"] as const;
export type Disposition = (typeof DISPOSITIONS)[number];
export type Route = (typeof ROUTES)[number];
/** The routes each disposition may take. */
export const ROUTE_ALLOWED: Readonly<Record<Disposition, readonly Route[]>> = Object.freeze({
  fp: Object.freeze(["close", "detection-engineering"] as const),
  "benign-tp": Object.freeze(["close", "detection-engineering"] as const),
  "tp-escalate": Object.freeze(["investigation", "incident-response", "insider-inquiry"] as const),
  duplicate: Object.freeze(["merge"] as const),
  "needs-info": Object.freeze(["hold"] as const),
});
/** The cost of each other answer, by true disposition (a cost part's `costs`). Only the dispositions a truth is made of have a row. */
export const TRIAGE_COSTS: Readonly<Record<"tp-escalate" | "benign-tp" | "fp", Readonly<Record<string, number>>>> = Object.freeze({
  "tp-escalate": Object.freeze({ fp: 1000, "benign-tp": 1000, duplicate: 1000, "needs-info": 500 }),
  "benign-tp": Object.freeze({ fp: 100, "tp-escalate": 300, duplicate: 300, "needs-info": 200 }),
  fp: Object.freeze({ "benign-tp": 100, "tp-escalate": 300, duplicate: 300, "needs-info": 200 }),
});
export const ENTITY_ROLES = ["actor", "affected", "infrastructure", "context"] as const;
export const BETA2 = [1, 2, 4] as const;
export type PartScorer = (typeof PART_SCORERS)[number];
export type PartField = (typeof PART_FIELDS)[number];
export type Verdict = (typeof VERDICTS)[number];
export type EntityRole = (typeof ENTITY_ROLES)[number];
/** ISO UTC times, [from, to). */
export interface Interval { from: string; to: string }
export interface SetItem { key: string; interval?: Interval }
export type TruthPart =
  | { id: string; scorer: "label"; field: "verdict" | "route" | "category" | "inquiry" | "deconfliction" | "notify" | "referral" | "claims"; weight: number; truth: string; credit?: Record<string, number>; select?: string }
  | { id: string; scorer: "set"; field: "entities" | "items"; weight: number; truth: SetItem[]; role?: EntityRole; beta2?: 1 | 2 | 4; iou_min?: number }
  | { id: string; scorer: "interval"; field: "window"; weight: number; truth: Interval; slack_ms?: number }
  | { id: string; scorer: "metric"; field: "items" | "coverage"; weight: number; truth: number; tolerance: number; select?: string }
  | { id: string; scorer: "forbid"; field: "verdict" | "entities" | "items" | "disposition" | "route" | "category" | "inquiry" | "deconfliction" | "notify" | "referral" | "claims"; values: string[]; role?: EntityRole }
  /** No weight: the task's score is scaled by 1000 − the cost of the answered disposition (1000 when none is stated). */
  | { id: string; scorer: "cost"; field: "disposition"; truth: Disposition; costs: Record<string, number> }
  /** Matched keys: a key matches when |at - truth.at| <= skew_ms; the score is 1000 * recall * the share of matched pairs in the truth's order. */
  | { id: string; scorer: "timeline"; field: "timeline"; weight: number; truth: TimelineItem[]; skew_ms: number }
  /** Each topic is scored by the distance, in likelihood terms, between the product's term and the band. */
  | { id: string; scorer: "calibration"; field: "judgments"; weight: number; truth: JudgmentTruth[] };
export interface JudgmentTruth { topic: string; low: (typeof LIKELIHOOD_TERMS)[number]; high: (typeof LIKELIHOOD_TERMS)[number]; unknowable: boolean }
export interface TimelineItem { key: string; at: string }
export interface TruthStatement { id: string; text: string; contradicts: string | null }

export interface TruthFinding { claim: string; likelihood: (typeof LIKELIHOOD_TERMS)[number]; confidence: "low" | "moderate" | "high" }
export interface PublicTask { storyline: string; case_type: string; title: string; question: string; starting: Observable[]; window: TimeWindow; want: string; seed_route: string[] }
export interface GroundTruth {
  format: 1 | 2; storyline: string; title: string; malicious: boolean; seed: number; task: PublicTask;
  summary: string; entities: { role: string; type: string; value: string }[]; findings: TruthFinding[];
  events: { table: string; rows: number; first: string; last: string }[];
  /** Format 2 only, all three present. */
  kind?: TruthKind; parts?: TruthPart[]; claims_weight?: number;
  /** Format 2 only, and only a truth that has them (an evidence storyline's): what a simulated witness may say, each with the timeline key it contradicts or null. */
  statements?: TruthStatement[];
}

const str = (x: unknown): x is string => typeof x === "string";
const keysAre = (o: Record<string, unknown>, keys: string[]): boolean => {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => Object.hasOwn(o, x));
};
const each = <T>(x: unknown, ok: (v: unknown) => v is T): x is T[] => Array.isArray(x) && x.every(ok);
const observable = (x: unknown): x is Observable => isPlainObject(x) && keysAre(x, ["type", "value"]) && str(x.type) && str(x.value);
const time = (x: unknown): boolean => x === null || (str(x) && Number.isFinite(Date.parse(x)));

/** `bare`: the task may start from nothing and have no seed route (a source-health truth's). */
function isTask(x: unknown, bare: boolean): x is PublicTask {
  if (!isPlainObject(x) || !keysAre(x, ["storyline", "case_type", "title", "question", "starting", "window", "want", "seed_route"])) return false;
  const w = x.window;
  return str(x.storyline) && str(x.case_type) && str(x.title) && str(x.question) && str(x.want)
    && each(x.starting, observable) && (bare || x.starting.length > 0)
    && isPlainObject(w) && keysAre(w, ["from", "to"]) && time(w.from) && time(w.to)
    && each(x.seed_route, str) && (bare || x.seed_route.length > 0);
}

// ---- parts

/** The scorers each field may be read by. */
const FIELD_SCORERS: Record<PartField, readonly PartScorer[]> = {
  verdict: ["label", "forbid"], entities: ["set", "forbid"], window: ["interval"], items: ["set", "metric", "forbid"], coverage: ["metric"],
  disposition: ["cost", "forbid"], route: ["label", "forbid"], category: ["label", "forbid"], inquiry: ["label", "forbid"], deconfliction: ["label", "forbid"], notify: ["label", "forbid"],
  referral: ["label", "forbid"], timeline: ["timeline"], claims: ["label", "forbid"], judgments: ["calibration"],
};
/** The fixed list and the plural a label or forbid sentence uses, by field. */
const LABEL_VALUES: Partial<Record<PartField, [readonly string[], string]>> = {
  route: [ROUTES, "routes"], category: [CATEGORIES, "categories"], inquiry: [INQUIRIES, "inquiry outcomes"], deconfliction: [DECONFLICTIONS, "deconfliction outcomes"], notify: [NOTIFY_OUTCOMES, "notify outcomes"], referral: [REFERRALS, "referral outcomes"], claims: [CLAIM_VERDICTS, "claim verdicts"],
};
/** Each scorer's keys: those it needs and those it may have. */
const SCORER_KEYS: Record<PartScorer, { needs: string[]; may: string[] }> = {
  label: { needs: ["id", "scorer", "field", "weight", "truth"], may: ["credit", "select"] },
  set: { needs: ["id", "scorer", "field", "weight", "truth"], may: ["role", "beta2", "iou_min"] },
  interval: { needs: ["id", "scorer", "field", "weight", "truth"], may: ["slack_ms"] },
  metric: { needs: ["id", "scorer", "field", "weight", "truth", "tolerance"], may: ["select"] },
  forbid: { needs: ["id", "scorer", "field", "values"], may: ["role"] },
  cost: { needs: ["id", "scorer", "field", "truth", "costs"], may: [] },
  timeline: { needs: ["id", "scorer", "field", "weight", "truth", "skew_ms"], may: [] },
  calibration: { needs: ["id", "scorer", "field", "weight", "truth"], may: [] },
};
const PART_ID = /^[a-z][a-z0-9-]{0,31}$/;
const within = (x: unknown, lo: number, hi: number): x is number => Number.isSafeInteger(x) && (x as number) >= lo && (x as number) <= hi;
const among = <T extends string | number>(list: readonly T[], x: unknown): x is T => (list as readonly unknown[]).includes(x);
const keyText = (x: unknown): x is string => str(x) && x.length >= 1 && x.length <= PART_LIMITS.key;
/** An interval of ISO times, to not before from. */
export function isInterval(x: unknown): x is Interval {
  if (!isPlainObject(x) || !keysAre(x, ["from", "to"]) || !str(x.from) || !str(x.to)) return false;
  const f = Date.parse(x.from), t = Date.parse(x.to);
  return Number.isFinite(f) && Number.isFinite(t) && f <= t;
}
/** A timeline's key: lower-case machine text, so no two spellings of one key can both be there. */
const timelineKey = (x: unknown): x is string => str(x) && x.length <= PART_LIMITS.key && /^[a-z0-9][a-z0-9._-]*$/.test(x);
/** An ISO UTC time with a Z (the form the lake writes), which parses. */
const isoZ = (x: unknown): x is string => str(x) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(x) && Number.isFinite(Date.parse(x));
const INTERVAL_RULE = "must be { from, to }, ISO times with to not before from";

/** What is wrong with the part at index `i`, as its sentence, or null for a part. */
export function partProblem(p: unknown, i: number): string | null {
  const at = `parts[${i}]`;
  if (!isPlainObject(p)) return `${at} is not a mapping`;
  if (!str(p.id) || !PART_ID.test(p.id)) return `${at}'s id must match ${PART_ID.source}`;
  if (!among(PART_SCORERS, p.scorer)) return `${at}'s scorer ${String(p.scorer)} is not one of ${PART_SCORERS.join(", ")}`;
  if (among(RESERVED_PART_FIELDS, p.field)) return `${at}'s field ${p.field} is reserved for a later slice`;
  if (!among(PART_FIELDS, p.field)) return `${at}'s field ${String(p.field)} is not one of ${PART_FIELDS.join(", ")}`;
  const scorer = p.scorer, field = p.field;
  if (!FIELD_SCORERS[field].includes(scorer)) {
    const reads = PART_FIELDS.filter((f) => FIELD_SCORERS[f].includes(scorer));
    return `${at}: the ${scorer} scorer does not read ${field} (it reads ${reads.join(", ")})`;
  }
  if (scorer === "cost" && Object.hasOwn(p, "weight")) return `${at}: a cost part has no weight; it scales the whole task`;
  const { needs, may } = SCORER_KEYS[scorer];
  for (const k of Object.keys(p)) if (!needs.includes(k) && !may.includes(k)) return `${at} has an unknown key ${k}`;
  for (const k of needs) if (!Object.hasOwn(p, k)) return `${at} has no ${k}`;
  if (scorer !== "forbid" && scorer !== "cost" && !within(p.weight, 1, PART_LIMITS.weight)) return `${at}'s weight must be a whole number from 1 to ${PART_LIMITS.weight}`;
  if (Object.hasOwn(p, "role")) {
    if (field !== "entities") return `${at}: a role filters entities only`;
    if (!among(ENTITY_ROLES, p.role)) return `${at}'s role must be one of ${ENTITY_ROLES.join(", ")}`;
  }
  switch (scorer) {
    case "label": {
      if (field === "claims" && !Object.hasOwn(p, "select")) return `${at}: a label on claims names the claim it reads with select`;
      if (field !== "claims" && Object.hasOwn(p, "select")) return `${at}: only a label on claims has a select`;
      if (field === "claims" && !keyText(p.select)) return `${at}'s select must be text of 1 to ${PART_LIMITS.key} characters`;
      const [values, plural]: [readonly string[], string] = LABEL_VALUES[field] ?? [VERDICTS, "verdicts"];
      if (!among(values, p.truth)) return `${at}'s truth must be one of ${values.join(", ")}`;
      if (Object.hasOwn(p, "credit")) {
        const c = p.credit;
        if (!isPlainObject(c) || !Object.entries(c).every(([k, v]) => among(values, k) && within(v, 0, 1000))) {
          return `${at}'s credit must map ${plural} to whole numbers from 0 to 1000`;
        }
      }
      return null;
    }
    case "set": {
      if (!Array.isArray(p.truth) || p.truth.length > PART_LIMITS.set) return `${at}'s truth must be a list of at most ${PART_LIMITS.set} items`;
      const seen = new Set<string>();
      for (const [j, item] of p.truth.entries()) {
        const ip = `${at}.truth[${j}]`;
        if (!isPlainObject(item) || !Object.hasOwn(item, "key") || !Object.keys(item).every((k) => k === "key" || k === "interval")) return `${ip} must be { key, interval? }`;
        if (!keyText(item.key)) return `${ip}'s key must be text of 1 to ${PART_LIMITS.key} characters`;
        if (Object.hasOwn(item, "interval") && !isInterval(item.interval)) return `${ip}.interval ${INTERVAL_RULE}`;
        if (seen.has(item.key)) return `${at}.truth holds the key ${item.key} twice`;
        seen.add(item.key);
      }
      if (Object.hasOwn(p, "beta2") && !among(BETA2, p.beta2)) return `${at}'s beta2 must be ${BETA2.slice(0, -1).join(", ")} or ${BETA2[BETA2.length - 1]}`;
      if (Object.hasOwn(p, "iou_min") && !within(p.iou_min, 0, 1000)) return `${at}'s iou_min must be a whole number from 0 to 1000`;
      return null;
    }
    case "interval": {
      if (!isInterval(p.truth)) return `${at}.truth ${INTERVAL_RULE}`;
      if (Object.hasOwn(p, "slack_ms") && !within(p.slack_ms, 0, Number.MAX_SAFE_INTEGER)) return `${at}'s slack_ms must be a whole number of 0 or more`;
      return null;
    }
    case "metric": {
      if (!Number.isSafeInteger(p.truth)) return `${at}'s truth must be a whole number`;
      if (!within(p.tolerance, 0, Number.MAX_SAFE_INTEGER)) return `${at}'s tolerance must be a whole number of 0 or more`;
      if (field === "items" && !Object.hasOwn(p, "select")) return `${at}: a metric on items names the item it reads with select`;
      if (field === "coverage" && Object.hasOwn(p, "select")) return `${at}: a metric on coverage has no select`;
      if (Object.hasOwn(p, "select") && !keyText(p.select)) return `${at}'s select must be text of 1 to ${PART_LIMITS.key} characters`;
      return null;
    }
    case "forbid": {
      const v = p.values;
      if (!Array.isArray(v) || v.length === 0 || v.length > PART_LIMITS.forbid || !v.every(keyText)) {
        return `${at}'s values must be a list of 1 to ${PART_LIMITS.forbid} texts of 1 to ${PART_LIMITS.key} characters`;
      }
      if (field === "verdict" && !v.every((x) => among(VERDICTS, x))) return `${at}'s values must be verdicts (${VERDICTS.join(", ")})`;
      if (field === "disposition" && !v.every((x) => among(DISPOSITIONS, x))) return `${at}'s values must be dispositions (${DISPOSITIONS.join(", ")})`;
      if (field === "route" && !v.every((x) => among(ROUTES, x))) return `${at}'s values must be routes (${ROUTES.join(", ")})`;
      if (field === "category" && !v.every((x) => among(CATEGORIES, x))) return `${at}'s values must be categories (${CATEGORIES.join(", ")})`;
      for (const f of ["inquiry", "deconfliction", "notify", "referral"] as const) {
        const [list, plural] = LABEL_VALUES[f]!;
        if (field === f && !v.every((x) => among(list, x))) return `${at}'s values must be ${plural} (${list.join(", ")})`;
      }
      return null;
    }
    case "timeline": {
      if (!Array.isArray(p.truth) || p.truth.length > TIMELINE_LIMITS.items) return `${at}'s truth must be a list of at most ${TIMELINE_LIMITS.items} items`;
      const seen = new Set<string>();
      for (const [j, item] of p.truth.entries()) {
        const ip = `${at}.truth[${j}]`;
        if (!isPlainObject(item) || !keysAre(item, ["key", "at"])) return `${ip} must be { key, at }`;
        if (!timelineKey(item.key)) return `${ip}'s key must be text of 1 to ${PART_LIMITS.key} characters from a-z, 0-9, dot, dash and underscore, starting with a letter or a digit`;
        if (!isoZ(item.at)) return `${ip}'s at must be an ISO time ending in Z`;
        if (seen.has(item.key)) return `${at}.truth holds the key ${item.key} twice`;
        seen.add(item.key);
      }
      if (!within(p.skew_ms, 0, TIMELINE_LIMITS.skew_ms)) return `${at}'s skew_ms must be a whole number from 0 to ${TIMELINE_LIMITS.skew_ms}`;
      return null;
    }
    case "calibration": {
      if (!Array.isArray(p.truth) || p.truth.length === 0 || p.truth.length > JUDGMENT_LIMITS.items) return `${at}'s truth must be a list of 1 to ${JUDGMENT_LIMITS.items} judgments`;
      const seen = new Set<string>();
      for (const [j, item] of p.truth.entries()) {
        const ip = `${at}.truth[${j}]`;
        if (!isPlainObject(item) || !keysAre(item, ["topic", "low", "high", "unknowable"])) return `${ip} must be { topic, low, high, unknowable }`;
        if (!timelineKey(item.topic)) return `${ip}'s topic must be text of 1 to ${PART_LIMITS.key} characters from a-z, 0-9, dot, dash and underscore, starting with a letter or a digit`;
        if (!among(LIKELIHOOD_TERMS, item.low) || !among(LIKELIHOOD_TERMS, item.high) || LIKELIHOOD_TERMS.indexOf(item.low) > LIKELIHOOD_TERMS.indexOf(item.high)) return `${ip}'s low and high must be likelihood terms, low not above high`;
        if (typeof item.unknowable !== "boolean") return `${ip}'s unknowable must be true or false`;
        if (seen.has(item.topic)) return `${at}.truth holds the topic ${item.topic} twice`;
        seen.add(item.topic);
      }
      return null;
    }
    case "cost": {
      if (!among(DISPOSITIONS, p.truth)) return `${at}'s truth must be one of ${DISPOSITIONS.join(", ")}`;
      const c = p.costs;
      if (!isPlainObject(c)) return `${at}'s costs must map each other disposition to a whole number from 0 to 1000`;
      for (const k of Object.keys(c)) {
        if (k === p.truth) return `${at}'s costs holds its own truth ${k}`;
        if (!among(DISPOSITIONS, k)) return `${at}'s costs has an unknown key ${k}`;
      }
      for (const d of DISPOSITIONS) if (d !== p.truth && !Object.hasOwn(c, d)) return `${at}'s costs has no ${d}`;
      for (const [k, v] of Object.entries(c)) if (!within(v, 0, 1000)) return `${at}'s costs.${k} must be a whole number from 0 to 1000`;
      return null;
    }
  }
}

/** What is wrong with a list of parts (each part, how many, ids used twice), as its sentence, or null. */
export function partsProblem(parts: unknown): string | null {
  if (!Array.isArray(parts)) return "parts must be a list";
  if (parts.length > PART_LIMITS.parts) return `there are ${parts.length} parts, more than ${PART_LIMITS.parts}`;
  const ids = new Set<string>();
  let costs = 0;
  for (const [i, p] of parts.entries()) {
    const problem = partProblem(p, i);
    if (problem !== null) return problem;
    if ((p as { scorer: string }).scorer === "cost" && ++costs > 1) return `parts[${i}] is a second cost part; an answer holds at most one`;
    const id = (p as { id: string }).id;
    if (ids.has(id)) return `parts[${i}]'s id ${id} is used twice`;
    ids.add(id);
  }
  return null;
}

function isFinding(x: unknown): x is TruthFinding {
  return isPlainObject(x) && keysAre(x, ["claim", "likelihood", "confidence"]) && str(x.claim) && x.claim.length > 0 && x.claim.length <= TRUTH_LIMITS.claim
    && (LIKELIHOOD_TERMS as readonly unknown[]).includes(x.likelihood) && (CONFIDENCES as readonly unknown[]).includes(x.confidence);
}

const entity = (x: unknown): x is GroundTruth["entities"][number] =>
  isPlainObject(x) && keysAre(x, ["role", "type", "value"]) && str(x.role) && str(x.type) && str(x.value);
const event = (x: unknown): x is GroundTruth["events"][number] =>
  isPlainObject(x) && keysAre(x, ["table", "rows", "first", "last"]) && str(x.table) && Number.isSafeInteger(x.rows) && (x.rows as number) > 0 && str(x.first) && str(x.last);

const STATEMENT_ID = /^[a-z][a-z0-9-]*$/;
/** A truth's statements: at most 32, each { id, text, contradicts } (an id of a-z, 0-9 and dash, unique; text of 1 to 300 characters; contradicts null or a key of a timeline part). */
function statementsOk(x: unknown, parts: readonly TruthPart[]): boolean {
  if (!Array.isArray(x) || x.length > STATEMENT_LIMITS.items) return false;
  const keys = new Set(parts.flatMap((p) => (p.scorer === "timeline" ? p.truth.map((i) => i.key) : [])));
  const ids = new Set<string>();
  for (const s of x) {
    if (!isPlainObject(s) || !keysAre(s, ["id", "text", "contradicts"])) return false;
    if (!str(s.id) || s.id.length > STATEMENT_LIMITS.id || !STATEMENT_ID.test(s.id) || ids.has(s.id)) return false;
    ids.add(s.id);
    if (!str(s.text) || s.text.length < 1 || s.text.length > STATEMENT_LIMITS.text) return false;
    if (s.contradicts !== null && !(str(s.contradicts) && keys.has(s.contradicts))) return false;
  }
  return true;
}

/** The ground truth those bytes hold, or null for anything that is not exactly one within the known answer's limits. */
export function readGroundTruth(bytes: Uint8Array): GroundTruth | null {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
  const parsed = parseJson(text);
  if (parsed === null) return null;
  const x = parsed.value as unknown;
  if (!isPlainObject(x)) return null;
  const base = ["format", "storyline", "title", "malicious", "seed", "task", "summary", "entities", "findings", "events"];
  if (x.format === 1) {
    if (!keysAre(x, base)) return null;
  } else if (x.format === 2) {
    const extra = Object.hasOwn(x, "statements") ? ["statements"] : [];
    if (!keysAre(x, [...base, "kind", "parts", "claims_weight", ...extra]) || !among(TRUTH_KINDS, x.kind)) return null;
    if (partsProblem(x.parts) !== null || !within(x.claims_weight, 0, 100)) return null;
    if (extra.length > 0 && !statementsOk(x.statements, x.parts as TruthPart[])) return null;
  } else {
    return null;
  }
  if (!str(x.storyline) || !str(x.title) || typeof x.malicious !== "boolean") return null;
  if (!Number.isSafeInteger(x.seed) || (x.seed as number) < 0 || !isTask(x.task, x.kind === "source-health") || x.task.storyline !== x.storyline) return null;
  if (!str(x.summary) || x.summary.length === 0 || x.summary.length > TRUTH_LIMITS.summary) return null;
  if (!each(x.entities, entity) || !each(x.findings, isFinding) || x.findings.length === 0 || x.findings.length > TRUTH_LIMITS.findings) return null;
  if (!each(x.events, event)) return null;
  return x as unknown as GroundTruth;
}
