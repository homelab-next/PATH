// SPDX-License-Identifier: Apache-2.0
// The ground truth of the stack's L1 queue (slice 18): what each queue item is (its disposition, the route it should take, why)
// and the index of the queue, written beside the root under truth/triage/ and never in a lake row or the root. The labels come
// from where each alert's archive row came from, kept while the build places rows: a storyline's row gives its storyline's
// disposition (malicious tp-escalate, benign benign-tp), a background row its line's (QUEUE_LINES say; every v0.6.2 line is fp);
// an item takes the highest of its members' (tp-escalate > benign-tp > fp). An archive row is known by what the mess never
// changes in it (every column but ingested_at, a re-sent copy's only difference, and the agent's name, log line and JSON, which
// the rename rewrites), so a re-sent copy and a renamed host's row map to their original's origin.
import { Database } from "bun:sqlite";
import { canonical, type Json } from "../../base/canonical";
import type { Company } from "../company";
import type { Placed } from "../storyline";
import type { Row } from "../tables";
import { GROUND_TRUTH_FORMAT, TRIAGE_COSTS, type GroundTruth, type TruthFinding, type TruthPart } from "../truth";
import { ARCHIVE_COLUMNS } from "./kinds";
import { cmdbRows, CHANGE_TABLE, isPatching, rowHost } from "./itsm";
import type { DayTransform } from "../lake";
import { noiseRows } from "../noise";
import { dayStart } from "../params";
import { ARCHIVE } from "./events";
import { hardenedCause } from "./hardened";
import { STACK_TABLES } from "./tables";
import { worldOf } from "./noise";
import { QUEUE_LINES, queueLineRows } from "./queue-noise";
import { groupQueue, itemTask, QUEUE_LEVEL, queueEntity, queueLimitProblem, type QueueAlert, type QueueEntity, type QueueItem } from "./queue";

/** The dispositions a triage truth of this slice is made of, lowest first. */
export type TriageDisposition = "fp" | "benign-tp" | "tp-escalate";
const RANK: Record<TriageDisposition, number> = { fp: 0, "benign-tp": 1, "tp-escalate": 2 };

/** Where a queue-level archive row came from: a storyline, or a line of the background. */
export type Origin = { storyline: string; disposition: TriageDisposition } | { line: string; disposition: TriageDisposition };

/** The v0.6.2 background's queue-level lines: the Sysmon custom rules' false positives and Suricata's false alerts at severity 2. */
export const SYSMON_FP_LINE = "ws.sysmon_fp";
export const SURICATA_FP_LINE = "net.alert";

/** Why each line's alerts fire (a background item's summary and finding): neutral, at most 300 characters, every value invented. */
const LINE_CAUSES: Readonly<Record<string, string>> = {
  "q.tmp_exec": "A package build unpacked its installer under /tmp and ran it as the build account: routine build work that trips the rule on commands run from /tmp.",
  "q.ssh_burst": "A monitoring job whose password had expired kept retrying from an internal host; its failures trip the many-failures rule, and nothing signed in.",
  "q.group_add": "An administrator added a member of staff to a file share's read group in an onboarding that an approved change request covers.",
  "q.encoded": "The deployment agent ran its scheduled inventory with an encoded command line fetching from deploy.corp.example, in a window an approved change request covers.",
  "q.encoded_fp": "A user's own reporting tool ran with an encoded command line while they worked: routine report generation that trips the encoded-command rule, with no change request behind it.",
  "q.ssh_outside": "The deployment key signed in to the web front from the build service outside, as an approved change request allows.",
  "q.big_upload": "A host's scheduled off-site backup sent a large upload to the cloud storage service, as an approved change request allows.",
};
/** The v0.6.2 shapes' causes, by rule (the top-up writes the same shapes). */
const RULE_CAUSES: Readonly<Record<string, string>> = {
  "100210": "An office application's own macro ran a report-formatting script through the script host: routine document automation that trips the office-to-script-host rule.",
  "100211": "An application updater unpacked and ran its own setup from the user's temporary folder: a routine update that trips the temporary-folder rule.",
  "100212": "The backup tool's dump of the daily backup folder matched the credential-tool rule on its flags: routine backup work.",
  "100610": "Suricata's generic port-sweep signature matched ordinary connections from a company host to an outside service: a noisy signature, not a scan.",
};

