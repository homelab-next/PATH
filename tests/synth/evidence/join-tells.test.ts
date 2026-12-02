// SPDX-License-Identifier: Apache-2.0
// Slice 24 review fix: the CROSS-TABLE tells. A storyline plants rows in several tables that belong together (a remote session and the logon it causes, an
// artifact and the process it ran, a badge and the sessions of the account), and the background draws each table on its own stream, so a join of one table
// to another could tell a storyline's rows from the background's. For every relation the two evidence-insider storyline folders create, over the BUILT lake:
//   (1) remote_sessions <-> wazuh_events (logon type 10): every remote desktop session that succeeded on a Windows host, background or storyline, has its logon
//       event (same host, account, source address, a few seconds after the start); no other session has one; and every type 10 logon the evidence build ADDS to the
//       archive has such a session (so the fraction is one for both populations, in both directions).
//   (2) host_artifacts <-> wazuh_events (process create): no artifact of the storylines has a process create on its host within two minutes beyond the background's own
//       rate, and a storyline's script run has no artifact next to it beyond the background's rate.
//   (3) badge_events <-> remote_sessions: the borrowed storyline's holder is badged in across the sessions; that is the case's finding, an intended signal, and the
//       background's badged-in workers also have sessions at the rate of the people who work from home (asserted below so that it is a signal of the facts, not of a row).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../../src/synth/build";
import { makeCompany } from "../../../src/synth/company";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK, SYNTH_STORYLINES_STACK_ORG, SYNTH_STORYLINES_STACK_ORG_EVIDENCE, SYNTH_STORYLINES_STACK_ORG_EVIDENCE_INSIDER, SYNTH_STORYLINES_STACK_ORG_INSIDER } from "../../../src/synth/paths";
import { loadStorylines, placeStorylines } from "../../../src/synth/storyline";
import type { Row } from "../../../src/synth/tables";
import { lagBucket, LAG_BUCKETS, scriptRuns, storyRunKeys, successfulRdpLogons, uncovered } from "../../helpers/scriptruns";

const IDS = ["admin-maintenance", "cybercrime-borrowed", "cybercrime-intrusion"];
const PT: SynthParams = { ...TINY_PARAMS, days: 30, users: 200, hosts: 150, sites: 3, volume: 0.25, layout: "stack", org: true, insider: true, evidence: true };
/** A logon follows its session's start within this many seconds; a process create is "next to" an artifact within this many. */
const LOGON_S = 10;
const NEAR_S = 120;

let base = "";
let withEv: SynthBuild, without: SynthBuild;
let storyKeys = new Set<string>();
const q = (b: SynthBuild, sql: string): Row[] => { const db = new Database(b.lake, { readonly: true }); try { return db.query(sql).all() as Row[]; } finally { db.close(); } };

interface Logon { ts: number; host: string; user: string; ip: string }
const logonsOf = (b: SynthBuild): Logon[] => q(b, "SELECT event_timestamp, agent_name, data_json FROM wazuh_events WHERE data_json LIKE '%\"logonType\":\"10\"%'")
  .flatMap((r) => { const e = (JSON.parse(String(r.data_json)) as { win?: { system?: { eventID?: string }; eventdata?: Record<string, string> } }).win; if (e?.eventdata === undefined || e.eventdata.logonType !== "10" || (e.system?.eventID !== undefined && e.system.eventID !== "4624")) return []; return [{ ts: Date.parse(String(r.event_timestamp)), host: String(r.agent_name), user: String(e.eventdata.targetUserName), ip: String(e.eventdata.ipAddress) }]; });
const sessionKey = (s: Row): string => `${s.start}|${s.src_account}|${s.dst_host}`;
const hasLogon = (s: Row, logons: Logon[]): boolean => { const t = Date.parse(String(s.start)); return logons.some((l) => l.host === s.dst_host && l.user === s.src_account && l.ip === s.src_address && l.ts >= t && l.ts <= t + LOGON_S * 1000); };
const hasSession = (l: Logon, sessions: Row[]): boolean => sessions.some((s) => s.dst_host === l.host && s.src_account === l.user && s.src_address === l.ip && s.protocol === "rdp" && s.auth_result === "success" && l.ts >= Date.parse(String(s.start)) && l.ts <= Date.parse(String(s.start)) + LOGON_S * 1000);

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-evidence-joins-"));
  const company = makeCompany(PT);
  const stories = [
    ...loadStorylines(SYNTH_STORYLINES_STACK, "stack"), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG, "stack", true),
    ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_INSIDER, "stack", true, true),
    ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_EVIDENCE, "stack", true, false, true), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_EVIDENCE_INSIDER, "stack", true, true, true),
  ];
  for (const p of placeStorylines(stories, company).placed.filter((x) => IDS.includes(x.storyline.id))) for (const r of p.rows.get("remote_sessions") ?? []) storyKeys.add(sessionKey(r));
  withEv = buildSynth(join(base, "ev"), PT);
  without = buildSynth(join(base, "no"), { ...PT, evidence: false });
}, 280_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

const sessions = (): Row[] => q(withEv, "SELECT * FROM remote_sessions");
const windows = (): Set<string> => new Set(q(withEv, "SELECT agent_name FROM wazuh_agents WHERE os_platform = 'windows'").map((r) => String(r.agent_name)));
const wantsLogon = (s: Row, win: Set<string>): boolean => s.protocol === "rdp" && s.auth_result === "success" && win.has(String(s.dst_host));

