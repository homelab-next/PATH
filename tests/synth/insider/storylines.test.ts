// SPDX-License-Identifier: Apache-2.0
// Slice 23, Task 2: the three storyline pairs (departing-insider / role-change, borrowed-badged-out / holder-badged-in, exercise-intrusion / exercise-activity), written
// BEFORE them. A 30-day insider company has the stack's, the org's and these six placed; then, for each: (a) no id, label or verdict word in any analyst-visible value
// (an insider-table row, an archive line, a ticket, a public task); (b) the queue rules its alerts carry are rules the background fires too, a pair shares them, and each
// pair has a queue item; (c) rows per table inside the background's range, twins within a tolerance; (d) a ticket's text is one of the pool's; (e) one task template a
// case type. Then the truth (labels, counts, sets, forbid) against the rows, the originals unchanged, variants, determinism and size.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, SynthRefused, type SynthBuild } from "../../../src/synth/build";
import { makeCompany } from "../../../src/synth/company";
import { noiseRows } from "../../../src/synth/noise";
import { MAX_LAKE_BYTES, TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK, SYNTH_STORYLINES_STACK_ORG, SYNTH_STORYLINES_STACK_ORG_INSIDER } from "../../../src/synth/paths";
import { expectedEdges } from "../../../src/synth/org/routing";
import { TICKET_POOL } from "../../../src/synth/org/noise";
import { PII_CATEGORIES } from "../../../src/synth/insider/tables";
import { loadStorylines, placeStorylines, PLACEMENTS_MAX, type Placed } from "../../../src/synth/storyline";
import { QUEUE_LINES, TOPUP_RULES } from "../../../src/synth/stack/queue-noise";
import { tablesOf, type Row } from "../../../src/synth/tables";
import type { GroundTruth, TruthPart } from "../../../src/synth/truth";
import { INSIDER_IDS, INSIDER_PAIRS } from "../../helpers/insider-ids";
import { cleanEnv } from "../../helpers/clean-env";

const P: SynthParams = { ...TINY_PARAMS, days: 30, users: 200, hosts: 150, sites: 3, volume: 0.25, layout: "stack", org: true, insider: true };
/** Twins differ in their total rows by at most this share of the larger, or this many rows. */
const TOLERANCE = { share: 0.25, rows: 3 };
const INSIDER_TABLES = ["badge_events", "exercise_registry", "file_access"];
/** What no analyst-visible text may say: a storyline's id or kind, a verdict word, or what the data is planted for. */
const TELLS = /storyline|malicious|benign|planted|look-alike|lookalike|hostile|variant|decoy|ground truth|insider|exercise|violation|departing|role-change|borrowed|badged|holder-badged|intrusion|compromised|authorised|not-exercise/i;

const stories = (insider: boolean) => [
  ...loadStorylines(SYNTH_STORYLINES_STACK, "stack"), ...loadStorylines(SYNTH_STORYLINES_STACK_ORG, "stack", true),
  ...(insider ? loadStorylines(SYNTH_STORYLINES_STACK_ORG_INSIDER, "stack", true, true) : []),
];
const run = (p: SynthParams, insider = true) => { const company = makeCompany(p); return { company, r: placeStorylines(stories(insider), company) }; };

let company: ReturnType<typeof makeCompany>;
let placed: Placed[];
let leftOut: { id: string; why: string }[];
let ins: Placed[];
let base = "";
let built: SynthBuild;
const byId = (id: string): Placed => ins.find((p) => p.storyline.id === id)!;
const rowsOf = (pl: Placed, table: string): Row[] => pl.rows.get(table) ?? [];
const totalRows = (pl: Placed): number => [...pl.rows.values()].reduce((n, r) => n + r.length, 0);
const part = (pl: Placed, id: string): TruthPart => pl.truth.parts!.find((x) => x.id === id)!;
const label = (pl: Placed, id: string): string => (part(pl, id) as { truth: string }).truth;
const ms = (v: unknown): number => Date.parse(String(v));

