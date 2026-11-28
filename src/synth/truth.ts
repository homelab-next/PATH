// SPDX-License-Identifier: Apache-2.0
// The ground truth of a storyline: what the analyst is asked, what really happened, and the rows that show it.
// Written to <synth>/truth/, never into the lake or the root; read back only when it is exactly one.
import { isPlainObject, parseJson } from "../base/canonical";
import type { Observable, TimeWindow } from "../types";

export const GROUND_TRUTH_FORMAT = 1;
export const LIKELIHOOD_TERMS = ["almost no chance", "very unlikely", "unlikely", "roughly even chance", "likely", "very likely", "almost certain"] as const;
export const TRUTH_LIMITS = { summary: 600, findings: 12, claim: 300 } as const;
export const CONFIDENCES = ["low", "moderate", "high"] as const;

export interface TruthFinding { claim: string; likelihood: (typeof LIKELIHOOD_TERMS)[number]; confidence: "low" | "moderate" | "high" }
export interface PublicTask { storyline: string; case_type: string; title: string; question: string; starting: Observable[]; window: TimeWindow; want: string; seed_route: string[] }
export interface GroundTruth {
  format: 1; storyline: string; title: string; malicious: boolean; seed: number; task: PublicTask;
  summary: string; entities: { role: string; type: string; value: string }[]; findings: TruthFinding[];
  events: { table: string; rows: number; first: string; last: string }[];
}

const str = (x: unknown): x is string => typeof x === "string";
const keysAre = (o: Record<string, unknown>, keys: string[]): boolean => {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => Object.hasOwn(o, x));
};
const each = <T>(x: unknown, ok: (v: unknown) => v is T): x is T[] => Array.isArray(x) && x.every(ok);
const observable = (x: unknown): x is Observable => isPlainObject(x) && keysAre(x, ["type", "value"]) && str(x.type) && str(x.value);
const time = (x: unknown): boolean => x === null || (str(x) && Number.isFinite(Date.parse(x)));

function isTask(x: unknown): x is PublicTask {
  if (!isPlainObject(x) || !keysAre(x, ["storyline", "case_type", "title", "question", "starting", "window", "want", "seed_route"])) return false;
  const w = x.window;
  return str(x.storyline) && str(x.case_type) && str(x.title) && str(x.question) && str(x.want)
    && each(x.starting, observable) && x.starting.length > 0
    && isPlainObject(w) && keysAre(w, ["from", "to"]) && time(w.from) && time(w.to)
    && each(x.seed_route, str) && x.seed_route.length > 0;
}

function isFinding(x: unknown): x is TruthFinding {
  return isPlainObject(x) && keysAre(x, ["claim", "likelihood", "confidence"]) && str(x.claim) && x.claim.length > 0 && x.claim.length <= TRUTH_LIMITS.claim
    && (LIKELIHOOD_TERMS as readonly unknown[]).includes(x.likelihood) && (CONFIDENCES as readonly unknown[]).includes(x.confidence);
}

const entity = (x: unknown): x is GroundTruth["entities"][number] =>
  isPlainObject(x) && keysAre(x, ["role", "type", "value"]) && str(x.role) && str(x.type) && str(x.value);
const event = (x: unknown): x is GroundTruth["events"][number] =>
  isPlainObject(x) && keysAre(x, ["table", "rows", "first", "last"]) && str(x.table) && Number.isSafeInteger(x.rows) && (x.rows as number) > 0 && str(x.first) && str(x.last);

/** The ground truth those bytes hold, or null for anything that is not exactly one within the known answer's limits. */
export function readGroundTruth(bytes: Uint8Array): GroundTruth | null {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
  const parsed = parseJson(text);
  if (parsed === null) return null;
  const x = parsed.value as unknown;
  if (!isPlainObject(x) || !keysAre(x, ["format", "storyline", "title", "malicious", "seed", "task", "summary", "entities", "findings", "events"])) return null;
  if (x.format !== GROUND_TRUTH_FORMAT || !str(x.storyline) || !str(x.title) || typeof x.malicious !== "boolean") return null;
  if (!Number.isSafeInteger(x.seed) || (x.seed as number) < 0 || !isTask(x.task) || x.task.storyline !== x.storyline) return null;
  if (!str(x.summary) || x.summary.length === 0 || x.summary.length > TRUTH_LIMITS.summary) return null;
  if (!each(x.entities, entity) || !each(x.findings, isFinding) || x.findings.length === 0 || x.findings.length > TRUTH_LIMITS.findings) return null;
  if (!each(x.events, event)) return null;
  return x as unknown as GroundTruth;
}
