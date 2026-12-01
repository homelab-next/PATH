// SPDX-License-Identifier: Apache-2.0
// The org truth (slice 22): what the person judges an org build by, kept apart from the lake, the root and the storylines' truths, in
// <synth>/truth/org/{routing,populations,variants}.json. Read only by this reader, and only for the person's commands (route-score,
// discriminate, answer); no stage, tool, trigger, loop or register ever reads it. Written format 1, `{ format, kind, items }`; read back
// only when it is exactly one, within its limits.
import { isPlainObject, parseJson } from "../../base/canonical";

export const ORG_TRUTH_FORMAT = 1;
export const ORG_TRUTH_KINDS = ["routing", "populations", "variants"] as const;
export type OrgTruthKind = (typeof ORG_TRUTH_KINDS)[number];
/** keys: members of one planted set; routing: queue items; populations: control and access entries; variants: variants of a build; edges: handoff edges of one item. */
export const ORG_TRUTH_LIMITS = { keys: 64, routing: 1000, populations: 1000, variants: 128, edges: 16, text: 200, count: 1_000_000 } as const;
export const EDGE_KINDS = ["request", "spawn", "child"] as const;
export const ACCESS_SETS = ["leaver-not-removed", "excess", "orphan", "dormant"] as const;

export interface RoutingEdge { kind: (typeof EDGE_KINDS)[number]; to: string; count?: number }
/** `unit` and `owner_team` come together or not at all: an item whose entity has no unit in the register has neither. */
export interface RoutingItem { item: string; unit?: string; owner_team?: string; route: string; edges: RoutingEdge[] }
/** One control's planted deviations in a week: `deviating` holds `control|entity` keys. */
export interface ControlItem { week: number; control: string; population: number; deviating: string[]; waivable: boolean }
/** One access set of a week: `account|entitlement` keys. */
export interface AccessItem { week: number; set: (typeof ACCESS_SETS)[number]; keys: string[] }
export interface VariantItem { key: string; storyline: string; malicious: boolean; anchor: { type: string; value: string }; window: { from: string; to: string } }
export type OrgTruth =
  | { format: 1; kind: "routing"; items: RoutingItem[] }
  | { format: 1; kind: "populations"; items: (ControlItem | AccessItem)[] }
  | { format: 1; kind: "variants"; items: VariantItem[] };

const str = (x: unknown): x is string => typeof x === "string";
const text = (x: unknown): x is string => str(x) && x.length >= 1 && x.length <= ORG_TRUTH_LIMITS.text;
const keysAre = (o: Record<string, unknown>, keys: string[]): boolean => { const k = Object.keys(o); return k.length === keys.length && keys.every((x) => Object.hasOwn(o, x)); };
const whole = (x: unknown, lo: number, hi: number): x is number => Number.isSafeInteger(x) && (x as number) >= lo && (x as number) <= hi;
const keyList = (x: unknown): x is string[] => Array.isArray(x) && x.length <= ORG_TRUTH_LIMITS.keys && x.every(text) && new Set(x).size === x.length;
const time = (x: unknown): x is string => str(x) && Number.isFinite(Date.parse(x));

function edge(x: unknown): x is RoutingEdge {
  if (!isPlainObject(x)) return false;
  const withCount = Object.hasOwn(x, "count");
  if (!keysAre(x, withCount ? ["kind", "to", "count"] : ["kind", "to"])) return false;
  return (EDGE_KINDS as readonly unknown[]).includes(x.kind) && text(x.to) && (!withCount || whole(x.count, 0, ORG_TRUTH_LIMITS.count));
}
function routing(x: unknown): x is RoutingItem {
  if (!isPlainObject(x)) return false;
  const placed = Object.hasOwn(x, "unit") || Object.hasOwn(x, "owner_team");
  if (!keysAre(x, placed ? ["item", "unit", "owner_team", "route", "edges"] : ["item", "route", "edges"])) return false;
  return text(x.item) && (!placed || (text(x.unit) && text(x.owner_team))) && text(x.route)
    && Array.isArray(x.edges) && x.edges.length <= ORG_TRUTH_LIMITS.edges && x.edges.every(edge);
}
function population(x: unknown): x is ControlItem | AccessItem {
  if (!isPlainObject(x)) return false;
  if (Object.hasOwn(x, "set")) {
    return keysAre(x, ["week", "set", "keys"]) && whole(x.week, 1, 1000) && (ACCESS_SETS as readonly unknown[]).includes(x.set) && keyList(x.keys);
  }
  return keysAre(x, ["week", "control", "population", "deviating", "waivable"]) && whole(x.week, 1, 1000) && text(x.control)
    && whole(x.population, 0, ORG_TRUTH_LIMITS.count) && keyList(x.deviating) && typeof x.waivable === "boolean";
}
function variant(x: unknown): x is VariantItem {
  if (!isPlainObject(x) || !keysAre(x, ["key", "storyline", "malicious", "anchor", "window"])) return false;
  const a = x.anchor, w = x.window;
  if (!str(x.key) || !/^v-\d{3}$/.test(x.key) || !text(x.storyline) || typeof x.malicious !== "boolean") return false;
  if (!isPlainObject(a) || !keysAre(a, ["type", "value"]) || !text(a.type) || !text(a.value)) return false;
  return isPlainObject(w) && keysAre(w, ["from", "to"]) && time(w.from) && time(w.to) && Date.parse(w.from) <= Date.parse(w.to);
}

/** The org truth those bytes hold, or null for anything that is not exactly one within its limits. */
export function readOrgTruth(bytes: Uint8Array): OrgTruth | null {
  let body: string;
  try { body = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
  const parsed = parseJson(body);
  if (parsed === null) return null;
  const x = parsed.value as unknown;
  if (!isPlainObject(x) || !keysAre(x, ["format", "kind", "items"]) || x.format !== ORG_TRUTH_FORMAT || !Array.isArray(x.items)) return null;
  const k = x.kind;
  if (k === "routing") return x.items.length <= ORG_TRUTH_LIMITS.routing && x.items.every(routing) ? (x as unknown as OrgTruth) : null;
  if (k === "populations") return x.items.length <= ORG_TRUTH_LIMITS.populations && x.items.every(population) ? (x as unknown as OrgTruth) : null;
  if (k === "variants") return x.items.length <= ORG_TRUTH_LIMITS.variants && x.items.every(variant) && new Set(x.items.map((v: VariantItem) => v.key)).size === x.items.length ? (x as unknown as OrgTruth) : null;
  return null;
}