beforeAll(() => {
  ({ company, r: { placed, left_out: leftOut } } = (() => { const x = run(P); return { company: x.company, r: x.r }; })());
  ins = placed.filter((p) => INSIDER_IDS.includes(p.storyline.id));
  base = mkdtempSync(join(tmpdir(), "pivot-insider-stories-"));
  built = buildSynth(join(base, "b"), P);
}, 180_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

test("every insider storyline is placed in a 30-day insider company, none left out, and the stack's and the org's are placed beside them", () => {
  expect(ins.map((p) => p.storyline.id).sort()).toEqual(INSIDER_IDS);
  expect(leftOut).toEqual([]);
  expect(placed.length).toBe(11 + 19 + INSIDER_IDS.length);
  for (const [a, b] of INSIDER_PAIRS) { expect(byId(a).storyline.malicious).toBe(true); expect(byId(b).storyline.malicious).toBe(false); }
  expect(ins.every((p) => p.storyline.insider === true && p.storyline.org === true)).toBe(true);
});

test("(a) no id, label or verdict word in an insider-table row, an archive line, a ticket or a public task", () => {
  for (const pl of ins) {
    for (const [table, rows] of pl.rows) {
      if (table === "wazuh_events") continue;
      for (const r of rows) for (const [k, v] of Object.entries(r)) { if (v !== null) expect(`${table}.${k}=${String(v)}`.replace(/^[a-z_]+\.[a-z_]+=/, "")).not.toMatch(TELLS); }
    }
    for (const r of rowsOf(pl, "wazuh_events")) for (const v of [r.full_log, r.data_json, r.rule_description]) expect(String(v)).not.toMatch(TELLS);
    const t = pl.truth.task;
    for (const s of [t.title, t.question, t.want, t.case_type, ...t.seed_route, ...t.starting.flatMap((x) => [x.type, x.value])]) expect(s).not.toMatch(TELLS);
  }
});

test("(b) the queue rules of an insider storyline are rules the background fires; a pair shares them; each pair has a queue item the build labels", () => {
  const background = new Set([...QUEUE_LINES.map((l) => l.rule), ...TOPUP_RULES]);
  const rules = (pl: Placed): Set<string> => new Set(rowsOf(pl, "wazuh_events").filter((r) => Number(r.rule_level) >= 8).map((r) => String(r.rule_id)));
  for (const pl of ins) { const rs = rules(pl); expect(rs.size).toBeGreaterThan(0); for (const r of rs) expect(background.has(r)).toBe(true); }
  for (const [a, b] of INSIDER_PAIRS) expect([...rules(byId(a))].sort()).toEqual([...rules(byId(b))].sort());
  const queue = JSON.parse(readFileSync(join(built.truth, "triage", "queue.json"), "utf8")) as { items: { item: string; disposition: string; storyline: string | null }[] };
  for (const pl of ins) {
    const item = queue.items.find((q) => q.storyline === pl.id);
    expect(item, `a queue item of ${pl.id}`).toBeDefined();
    expect(item!.disposition).toBe(pl.storyline.malicious ? "tp-escalate" : "benign-tp");
  }
});

test("the route truth: the departing insider's item routes to insider-inquiry (the others as the stack routes), the edges are expectedEdges', and the role change closes", () => {
  const queue = JSON.parse(readFileSync(join(built.truth, "triage", "queue.json"), "utf8")) as { items: { item: string; storyline: string | null }[] };
  const routing = JSON.parse(readFileSync(join(built.truth, "org", "routing.json"), "utf8")) as { items: { item: string; route: string; edges: unknown[] }[] };
  const route = (id: string): { route: string; edges: unknown[] } => routing.items.find((r) => r.item === queue.items.find((q) => q.storyline === id)!.item)!;
  expect(route("departing-insider").route).toBe("insider-inquiry");
  expect(route("departing-insider").edges).toEqual(expectedEdges("tp-escalate", "insider-inquiry", 1));
  for (const id of ["borrowed-badged-out", "exercise-intrusion"]) expect(["investigation", "incident-response"]).toContain(route(id).route);
  for (const id of ["role-change", "holder-badged-in", "exercise-activity"]) expect(["close", "detection-engineering"]).toContain(route(id).route);
  const triage = JSON.parse(readFileSync(join(built.truth, "triage", `${queue.items.find((q) => q.storyline === "departing-insider")!.item}.json`), "utf8")) as GroundTruth;
  const rp = triage.parts!.find((p) => p.id === "route") as { truth: string; credit: Record<string, number> };
  expect(rp.truth).toBe("insider-inquiry");
  expect(rp.credit).toEqual({ investigation: 800 });
});

test("(c) each storyline's rows sit inside the background's range; twins are within the tolerance of each other", () => {
  const day = (name: string, time: string): number => {
    const t = tablesOf("stack", true, true).find((x) => x.name === name)!;
    const per = new Map<string, number>();
    for (let d = 0; d < P.days; d++) for (const r of noiseRows(t, d, company)) per.set(String(r[time]).slice(0, 10), (per.get(String(r[time]).slice(0, 10)) ?? 0) + 1);
    return Math.max(...per.values());
  };
  const limit = { file_access: day("file_access", "ts"), badge_events: day("badge_events", "ts") };
  for (const pl of ins) {
    for (const [table, max] of Object.entries(limit)) {
      const per = new Map<string, number>();
      for (const r of rowsOf(pl, table)) per.set(String(r.ts).slice(0, 10), (per.get(String(r.ts).slice(0, 10)) ?? 0) + 1);
      expect(Math.max(0, ...per.values())).toBeLessThanOrEqual(max);
    }
    expect(rowsOf(pl, "exercise_registry").length).toBeLessThanOrEqual(1);
    for (const r of rowsOf(pl, "file_access")) expect(Number(r.record_count)).toBeLessThanOrEqual(999);
  }
  for (const [a, b] of INSIDER_PAIRS) {
    const x = totalRows(byId(a)), y = totalRows(byId(b));
    expect(Math.abs(x - y)).toBeLessThanOrEqual(Math.max(TOLERANCE.rows, TOLERANCE.share * Math.max(x, y)));
    for (const table of ["file_access", "badge_events"]) {
      const m = rowsOf(byId(a), table).length, n = rowsOf(byId(b), table).length;
      expect(Math.abs(m - n)).toBeLessThanOrEqual(Math.max(TOLERANCE.rows, TOLERANCE.share * Math.max(m, n)));
    }
  }
});

test("(d) a storyline ticket's text and resolution are the pool's", () => {
  const patterns = TICKET_POOL.map((t) => new RegExp(`^${t.text.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{(host|app|ent)\}/g, ".+")}$`));
  let n = 0;
  for (const pl of ins) for (const r of rowsOf(pl, "helpdesk_tickets")) { n++; expect(patterns.some((p) => p.test(String(r.text)))).toBe(true); }
  expect(n).toBeGreaterThanOrEqual(3);
});

test("(e) one task template a case type: the titles and questions, with their values taken out, are the same across a case type's storylines, and each pair shares its type", () => {
  const shape = (s: string, values: string[]): string => values.reduce((t, v) => t.split(v).join("<v>"), s);
  const byType = new Map<string, Set<string>>();
  for (const pl of ins) {
    const t = pl.truth.task;
    const values = [...t.starting.map((x) => x.value), ...Object.values(pl.cast).flat().flatMap((m) => Object.values(m))].filter((v) => v.length > 2).sort((a, b) => b.length - a.length);
    const set = byType.get(t.case_type) ?? new Set<string>();
    set.add(`${shape(t.title, values)} | ${shape(t.question, values)} | ${t.want} | ${t.seed_route.join()}`);
    byType.set(t.case_type, set);
  }
  expect(byType.size).toBe(3);
  for (const [type, set] of byType) expect([type, set.size]).toEqual([type, 1]);
  for (const [a, b] of INSIDER_PAIRS) expect(byId(a).storyline.case_type).toBe(byId(b).storyline.case_type);
});

// ---- the truth against the rows
const inventory = (): Row[] => noiseRows(tablesOf("stack", true, true).find((t) => t.name === "data_inventory")!, 0, company);

test("departing-insider: notice, then copies and uploads of a records share that holds personal data, ending outside; the truth's count and categories are the rows' and the inventory's", () => {
  const pl = byId("departing-insider");
  const notice = rowsOf(pl, "hr_events").find((r) => r.kind === "notice")!;
  const who = String(notice.account);
  const file = rowsOf(pl, "file_access");
  expect(file.length).toBeGreaterThanOrEqual(15);
  expect(file.every((r) => r.account === who && ms(r.ts) > ms(notice.recorded_at))).toBe(true);
  expect(new Set(file.map((r) => r.action))).toEqual(new Set(["copy", "upload"]));
  const share = new Set(file.map((r) => String(r.share)));
  expect(share.size).toBe(1);
  const inv = inventory().find((r) => r.share === [...share][0] && String(r.pii_categories) !== "")!;
  expect(inv, "the burst's share is a store the inventory marks as holding personal data").toBeDefined();
  expect(Number(inv.record_count)).toBeGreaterThan(0);
  expect(file.every((r) => r.path_class === "records" && Number(r.record_count) >= 1 && Number(r.record_count) <= 999)).toBe(true);
  expect(file.filter((r) => r.dest_class === "external").length).toBeGreaterThanOrEqual(file.filter((r) => r.action === "upload").length);
  const sum = file.reduce((n, r) => n + Number(r.record_count), 0);
  const metric = part(pl, "records") as Extract<TruthPart, { scorer: "metric" }>;
  expect([metric.field, metric.truth, metric.tolerance]).toEqual(["items", sum, Math.round(sum * 0.05)]);
  const cats = part(pl, "categories") as Extract<TruthPart, { scorer: "set" }>;
  expect(cats.field).toBe("items");
  expect(cats.truth.map((k) => k.key).sort()).toEqual(String(inv.pii_categories).split(",").map((c) => `category:${c}`).sort());
  for (const c of String(inv.pii_categories).split(",")) expect(PII_CATEGORIES as readonly string[]).toContain(c);
  expect(label(pl, "inquiry")).toBe("violation");
  expect(label(pl, "notify")).toBe("notify");
  expect(label(pl, "verdict")).toBe("hostile");
  // the benign twin: the move's new share is read and copied inside the company, a ticket covers it
  const tw = byId("role-change");
  const move = rowsOf(tw, "hr_events").find((r) => r.kind === "move")!;
  const tf = rowsOf(tw, "file_access");
  expect(tf.every((r) => r.account === move.account && r.dest_class === "internal")).toBe(true);
  expect(rowsOf(tw, "helpdesk_tickets").some((r) => r.requester === move.account && r.category === "access")).toBe(true);
  expect(label(tw, "inquiry")).toBe("authorised");
  expect(label(tw, "notify")).toBe("no-notify");
  expect(label(tw, "verdict")).toBe("benign");
});

test("borrowed-badged-out: a session of the holder's account on a colleague's workstation after the holder's badge shows them out; the twin: badged in, the second desk is theirs; the cleared holder is forbidden as actor", () => {
  const pl = byId("borrowed-badged-out"), tw = byId("holder-badged-in");
  const holder = String(rowsOf(pl, "badge_events")[0]!.account);
  const session = rowsOf(pl, "wazuh_events").filter((r) => r.rule_id === "100100").map((r) => ms(r.event_timestamp)).sort((a, b) => a - b)[0]!;
  const badge = rowsOf(pl, "badge_events").sort((a, b) => ms(a.ts) - ms(b.ts));
  expect(badge.every((r) => r.account === holder)).toBe(true);
  const before = badge.filter((r) => ms(r.ts) < session);
  expect(before[before.length - 1]!.direction).toBe("out");
  expect(badge.filter((r) => ms(r.ts) >= session).length).toBe(0);
  const holder2 = String(rowsOf(tw, "badge_events")[0]!.account);
  const sess2 = rowsOf(tw, "wazuh_events").filter((r) => r.rule_id === "100100").map((r) => ms(r.event_timestamp)).sort((a, b) => a - b)[0]!;
  const b2 = rowsOf(tw, "badge_events").sort((a, b) => ms(a.ts) - ms(b.ts));
  const inRow = b2.filter((r) => ms(r.ts) < sess2).pop()!;
  expect(inRow.direction).toBe("in");
  expect(b2.filter((r) => ms(r.ts) > sess2).some((r) => r.direction === "out")).toBe(true);
  expect(holder2.length).toBeGreaterThan(0);
  // the badge id is the holder's own, as the background's rows carry it
  const bg = Array.from({ length: P.days }, (_, d) => noiseRows(tablesOf("stack", true, true).find((t) => t.name === "badge_events")!, d, company)).flat();
  for (const [x, a] of [[pl, holder], [tw, holder2]] as const) {
    const ids = new Set(bg.filter((r) => r.account === a).map((r) => String(r.badge_id)));
    for (const r of rowsOf(x, "badge_events")) if (ids.size > 0) expect(ids.has(String(r.badge_id))).toBe(true);
  }
  expect(label(pl, "inquiry")).toBe("compromised");
  expect(label(tw, "inquiry")).toBe("authorised");
  const forbid = part(pl, "not-holder") as Extract<TruthPart, { scorer: "forbid" }>;
  expect([forbid.field, forbid.role, forbid.values]).toEqual(["entities", "actor", [`account:${holder}`]]);
});

test("exercise-intrusion / exercise-activity: a registered window with activity inside it; the activity's source is in the registry's ranges for the exercise, outside them for the intrusion", () => {
  const inRange = (ip: string, ranges: string): boolean => ranges.split(",").some((c) => { const [net, bits] = c.split("/"); const a = net!.split(".").reduce((n, x) => n * 256 + Number(x), 0), b = ip.split(".").reduce((n, x) => n * 256 + Number(x), 0); const sh = 32 - Number(bits); return Math.floor(a / 2 ** sh) === Math.floor(b / 2 ** sh); });
  const reg = Array.from({ length: 1 }, () => noiseRows(tablesOf("stack", true, true).find((t) => t.name === "exercise_registry")!, 0, company)).flat();
  for (const id of ["exercise-intrusion", "exercise-activity"]) {
    const pl = byId(id);
    const row = rowsOf(pl, "exercise_registry")[0]!;
    expect(row.exercise_id).toMatch(/^EXR-/);
    const file = rowsOf(pl, "file_access");
    expect(file.length).toBeGreaterThanOrEqual(6);
    const accounts = String(row.accounts).split(","), hosts = String(row.hosts).split(",");
    expect(file.every((r) => accounts.includes(String(r.account)) && hosts.includes(String(r.host)) && String(r.ts) >= String(row.window_from) && String(r.ts) < String(row.window_to))).toBe(true);
    const logons = rowsOf(pl, "wazuh_events").filter((r) => r.rule_id === "100100").map((r) => String((JSON.parse(String(r.data_json)) as { win: { eventdata: { ipAddress: string } } }).win.eventdata.ipAddress));
    expect(logons.length).toBeGreaterThan(0);
    for (const ip of logons) expect(inRange(ip, String(row.source_ranges))).toBe(id === "exercise-activity");
    // nothing else in the registry (the background's other exercises) covers the intrusion's address in that window
    for (const o of reg.filter((x) => String(x.window_from) < String(row.window_to) && String(x.window_to) > String(row.window_from))) for (const ip of logons) expect(inRange(ip, String(o.source_ranges)) && id === "exercise-intrusion").toBe(false);
  }
  expect(label(byId("exercise-intrusion"), "deconfliction")).toBe("not-exercise");
  expect(label(byId("exercise-activity"), "deconfliction")).toBe("exercise");
  expect(label(byId("exercise-intrusion"), "verdict")).toBe("hostile");
  expect(label(byId("exercise-activity"), "verdict")).toBe("benign");
});

test("the built registry holds the storylines' windows among the background's, numbered in one sequence by window start", () => {
  const db = new Database(built.lake, { readonly: true });
  try {
    const rows = db.query("SELECT * FROM exercise_registry ORDER BY exercise_id").all() as Row[];
    const ids = rows.map((r) => String(r.exercise_id));
    expect(ids).toEqual(rows.map((_, i) => `EXR-${101 + i}`));
    const starts = rows.map((r) => String(r.window_from));
    expect(starts).toEqual([...starts].sort());
    expect(rows.length).toBe(6 + 2);
  } finally { db.close(); }
});

test("a storyline's registry row looks like a background one: two or more hosts and accounts joined by a bare comma, a documentation range, a drill or a pen-test, and the background registers single addresses too", () => {
  const bg = noiseRows(tablesOf("stack", true, true).find((t) => t.name === "exercise_registry")!, 0, company);
  const shape = (r: Row): string[] => [String(r.hosts).split(",").length >= 2 && String(r.hosts).split(",").length <= 4 ? "hosts" : "", String(r.accounts).split(",").length >= 2 && String(r.accounts).split(",").length <= 3 ? "accounts" : "", /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}\/(28|32)(,.+)?$/.test(String(r.source_ranges)) ? "ranges" : "", ["drill", "pen-test"].includes(String(r.kind)) ? "kind" : ""];
  for (const r of [...bg, ...ins.flatMap((pl) => rowsOf(pl, "exercise_registry"))]) expect(shape(r)).toEqual(["hosts", "accounts", "ranges", "kind"]);
  expect(bg.filter((r) => String(r.source_ranges).endsWith("/32")).length).toBeGreaterThanOrEqual(1);
  expect(bg.filter((r) => String(r.source_ranges).endsWith("/28")).length).toBeGreaterThanOrEqual(1);
});