/** The cause of a background alert: its line's, or for the v0.6.2 shapes and the top-up, its rule's. */
export function causeOf(line: string, rule: string): string {
  return hardenedCause(line) ?? LINE_CAUSES[line] ?? RULE_CAUSES[rule] ?? `Routine activity on the host trips rule ${rule}.`;
}

// ---- the origin map -----------------------------------------------------------------------------------------------------

/** The columns that know an archive row through the mess: all but ingested_at and those the rename rewrites. */
const KEY_COLUMNS = ARCHIVE_COLUMNS.filter((c) => !["ingested_at", "agent_name", "full_log", "data_json"].includes(c));
const keyOf = (row: Record<string, unknown>): string =>
  canonical(Object.fromEntries(KEY_COLUMNS.map((c) => [c, (row[c] ?? null) as Json])) as Record<string, Json>);
/** An alert's archive row's key: the alert index renames a few of the archive's columns. */
const alertKey = (a: Record<string, unknown>): string =>
  keyOf({ ...a, event_timestamp: a.timestamp, rule_mitre_ids: a.rule_mitre_id, rule_mitre_tactics: a.rule_mitre_tactic });

const lineDisposition = new Map<string, TriageDisposition>(QUEUE_LINES.map((l) => [l.name, l.disposition]));

/**
 * The origin of every queue-level archive row the storylines and the queue's lines write (the v0.6.2 background's are the
 * rest). Two origins for one key would be a build that cannot label its queue; it is refused.
 */
export function originMap(company: Company, placed: readonly Placed[]): Map<string, Origin> {
  const out = new Map<string, Origin>();
  const add = (row: Row, o: Origin): void => {
    if (Number(row.rule_level) < QUEUE_LEVEL) return;
    const k = keyOf(row);
    const had = out.get(k);
    if (had !== undefined && canonical(had as unknown as Json) !== canonical(o as unknown as Json)) throw new Error(`two origins write one queue alert's archive row at ${String(row.event_timestamp)}`);
    out.set(k, o);
  };
  for (const pl of placed) {
    const d: TriageDisposition = pl.storyline.malicious ? "tp-escalate" : "benign-tp";
    for (const row of pl.rows.get("wazuh_events") ?? []) add(row, { storyline: pl.id, disposition: d });
    // a hardened build's decoys of the storyline: lines of the background
    if (pl.decoy !== undefined) for (const row of pl.decoy.rows.get("wazuh_events") ?? []) add(row, { line: `hardened.${pl.id}`, disposition: pl.decoy.disposition });
  }
  for (let day = 0; day < company.params.days; day++) {
    for (const x of queueLineRows(company, day)) add(x.row, { line: x.line, disposition: lineDisposition.get(x.line) ?? "fp" });
  }
  return out;
}

/** A row the origin map does not hold: the v0.6.2 background's, fp. */
function baseOrigin(rule: string): Origin {
  return { line: rule === "100610" ? SURICATA_FP_LINE : SYSMON_FP_LINE, disposition: "fp" };
}

/**
 * The covering-change rule's guard: drops a night-patching change's row for a CI when the patch window holds a queue-level archive
 * row on that host that is not a benign-tp's (a storyline's hostile row, a v0.6.2 background row or a false line's), so only a
 * change that authorises the activity covers a queue item: the benign-tp items'. A change whose every CI goes is gone. Rows are
 * read per day from the archive noise and the placed storylines, never from the lake; the mess's drops only make it conservative.
 */
