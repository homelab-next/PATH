// SPDX-License-Identifier: Apache-2.0
// Slice 24 review fix: the PROCESS tells. A storyline's process create (Sysmon event 1) must not carry a value the background never shows: for every distinct image,
// parent image, command-line TEMPLATE (hostnames, addresses and the encoded payload after -e stripped), user kind, and the image + parent + user kind tuple that an evidence
// storyline plants, the same value occurs in the background's process creates at least the floor (FLOOR_ROWS rows or FLOOR_SHARE of them). Over the BUILT lake: the
// background's count is the lake's rows of the value less the placed storylines' own.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../../src/synth/build";
import { makeCompany, type Company } from "../../../src/synth/company";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK, SYNTH_STORYLINES_STACK_ORG, SYNTH_STORYLINES_STACK_ORG_EVIDENCE, SYNTH_STORYLINES_STACK_ORG_EVIDENCE_INSIDER, SYNTH_STORYLINES_STACK_ORG_INSIDER } from "../../../src/synth/paths";
import { loadStorylines, placeStorylines } from "../../../src/synth/storyline";
import type { Row } from "../../../src/synth/tables";
import { FLOOR_ROWS, FLOOR_SHARE } from "../../helpers/evidence-tells";
import { floorOk, scriptRuns, storyRunKeys, uncovered, type Run } from "../../helpers/scriptruns";

const IDS = ["admin-maintenance", "cybercrime-borrowed", "cybercrime-intrusion"];
const PT: SynthParams = { ...TINY_PARAMS, days: 30, users: 200, hosts: 150, sites: 3, volume: 0.25, layout: "stack", org: true, insider: true, evidence: true };

let base = "";
let build: SynthBuild;
let company: Company;
let placedRows: Row[] = [];
const q = (b: SynthBuild, sql: string): Row[] => { const db = new Database(b.lake, { readonly: true }); try { return db.query(sql).all() as Row[]; } finally { db.close(); } };

interface Proc { image: string; parent: string; cmd: string; user: string; story: string }
/** The command line with what varies stripped: the encoded payload, host names, addresses, numbers. */
export const template = (cmd: string, hosts: string[]): string => {
  let t = cmd.replace(/( -(?:e|ec|enc|encodedcommand) )\S+/i, "$1<payload>");
  for (const h of hosts) t = t.split(h).join("<host>");
  return t.replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "<ip>").replace(/[0-9]+/g, "9");
};
const userKind = (user: string): string => {
  const account = user.includes("\\") ? user.split("\\").pop()! : user;
  if (/SYSTEM$/i.test(account)) return "system";
  return company.users.find((u) => u.account === account)?.role ?? "other";
};
const procOf = (r: Row, story: string): Proc | null => {
  const e = (JSON.parse(String(r.data_json)) as { win?: { eventdata?: Record<string, string> } }).win?.eventdata;
  if (e?.commandLine === undefined || e.image === undefined) return null;
  const hosts = company.hosts.map((h) => h.name);
  return { image: e.image, parent: e.parentImage ?? "", cmd: template(e.commandLine, hosts), user: userKind(e.user ?? ""), story };
};
const features = (p: Proc): string[] => [`image|${p.image}`, `parent|${p.parent}`, `cmd|${p.cmd}`, `user|${p.user}`, `tuple|${p.image}|${p.parent}|${p.user}`];

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-evidence-proc-"));
  company = makeCompany(PT);
  const stories = [
    ...loadStorylines(SYNTH_STORYLINES_STACK, "stack"), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG, "stack", true),
    ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_INSIDER, "stack", true, true),
    ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_EVIDENCE, "stack", true, false, true), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG_EVIDENCE_INSIDER, "stack", true, true, true),
  ];
  // every placed storyline's rows are planted, the older stack ones' too: the background is what is left of the lake
  const placed = placeStorylines(stories, company).placed;
  placedRows = placed.flatMap((p) => (p.rows.get("wazuh_events") ?? []).map((r) => ({ ...r, __story: p.storyline.id })));
  build = buildSynth(join(base, "ev"), PT);
}, 280_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