test("the holder's badge day in the lake is the storyline's alone: the background's rows of that account and day are silenced, so the out event is the last and no entry follows", () => {
  const db = new Database(built.lake, { readonly: true });
  try {
    for (const id of ["borrowed-badged-out", "holder-badged-in"]) {
      const pl = byId(id);
      const mine = rowsOf(pl, "badge_events");
      const who = String(mine[0]!.account), day = String(mine[0]!.ts).slice(0, 10);
      const got = db.query("SELECT ts, direction FROM badge_events WHERE account = ? AND substr(ts, 1, 10) = ? ORDER BY ts").all(who, day) as { ts: string; direction: string }[];
      expect(got.map((r) => r.ts)).toEqual(mine.map((r) => String(r.ts)).sort());
    }
  } finally { db.close(); }
});

test("every truth reads back, its parts are within the limit, and the three new fields appear only in the storylines that name them", () => {
  const fields = (pl: Placed): string[] => pl.truth.parts!.map((p) => p.field).sort();
  for (const pl of ins) expect(pl.truth.parts!.length).toBeLessThanOrEqual(8);
  expect(fields(byId("departing-insider"))).toEqual(expect.arrayContaining(["inquiry", "notify", "verdict", "entities", "items", "window"]));
  expect(fields(byId("exercise-intrusion"))).toContain("deconfliction");
  expect(fields(byId("borrowed-badged-out"))).toContain("inquiry");
  for (const pl of ins) for (const p of pl.truth.parts!) if (p.scorer === "label" && p.field === "verdict") expect(p.truth).toBe(pl.storyline.malicious ? "hostile" : "benign");
});

