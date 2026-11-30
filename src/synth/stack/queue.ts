// SPDX-License-Identifier: Apache-2.0
// The stack's L1 queue (slice 18): the alert index's rows at level 8 or more, grouped per entity within two hours. Public by
// construction: an analyst can compute every item from the lake (its alerts, entity, rules and times), so an item's task is
// made from those facts alone, by one template. Pure functions; what is true of an item (its disposition) is triage.ts's.
import type { PublicTask } from "../truth";

/** A queue alert: a `wazuh_alerts` row at this level or more. */
export const QUEUE_LEVEL = 8;
/** An item takes its entity's later queue alerts while they are less than this many hours after its first. */
export const GROUP_HOURS = 2;
/** The most alerts an item holds: the next opens a new item. */
export const ITEM_ALERTS_MAX = 16;
/** The most items a build's queue may hold. */
export const QUEUE_ITEMS_MAX = 1000;

const HOUR = 3_600_000;

export interface QueueEntity { type: "host" | "address"; value: string }
/** A queue alert as the grouping reads it. `key` is its archive row's (a re-sent copy shares its original's). */
export interface QueueAlert { id: string; timestamp: string; rule_id: string; rule_description: string; entity: QueueEntity; key: string }
export interface QueueItem { item: string; entity: QueueEntity; first: string; last: string; alerts: QueueAlert[] }
/** What queueEntity needs of the stack's world: its hosts and its sensors' names. */
export interface EntityContext { hosts: readonly { name: string; ip: string }[]; sensors: readonly string[] }

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** A company address: the company's own networks are written by internalAddress, all in 10/8. */
const internal = (ip: string): boolean => ip.startsWith("10.");

/** Whether an alert is a sensor's view of traffic (Suricata's EVE or a Zeek log) rather than its own log. */
function sensorTraffic(alert: Readonly<Record<string, unknown>>, ctx: EntityContext): boolean {
  if (!ctx.sensors.includes(String(alert.agent_name))) return false;
  const d = String(alert.decoder_name);
  return d.startsWith("zeek-") || (d === "json" && String(alert.location).endsWith("eve.json"));
}

/**
 * What an alert is about: its agent; but a sensor's alert on traffic is about the company host of its source address (else its
 * destination's), and with no company host, the outside address (the source's unless it is the company's).
 */
export function queueEntity(alert: Readonly<Record<string, unknown>>, ctx: EntityContext): QueueEntity {
  if (!sensorTraffic(alert, ctx)) return { type: "host", value: String(alert.agent_name) };
  let data: Record<string, unknown> = {};
  try { const x = JSON.parse(String(alert.data_json)) as unknown; if (x !== null && typeof x === "object" && !Array.isArray(x)) data = x as Record<string, unknown>; } catch { /* no addresses */ }
  const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
  const src = text(data.src_ip) ?? text(data.srcip), dst = text(data.dest_ip) ?? text(data.dstip);
  for (const ip of [src, dst]) {
    const h = ip === null ? undefined : ctx.hosts.find((x) => x.ip === ip);
    if (h !== undefined) return { type: "host", value: h.name };
  }
  const outside = [src, dst].find((ip): ip is string => ip !== null && !internal(ip)) ?? src ?? dst;
  if (outside === null) return { type: "host", value: String(alert.agent_name) };
  return { type: "address", value: outside };
}

const entityKey = (e: QueueEntity): string => `${e.type}:${e.value}`;
const order = (a: QueueAlert, b: QueueAlert): number => byString(a.timestamp, b.timestamp) || byString(a.id, b.id);

/**
 * The queue's items: the alerts in (timestamp, id) order; an item opens at an alert whose entity has no open item and takes that
 * entity's later alerts while they are less than GROUP_HOURS after its first, up to ITEM_ALERTS_MAX. Each item is numbered
 * q-YYYYMMDD-NNNN by the UTC day of its first alert, 1-based by (first time, first alert id) within the day. In that order.
 */
export function groupQueue(alerts: readonly QueueAlert[]): QueueItem[] {
  const open = new Map<string, { firstMs: number; alerts: QueueAlert[] }>();
  const groups: QueueAlert[][] = [];
  for (const a of [...alerts].sort(order)) {
    const k = entityKey(a.entity);
    const at = Date.parse(a.timestamp);
    const g = open.get(k);
    if (g !== undefined && at < g.firstMs + GROUP_HOURS * HOUR && g.alerts.length < ITEM_ALERTS_MAX) { g.alerts.push(a); continue; }
    const fresh = { firstMs: at, alerts: [a] };
    open.set(k, fresh);
    groups.push(fresh.alerts);
  }
  groups.sort((x, y) => order(x[0]!, y[0]!));
  const perDay = new Map<string, number>();
  return groups.map((xs) => {
    const day = xs[0]!.timestamp.slice(0, 10);
    const n = (perDay.get(day) ?? 0) + 1;
    perDay.set(day, n);
    const last = xs.reduce((m, a) => (a.timestamp > m ? a.timestamp : m), xs[0]!.timestamp);
    return { item: `q-${day.replaceAll("-", "")}-${String(n).padStart(4, "0")}`, entity: { ...xs[0]!.entity }, first: xs[0]!.timestamp, last, alerts: xs };
  });
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** An item's public task: one template over its alerts, entity and times; nothing of what is true of it. */
export function itemTask(item: QueueItem): PublicTask {
  const rules = [...new Set(item.alerts.map((a) => a.rule_description))];
  const e = item.entity.value;
  return {
    storyline: item.item,
    case_type: "alert-triage",
    title: `Alerts on ${e}: ${item.alerts[0]!.rule_description}`,
    question: `Is the alert group ${item.item} on ${e} (${item.alerts.length} alerts from ${item.first}: ${rules.join("; ")}) malicious, and what should happen next?`,
    starting: [...item.alerts.map((a) => ({ type: "alert", value: a.id })), { type: item.entity.type, value: e }],
    window: { from: iso(Date.parse(item.first) - 24 * HOUR), to: iso(Date.parse(item.last) + 6 * HOUR) },
    want: "alert",
    seed_route: ["alert_to_details"],
  };
}

/** Why a queue of `n` items is refused, or null. */
export function queueLimitProblem(n: number): string | null {
  return n > QUEUE_ITEMS_MAX ? `the queue holds ${n} items, more than ${QUEUE_ITEMS_MAX}; take fewer days, hosts or less volume` : null;
}