export function clearPatching(company: Company, placed: readonly Placed[], origins: ReadonlyMap<string, Origin>): DayTransform {
  const archive = STACK_TABLES.find((t) => t.name === ARCHIVE)!;
  const p = company.params;
  const avoided = (row: Row): { host: string; t: number } | null => {
    if (Number(row.rule_level) < QUEUE_LEVEL || origins.get(keyOf(row))?.disposition === "benign-tp") return null;
    const host = rowHost(company, row);
    return host === null ? null : { host, t: Date.parse(String(row.event_timestamp)) };
  };
  const story = placed.flatMap((pl) => [...(pl.rows.get(ARCHIVE) ?? []), ...(pl.decoy?.rows.get(ARCHIVE) ?? [])].map(avoided).filter((x): x is { host: string; t: number } => x !== null));
  const days = new Map<number, { host: string; t: number }[]>();
  const dayOf = (d: number): { host: string; t: number }[] => {
    let x = days.get(d);
    if (x === undefined) { x = noiseRows(archive, d, company).map(avoided).filter((y): y is { host: string; t: number } => y !== null); days.set(d, x); }
    return x;
  };
  const clash = (ci: string, from: number, to: number): boolean => {
    for (const x of story) if (x.host === ci && from <= x.t && x.t < to) return true;
    const lo = Math.max(0, Math.floor((from - dayStart(p, 0)) / 86_400_000)), hi = Math.min(p.days - 1, Math.floor((to - dayStart(p, 0)) / 86_400_000));
    for (let d = lo; d <= hi; d++) for (const x of dayOf(d)) if (x.host === ci && from <= x.t && x.t < to) return true;
    return false;
  };
  return {
    name: "itsm:clear-patching",
    apply(t, _day, rows) {
      if (t.name !== CHANGE_TABLE) return rows;
      return rows.filter((r) => !isPatching(r) || !clash(String(r.cmdb_ci), Date.parse(String(r.start_date)), Date.parse(String(r.end_date))));
    },
  };
}

// ---- the truths ---------------------------------------------------------------------------------------------------------

export interface QueueIndexItem {
  item: string; first: string; last: string; entity: QueueEntity; alerts: string[]; rules: string[];
  disposition: TriageDisposition; storyline: string | null; lines: string[];
}
export interface QueueIndex { format: 1; items: QueueIndexItem[] }
export interface Triage { items: QueueItem[]; truths: GroundTruth[]; index: QueueIndex }

type R = Record<string, string | number | null>;

/**
 * Reads the queue alerts back from a written stack lake, groups them, and labels each item from the origins: its truth and the
 * queue's index, by (first, item). Throws the limit's sentence (as a string in an Error the build turns into a refusal) over
 * QUEUE_ITEMS_MAX items.
 */
