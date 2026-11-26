// SPDX-License-Identifier: Apache-2.0
// The vocabulary pivot shares with the workbench: markings, places a value is seen, and what a result observed.

// ---------- primitives ----------
export type Marking = "TLP:CLEAR" | "TLP:GREEN" | "TLP:AMBER" | "TLP:AMBER+STRICT" | "TLP:RED";
/** Least to most restrictive. */
export const MARKINGS: readonly Marking[] = ["TLP:CLEAR", "TLP:GREEN", "TLP:AMBER", "TLP:AMBER+STRICT", "TLP:RED"];
export type Where = "machine" | "network" | "hosted";

export interface TimeWindow { from: string | null; to: string | null }
export interface Observable { type: string; value: string }
/** What a result says about when a value was seen: the earliest and latest time (UTC, `YYYY-MM-DDTHH:MM:SS.mmmZ`) and how many times; null when unknown. */
export interface Span { first: string | null; last: string | null; count: number | null }
/** A value a pivot found, with when it was seen; `points` (time, count) only for a pivot that declares the points shape. */
export interface Sighting extends Span { type: string; value: string; points: [string, number][] }
/** What a pivot's result observed, from every row: the value it ran on, the span over every row, and what it found (at most 100; `more` past that). */
export interface Observed { pivot: string; from: Observable; span: Span; found: Sighting[]; more: number; unread: number }
/** At most this many sightings on a card, and this many points on a sighting (design 6b §5.4). */
export const MAX_SIGHTINGS = 100;
export const MAX_POINTS = 24;
export type Coverage =
  | { kind: "full" }
  | { kind: "partial"; reason: "row_limit" | "timeout" | "window_clipped" | "source_error" | "budget"; detail?: string };
export interface Cost { amount: number; unit: string }
export type EmptyMeans = "proven-negative" | "not-seen";

function listOf<T extends string>(members: { readonly [K in T]: true }): readonly T[] {
  return Object.freeze(Object.keys(members) as T[]);
}

export const WHERES = listOf<Where>({ machine: true, network: true, hosted: true });
export const EMPTY_MEANS = listOf<EmptyMeans>({ "proven-negative": true, "not-seen": true });
export const PARTIAL_REASONS = listOf<Extract<Coverage, { kind: "partial" }>["reason"]>({ row_limit: true, timeout: true, window_clipped: true, source_error: true, budget: true });

export function isMarking(x: unknown): x is Marking {
  return typeof x === "string" && (MARKINGS as readonly string[]).includes(x);
}

/** The id of the question that asks whether a value belongs. */
export const BELONGS_ID = "does-it-belong";

// ---------- shape checks (from the workbench's state/guards and state/shapes) ----------
const isStr = (x: unknown): x is string => typeof x === "string";
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isOneOf = <T extends string>(x: unknown, set: readonly T[]): x is T => isStr(x) && (set as readonly string[]).includes(x);
const isCount = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const isObservable = (x: unknown): x is Observable => isObj(x) && isStr(x.type) && isStr(x.value);

export const isCoverage = (x: unknown): x is Coverage =>
  isObj(x) && (x.kind === "full" || (x.kind === "partial" && isOneOf(x.reason, PARTIAL_REASONS) && (x.detail === undefined || isStr(x.detail))));

/** A time as the runner writes it: UTC with milliseconds. */
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const isTimeOrNull = (x: unknown): x is string | null => x === null || (isStr(x) && TIME.test(x));
const isCountOrNull = (x: unknown): x is number | null => x === null || isCount(x);
const isSpan = (x: Record<string, unknown>): boolean => isTimeOrNull(x.first) && isTimeOrNull(x.last) && isCountOrNull(x.count);
const isPoint = (x: unknown): x is [string, number] => Array.isArray(x) && x.length === 2 && isStr(x[0]) && TIME.test(x[0]) && isCount(x[1]);
const isSighting = (x: unknown): x is Sighting =>
  isObj(x) && isSpan(x) && isStr(x.type) && isStr(x.value) && Array.isArray(x.points) && x.points.length <= MAX_POINTS && x.points.every(isPoint);

/** What a card observed: at most MAX_SIGHTINGS sightings of at most MAX_POINTS points; every time normalised, every count a count. */
export const isObserved = (x: unknown): x is Observed =>
  isObj(x) && isStr(x.pivot) && isObservable(x.from) && isObj(x.span) && isSpan(x.span) && Array.isArray(x.found) && x.found.length <= MAX_SIGHTINGS
  && x.found.every(isSighting) && isCount(x.more) && isCount(x.unread);
