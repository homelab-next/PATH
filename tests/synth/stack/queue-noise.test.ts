// SPDX-License-Identifier: Apache-2.0
// The queue's background lines (slice 18): six lines that make every queue-level rule a storyline fires fire on the
// background too, each from its own streams; a top-up to two a period for the Sysmon custom rules and Suricata's queue-level
// alerts; their rows shaped as the background's. The whole TINY lake is built once (every storyline placed); DEFAULT is
// checked by its plan only.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "../../../src/base/canonical";
import { buildSynth } from "../../../src/synth/build";
import { makeCompany, type Company } from "../../../src/synth/company";
import { noiseRows } from "../../../src/synth/noise";
import { DEFAULT_PARAMS, TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { stream } from "../../../src/synth/rng";
import { SYNTH_STORYLINES_STACK } from "../../../src/synth/paths";
import { loadStorylines, placeStorylines, type Placed } from "../../../src/synth/storyline";
import { tablesOf, type Row } from "../../../src/synth/tables";
import { RULES } from "../../../src/synth/stack/kinds";
import { noisePlan, worldOf } from "../../../src/synth/stack/noise";
import { QUEUE_LINES, BURST_MAX, BURST_MIN, QUEUE_MIN_PER_RULE, queueBurstSizes, queueLineAlerts, queueLineDays, queueLineRows, queueQuota, TOPUP_RULES, topUp } from "../../../src/synth/stack/queue-noise";
import { stackProjectedBytes, stackQueueRows } from "../../../src/synth/stack/tables";
import { isWindowsHost, serverRole } from "../../../src/synth/stack/world";

const TINY: SynthParams = { ...TINY_PARAMS, layout: "stack" };
const SIX: SynthParams = { ...TINY_PARAMS, layout: "stack", days: 6, hosts: 40, volume: 0.1 };
const DEFAULT: SynthParams = { ...DEFAULT_PARAMS, layout: "stack" };
const ARCHIVE = tablesOf("stack").find((t) => t.name === "wazuh_events")!;
const QUEUE_LEVEL = 8;

let company: Company;
let placed: Placed[];
let dir: string;
let db: Database;
beforeAll(() => {
  company = makeCompany(TINY);
  placed = placeStorylines(loadStorylines(SYNTH_STORYLINES_STACK, "stack"), company).placed;
  dir = mkdtempSync(join(tmpdir(), "pivot-queue-noise-"));
  db = new Database(buildSynth(join(dir, "synth"), TINY).lake, { readonly: true });
});
afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test("QUEUE_LINES is the global constraints' table: name, rule, members, rate, disposition, covered (a line's event is a burst of 2 to 4 alerts)", () => {
  expect(QUEUE_LINES.map((l) => ({ ...l }))).toEqual([
    { name: "q.tmp_exec", rule: "100310", members: "linux_servers", rate: 0.01, disposition: "fp", covered: false },
    { name: "q.ssh_burst", rule: "100402", members: "linux_servers", rate: 0.004, disposition: "fp", covered: false },
    { name: "q.group_add", rule: "100104", members: "windows_servers", rate: 0.05, disposition: "benign-tp", covered: true },
    { name: "q.encoded", rule: "100213", members: "workstations", rate: 0.004, disposition: "benign-tp", covered: true },
    { name: "q.ssh_outside", rule: "100404", members: "once", rate: 0.5, disposition: "benign-tp", covered: true },
    { name: "q.big_upload", rule: "100702", members: "bak_file_servers", rate: 0.1, disposition: "benign-tp", covered: true },
    { name: "q.encoded_fp", rule: "100213", members: "workstations", rate: 0.003, disposition: "fp", covered: false },
  ]);
  expect(QUEUE_MIN_PER_RULE).toBe(2);
  expect([...TOPUP_RULES]).toEqual(["100210", "100211", "100212", "100610"]);
});

/** A line's members, counted here from the stack world as the table says. */
function members(c: Company, m: string): number {
  const hosts = worldOf(c).hosts;
  switch (m) {
    case "linux_servers": return hosts.filter((h) => h.role === "server" && !isWindowsHost(h)).length;
    case "windows_servers": return hosts.filter((h) => h.role === "server" && isWindowsHost(h)).length;
    case "workstations": return hosts.filter((h) => h.role === "workstation").length;
    case "bak_file_servers": return hosts.filter((h) => ["bak", "file"].includes(serverRole(h) ?? "")).length;
    case "once": return 1;
    default: throw new Error(m);
  }
}

test("a line's quota a period is max(2, round(rate x members x volume x days)): TINY, DEFAULT and the 6-day lake", () => {
  for (const p of [TINY, DEFAULT, SIX]) {
    const c = makeCompany(p);
    for (const l of QUEUE_LINES) {
      const want = Math.max(QUEUE_MIN_PER_RULE, Math.round(l.rate * members(c, l.members) * p.volume * p.days));
      expect({ p: p.hosts, line: l.name, n: queueQuota(c, l) }).toEqual({ p: p.hosts, line: l.name, n: want });
    }
  }
  const d = makeCompany(DEFAULT);
  expect(Object.fromEntries(QUEUE_LINES.map((l) => [l.name, queueQuota(d, l)]))).toEqual({
    "q.tmp_exec": 6, "q.ssh_burst": 3, "q.group_add": 14, "q.encoded": 32, "q.encoded_fp": 24, "q.ssh_outside": 15, "q.big_upload": 18,
  });
});

test("a line's days come from its own stream stack:noise:queue:<line>:days, one draw an event", () => {
  for (const l of QUEUE_LINES) {
    const r = stream(TINY.seed, `stack:noise:queue:${l.name}:days`);
    const want = Array.from({ length: queueQuota(company, l) }, () => r.int(0, TINY.days - 1));
    expect({ line: l.name, days: queueLineDays(company, l) }).toEqual({ line: l.name, days: want });
  }
});

/** The archive's queue rows of a period, by line. */
const periodRows = (c: Company): { line: string; row: Row }[] => Array.from({ length: c.params.days }, (_, d) => queueLineRows(c, d)).flat();

test("each line's rows carry its rule, as many alerts as its events' bursts add up to, on the days its stream drew; a day's rows are a pure function of the day", () => {
  const rows = periodRows(company);
  const perEvent: Record<string, number> = { "q.ssh_burst": 9, "q.big_upload": 2 };
  for (const l of QUEUE_LINES) {
    const mine = rows.filter((x) => x.line === l.name).map((x) => x.row);
    const alerts = queueLineAlerts(company, l);
    expect({ line: l.name, n: mine.length }).toEqual({ line: l.name, n: alerts * (perEvent[l.name] ?? 1) });
    expect({ line: l.name, rule: mine.filter((r) => r.rule_id === l.rule).length }).toEqual({ line: l.name, rule: alerts });
    const days = new Set(queueLineDays(company, l));
    for (const r of mine) expect(days.has(Math.floor((Date.parse(String(r.event_timestamp)) - Date.parse(`${TINY.start}T00:00:00.000Z`)) / 86_400_000))).toBe(true);
  }
  expect(queueLineRows(makeCompany(TINY), 2)).toEqual(queueLineRows(company, 2));
});

test("the archive's noise is v0.6.2's day, then the queue's rows of the day", () => {
  for (let d = 0; d < TINY.days; d++) {
    const all = noiseRows(ARCHIVE, d, company);
    const q = queueLineRows(company, d).map((x) => x.row);
    expect(all.slice(all.length - q.length)).toEqual(q);
  }
});

/** The keys of a row's data_json, as dotted leaves (an execve's arguments as one). */
function leaves(v: Json, prefix = ""): string[] {
  if (v !== null && typeof v === "object" && !Array.isArray(v)) {
    if (prefix.endsWith("execve")) return [prefix];
    return Object.entries(v).flatMap(([k, x]) => leaves(x, prefix === "" ? k : `${prefix}.${k}`));
  }
  return [prefix];
}
/** What sort of row it is: its decoder, and Windows' event id or EVE's event type. */
function sortOf(r: Row): string {
  const d = JSON.parse(String(r.data_json)) as Record<string, Record<string, Record<string, string>>>;
  return `${String(r.decoder_name)}|${d.win?.system?.eventID ?? ""}|${String((d as Record<string, unknown>).event_type ?? "")}`;
}
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

test("a queue row has the data_json keys of a background or storyline row of its sort, and the columns a renderer writes", () => {
  const bg = Array.from({ length: TINY.days }, (_, d) => noiseRows(ARCHIVE, d, company)).flat();
  const story = placed.flatMap((p) => p.rows.get("wazuh_events") ?? []);
  const shapes = new Map<string, Set<string>>();
  for (const r of [...bg, ...story]) {
    const k = sortOf(r);
    shapes.set(k, (shapes.get(k) ?? new Set()).add(leaves(JSON.parse(String(r.data_json)) as Json).sort().join(",")));
  }
  const six = makeCompany(SIX);
  const agentsOf = (c: Company) => new Map(worldOf(c).agents.map((a) => [a.name, a]));
  const rows = [...periodRows(company).map((x) => ({ ...x, agents: agentsOf(company) })), ...periodRows(six).map((x) => ({ ...x, agents: agentsOf(six) }))];
  for (const { line, row, agents } of rows) {
    const keys = leaves(JSON.parse(String(row.data_json)) as Json).sort().join(",");
    expect({ line, sort: sortOf(row), known: shapes.get(sortOf(row))?.has(keys) ?? false }).toEqual({ line, sort: sortOf(row), known: true });
    expect(String(row.event_timestamp)).toMatch(ISO);
    expect(String(row.ingested_at)).toMatch(ISO);
    const rule = RULES[String(row.rule_id)]!;
    expect(row.rule_description).toBe(rule.description);
    if (row.rule_id !== "100610") expect(row.rule_level).toBe(rule.level);
    const a = agents.get(String(row.agent_name));
    expect([row.agent_id, row.agent_ip]).toEqual([a?.id ?? null, a?.ip ?? null]);
  }
});

test("workstation rows of the queue lie in work hours, as every workstation Windows row does", () => {
  const ws = new Set(worldOf(company).hosts.filter((h) => h.role === "workstation").map((h) => h.name));
  for (const { row } of periodRows(company)) {
    if (!ws.has(String(row.agent_name)) || row.decoder_name !== "windows_eventchannel") continue;
    const h = (Date.parse(String(row.event_timestamp)) % 86_400_000) / 3_600_000;
    expect(h >= 7 && h < 19).toBe(true);
  }
});

test("the lines' markers: a package build's installer under /tmp/build-<4 hex>/, the deployment agent's encoded command, s.deploy from a benign outside address, a large upload to benign storage", () => {
  const rows = periodRows(makeCompany(SIX));
  const of = (line: string): Row[] => rows.filter((x) => x.line === line).map((x) => x.row);
  for (const r of of("q.tmp_exec")) expect(JSON.parse(String(r.data_json)).audit.exe).toMatch(/^\/tmp\/build-[0-9a-f]{4}\/install\.sh$/);
  for (const r of of("q.encoded")) {
    const e = JSON.parse(String(r.data_json)).win.eventdata;
    expect(e.image).toBe("C:\\Programs\\ExampleDeploy\\deployagent.exe");
    expect(e.commandLine).toMatch(/ -enc [A-Za-z0-9+/=]+/);
    expect(Buffer.from(/ -enc (\S+)/.exec(e.commandLine)![1]!, "base64").toString()).toContain("deploy.corp.example");
  }
  const c = makeCompany(SIX);
  const benign = new Set(c.externals.filter((e) => e.verdict === "benign").map((e) => e.address));
  for (const r of of("q.ssh_outside")) {
    const d = JSON.parse(String(r.data_json));
    expect([d.dstuser, benign.has(d.srcip), r.rule_id]).toEqual(["s.deploy", true, "100404"]);
    expect(String(r.full_log)).toContain("Accepted publickey");
  }
  const storage = new Set(c.externals.filter((e) => e.verdict === "benign" && e.kind === "storage").map((e) => e.address));
  for (const r of of("q.big_upload").filter((x) => x.decoder_name === "zeek-conn")) {
    const d = JSON.parse(String(r.data_json));
    expect(storage.has(d.dstip)).toBe(true);
  }
  for (const r of of("q.group_add")) expect(r.rule_id).toBe("100104");
});

/** Rows of the TINY lake that are no storyline's: matched by time, agent id and decoder, which the mess never changes. */
function backgroundAlerts(): Row[] {
  const key = (r: Record<string, unknown>): string => `${String(r.event_timestamp ?? r.timestamp)}|${String(r.agent_id)}|${String(r.decoder_name)}`;
  const story = new Set(placed.flatMap((p) => (p.rows.get("wazuh_events") ?? []).map(key)));
  return (db.query("SELECT * FROM wazuh_alerts").all() as Row[]).filter((r) => !story.has(key(r)));
}

test("the top-up gives 100210, 100211, 100212 and 100610 at level 8 or more at least two background alerts in a TINY period, in the lake", () => {
  const bg = backgroundAlerts();
  for (const rule of TOPUP_RULES) {
    const n = bg.filter((r) => r.rule_id === rule && Number(r.rule_level) >= QUEUE_LEVEL).length;
    expect({ rule, enough: n >= QUEUE_MIN_PER_RULE }).toEqual({ rule, enough: true });
  }
  const t = topUp(company);
  for (const rule of TOPUP_RULES) expect(t[rule]!.added).toBe(Math.max(0, QUEUE_MIN_PER_RULE - t[rule]!.background));
  // TINY's v0.6.2 background has one 100210, one 100211 and one 100610 at level 9 that the mess cannot drop: each is topped up
  expect(Object.values(t).reduce((s, x) => s + x.added, 0)).toBeGreaterThan(0);
});

test("no rule fires only on storylines: every rule a TINY storyline row carries has a background row, and at the queue level at least two background alerts", () => {
  const bg = backgroundAlerts();
  const bgArchive = new Set((db.query("SELECT DISTINCT rule_id FROM wazuh_events").all() as { rule_id: string }[]).map((r) => r.rule_id));
  const storyRules = new Map<string, number>();
  for (const p of placed) for (const r of p.rows.get("wazuh_events") ?? []) storyRules.set(String(r.rule_id), Math.max(storyRules.get(String(r.rule_id)) ?? 0, Number(r.rule_level)));
  const lonely: string[] = [];
  for (const [rule, level] of storyRules) {
    if (!bgArchive.has(rule)) lonely.push(`${rule}: no row`);
    if (level < QUEUE_LEVEL) continue;
    const n = bg.filter((r) => r.rule_id === rule && Number(r.rule_level) >= QUEUE_LEVEL).length;
    if (n < QUEUE_MIN_PER_RULE) lonely.push(`${rule}: ${n} background alerts at level ${QUEUE_LEVEL} or more`);
  }
  expect(lonely).toEqual([]);
  // the three content rules and the three storyline-only rules of v0.6.2 are among those the storylines carry
  for (const r of ["100104", "100213", "100310", "100402", "100404", "100702"]) expect(storyRules.has(r)).toBe(true);
});

test("DEFAULT, by its plan: every queue-level rule a stack storyline carries has at least two background alerts a period", () => {
  const c = makeCompany(DEFAULT);
  for (const l of QUEUE_LINES) expect(queueQuota(c, l)).toBeGreaterThanOrEqual(QUEUE_MIN_PER_RULE);
  const t = topUp(c);
  for (const rule of TOPUP_RULES) expect(t[rule]!.background + t[rule]!.added).toBeGreaterThanOrEqual(QUEUE_MIN_PER_RULE);
  // at DEFAULT the Sysmon false positives and Suricata's alerts are many: nothing is topped up
  expect(noisePlan(c).false_positives).toBeGreaterThan(1);
  for (const rule of TOPUP_RULES) expect(t[rule]!.added).toBe(0);
});

test("the projection counts the queue lines: DEFAULT stays at most 1.4 GB", () => {
  const q = stackQueueRows(DEFAULT);
  const c = makeCompany(DEFAULT);
  const n = (name: string): number => queueLineAlerts(c, QUEUE_LINES.find((l) => l.name === name)!);
  expect(q.wazuh_events).toBe(n("q.tmp_exec") + 9 * n("q.ssh_burst") + n("q.group_add") + n("q.encoded") + n("q.encoded_fp") + n("q.ssh_outside") + 2 * n("q.big_upload"));
  expect(q.wazuh_alerts).toBe(n("q.tmp_exec") + 9 * n("q.ssh_burst") + n("q.group_add") + n("q.encoded") + n("q.encoded_fp") + n("q.ssh_outside") + n("q.big_upload"));
  expect(q.ocsf_authentication).toBe(9 * n("q.ssh_burst") + n("q.ssh_outside"));
  expect(q.ocsf_network_activity).toBe(2 * n("q.big_upload"));
  // the content rules give detection findings too (ruling K4)
  expect(q.ocsf_detection_finding).toBe(n("q.tmp_exec") + n("q.ssh_burst") + n("q.encoded") + n("q.encoded_fp") + n("q.ssh_outside") + n("q.big_upload"));
  expect(stackProjectedBytes(DEFAULT)).toBeLessThanOrEqual(1_400_000_000);
});

test("an event is a burst of 2 to 4 alerts on one host within two hours, drawn from the line's own stream stack:noise:queue:<line>:burst:<day>", () => {
  const c = makeCompany(DEFAULT);
  for (const l of QUEUE_LINES) {
    for (let d = 0; d < 3; d++) {
      const sizes = queueBurstSizes(c, l, d);
      expect(sizes.length).toBe(queueLineDays(c, l).filter((x) => x === d).length);
      const r = stream(c.params.seed, `stack:noise:queue:${l.name}:burst:${d}`);
      expect(sizes).toEqual(sizes.map(() => r.int(BURST_MIN, BURST_MAX)));
      for (const n of sizes) expect(n >= BURST_MIN && n <= BURST_MAX).toBe(true);
    }
  }
  expect([BURST_MIN, BURST_MAX]).toEqual([2, 4]);
});
