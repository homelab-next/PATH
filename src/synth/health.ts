// SPDX-License-Identifier: Apache-2.0
// The source-health truths: one ground truth per week of the period, made from what the mess did (its record), never
// from the lake. Each says which source falls short of complete, unique and on time in that week, and how: one item per
// rule, keyed <source>|<cause>, with an interval where the rule had one. The task names its window and nothing the mess did.
import type { Json } from "../base/canonical";
import type { Company } from "./company";
import type { MessRecord } from "./mess";
import { dayStart, iso } from "./params";
import { GROUND_TRUTH_FORMAT, type GroundTruth, type Interval, type SetItem, type TruthFinding, type TruthPart } from "./truth";

export const SOURCE_HEALTH_DAYS = 7;
export const SOURCE_HEALTH_TASKS_MAX = 5;
/** The weights of a source-health truth: the claims, the items, and the two metrics. */
const WEIGHTS = { claims: 20, items: 60, gap_hours: 10, skew_minutes: 10 } as const;
const IOU_MIN = 500;
const HOUR = 3_600_000;

/**
 * An item the mess left: its key, its interval (it is in the weeks it overlaps, clipped), or the day from which it is in
 * the weeks (rename), or neither (every week); its finding in words; and a metric part it gives, if any.
 */
interface Defect { key: string; interval?: Interval; from_ms?: number; claim: (iv: Interval | undefined) => string; skew?: number }

const str = (x: Json | undefined): string => (typeof x === "string" ? x : "");
const num = (x: Json | undefined): number => (typeof x === "number" ? x : 0);
const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** What each rule of the mess's record left in the sources, sorted by key. A rule this code does not know is an error. */
function defectsOf(record: MessRecord[]): Defect[] {
  const out: Defect[] = [];
  for (const r of record) {
    const d = r.detail;
    switch (r.rule) {
      case "gap":
        out.push({ key: "proxy|gap", interval: { from: str(d.from), to: str(d.to) }, claim: (iv) => `proxy holds no row between ${iv!.from} and ${iv!.to}` });
        break;
      case "duplicate":
        out.push({ key: "dns|duplicate", interval: { from: str(d.from), to: str(d.to) }, claim: (iv) => `dns holds every row between ${iv!.from} and ${iv!.to} twice` });
        break;
      case "coverage":
        out.push({ key: "flows|coverage", claim: () => `flows holds no row for ${str(d.site)}, whose flow log is not collected` });
        break;
      case "skew":
        out.push({ key: "wifi|skew", claim: () => `wifi times run ${num(d.minutes)} minutes fast`, skew: num(d.minutes) });
        break;
      case "rename":
        out.push({
          key: "assets|rename", from_ms: Date.parse(`${str(d.from)}T00:00:00.000Z`),
          claim: () => `from ${str(d.from)} on, assets lists the host ${str(d.old_name)} as ${str(d.new_name)}, and the dhcp, process and vulnerability rows follow it`,
        });
        break;
      case "random_mac":
        out.push({ key: "dhcp|random-mac", claim: () => `dhcp shows ${str(d.host)} with a new locally administered MAC each day` });
        break;
      case "dns_guest":
        out.push({ key: "dns|partial", claim: () => `dns is partial on the guest network: about ${Math.round(num(d.dropped_share) * 100)} in 100 of its rows are not kept` });
        break;
      default:
        throw new Error(`the mess's record has a rule ${r.rule} the source-health truths do not know`);
    }
  }
  return out.sort((a, b) => byString(a.key, b.key));
}

/** The interval clipped to the window, or null when they do not overlap. ISO UTC times compare as text. */
function clip(iv: Interval, w: Interval): Interval | null {
  const from = iv.from > w.from ? iv.from : w.from, to = iv.to < w.to ? iv.to : w.to;
  return from < to ? { from, to } : null;
}

/**
 * One source-health ground truth per 7-day window of the period (the last one shorter), at most SOURCE_HEALTH_TASKS_MAX,
 * numbered from 1. A pure function of the company and the mess's record.
 */
export function sourceHealthTruths(company: Company, record: MessRecord[]): GroundTruth[] {
  const p = company.params;
  const defects = defectsOf(record);
  const end = dayStart(p, p.days);
  const out: GroundTruth[] = [];
  for (let k = 1; k <= SOURCE_HEALTH_TASKS_MAX; k++) {
    const fromMs = dayStart(p, (k - 1) * SOURCE_HEALTH_DAYS);
    if (fromMs >= end) break;
    const window: Interval = { from: iso(fromMs), to: iso(Math.min(dayStart(p, k * SOURCE_HEALTH_DAYS), end)) };
    const items: SetItem[] = [];
    const findings: TruthFinding[] = [];
    const metrics: TruthPart[] = [];
    for (const d of defects) {
      let interval: Interval | undefined;
      if (d.interval !== undefined) {
        const c = clip(d.interval, window);
        if (c === null) continue;
        interval = c;
      }
      if (d.from_ms !== undefined && Date.parse(window.to) <= d.from_ms) continue;
      items.push(interval === undefined ? { key: d.key } : { key: d.key, interval });
      findings.push({ claim: d.claim(interval), likelihood: "almost certain", confidence: "high" });
      if (d.key === "proxy|gap" && interval !== undefined) {
        const hours = Math.round((Date.parse(interval.to) - Date.parse(interval.from)) / HOUR);
        metrics.push({ id: "gap-hours", scorer: "metric", field: "items", weight: WEIGHTS.gap_hours, truth: hours, tolerance: 1, select: d.key });
      }
      if (d.skew !== undefined) {
        metrics.push({ id: "skew-minutes", scorer: "metric", field: "items", weight: WEIGHTS.skew_minutes, truth: d.skew, tolerance: 1, select: d.key });
      }
    }
    const id = `source-health-${k}`;
    const sources = [...new Set(items.map((i) => i.key.slice(0, i.key.indexOf("|"))))].sort(byString);
    out.push({
      format: GROUND_TRUTH_FORMAT, storyline: id, title: `The health of the sources, week ${k}`, malicious: false, seed: p.seed,
      task: {
        storyline: id, case_type: "source-gap", title: `How healthy are the sources from ${window.from.slice(0, 10)}?`,
        question: `Are the sources complete, unique and on time between ${window.from} and ${window.to}, and where are they not?`,
        starting: [], window: { from: window.from, to: window.to }, want: "source", seed_route: [],
      },
      summary: `Between ${window.from} and ${window.to} the sources fall short in ${items.length} ways: ${items.map((i) => i.key).join(", ")}.`,
      entities: sources.map((s) => ({ role: "affected", type: "source", value: s })),
      findings,
      events: [],
      kind: "source-health",
      parts: [{ id: "items", scorer: "set", field: "items", weight: WEIGHTS.items, truth: items, iou_min: IOU_MIN, beta2: 1 }, ...metrics],
      claims_weight: WEIGHTS.claims,
    });
  }
  return out;
}
