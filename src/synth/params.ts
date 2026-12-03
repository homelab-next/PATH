// SPDX-License-Identifier: Apache-2.0
// The parameters a synthetic company is made from, their limits, and the days of its period.

/** The shapes a lake can be built in: today's thirteen tables (the default), or the owner's stack. */
export const LAYOUTS = ["generic", "stack"] as const;
export type Layout = (typeof LAYOUTS)[number];

/** `layout` is absent for the generic layout, so a generic build writes the parameters it wrote before layouts existed. */
export interface SynthParams { seed: number; start: string; days: number; users: number; hosts: number; sites: number; volume: number; scale: number; layout?: "stack"; org?: true; variants?: 2 | 3 | 4; insider?: true; evidence?: true; hardened?: true; effects?: true; cti?: true }

/** The layout of a set of parameters: generic when the key is absent. */
export const layoutOf = (p: SynthParams): Layout => p.layout ?? "generic";

export const DEFAULT_PARAMS: SynthParams = { seed: 15, start: "2026-10-01", days: 30, users: 200, hosts: 300, sites: 3, volume: 1, scale: 50000 };
export const TINY_PARAMS: SynthParams = { seed: 15, start: "2026-10-01", days: 4, users: 12, hosts: 16, sites: 2, volume: 0.05, scale: 50000 };
export const PARAM_LIMITS = { days: [3, 90], users: [8, 2000], hosts: [8, 3000], sites: [2, 8], volume: [0.01, 4], scale: [1, 1000000] } as const;
/** How many times an org build places each storyline: 2 to 4 (absent means once). */
export const VARIANT_LIMITS = [2, 4] as const;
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

/**
 * The parameters with defaults filled, or the refusal: a seed that is not a safe integer of zero or more, a start that is not a real YYYY-MM-DD, a value outside its limits,
 * a layout that is not one of LAYOUTS, an unknown key. `layout: "generic"` is dropped (the default, so nothing written changes); `layout: "stack"` is kept.
 */
export function checkParams(given: Partial<Omit<SynthParams, "layout" | "org" | "variants" | "insider" | "evidence" | "hardened" | "effects" | "cti">> & { layout?: Layout; org?: boolean; variants?: number; insider?: boolean; evidence?: boolean; hardened?: boolean; effects?: boolean; cti?: boolean }): SynthParams | string {
  // `layout`, `org`, `variants` and `insider` are accepted but not listed, so the v0.5.0 sentence for an unknown key is unchanged
  for (const k of Object.keys(given)) {
    if (k !== "layout" && k !== "org" && k !== "variants" && k !== "insider" && k !== "evidence" && k !== "hardened" && k !== "effects" && k !== "cti" && !(KEYS as readonly string[]).includes(k)) return `${k} is not a parameter (${KEYS.join(", ")})`;
  }
  const { layout, org, variants, insider, evidence, hardened, effects, cti, ...rest } = given;
  const p: SynthParams = { ...DEFAULT_PARAMS, ...rest };
  if (typeof p.seed !== "number" || !Number.isSafeInteger(p.seed) || p.seed < 0) return `seed must be a whole number of zero or more, not ${show(p.seed)}`;
  if (!realDay(p.start)) return `start must be a real day written YYYY-MM-DD, not ${JSON.stringify(p.start)}`;
  for (const k of Object.keys(PARAM_LIMITS) as (keyof typeof PARAM_LIMITS)[]) {
    const [lo, hi] = PARAM_LIMITS[k];
    const v: unknown = p[k];
    const whole = WHOLE.has(k);
    const ok = typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi && (!whole || Number.isInteger(v));
    if (!ok) return `${k} must be ${whole ? "a whole number" : "a number"} from ${lo} to ${hi}, not ${show(v)}`;
  }
  if (layout !== undefined && !(LAYOUTS as readonly unknown[]).includes(layout)) return `layout must be one of ${LAYOUTS.join(", ")}, not ${show(layout)}`;
  if (layout === "stack") p.layout = "stack";
  if (org !== undefined && typeof org !== "boolean") return `org must be true or false, not ${show(org)}`;
  if (org === true && layout !== "stack") return 'org needs the stack layout (layout: "stack"); the generic layout has no org chart';
  if (variants !== undefined) {
    if (org !== true) return "variants needs org: it is how many times each storyline is placed in an org build";
    const [lo, hi] = VARIANT_LIMITS;
    if (typeof variants !== "number" || !Number.isInteger(variants) || variants < lo || variants > hi) return `variants must be a whole number from ${lo} to ${hi}, not ${show(variants)}`;
    p.variants = variants as 2 | 3 | 4;
  }
  if (insider !== undefined && typeof insider !== "boolean") return `insider must be true or false, not ${show(insider)}`;
  if (insider === true && org !== true) return "insider needs org: the person-level tables are the org's (org: true)";
  if (evidence !== undefined && typeof evidence !== "boolean") return `evidence must be true or false, not ${show(evidence)}`;
  if (evidence === true && org !== true) return "evidence needs org: the modelled sessions, artifacts and exhibits belong to the org's people (org: true)";
  if (hardened !== undefined && typeof hardened !== "boolean") return `hardened must be true or false, not ${show(hardened)}`;
  if (hardened === true && layout !== "stack") return 'hardened needs the stack layout (layout: "stack"); only the stack storylines are hardened';
  if (effects !== undefined && typeof effects !== "boolean") return `effects must be true or false, not ${show(effects)}`;
  if (effects === true && layout !== "stack") return 'effects needs the stack layout (layout: "stack"); the effect table and the response_actions table are the stack\'s';
  if (cti !== undefined && typeof cti !== "boolean") return `cti must be true or false, not ${show(cti)}`;
  if (cti === true && layout !== "stack") return 'cti needs the stack layout (layout: "stack"); the open-source reporting is joined to the stack storylines';
  const hard = { ...(hardened === true ? { hardened: true as const } : {}), ...(effects === true ? { effects: true as const } : {}), ...(cti === true ? { cti: true as const } : {}) };
  if (org === true) { const { variants: v, ...kept } = p; return { ...kept, org: true, ...(v === undefined ? {} : { variants: v }), ...(insider === true ? { insider: true as const } : {}), ...(evidence === true ? { evidence: true as const } : {}), ...hard }; }
  return { ...p, ...hard };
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