test("every process value an evidence storyline plants occurs in the background's process creates at least the floor", () => {
  const all = placedRows.flatMap((r) => { const p = procOf(r, String(r.__story)); return p === null ? [] : [p]; });
  const planted = all.filter((p) => IDS.includes(p.story));
  expect(planted.length).toBeGreaterThanOrEqual(9);
  const lake = q(build, "SELECT data_json FROM wazuh_events WHERE data_json LIKE '%\"commandLine\"%'").flatMap((r) => { const p = procOf(r, ""); return p === null ? [] : [p]; });
  const count = new Map<string, number>();
  for (const p of lake) for (const f of features(p)) count.set(f, (count.get(f) ?? 0) + 1);
  const own = new Map<string, number>(), who = new Map<string, Set<string>>(), allCount = new Map<string, number>();
  for (const p of all) for (const f of features(p)) allCount.set(f, (allCount.get(f) ?? 0) + 1);
  for (const p of planted) for (const f of features(p)) { own.set(f, (own.get(f) ?? 0) + 1); who.set(f, (who.get(f) ?? new Set()).add(p.story)); }
  const total = lake.length - all.length;
  expect(total).toBeGreaterThan(100);
  const tells: string[] = [];
  for (const f of own.keys()) {
    const bg = Math.max(0, (count.get(f) ?? 0) - (allCount.get(f) ?? 0));
    if (bg >= FLOOR_ROWS || bg >= FLOOR_SHARE * total) continue;
    tells.push(`${f} (${bg} of ${total} background; ${[...who.get(f)!].sort().join(", ")})`);
  }
  expect(tells).toEqual([]);
});

// the script runs' own distributions: where, by whom, when and in what bursts (the aggregate value floors above cannot see a host or a day)
const HOUR = 3_600_000;
const kindOf = (c: Company, user: string): string => (/SYSTEM$/i.test(user) ? "system" : c.users.find((u) => u.account === user)?.role ?? "other");
/** A burst: the runs of one host less than two hours apart, in time order (the queue's item of the encoded-command rule). */
const bursts = (runs: Run[]): Run[][] => {
  const out: Run[][] = [];
  for (const r of [...runs].sort((a, b) => (a.host < b.host ? -1 : a.host > b.host ? 1 : a.ts - b.ts))) {
    const last = out[out.length - 1];
    if (last !== undefined && last[0]!.host === r.host && r.ts - last[last.length - 1]!.ts < 2 * HOUR) last.push(r);
    else out.push([r]);
  }
  return out;
};

test("the script runs of the storylines match the background's on host, account kind, hour, weekday and queue item", () => {
  const runs = scriptRuns(build, storyRunKeys(makeCompany(PT)));
  const story = runs.filter((x) => x.story), back = runs.filter((x) => !x.story);
  expect(story.length).toBe(9);
  expect(back.length).toBeGreaterThanOrEqual(30);
  const tells: string[] = [];
  const add = (what: string, s: string[], b: string[]): void => { for (const t of uncovered(s, b)) tells.push(`${what}=${t}`); };
  add("kind", story.map((x) => kindOf(company, x.user)), back.map((x) => kindOf(company, x.user)));
  add("hour", story.map((x) => String(Math.floor(new Date(x.ts).getUTCHours() / 6))), back.map((x) => String(Math.floor(new Date(x.ts).getUTCHours() / 6))));
  add("weekday", story.map((x) => String(new Date(x.ts).getUTCDay() === 0 || new Date(x.ts).getUTCDay() === 6)), back.map((x) => String(new Date(x.ts).getUTCDay() === 0 || new Date(x.ts).getUTCDay() === 6)));
  add("day", story.map((x) => String(new Date(x.ts).getUTCDay())), back.map((x) => String(new Date(x.ts).getUTCDay())));
  // per host: a storyline host holds no more runs than the background's busiest host, and the background's hosts are not all single-run hosts
  const perHost = (xs: Run[]): Map<string, number> => { const m = new Map<string, number>(); for (const x of xs) m.set(x.host, (m.get(x.host) ?? 0) + 1); return m; };
  const bh = perHost(back), sh = perHost(runs);
  const top = Math.max(...bh.values());
  for (const h of perHost(story).keys()) if ((sh.get(h) ?? 0) > top) tells.push(`host ${h} holds ${sh.get(h)} runs, the background's busiest host ${top}`);
  // the queue's items (bursts): the storylines' sizes and the accounts they run as occur in the background's items too
  const bb = bursts(back), sb = bursts(story);
  const sizes = (xs: Run[][]): string[] => xs.map((x) => String(x.length));
  add("item size", sizes(sb), sizes(bb));
  const perEntity = (xs: Run[][], key: (x: Run) => string): Map<string, number> => { const m = new Map<string, number>(); for (const x of xs) m.set(key(x[0]!), (m.get(key(x[0]!)) ?? 0) + 1); return m; };
  const byAccount = perEntity(bb, (x) => x.user), byHost = perEntity(bb, (x) => x.host);
  const accounts = [...byAccount.values()], hosts = [...byHost.values()];
  expect(Math.max(...accounts)).toBeGreaterThanOrEqual(2);
  for (const x of sb) {
    if (!floorOk(byAccount.get(x[0]!.user) ?? 0, bb.length) && (byAccount.get(x[0]!.user) ?? 0) + 1 > Math.max(...accounts)) tells.push(`items of account ${x[0]!.user} exceed the background's range`);
    if ((byHost.get(x[0]!.host) ?? 0) + 1 > Math.max(...hosts) + 1) tells.push(`items of host ${x[0]!.host} exceed the background's range`);
  }
  expect(tells).toEqual([]);
});
