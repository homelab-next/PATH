// SPDX-License-Identifier: Apache-2.0
// The parameters a synthetic company is made from, their limits, and the days of its period.

export interface SynthParams { seed: number; start: string; days: number; users: number; hosts: number; sites: number; volume: number; scale: number }

export const DEFAULT_PARAMS: SynthParams = { seed: 15, start: "2026-10-01", days: 30, users: 200, hosts: 300, sites: 3, volume: 1, scale: 50000 };
export const TINY_PARAMS: SynthParams = { seed: 15, start: "2026-10-01", days: 4, users: 12, hosts: 16, sites: 2, volume: 0.05, scale: 50000 };
export const PARAM_LIMITS = { days: [3, 90], users: [8, 2000], hosts: [8, 3000], sites: [2, 8], volume: [0.01, 4], scale: [1, 1000000] } as const;
export const MAX_LAKE_BYTES = 2_000_000_000;

const KEYS = ["seed", "start", "days", "users", "hosts", "sites", "volume", "scale"] as const;
const WHOLE = new Set(["days", "users", "hosts", "sites", "scale"]);
const DAY_MS = 86_400_000;

const show = (v: unknown): string => (typeof v === "number" ? String(v) : JSON.stringify(v) ?? String(v));

function realDay(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const ms = Date.parse(`${s}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s;
}

/** The parameters with defaults filled, or the refusal: a seed that is not a safe integer of zero or more, a start that is not a real YYYY-MM-DD, a value outside its limits, an unknown key. */
export function checkParams(given: Partial<SynthParams>): SynthParams | string {
  for (const k of Object.keys(given)) {
    if (!(KEYS as readonly string[]).includes(k)) return `${k} is not a parameter (${KEYS.join(", ")})`;
  }
  const p: SynthParams = { ...DEFAULT_PARAMS, ...given };
  if (typeof p.seed !== "number" || !Number.isSafeInteger(p.seed) || p.seed < 0) return `seed must be a whole number of zero or more, not ${show(p.seed)}`;
  if (!realDay(p.start)) return `start must be a real day written YYYY-MM-DD, not ${JSON.stringify(p.start)}`;
  for (const k of Object.keys(PARAM_LIMITS) as (keyof typeof PARAM_LIMITS)[]) {
    const [lo, hi] = PARAM_LIMITS[k];
    const v: unknown = p[k];
    const whole = WHOLE.has(k);
    const ok = typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi && (!whole || Number.isInteger(v));
    if (!ok) return `${k} must be ${whole ? "a whole number" : "a number"} from ${lo} to ${hi}, not ${show(v)}`;
  }
  return p;
}

/** UTC milliseconds of the start of day `n` (0-based) of the period. */
export function dayStart(p: SynthParams, n: number): number {
  return Date.parse(`${p.start}T00:00:00.000Z`) + n * DAY_MS;
}

/** The YYYY-MM-DD (UTC) of a time. */
export function dtOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** A time as YYYY-MM-DDTHH:MM:SS.mmmZ. */
export function iso(ms: number): string {
  return new Date(ms).toISOString();
}
