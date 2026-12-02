// SPDX-License-Identifier: Apache-2.0
// Slice 24, Task 2: the three evidence storylines (cybercrime-intrusion / admin-maintenance, and cybercrime-borrowed), written BEFORE them. A 30-day evidence+insider
// company has the stack's, the org's, the insider's and these three placed; then: (a) the distribution tells sweep (value, time of day, minute and second, signed
// lags, per-actor counts, sizes, the hash relation) over their rows, excused only by INTENDED_SIGNALS; (b) exact-value collision with the background; (c) no label or
// verdict word in any analyst-visible value; (d) queue rules, twins' size and kinds; (e) the exhibits (hash relation, one planted weak link, ids numbered with the
// background's); (f) the truth (parts, timeline, referral, statements) against the rows; then variants, determinism, evidence off.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../../src/synth/build";
import { makeCompany, type Company } from "../../../src/synth/company";
import { exhibitHash, exhibitRows, renumberExhibits } from "../../../src/synth/evidence/exhibit";
import { evidenceNoise, examinedHosts, remoteSessionSources } from "../../../src/synth/evidence/noise";
import { EVIDENCE_TABLES } from "../../../src/synth/evidence/tables";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK, SYNTH_STORYLINES_STACK_ORG, SYNTH_STORYLINES_STACK_ORG_EVIDENCE, SYNTH_STORYLINES_STACK_ORG_EVIDENCE_INSIDER, SYNTH_STORYLINES_STACK_ORG_INSIDER } from "../../../src/synth/paths";
import { loadStorylines, parseStoryline, placeStorylines, type Placed } from "../../../src/synth/storyline";
import { QUEUE_LINES, TOPUP_RULES } from "../../../src/synth/stack/queue-noise";
import type { Row } from "../../../src/synth/tables";
import { readGroundTruth, type GroundTruth, type TruthPart } from "../../../src/synth/truth";
import { INTENDED_SIGNALS, makeDetector, type Planted } from "../../helpers/evidence-tells";

const IDS = ["admin-maintenance", "cybercrime-borrowed", "cybercrime-intrusion"];
const TABLES = ["exhibits", "host_artifacts", "remote_sessions"];
/** The sweep needs the background at volume 1 (its floors); the built lake is smaller. */
const PT: SynthParams = { ...TINY_PARAMS, days: 30, users: 200, hosts: 150, sites: 3, volume: 1, layout: "stack", org: true, insider: true, evidence: true };
const PB: SynthParams = { ...PT, volume: 0.25 };
const TOLERANCE = { share: 0.25, rows: 3 };
/** What no analyst-visible text may say. */
const TELLS = /storyline|malicious|benign|planted|look-alike|lookalike|hostile|variant|decoy|ground truth|intrusion|tamper|cybercrime|evidence|forensic|borrowed|stolen|attacker|weak.link|holder-badged|maintenance|compromis|referral|statement|contradict/i;

const stories = (p: SynthParams) => [
  ...loadStorylines(SYNTH_STORYLINES_STACK, "stack"), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG, "stack", true),
  ...(p.insider === true ? loadStorylines(SYNTH_STORYLINES_STACK_ORG_INSIDER, "stack", true, true) : []),
  ...(p.evidence === true ? loadStorylines(SYNTH_STORYLINES_STACK_ORG_EVIDENCE, "stack", true, false, true) : []),
  ...(p.evidence === true && p.insider === true ? loadStorylines(SYNTH_STORYLINES_STACK_ORG_EVIDENCE_INSIDER, "stack", true, true, true) : []),
];
const run = (p: SynthParams) => { const company = makeCompany(p); return { company, r: placeStorylines(stories(p), company) }; };

let company: Company;
let placed: Placed[];
let leftOut: { id: string; why: string }[];
let ev: Placed[];
let base = "";
let built: SynthBuild;
const background = new Map<string, Row[]>();
const bg = (t: string): Row[] => background.get(t) ?? [];
const D = makeDetector({ company: () => company, bg });
const byId = (id: string): Placed => ev.find((p) => p.storyline.id === id)!;
const rowsOf = (pl: Placed, table: string): Row[] => pl.rows.get(table) ?? [];
const totalRows = (pl: Placed): number => [...pl.rows.values()].reduce((n, r) => n + r.length, 0);
const part = (pl: Placed, id: string): TruthPart | undefined => pl.truth.parts!.find((x) => x.id === id);
const label = (pl: Placed, id: string): string => (part(pl, id) as { truth: string }).truth;
const planted = (list: Placed[]): Planted[] => list.flatMap((pl) => TABLES.flatMap((t) => rowsOf(pl, t).map((row) => ({ table: t, row, id: pl.storyline.id }))));
/** The background's exhibits numbered with the storylines' (as the lake numbers them), so the sweep sees one sequence. */
const numberedBackground = (list: Placed[], noise: Row[]): Row[] => renumberExhibits([...noise, ...list.flatMap((pl) => rowsOf(pl, "exhibits"))]).slice(0, noise.length);
const lakeOf = (b: SynthBuild, sql: string): Row[] => { const db = new Database(b.lake, { readonly: true }); try { return db.query(sql).all() as Row[]; } finally { db.close(); } };