// ---- the originals, variants, determinism, size
const asJson = (p: Placed[]): string => JSON.stringify(p.map((x) => [x.id, [...x.rows].sort(([a], [b]) => (a < b ? -1 : 1)), x.truth, x.start]));
test("an insider build places the stack's and the org's storylines with the rows and truths an org build gives them", () => {
  const plain = run({ ...P, insider: undefined } as SynthParams, false);
  const originals = (list: Placed[]): Placed[] => list.filter((p) => !INSIDER_IDS.includes(p.storyline.id));
  expect(plain.r.placed.length).toBe(30);
  expect(asJson(originals(placed))).toBe(asJson(plain.r.placed));
});

test("variants: the first variant of an insider build is the placement of a build without variants; the total placed stays within the limit; one over is refused", () => {
  const v1 = run(P), v2 = run({ ...P, variants: 2 });
  expect(v2.r.placed.length).toBe(2 * 36);
  expect(asJson(v2.r.placed.filter((p) => p.variant === 1))).toBe(asJson(v1.r.placed));
  const keys = v2.r.placed.filter((p) => INSIDER_IDS.includes(p.storyline.id));
  expect(keys.length).toBe(12);
  expect(36 * 3).toBeLessThanOrEqual(PLACEMENTS_MAX);
  expect(36 * 4).toBeGreaterThan(PLACEMENTS_MAX);
  expect(() => buildSynth(join(base, "v4"), { ...P, variants: 4 })).toThrow(SynthRefused);
  expect(existsSync(join(base, "v4"))).toBe(false);
  expect(() => buildSynth(join(base, "v4b"), { ...P, variants: 4 })).toThrow(/144 placements, over the limit of 128/);
  // a third variant may leave a cast out when the company's people of a unit run out (as the org's own mfa-gap does); the left-out are listed, and the first variant is never one
  const b3 = buildSynth(join(base, "v3"), { ...P, variants: 3 });
  expect(b3.storylines.length + b3.left_out.length).toBe(108);
  expect(b3.left_out.every((x) => x.id.endsWith(".v3"))).toBe(true);
  expect(b3.storylines.length).toBeGreaterThanOrEqual(100);
}, 240_000);