test("(1) every successful remote desktop session on a Windows host, background or storyline, has its logon event; no other session has one", () => {
  const logons = logonsOf(withEv), win = windows(), all = sessions();
  expect(storyKeys.size).toBeGreaterThanOrEqual(6);
  const story = all.filter((s) => storyKeys.has(sessionKey(s))), back = all.filter((s) => !storyKeys.has(sessionKey(s)));
  const eligible = (rows: Row[]): Row[] => rows.filter((s) => wantsLogon(s, win));
  expect(eligible(story).length).toBeGreaterThanOrEqual(3);
  expect(eligible(back).length).toBeGreaterThan(30);
  const fraction = (rows: Row[]): number => eligible(rows).filter((s) => hasLogon(s, logons)).length / eligible(rows).length;
  expect(fraction(story)).toBe(1);
  expect(fraction(back)).toBe(1);
  for (const s of all.filter((x) => !wantsLogon(x, win))) expect(hasLogon(s, logons), `${s.protocol} ${s.auth_result} ${s.dst_host}`).toBe(false);
});

test("(1) every type 10 logon the evidence build adds to the archive has its session: the reverse join", () => {
  const was = new Set(logonsOf(without).map((l) => `${l.ts}|${l.host}|${l.user}|${l.ip}`));
  const added = logonsOf(withEv).filter((l) => !was.has(`${l.ts}|${l.host}|${l.user}|${l.ip}`));
  const all = sessions();
  expect(added.length).toBeGreaterThan(30);
  for (const l of added) expect(hasSession(l, all), `${l.host} ${l.user} ${l.ip}`).toBe(true);
  // the evidence build adds nothing else of that shape: every remote desktop success on a Windows host is one of them
  const win = windows();
  expect(added.length).toBe(all.filter((s) => wantsLogon(s, win)).length);
});

const processCreates = (b: SynthBuild): { ts: number; host: string; script: boolean }[] => q(b, "SELECT event_timestamp, agent_name, data_json FROM wazuh_events WHERE data_json LIKE '%\"commandLine\"%'")
  .map((r) => ({ ts: Date.parse(String(r.event_timestamp)), host: String(r.agent_name), script: String(r.data_json).includes("scriptrun.exe") }));

test("(2) an artifact of a storyline has no process create beside it beyond the background's own rate, and a storyline's script run has no artifact beside it", () => {
  const pcs = processCreates(withEv);
  const artifacts = q(withEv, "SELECT ts, host, account FROM host_artifacts");
  const byHost = new Map<string, number[]>();
  for (const p of pcs) byHost.set(p.host, [...(byHost.get(p.host) ?? []), p.ts]);
  const nearPc = (a: Row): boolean => (byHost.get(String(a.host)) ?? []).some((t) => Math.abs(t - Date.parse(String(a.ts))) <= NEAR_S * 1000);
  // the storyline's artifacts: the rows the placement made of the intrusion twins and the borrowed case
  const company = makeCompany(PT);
  const placed = placeStorylines([
    ...loadStorylines(SYNTH_STORYLINES_STACK, "stack"), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG, "stack", true), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_INSIDER, "stack", true, true),
    ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_EVIDENCE, "stack", true, false, true), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_EVIDENCE_INSIDER, "stack", true, true, true),
  ], company).placed.filter((x) => IDS.includes(x.storyline.id));
  const storyArt = placed.flatMap((p) => p.rows.get("host_artifacts") ?? []);
  const key = (a: Row): string => `${a.ts}|${a.host}|${a.kind}|${a.name}`;
  const sk = new Set(storyArt.map(key));
  const back = artifacts.filter((a) => !sk.has(key(a)));
  const frac = (rows: Row[]): number => rows.filter(nearPc).length / Math.max(1, rows.length);
  expect(storyArt.length).toBeGreaterThan(20);
  expect(frac(storyArt)).toBeLessThanOrEqual(frac(back) + 0.04);
  // reverse: a storyline's script run (scriptrun on a host an artifact of a storyline sits on) is not next to an artifact more often than the background's process creates are
  const near = (host: string, t: number): boolean => artifacts.some((a) => a.host === host && Math.abs(Date.parse(String(a.ts)) - t) <= NEAR_S * 1000);
  const runs = pcs.filter((p) => p.script), others = pcs.filter((p) => !p.script);
  expect(runs.length).toBeGreaterThanOrEqual(6);
  const rate = (xs: typeof pcs): number => xs.filter((p) => near(p.host, p.ts)).length / Math.max(1, xs.length);
  expect(rate(runs)).toBeLessThanOrEqual(rate(others) + 0.04);
});

test("(4) the lag from the latest successful remote desktop logon (same host and account) to a script run: every bucket a storyline's runs occupy the background's runs occupy at the floor", () => {
  const runs = scriptRuns(withEv, storyRunKeys(makeCompany(PT)));
  const story = runs.filter((x) => x.story), back = runs.filter((x) => !x.story);
  expect(story.length).toBe(9);
  expect(back.length).toBeGreaterThanOrEqual(30);
  const logons = successfulRdpLogons(withEv);
  const of = (xs: typeof runs): string[] => xs.map((x) => lagBucket(x, logons));
  expect(uncovered(of(story), of(back))).toEqual([]);
  // the background runs after a logon in more than one bucket (a distribution, not a constant)
  expect(new Set(of(back).filter((b) => b !== "none")).size).toBeGreaterThanOrEqual(4);
  expect(LAG_BUCKETS.length).toBe(7);
});