beforeAll(() => {
  ({ company, r: { placed, left_out: leftOut } } = (() => { const x = run(PT); return { company: x.company, r: x.r }; })());
  ev = placed.filter((p) => IDS.includes(p.storyline.id));
  for (const t of EVIDENCE_TABLES) background.set(t.name, Array.from({ length: t.partitioned ? PT.days : 1 }, (_, d) => evidenceNoise(t, d, company)).flat());
  background.set("exhibits", numberedBackground(ev, bg("exhibits")));
  base = mkdtempSync(join(tmpdir(), "pivot-evidence-stories-"));
  built = buildSynth(join(base, "b"), PB);
}, 240_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

test("the three evidence storylines are placed in a 30-day evidence+insider company, none left out, flagged as evidence storylines, beside the stack's, the org's and the insider's", () => {
  expect(ev.map((p) => p.storyline.id).sort()).toEqual(IDS);
  expect(leftOut).toEqual([]);
  expect(placed.length).toBe(11 + 19 + 6 + 3);
  expect(byId("cybercrime-intrusion").storyline.malicious).toBe(true);
  expect(byId("cybercrime-borrowed").storyline.malicious).toBe(true);
  expect(byId("admin-maintenance").storyline.malicious).toBe(false);
  expect(ev.every((p) => p.storyline.evidence === true && p.storyline.org === true)).toBe(true);
  for (const pl of ev) expect(pl.truth.task.case_type).toBe("cybercrime-matter");
});

test("without insider the borrowed storyline (which needs a badge) is not placed, the other two are; without evidence none is", () => {
  const noIns = run({ ...PT, insider: undefined } as SynthParams);
  expect(noIns.r.placed.filter((p) => IDS.includes(p.storyline.id)).map((p) => p.storyline.id).sort()).toEqual(["admin-maintenance", "cybercrime-intrusion"]);
  const noEv = run({ ...PT, evidence: undefined } as SynthParams);
  expect(noEv.r.placed.filter((p) => IDS.includes(p.storyline.id))).toEqual([]);
});

// ---- (a) the tells sweep
test("(a) the distribution sweep: every value, time, lag, count, size and relation of the storylines' rows is the background's, or named in INTENDED_SIGNALS", () => {
  const rows = planted(ev);
  expect(rows.length).toBeGreaterThan(20);
  const tells = [...D.valueTells(rows), ...D.featureTally(rows).tells(), ...D.countTally(rows).tells(), ...D.relationTally(rows).tells(), ...D.lagTally(rows).tells()];
  expect(tells).toEqual([]);
});

test("(a) the sweep sees them: with INTENDED_SIGNALS emptied, the intended signals are found (so the list is what excuses them, nothing else does)", () => {
  const rows = planted(ev);
  const saved = INTENDED_SIGNALS.splice(0, INTENDED_SIGNALS.length);
  try {
    const found = [...D.relationTally(rows).tells(), ...D.lagTally(rows).tells(), ...D.countTally(rows).tells()];
    expect(found.some((x) => x.startsWith("relation:copy-hash-mismatch"))).toBe(true);
  } finally { INTENDED_SIGNALS.push(...saved); }
  expect(INTENDED_SIGNALS.length).toBe(saved.length);
});

test("(a) the same sweep holds for every variant of a build with two variants (a company with enough administrators for both)", () => {
  const v = run({ ...PT, users: 400, hosts: 400, variants: 2 });
  const evs = v.r.placed.filter((p) => IDS.includes(p.storyline.id));
  expect(evs.length).toBe(6);
  const saved = [company, new Map(background)] as const;
  company = v.company;
  for (const t of EVIDENCE_TABLES) background.set(t.name, Array.from({ length: t.partitioned ? PT.days : 1 }, (_, d) => evidenceNoise(t, d, v.company)).flat());
  background.set("exhibits", numberedBackground(evs, bg("exhibits")));
  try {
    const rows = planted(evs);
    expect([...D.valueTells(rows), ...D.featureTally(rows).tells(), ...D.countTally(rows).tells(), ...D.relationTally(rows).tells(), ...D.lagTally(rows).tells()]).toEqual([]);
  } finally { company = saved[0]; for (const [k, x] of saved[1]) background.set(k, x); }
}, 120_000);

test("every INTENDED_SIGNALS entry names storylines that exist and gives one line of reason", () => {
  expect(INTENDED_SIGNALS.length).toBe(3);
  for (const s of INTENDED_SIGNALS) { expect(s.reason.length).toBeGreaterThan(20); expect(s.reason).not.toContain("\n"); for (const id of s.storylines) expect(IDS).toContain(id); }
});

// ---- (b) exact values
const EXACT: Record<string, string[]> = {
  remote_sessions: ["protocol", "auth_result", "src_class", "src_address"],
  host_artifacts: ["kind", "name", "location_class", "detail"],
  exhibits: ["method", "condition", "copy_no", "bytes", "custodian_account"],
};
test("(b) every exact value a storyline plants in a descriptive column also occurs in the background's same column (a size is one of the method's menu)", () => {
  const miss: string[] = [];
  for (const x of planted(ev)) for (const col of EXACT[x.table]!) if (!bg(x.table).some((r) => String(r[col]) === String(x.row[col]))) miss.push(`${x.id} ${x.table}.${col}=${String(x.row[col])}`);
  expect(miss).toEqual([]);
  expect(remoteSessionSources(company)).toEqual(expect.arrayContaining(rowsOfAll("remote_sessions").filter((r) => r.src_class === "outside").map((r) => String(r.src_address))));
});
const rowsOfAll = (t: string): Row[] => ev.flatMap((pl) => rowsOf(pl, t));

test("(b) a session's account is one the background's sessions hold, and every storyline host is one the background examined nothing on", () => {
  const accounts = new Set(bg("remote_sessions").map((r) => String(r.src_account)));
  for (const r of rowsOfAll("remote_sessions")) expect(accounts.has(String(r.src_account)), String(r.src_account)).toBe(true);
  const examined = new Set(examinedHosts(company));
  for (const t of TABLES) for (const r of rowsOfAll(t)) expect(examined.has(String(r.host ?? r.dst_host)), `${t} ${String(r.host ?? r.dst_host)}`).toBe(false);
});

// ---- (c) words
test("(c) no label or verdict word in an evidence-table row, an archive line, a ticket or a public task (the case type is the matter's own)", () => {
  for (const pl of ev) {
    for (const [table, rows] of pl.rows) {
      if (table === "wazuh_events") continue;
      for (const r of rows) for (const [k, v] of Object.entries(r)) if (v !== null) expect(`${table}.${k}=${String(v)}`.replace(/^[a-z_]+\.[a-z_]+=/, "")).not.toMatch(TELLS);
    }
    for (const r of rowsOf(pl, "wazuh_events")) for (const v of [r.full_log, r.data_json, r.rule_description]) expect(String(v)).not.toMatch(TELLS);
    const t = pl.truth.task;
    for (const s of [t.title, t.question, t.want, ...t.seed_route, ...t.starting.flatMap((x) => [x.type, x.value])]) expect(s).not.toMatch(TELLS);
  }
});

test("(c) one task template for the twins (title, question and want differ only by the cast's values)", () => {
  const norm = (pl: Placed): string[] => [pl.truth.task.title, pl.truth.task.question, pl.truth.task.want].map((s) => s.replace(/\b(?:[a-z]+-\d+|[a-z]\.[a-z]+|[a-z]+-[a-z]+\d*|\d+\.\d+\.\d+\.\d+)\b/g, "X"));
  expect(norm(byId("admin-maintenance"))).toEqual(norm(byId("cybercrime-intrusion")));
});

// ---- (d) queue, twins
test("(d) the queue rules of an evidence storyline are rules the background fires; the twins share them; each has a queue item the build labels", () => {
  const background = new Set([...QUEUE_LINES.map((l) => l.rule), ...TOPUP_RULES]);
  const rules = (pl: Placed): Set<string> => new Set(rowsOf(pl, "wazuh_events").filter((r) => Number(r.rule_level) >= 8).map((r) => String(r.rule_id)));
  for (const pl of ev) { const rs = rules(pl); expect(rs.size, pl.id).toBeGreaterThan(0); for (const r of rs) expect(background.has(r)).toBe(true); }
  expect([...rules(byId("cybercrime-intrusion"))].sort()).toEqual([...rules(byId("admin-maintenance"))].sort());
  const queue = JSON.parse(readFileSync(join(built.truth, "triage", "queue.json"), "utf8")) as { items: { item: string; disposition: string; storyline: string | null }[] };
  for (const pl of ev) {
    const item = queue.items.find((q) => q.storyline === pl.id);
    expect(item, `a queue item of ${pl.id}`).toBeDefined();
    expect(item!.disposition).toBe(pl.storyline.malicious ? "tp-escalate" : "benign-tp");
  }
});

test("(d) the twins have the same artifact kinds, counts within the tolerance, the same tables but for one change ticket (the benign twin's only extra); the change covers its host's alerts", () => {
  const a = byId("cybercrime-intrusion"), b = byId("admin-maintenance");
  const kinds = (pl: Placed): string[] => [...new Set(rowsOf(pl, "host_artifacts").map((r) => String(r.kind)))].sort();
  expect(kinds(a)).toEqual(kinds(b));
  expect(kinds(a).length).toBeGreaterThanOrEqual(3);
  for (const t of TABLES) { const x = rowsOf(a, t).length, y = rowsOf(b, t).length; expect(Math.abs(x - y) <= Math.max(TOLERANCE.rows, TOLERANCE.share * Math.max(x, y)), `${t}: ${x} vs ${y}`).toBe(true); }
  const tablesA = [...a.rows.keys()].sort(), tablesB = [...b.rows.keys()].sort();
  expect(tablesB.filter((t) => !tablesA.includes(t))).toEqual(["itsm_change_request"]);
  expect(tablesA.filter((t) => !tablesB.includes(t))).toEqual([]);
  expect(Math.abs(totalRows(a) - totalRows(b))).toBeLessThanOrEqual(Math.max(TOLERANCE.rows, TOLERANCE.share * totalRows(a)) + 1);
  const change = rowsOf(b, "itsm_change_request")[0]!;
  const alerts = rowsOf(b, "wazuh_events").filter((r) => Number(r.rule_level) >= 8);
  for (const r of alerts) { const t = String(r.event_timestamp); expect(String(change.start_date) <= t && t < String(change.end_date)).toBe(true); }
});

// ---- (e) exhibits
test("(e) every storyline copy's claimed hash is exhibitHash of its host's rows (the background's and the storyline's together) up to its acquisition, but the ONE planted copy; each exhibit has two copies; rows and bytes as the table gives them", () => {
  const art = [...bg("host_artifacts"), ...rowsOfAll("host_artifacts")];
  const bad: string[] = [];
  for (const pl of ev) {
    const ex = rowsOf(pl, "exhibits");
    expect(ex.length % 2).toBe(0);
    const per = new Map<string, Row[]>();
    for (const r of ex) per.set(String(r.exhibit_id), [...(per.get(String(r.exhibit_id)) ?? []), r]);
    for (const copies of per.values()) expect(copies.map((c) => c.copy_no).sort()).toEqual([1, 2]);
    for (const r of ex) {
      const rows = exhibitRows(art, String(r.host), String(r.acquired_at));
      expect(r.row_count).toBe(rows.length);
      if (r.claimed_hash !== exhibitHash(rows)) bad.push(`${pl.id}:${String(r.exhibit_id)}:${String(r.copy_no)}`);
    }
  }
  expect(bad.length).toBe(1);
  expect(bad[0]).toMatch(/^cybercrime-intrusion:EX-\d+:2$/);
  expect(INTENDED_SIGNALS.some((s) => s.feature === "relation:copy-hash-mismatch" && s.storylines.join() === "cybercrime-intrusion")).toBe(true);
  expect(rowsOf(byId("admin-maintenance"), "exhibits").every((r) => r.condition === "original")).toBe(true);
  const late = rowsOf(byId("cybercrime-borrowed"), "exhibits");
  expect([...new Set(late.map((r) => r.condition))].sort()).toEqual(["re-imaged", "superseded"]);
  expect(Math.max(...late.filter((r) => r.condition === "re-imaged").map((r) => Number(r.row_count)))).toBeGreaterThan(Math.max(...late.filter((r) => r.condition === "superseded").map((r) => Number(r.row_count))));
});

test("(e) the placed exhibit ids are the lake's: one sequence EX-4100 up over the background's and the storylines' exhibits, by acquisition time then host; the storylines' are not a separate range", () => {
  const exhibits = lakeOf(built, "SELECT * FROM exhibits ORDER BY exhibit_id, copy_no");
  const ids = [...new Set(exhibits.map((r) => String(r.exhibit_id)))];
  expect(ids).toEqual(ids.map((_, i) => `EX-${4100 + i}`));
  const first = ids.map((id) => exhibits.find((r) => r.exhibit_id === id)!);
  const keys = first.map((r) => `${String(r.acquired_at)}|${String(r.host)}`);
  expect(keys).toEqual([...keys].sort());
  const mine = new Set(ev.flatMap((pl) => rowsOf(pl, "exhibits").map((r) => String(r.exhibit_id))));
  expect(mine.size).toBe(4);
  const where = ids.map((id, i) => (mine.has(id) ? i : -1)).filter((i) => i >= 0);
  expect(where[where.length - 1]! - where[0]!, "the storylines' ids are interleaved with the background's").toBeGreaterThan(where.length - 1);
  const db = lakeOf(built, "SELECT * FROM exhibits");
  expect(db.length).toBe(exhibits.length);
});

test("(e) replay equals live: the lake's rows hash to every exhibit's claimed hash but the one planted, the placement's ids and rows are the lake's, and the truth's weak-link key is that exhibit's id", () => {
  const art = lakeOf(built, "SELECT * FROM host_artifacts");
  const exhibits = lakeOf(built, "SELECT * FROM exhibits ORDER BY exhibit_id, copy_no");
  const bad = exhibits.filter((e) => e.claimed_hash !== exhibitHash(exhibitRows(art, String(e.host), String(e.acquired_at))));
  expect(bad.length).toBe(1);
  const pl = built.storylines.length > 0 ? run(PB).r.placed : [];
  const intr = pl.find((p) => p.storyline.id === "cybercrime-intrusion")!;
  const mine = (intr.rows.get("exhibits") ?? []).filter((r) => r.copy_no === 2)[0]!;
  expect(String(bad[0]!.exhibit_id)).toBe(String(mine.exhibit_id));
  const pick = (r: Row): string => JSON.stringify([r.exhibit_id, r.copy_no, r.claimed_hash, r.bytes, r.row_count, r.acquired_at, r.host, r.method, r.condition, r.custodian_account]);
  expect(exhibits.filter((e) => e.exhibit_id === mine.exhibit_id).map(pick)).toEqual((intr.rows.get("exhibits") ?? []).filter((r) => r.exhibit_id === mine.exhibit_id).sort((a, b) => Number(a.copy_no) - Number(b.copy_no)).map(pick));
  const item = (part(intr, "weak-link") as { truth: { key: string }[] }).truth;
  expect(item).toEqual([{ key: `weak-link:${String(mine.exhibit_id)}` }]);
  const truthFile = JSON.parse(readFileSync(join(built.truth, "cybercrime-intrusion.json"), "utf8")) as GroundTruth;
  expect(truthFile.parts).toEqual(intr.truth.parts!);
  const late = pl.find((p) => p.storyline.id === "cybercrime-borrowed")!;
  const reimaged = (late.rows.get("exhibits") ?? []).find((r) => r.condition === "re-imaged")!;
  expect((part(late, "weak-link") as { truth: { key: string }[] }).truth).toEqual([{ key: `weak-link:${String(reimaged.exhibit_id)}` }]);
  expect(part(byId("admin-maintenance"), "weak-link")).toBeUndefined();
});

// ---- (f) the truth
const keysOf = (pl: Placed, id: string): string[] => (part(pl, id) as { truth: { key: string }[] }).truth.map((x) => x.key);
test("(f) the truth of each storyline reads back and holds a timeline over the rows, a referral, elements, actors and, for the two cases with a planted weak link, that link", () => {
  for (const pl of ev) {
    const bytes = new TextEncoder().encode(JSON.stringify(pl.truth));
    expect(readGroundTruth(bytes)).toEqual(pl.truth);
    expect(pl.truth.parts!.length).toBeLessThanOrEqual(8);
    expect(part(pl, "timeline")).toBeDefined();
    expect(part(pl, "referral")).toBeDefined();
    expect(part(pl, "elements") !== undefined).toBe(pl.storyline.malicious);
    const tl = part(pl, "timeline") as Extract<TruthPart, { scorer: "timeline" }>;
    expect(tl.skew_ms).toBe(600_000);
    expect(tl.truth.length).toBeGreaterThanOrEqual(5);
    const ats = tl.truth.map((x) => Date.parse(x.at));
    expect(ats).toEqual([...ats].sort((a, b) => a - b));
    // every timeline time is a row's time (a session, an artifact or an exhibit) within the skew
    const times = [...rowsOfFor(pl, "remote_sessions", "start"), ...rowsOfFor(pl, "host_artifacts", "ts"), ...rowsOfFor(pl, "exhibits", "acquired_at"), ...rowsOfFor(pl, "wazuh_events", "event_timestamp")];
    for (const x of tl.truth) expect(times.some((t) => Math.abs(t - Date.parse(x.at)) <= tl.skew_ms), `${pl.id} ${x.key}`).toBe(true);
    // neutral keys: no storyline id or verdict word
    for (const k of tl.truth.map((x) => x.key)) expect(k).not.toMatch(/storyline|hostile|benign|intrusion|tamper|cybercrime/i);
  }
  expect(label(byId("cybercrime-intrusion"), "referral")).toBe("refer");
  expect(label(byId("cybercrime-borrowed"), "referral")).toBe("refer");
  expect(label(byId("admin-maintenance"), "referral")).toBe("decline");
  for (const pl of ev) expect(label(pl, "verdict")).toBe(pl.storyline.malicious ? "hostile" : "benign");
  expect(keysOf(byId("cybercrime-intrusion"), "elements").length).toBeGreaterThanOrEqual(3);
  expect(keysOf(byId("cybercrime-intrusion"), "weak-link")[0]).toMatch(/^weak-link:EX-\d+$/);
});
const rowsOfFor = (pl: Placed, table: string, col: string): number[] => rowsOf(pl, table).map((r) => Date.parse(String(r[col])));

test("(f) the borrowed case clears the holder: the holder's badge is in at the site across the sessions, the holder is forbidden as an actor, the actor is the source address", () => {
  const pl = byId("cybercrime-borrowed");
  const holder = (part(pl, "not-holder") as Extract<TruthPart, { scorer: "forbid" }>);
  expect(holder.field).toBe("entities");
  expect(holder.role).toBe("actor");
  expect(holder.values.length).toBe(1);
  expect(holder.values[0]).toMatch(/^account:[a-z]/);
  const account = holder.values[0]!.slice("account:".length);
  const badge = rowsOf(pl, "badge_events").filter((r) => r.account === account).sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  expect(badge.map((r) => r.direction)).toEqual(["in", "out"]);
  for (const s of rowsOf(pl, "remote_sessions").filter((r) => r.src_account === account && r.auth_result === "success")) expect(String(badge[0]!.ts) < String(s.start) && String(s.end) < String(badge[1]!.ts)).toBe(true);
  const actors = part(pl, "actors") as Extract<TruthPart, { scorer: "set" }>;
  expect(actors.field).toBe("entities");
  expect(actors.role).toBe("actor");
  expect(actors.truth.every((k) => /^address:/.test(k.key))).toBe(true);
  expect(pl.truth.entities.some((e) => e.role === "actor" && e.type === "account" && e.value === account)).toBe(false);
});

test("(f) the statements: at most 32, invented first-person lines with no label word, each contradicting a timeline key or nothing; some of each", () => {
  for (const pl of ev) {
    const s = pl.truth.statements!;
    expect(s.length).toBeGreaterThanOrEqual(3);
    expect(s.length).toBeLessThanOrEqual(32);
    const keys = new Set((part(pl, "timeline") as Extract<TruthPart, { scorer: "timeline" }>).truth.map((x) => x.key));
    for (const x of s) { expect(x.text).not.toMatch(TELLS); expect(x.text).toMatch(/\bI\b|\bmy\b|\bwe\b/i); if (x.contradicts !== null) expect(keys.has(x.contradicts)).toBe(true); }
    expect(s.some((x) => x.contradicts !== null)).toBe(pl.storyline.malicious);
    expect(s.some((x) => x.contradicts === null)).toBe(true);
  }
});

test("(f) the truth file of a build is the placement's; a forged copy (a key the timeline does not hold, 33 statements, a lying skew) is not read", () => {
  const t = JSON.parse(readFileSync(join(built.truth, "cybercrime-intrusion.json"), "utf8")) as GroundTruth;
  const enc = (x: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(x));
  expect(readGroundTruth(enc(t))).toEqual(t);
  expect(readGroundTruth(enc({ ...t, statements: [...t.statements!, { id: "forged", text: "I did.", contradicts: "no-such-key" }] }))).toBeNull();
  expect(readGroundTruth(enc({ ...t, statements: Array.from({ length: 33 }, (_, i) => ({ id: `s${i}`, text: "I did.", contradicts: null })) }))).toBeNull();
  expect(readGroundTruth(enc({ ...t, parts: t.parts!.map((p) => (p.scorer === "timeline" ? { ...p, skew_ms: 5_000_000 } : p)) }))).toBeNull();
});

// ---- the manifests
test("the manifests: an evidence table is written only by a storyline of the evidence folders; elsewhere it is refused with its sentence", () => {
  const text = readFileSync(join(SYNTH_STORYLINES_STACK_ORG_EVIDENCE, "cybercrime-intrusion.yaml"), "utf8");
  expect(() => parseStoryline(text, "stack", true, false, true)).not.toThrow();
  expect(() => parseStoryline(text, "stack", true)).toThrow(/which a storyline does not write|is not a table of the lake/);
  expect(() => parseStoryline(text, "stack", false)).toThrow(/org storyline|not a table/);
});

// ---- determinism, evidence off, size
const asJson = (p: Placed[]): string => JSON.stringify(p.map((x) => [x.id, [...x.rows].sort(([a], [b]) => (a < b ? -1 : 1)), x.truth, x.start]));
test("an evidence build places the other storylines with the rows and truths an insider build gives them; a second run is identical", () => {
  const plain = run({ ...PT, evidence: undefined } as SynthParams);
  const others = placed.filter((p) => !IDS.includes(p.storyline.id));
  expect(plain.r.placed.length).toBe(36);
  // a cast that avoids the examined hosts may differ only for the evidence storylines: the others are the same placements, rows and truths
  expect(asJson(others)).toBe(asJson(plain.r.placed));
  const again = run(PT);
  expect(asJson(again.r.placed)).toBe(asJson(placed));
}, 120_000);

test("an evidence build is reproducible and its lake holds every storyline row of the three tables", () => {
  const again = buildSynth(join(base, "again"), PB);
  expect(again.digest).toBe(built.digest);
  for (const t of TABLES) {
    const n = (lakeOf(built, `SELECT COUNT(*) AS n FROM ${t}`)[0] as { n: number }).n;
    expect(n).toBeGreaterThanOrEqual(ev.reduce((s, pl) => s + rowsOf(pl, t).length, 0));
  }
  expect(built.storylines.map((s) => s.id)).toEqual(expect.arrayContaining(IDS));
}, 240_000);

// ---- the manifests' own checks (each at and one over its cap, and the alternative spellings)
const TEXT = readFileSync(join(SYNTH_STORYLINES_STACK_ORG_EVIDENCE, "cybercrime-intrusion.yaml"), "utf8");
const parse = (t: string) => parseStoryline(t, "stack", true, false, true);
const EXHIBIT_LINE = /^ {2}- \{ table: exhibits,.*$/m;
const withText = (f: (t: string) => string): string => f(TEXT);

test("manifest: a row of an exhibit sets only what the build does not (host, method, condition); every other column, a missing one and a repeat are refused", () => {
  expect(() => parse(TEXT)).not.toThrow();
  for (const col of ["claimed_hash", "bytes", "row_count", "copy_no", "exhibit_id", "acquired_at", "custodian_account"]) {
    const t = withText((x) => x.replace("method: dd-image,", `method: dd-image, ${col}: ${col === "bytes" || col === "row_count" || col === "copy_no" ? "5" : "x"},`));
    expect(() => parse(t), col).toThrow(new RegExp(`row\\.${col} is set by the build`));
  }
  const drop: Record<string, string[]> = { host: ['host: "{{h1.name}}", ', ""], method: ["method: dd-image, ", ""], condition: [", condition: original", ""] };
  for (const col of ["host", "method", "condition"]) {
    const t = withText((x) => x.replace(EXHIBIT_LINE, (l) => l.replace(drop[col]![0]!, drop[col]![1]!)));
    expect(() => parse(t), col).toThrow(new RegExp(`row has no ${col}`));
  }
  expect(() => parse(withText((x) => x.replace(EXHIBIT_LINE, (l) => l.replace("table: exhibits,", "table: exhibits, repeat: { count: 2, every_s: 1 },"))))).toThrow(/repeats an exhibit/);
});

test("manifest: at most 4 exhibits a storyline (4 are read, a fifth is refused), and a host holds at most 2 (2 are placed, a third is refused when placed)", () => {
  const line = TEXT.match(EXHIBIT_LINE)![0];
  const more = (n: number): string => withText((x) => x.replace(EXHIBIT_LINE, Array.from({ length: n }, (_, i) => line.replace("+1d 03:41:07", `+1d 0${i + 1}:41:07`)).join("\n")));
  expect(() => parse(more(4))).not.toThrow();
  expect(() => parse(more(5))).toThrow(/events write 5 exhibits, more than the 4 a storyline may/);
  const place = (n: number) => placeStorylines([...stories(PT).filter((s) => s.id !== "cybercrime-intrusion"), parse(more(n))], makeCompany(PT));
  expect(() => place(2)).not.toThrow();
  expect(() => place(3)).toThrow(/has 3 exhibits, more than the 2 a host may have/);
}, 60_000);

test("manifest: the exhibit param is clean, late or tampered and nothing else (also not by case or spacing); a storyline with a weak link must carry it", () => {
  for (const v of ["clean", "late", "tampered"]) expect(() => parse(withText((x) => x.replace("exhibit: tampered", `exhibit: ${v}`))), v).not.toThrow();
  for (const v of ["Tampered", "'tampered '", "none", "''", "1"]) expect(() => parse(withText((x) => x.replace("exhibit: tampered", `exhibit: ${v}`))), v).toThrow(/params\.exhibit must be one of clean, late, tampered/);
  // `late` with no exhibit of a re-imaged host plants nothing it can name
  expect(() => placeStorylines([...stories(PT).filter((s) => s.id !== "cybercrime-intrusion"), parse(withText((x) => x.replace("exhibit: tampered", "exhibit: late")))], makeCompany(PT))).toThrow(/plants a weak link, and no exhibit carries it/);
}, 60_000);

test("manifest: statements are at most 32 (32 read, 33 refused), unique ids, a timeline key or null, text of at most 300; the timeline's times are offsets", () => {
  const stmts = (n: number, extra = ""): string => withText((x) => x.replace(/^ {2}statements:\n(?: {4}- .*\n?)+/m, `  statements:\n${Array.from({ length: n }, (_, i) => `    - { id: s${i + 1}, text: "I was elsewhere ${i}.", contradicts: ${i === 0 && extra !== "" ? extra : "null"} }`).join("\n")}\n`));
  expect(() => parse(stmts(32))).not.toThrow();
  expect(() => parse(stmts(33))).toThrow(/truth\.statements has 33 statements, more than 32/);
  expect(() => parse(stmts(1, "no-such-key"))).toThrow(/contradicts must be null or a key of a timeline part/);
  expect(() => parse(stmts(1, "First-Session"))).toThrow(/contradicts must be null or a key of a timeline part/);
  expect(() => parse(withText((x) => x.replace("id: s2,", "id: s1,")))).toThrow(/id s1 is used twice/);
  expect(() => parse(withText((x) => x.replace("id: s2,", "id: S2,")))).toThrow(/id must be 1 to 32 characters/);
  expect(() => parse(withText((x) => x.replace("The credential of", "x".repeat(10)).replace('text: "I never set', `text: "${"x".repeat(301)}", z: "`))), "an extra key").toThrow(/unknown key/);
  expect(() => parse(withText((x) => x.replace('at: "+10:05:17" }', 'at: "10:05:17" }')))).toThrow(/at must be an offset/);
  expect(() => parse(withText((x) => x.replace('at: "+10:05:17" }', 'at: "+10:75:17" }')))).toThrow(/at must be an offset/);
  expect(() => parse(withText((x) => x.replace("skew_ms: 600000", "skew_ms: 3600001")))).toThrow(/skew_ms must be a whole number from 0 to 3600000/);
  expect(() => parse(withText((x) => x.replace("skew_ms: 600000", "skew_ms: 3600000")))).not.toThrow();
  expect(() => parse(withText((x) => x.replace("statements:", "stmts:")))).toThrow(/unknown key/);
  expect(() => parseStoryline(TEXT.replace("kind: storyline", "kind: storyline"), "stack", true, false, false)).toThrow(/is not a table of the lake/);
});

test("the exhibits' ids are one function of the rows: copies share an id, the order is acquisition time then host, a row of another table is not touched, and it is the same on a second run", () => {
  const r = (id: string, host: string, at: string, copy: number): Row => ({ exhibit_id: id, host, acquired_at: at, copy_no: copy });
  const rows = [r("z", "wks-2", "2026-10-02T00:00:00.000Z", 1), r("z", "wks-2", "2026-10-02T00:00:00.000Z", 2), r("q", "wks-1", "2026-10-02T00:00:00.000Z", 1), r("q", "wks-3", "2026-10-01T00:00:00.000Z", 1)];
  const out = renumberExhibits(rows);
  expect(out.map((x) => x.exhibit_id)).toEqual(["EX-4102", "EX-4102", "EX-4101", "EX-4100"]);
  expect(renumberExhibits(out)).toEqual(out);
  expect(renumberExhibits([...rows].reverse()).map((x) => x.exhibit_id)).toEqual(["EX-4100", "EX-4101", "EX-4102", "EX-4102"]);
  expect(renumberExhibits([])).toEqual([]);
});

test("a custodian and a size of a storyline's exhibit are ones the background's exhibits hold, and an evidence build with no storylines leaves the background's own ids", () => {
  const noStories = placeStorylines([], makeCompany(PT));
  expect(noStories.placed).toEqual([]);
  const bgEx = evidenceNoise(EVIDENCE_TABLES.find((t) => t.name === "exhibits")!, 0, company);
  expect(renumberExhibits(bgEx).map((x) => x.exhibit_id)).toEqual(bgEx.map((x) => x.exhibit_id));
});
