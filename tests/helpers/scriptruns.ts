// SPDX-License-Identifier: Apache-2.0
// Slice 24 review fix: the script runs (Sysmon process creates of the deployment tooling's scriptrun) of a built evidence lake, background and storyline apart, and the
// distributions the tells tests compare them on. A storyline's run is one the placement made (found by timestamp, host and account); every other run is background.
import { Database } from "bun:sqlite";
import type { SynthBuild } from "../../src/synth/build";
import type { Company } from "../../src/synth/company";
import { SYNTH_STORYLINES_STACK, SYNTH_STORYLINES_STACK_ORG, SYNTH_STORYLINES_STACK_ORG_EVIDENCE, SYNTH_STORYLINES_STACK_ORG_EVIDENCE_INSIDER, SYNTH_STORYLINES_STACK_ORG_INSIDER } from "../../src/synth/paths";
import { loadStorylines, placeStorylines } from "../../src/synth/storyline";
import type { Row } from "../../src/synth/tables";
import { FLOOR_ROWS, FLOOR_SHARE } from "./evidence-tells";

export const EVIDENCE_IDS = ["admin-maintenance", "cybercrime-borrowed", "cybercrime-intrusion"];
export interface Run { ts: number; host: string; user: string; story: boolean }
export interface Logon { ts: number; host: string; user: string }

const accountOf = (user: string): string => (user.includes("\\") ? user.split("\\").pop()! : user);
const query = (b: SynthBuild, sql: string): Row[] => { const db = new Database(b.lake, { readonly: true }); try { return db.query(sql).all() as Row[]; } finally { db.close(); } };

/** The keys (timestamp|host|account) of the scriptrun rows the evidence storylines are placed with. */
export function storyRunKeys(company: Company): Set<string> {
  const stories = [
    ...loadStorylines(SYNTH_STORYLINES_STACK, "stack"), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG, "stack", true), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_INSIDER, "stack", true, true),
    ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_EVIDENCE, "stack", true, false, true), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_EVIDENCE_INSIDER, "stack", true, true, true),
  ];
  const keys = new Set<string>();
  for (const p of placeStorylines(stories, company).placed.filter((x) => EVIDENCE_IDS.includes(x.storyline.id))) {
    for (const r of p.rows.get("wazuh_events") ?? []) {
      const e = (JSON.parse(String(r.data_json)) as { win?: { eventdata?: Record<string, string> } }).win?.eventdata;
      if (e?.image?.endsWith("scriptrun.exe")) keys.add(`${Date.parse(String(r.event_timestamp))}|${r.agent_name}|${accountOf(e.user ?? "")}`);
    }
  }
  return keys;
}
export function scriptRuns(b: SynthBuild, story: Set<string>): Run[] {
  return query(b, "SELECT event_timestamp, agent_name, data_json FROM wazuh_events WHERE data_json LIKE '%scriptrun.exe%' AND data_json LIKE '%\"commandLine\"%'").flatMap((r) => {
    const e = (JSON.parse(String(r.data_json)) as { win?: { eventdata?: Record<string, string> } }).win?.eventdata;
    if (e?.image === undefined || !e.image.endsWith("scriptrun.exe")) return [];
    const ts = Date.parse(String(r.event_timestamp)), user = accountOf(e.user ?? "");
    return [{ ts, host: String(r.agent_name), user, story: story.has(`${ts}|${r.agent_name}|${user}`) }];
  });
}
export function successfulRdpLogons(b: SynthBuild): Logon[] {
  return query(b, "SELECT event_timestamp, agent_name, data_json FROM wazuh_events WHERE data_json LIKE '%\"logonType\":\"10\"%'").flatMap((r) => {
    const e = (JSON.parse(String(r.data_json)) as { win?: { system?: { eventID?: string }; eventdata?: Record<string, string> } }).win;
    if (e?.eventdata === undefined || e.eventdata.logonType !== "10" || (e.system?.eventID !== undefined && e.system.eventID !== "4624")) return [];
    return [{ ts: Date.parse(String(r.event_timestamp)), host: String(r.agent_name), user: accountOf(String(e.eventdata.targetUserName)) }];
  });
}

const MIN = 60_000, HOUR = 3_600_000;
export const LAG_BUCKETS = ["none", "<5m", "5-15m", "15-30m", "30-60m", "1-6h", ">6h"] as const;
/** The lag since the latest successful remote desktop logon on the same host and account, as a bucket ("none" when there is none within 24 hours). */
export function lagBucket(run: Run, logons: Logon[]): string {
  let best = Number.POSITIVE_INFINITY;
  for (const l of logons) if (l.host === run.host && l.user === run.user && l.ts <= run.ts && run.ts - l.ts <= 24 * HOUR) best = Math.min(best, run.ts - l.ts);
  if (best === Number.POSITIVE_INFINITY) return "none";
  return best < 5 * MIN ? "<5m" : best < 15 * MIN ? "5-15m" : best < 30 * MIN ? "15-30m" : best < HOUR ? "30-60m" : best < 6 * HOUR ? "1-6h" : ">6h";
}
export const floorOk = (n: number, total: number): boolean => n >= FLOOR_ROWS || n >= FLOOR_SHARE * total;
/** The buckets the storyline rows occupy that the background rows do not occupy at the floor, with their counts. */
export function uncovered(story: string[], background: string[]): string[] {
  const out: string[] = [];
  for (const v of new Set(story)) { const n = background.filter((x) => x === v).length; if (!floorOk(n, background.length)) out.push(`${v} (${n} of ${background.length} background)`); }
  return out.sort();
}