export function triageQueue(lake: string, company: Company, placed: readonly Placed[], origins: ReadonlyMap<string, Origin>): Triage | string {
  const w = worldOf(company);
  const ctx = { hosts: w.hosts, sensors: w.sensors.map((s) => s.name) };
  const nameOfAgent = new Map(w.agents.map((a) => [a.id, a.name]));
  const db = new Database(lake, { readonly: true });
  let rows: R[], changes: R[];
  try {
    rows = db.query(`SELECT * FROM wazuh_alerts WHERE rule_level >= ${QUEUE_LEVEL} ORDER BY timestamp, id`).all() as R[];
    changes = db.query(`SELECT * FROM ${CHANGE_TABLE} ORDER BY opened_at, number, cmdb_ci`).all() as R[];
  } finally { db.close(); }

  const originOf = new Map<string, Origin>();
  const agentOf = new Map<string, string>();
  const alerts: QueueAlert[] = rows.map((r) => {
    const key = alertKey(r);
    originOf.set(String(r.id), origins.get(key) ?? baseOrigin(String(r.rule_id)));
    agentOf.set(String(r.id), String(r.agent_id));
    return { id: String(r.id), timestamp: String(r.timestamp), rule_id: String(r.rule_id), rule_description: String(r.rule_description), entity: queueEntity(r, ctx), key };
  });
  const items = groupQueue(alerts);
  const problem = queueLimitProblem(items.length);
  if (problem !== null) return problem;

  const criticality = new Map(cmdbRows(company).map((r) => [String(r.name), String(r.business_criticality)]));
  const story = new Map(placed.map((pl) => [pl.id, pl]));
  const truths: GroundTruth[] = [];
  const index: QueueIndexItem[] = [];
  for (const it of items) {
    const members = it.alerts.map((a) => originOf.get(a.id)!);
    const disposition = members.reduce<TriageDisposition>((m, o) => (RANK[o.disposition] > RANK[m] ? o.disposition : m), "fp");
    const own = members.find((o): o is Extract<Origin, { storyline: string }> => "storyline" in o && o.disposition === disposition);
    const lines = [...new Set(members.flatMap((o) => ("line" in o ? [o.line] : [])))];
    const rules = [...new Set(it.alerts.map((a) => a.rule_id))];
    // the names the item's entity has in the ITSM: its own, and for a renamed host the name its agent had
    const names = new Set([it.entity.value, ...(it.entity.type === "host" ? it.alerts.map((a) => nameOfAgent.get(agentOf.get(a.id)!) ?? it.entity.value) : [])]);
    const events: GroundTruth["events"] = [{ table: "wazuh_alerts", rows: it.alerts.length, first: it.first, last: it.last }];
    if (disposition === "benign-tp" && it.entity.type === "host") {
      const cover = changes.filter((c) => names.has(String(c.cmdb_ci)) && c.approval === "approved"
        && it.alerts.some((a) => String(c.start_date) <= a.timestamp && a.timestamp < String(c.end_date)));
      if (cover.length > 0) {
        const opened = cover.map((c) => String(c.opened_at)).sort();
        events.push({ table: CHANGE_TABLE, rows: cover.length, first: opened[0]!, last: opened[opened.length - 1]! });
      }
    }
    const cost: TruthPart = { id: "disposition", scorer: "cost", field: "disposition", truth: disposition, costs: { ...TRIAGE_COSTS[disposition] } };
    let parts: TruthPart[], claims_weight: number;
    if (disposition === "tp-escalate") {
      const crit = [...names].map((n) => criticality.get(n)).find((x) => x !== undefined) ?? "";
      // a storyline may name the route of its item (an insider case is inquired into, not investigated as an incident); the others take the host's criticality
      const named = own === undefined ? undefined : story.get(own.storyline)!.storyline.params.route;
      const route = named === "insider-inquiry" ? "insider-inquiry" : /^[12] /.test(crit) ? "incident-response" : "investigation";
      const other = route === "incident-response" || route === "insider-inquiry" ? "investigation" : "incident-response";
      const set = own === undefined ? undefined : story.get(own.storyline)!.truth.parts!.find((p): p is Extract<TruthPart, { scorer: "set" }> => p.scorer === "set" && p.field === "entities");
      parts = [cost, { id: "route", scorer: "label", field: "route", weight: 20, truth: route, credit: { [other]: 800 } }];
      if (set !== undefined) parts.push({ id: "entities", scorer: "set", field: "entities", weight: 60, beta2: 2, truth: set.truth.map((k) => ({ key: k.key })) });
      claims_weight = 20;
    } else {
      const [route, other] = disposition === "fp" ? ["detection-engineering", "close"] as const : ["close", "detection-engineering"] as const;
      parts = [cost, { id: "route", scorer: "label", field: "route", weight: 50, truth: route, credit: { [other]: 800 } }];
      claims_weight = 50;
    }
    const task = itemTask(it);
    let summary: string, findings: TruthFinding[], entities: GroundTruth["entities"];
    if (own !== undefined) {
      const t = story.get(own.storyline)!.truth;
      const n = it.alerts.length;
      const sign = `${n === 1 ? "The alert" : `The ${n} alerts`} on ${it.entity.value} (rule ${rules.join(", ")}) ${n === 1 ? "is a sign" : "are signs"} of this activity`;
      const claim = disposition === "benign-tp" ? `${sign}, which an approved change request on ${it.entity.value} covers` : sign;
      summary = t.summary;
      findings = [...t.findings, { claim, likelihood: "almost certain", confidence: "high" }];
      entities = t.entities.map((e) => ({ ...e }));
    } else {
      const top = members.find((o) => o.disposition === disposition)! as Extract<Origin, { line: string }>;
      const first = it.alerts[members.indexOf(top)]!;
      summary = causeOf(top.line, first.rule_id);
      findings = [{ claim: summary, likelihood: "likely", confidence: "moderate" }];
      entities = [{ role: "entity", type: it.entity.type, value: it.entity.value }];
    }
    truths.push({
      format: GROUND_TRUTH_FORMAT, storyline: it.item, title: task.title, malicious: disposition === "tp-escalate", seed: company.params.seed, task,
      summary, entities, findings, events, kind: "triage", parts, claims_weight,
    });
    index.push({ item: it.item, first: it.first, last: it.last, entity: { ...it.entity }, alerts: it.alerts.map((a) => a.id), rules, disposition, storyline: own?.storyline ?? null, lines });
  }
  return { items, truths, index: { format: 1, items: index } };
}