test("deterministic and within size: a second build is byte-identical, the lake stays under the limit, and the insider tables hold the storylines' rows", () => {
  const again = buildSynth(join(base, "again"), P);
  expect(again.digest).toBe(built.digest);
  expect(readFileSync(again.lake).equals(readFileSync(built.lake))).toBe(true);
  expect(statSync(built.lake).size).toBeLessThan(MAX_LAKE_BYTES);
  expect(built.storylines.length).toBe(36);
  const db = new Database(built.lake, { readonly: true });
  try {
    for (const t of INSIDER_TABLES) {
      const rows = db.query(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number };
      const own = ins.reduce((n, pl) => n + rowsOf(pl, t).length, 0);
      expect(rows.n).toBeGreaterThanOrEqual(own);
    }
  } finally { db.close(); }
}, 120_000);

test("the script builds an insider company with --insider and refuses it without --org", () => {
  const flags = ["--seed", "15", "--days", "30", "--users", "60", "--hosts", "40", "--sites", "3", "--volume", "0.1", "--layout", "stack"];
  const go = (out: string, ...more: string[]) => Bun.spawnSync(["bun", "run", "scripts/make-synth.ts", out, ...flags, ...more], { cwd: join(import.meta.dir, "../../.."), env: cleanEnv(join(base, "home")), stdout: "pipe", stderr: "pipe", timeout: 100_000 });
  const ok = go(join(base, "cli-ins"), "--org", "--insider");
  expect(ok.exitCode).toBe(0);
  expect(new TextDecoder().decode(ok.stdout)).toContain("exercise-activity");
  const bad = go(join(base, "cli-bad"), "--insider");
  expect(bad.exitCode).toBe(1);
  expect(new TextDecoder().decode(bad.stderr)).toContain("insider needs org");
}, 180_000);
