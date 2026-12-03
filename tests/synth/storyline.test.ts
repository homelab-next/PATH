// SPDX-License-Identifier: Apache-2.0
// The storyline engine: a manifest parsed and checked, placed into the period, its cast drawn and its rows written.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, type Json } from "../../src/base/canonical";
import { makeCompany, type Company } from "../../src/synth/company";
import { buildLake, type LakeBuild } from "../../src/synth/lake";
import { dayStart, dtOf, iso, TINY_PARAMS } from "../../src/synth/params";
import { loadStorylines, parseStoryline, placeStorylines, StorylineError, type Placed } from "../../src/synth/storyline";
import { TABLES } from "../../src/synth/tables";
import { readGroundTruth } from "../../src/synth/truth";

const FIXTURES = join(import.meta.dir, "fixtures");
const SPRAY = readFileSync(join(FIXTURES, "fixture-spray.yaml"), "utf8");
const DEVICE = readFileSync(join(FIXTURES, "fixture-device.yaml"), "utf8");
const H = 3_600_000, M = 60_000, S = 1000, DAY = 24 * H;

/** The spray fixture as an object, changed by `f`, written back as YAML (JSON is YAML). */
function spray(f: (o: any) => void): string {
  const o = Bun.YAML.parse(SPRAY) as any;
  f(o);
  return JSON.stringify(o);
}
const refused = (text: string, sentence: string): void => {
  let err: unknown = null;
  try { parseStoryline(text); } catch (e) { err = e; }
  expect(err).toBeInstanceOf(StorylineError);
  expect((err as Error).message).toBe(`storyline fixture-spray: ${sentence}`);
};

test("a storyline parses to its id, title, case type and span", () => {
  const s = parseStoryline(SPRAY);
  expect(s.id).toBe("fixture-spray");
  expect(s.title).toBe("A synthetic password spray from outside, for the storyline tests");
  expect(s.malicious).toBe(true);
  expect(s.case_type).toBe("suspicious-signin");
  expect(s.span_days).toBe(1);
  expect(Object.keys(s.cast)).toEqual(["attacker", "victim", "others", "tool"]);
  expect(s.cast.others!.count).toBe(5);
  expect(s.events.map((e) => e.at_ms)).toEqual([10 * M, 12 * M + 30 * S, H]);
  const d = parseStoryline(DEVICE);
  expect([d.id, d.malicious, d.case_type, d.span_days]).toEqual(["fixture-device", false, "unknown-device", 2]);
  expect(d.events[1]!.at_ms).toBe(DAY + H);
});

test("each mistake is refused with its sentence", () => {
  refused(spray((o) => { o.colour = "red"; }), "the manifest has an unknown key colour");
  refused(spray((o) => { o.task.window.middle = 1; }), "task.window has an unknown key middle");
  refused(spray((o) => { o.events[0].table = "logins"; }), "events[0] names table logins, which is not a table of the lake");
  refused(spray((o) => { o.events[1].row.colour = "red"; }), "events[1]: table signins has no column colour");
  refused(spray((o) => { o.events[1].row.ts = "2026-10-01T00:00:00.000Z"; }), "events[1]: the row may not give ts or dt; at gives the time");
  refused(spray((o) => { o.cast.attacker.pick = "router"; }), "cast attacker picks router, which is not a pool (user, host, site, external_address, external_domain, access_point, new_device, sha256)");
  refused(spray((o) => { o.events[1].row.user = "{{villain.account}}"; }), "events[1].row.user uses {{villain.account}}, and villain is not a param, a cast member, each or event");
  refused(spray((o) => { o.events[1].row.user = "{{victim.colour}}"; }), "events[1].row.user uses {{victim.colour}}, and a user has no colour (account, mailbox, name, site, host, ip)");
  refused(spray((o) => { o.events[1].row.user = "{{params.colour}}"; }), "events[1].row.user uses {{params.colour}}, and params has no colour");
  refused(spray((o) => { o.events[1].row.user = "{{each.account}}"; }), "events[1].row.user uses {{each.account}}, and each is only for a repeat over a cast list");
  refused(spray((o) => { o.truth.summary = "{{event.ts}}"; }), "truth.summary uses {{event.ts}}, and event is only for an event's row");
  refused(spray((o) => { o.params.attempts = "many"; }), "cast others has a count that is not a whole number once rendered (many)");
  refused(spray((o) => { o.events[0].repeat = { every_s: 20, jitter_s: 5 }; }), "events[0] repeats with neither over nor count");
  refused(spray((o) => { o.span_days = 0; }), "span_days must be a whole number of 1 or more");
  refused(spray((o) => { o.events[2].at = "+23:00:00"; }), "events[2] ends past its span of 1 day");
  refused(spray((o) => { o.truth.summary = `${"x".repeat(580)} {{attacker.domain}}`; }), "the truth's summary may be 613 characters long once rendered, over 600");
  refused(spray((o) => { o.truth.findings = Array.from({ length: 13 }, () => o.truth.findings[0]); }), "the truth has 13 findings, more than 12");
  refused(spray((o) => { o.truth.findings[1].claim = "y".repeat(301); }), "truth.findings[1]'s claim may be 301 characters long once rendered, over 300");
  refused(spray((o) => { o.truth.findings[0].likelihood = "probable"; }), "truth.findings[0]'s likelihood probable is not one of the seven terms (almost no chance, very unlikely, unlikely, roughly even chance, likely, very likely, almost certain)");
  refused(spray((o) => { o.truth.findings[0].confidence = "total"; }), "truth.findings[0]'s confidence total is not low, moderate or high");
  refused(spray((o) => { o.task.starting = []; }), "the task has no starting value");
  refused(spray((o) => { o.task.question = "Who signed in?"; }), "the task's question does not hold its first starting value, {{attacker.address}}");
  refused(spray((o) => { o.task.seed_route = []; }), "the task's seed_route is empty");
  expect(() => parseStoryline("kind: storyline\ntitle: no id\n")).toThrow(StorylineError);
  expect(() => parseStoryline("kind: storyline\ntitle: no id\n")).toThrow(/^storyline \(no id\): /);
});

// the build writes the source-health truths as source-health-<k>.json beside the storylines' own truths
test("a storyline id that the source-health truths use is refused", () => {
  const text = spray((o) => { o.id = "source-health-1"; });
  let err: unknown = null;
  try { parseStoryline(text); } catch (e) { err = e; }
  expect(err).toBeInstanceOf(StorylineError);
  expect((err as Error).message).toBe("storyline source-health-1: the id prefix source-health- is reserved for the source-health truths");
});

test("loadStorylines gives the folder's storylines by id, and refuses two with one id", () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-story-"));
  try {
    writeFileSync(join(dir, "b.yaml"), SPRAY);
    writeFileSync(join(dir, "a.yaml"), DEVICE);
    writeFileSync(join(dir, "notes.txt"), "not a storyline");
    expect(loadStorylines(dir).map((s) => s.id)).toEqual(["fixture-device", "fixture-spray"]);
    writeFileSync(join(dir, "c.yaml"), SPRAY);
    expect(() => loadStorylines(dir)).toThrow(new StorylineError("storyline fixture-spray: two storylines have this id (b.yaml, c.yaml)"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadStorylines takes the layout: a generic storyline names generic tables, and the stack layout refuses them with the sentence", () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-story-"));
  try {
    writeFileSync(join(dir, "b.yaml"), SPRAY);
    expect(loadStorylines(dir, "generic").map((s) => s.id)).toEqual(["fixture-spray"]);
    expect(() => loadStorylines(dir, "stack")).toThrow(new StorylineError("storyline fixture-spray: events[0] names table signins, which is not a table of the lake"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- placing: TINY_PARAMS, the two fixtures, one lake with them and one without, built once.

let dir: string;
let company: Company;
let placed: Placed[];
let withRows: LakeBuild;
let without: LakeBuild;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pivot-story-lake-"));
  company = makeCompany(TINY_PARAMS);
  const r = placeStorylines([parseStoryline(DEVICE), parseStoryline(SPRAY)], company);
  expect(r.left_out).toEqual([]);
  placed = r.placed;
  withRows = buildLake(join(dir, "with.sqlite"), company, { sources: [r.source] });
  without = buildLake(join(dir, "without.sqlite"), company);
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

const of = (id: string): Placed => placed.find((p) => p.storyline.id === id)!;
const castOf = (p: Placed): Json => p.cast as unknown as Json;
const rowsOf = (file: string, table: string): Record<string, Json>[] => {
  const db = new Database(file, { readonly: true });
  try { return db.query(`SELECT * FROM "${table}" ORDER BY rowid`).all() as Record<string, Json>[]; } finally { db.close(); }
};

test("the cast is the same for the same seed and another for another seed", () => {
  const again = placeStorylines([parseStoryline(DEVICE), parseStoryline(SPRAY)], makeCompany(TINY_PARAMS)).placed;
  expect(again.map((p) => p.truth)).toEqual(placed.map((p) => p.truth));
  expect(again.map((p) => [...p.rows.entries()])).toEqual(placed.map((p) => [...p.rows.entries()]));
  const other = placeStorylines([parseStoryline(SPRAY)], makeCompany({ ...TINY_PARAMS, seed: 16 })).placed[0]!;
  expect(canonical(castOf(other))).not.toBe(canonical(castOf(of("fixture-spray"))));
  expect(other.truth.summary).not.toBe(of("fixture-spray").truth.summary);
});

test("the rows are in the lake built with the storyline's source, at the times the offsets say, with dt of their ts", () => {
  const p = of("fixture-spray");
  const start = Date.parse(p.start);
  expect(new Date(start).getUTCHours()).toBe(2);
  const success = p.rows.get("signins")!.find((r) => r.outcome === "success")!;
  expect(success.ts).toBe(iso(start + 12 * M + 30 * S));
  const proc = p.rows.get("process_start")![0]!;
  expect(proc.ts).toBe(iso(start + H));
  const victim = company.users.find((u) => u.account === success.user)!;
  expect(proc.host).toBe(victim.host);
  expect(proc.pid).toBe(4242);
  for (const pl of placed) {
    for (const [table, rows] of pl.rows) {
      const lake = rowsOf(withRows.file, table).map((r) => canonical(r));
      for (const r of rows) {
        const t = TABLES.find((x) => x.name === table)!;
        const full: Record<string, Json> = {};
        for (const c of t.columns) full[c.name] = c.name === "dt" ? dtOf(Date.parse(r.ts as string)) : (r[c.name] as Json);
        expect(lake).toContain(canonical(full));
      }
    }
  }
  // A column the row does not give takes the noise's value for its subject: the device's site, from its address.
  const lease = of("fixture-device").rows.get("dhcp_leases")![0]!;
  const ip = lease.ip as string;
  expect(lease.site).toBe(company.sites[Number(ip.split(".")[1]) - 1]!.id);
  expect(lease.lease_end).toBe("");
});

test("a repeat over a cast list writes one row a member, every_s apart within the jitter", () => {
  const p = of("fixture-spray");
  const start = Date.parse(p.start);
  const failures = p.rows.get("signins")!.filter((r) => r.outcome === "failure");
  expect(failures.length).toBe(5);
  const users = failures.map((r) => r.user as string);
  expect(new Set(users).size).toBe(5);
  const victim = p.rows.get("signins")!.find((r) => r.outcome === "success")!.user;
  expect(users).not.toContain(victim);
  failures.forEach((r, i) => {
    const t = Date.parse(r.ts as string) - (start + 10 * M + i * 20 * S);
    expect(t).toBeGreaterThanOrEqual(0);
    expect(t).toBeLessThanOrEqual(5 * S);
  });
  const leases = of("fixture-device").rows.get("dhcp_leases")!;
  expect(leases.length).toBe(3);
  for (let i = 1; i < leases.length; i++) {
    const gap = Date.parse(leases[i]!.ts as string) - Date.parse(leases[i - 1]!.ts as string);
    expect(Math.abs(gap - 3600 * S)).toBeLessThanOrEqual(60 * S);
  }
});

// ---- the edges.

test("a storyline of three days in a period of three days is placed at day 0; one of four days is left out and named", () => {
  const c = makeCompany({ ...TINY_PARAMS, days: 3 });
  const three = spray((o) => { o.id = "three-days"; o.span_days = 3; o.start = { earliest: 0.9, latest: 1, hour: 2 }; });
  const four = spray((o) => { o.id = "four-days"; o.span_days = 4; });
  const r = placeStorylines([parseStoryline(three), parseStoryline(four)], c);
  expect(r.placed.map((p) => p.storyline.id)).toEqual(["three-days"]);
  expect(r.placed[0]!.start).toBe(iso(dayStart(c.params, 0) + 2 * H));
  expect(r.left_out).toEqual([{ id: "four-days", why: "it spans 4 days and the period has 3" }]);
});

test("two storylines that pick a user never get the same one", () => {
  const accounts = (p: Placed): string[] => Object.values(p.cast).flat().filter((m) => "mailbox" in m).map((m) => m.account!);
  const a = accounts(of("fixture-spray")), b = accounts(of("fixture-device"));
  expect(a.length).toBe(6);
  expect(b.length).toBe(1);
  expect(a).not.toContain(b[0]!);
  // Copies of one storyline, each drawing three users, never share one; when the company runs out, the next is left out.
  const copies = Array.from({ length: 3 }, (_, i) => parseStoryline(spray((o) => { o.id = `spray-${i}`; o.params.attempts = 2; })));
  const seen = placeStorylines(copies, company).placed.flatMap(accounts);
  expect(seen.length).toBe(9);
  expect(new Set(seen).size).toBe(seen.length);
  const many = Array.from({ length: 4 }, (_, i) => parseStoryline(spray((o) => { o.id = `spray-${i}`; })));
  const r = placeStorylines(many, company);
  expect(r.placed.map((p) => p.storyline.id)).toEqual(["spray-0"]);
  expect(r.left_out.map((x) => x.id)).toEqual(["spray-1", "spray-2", "spray-3"]);
  expect(r.left_out[0]!.why).toMatch(/^cast \w+ needs \d+ users? and the company has \d+ left$/);
});

test("a new_device is in no row of assets and its address is on a guest network", () => {
  const p = of("fixture-device");
  const lease = p.rows.get("dhcp_leases")![0]!;
  const assets = rowsOf(withRows.file, "assets");
  for (const a of assets) {
    expect(a.mac).not.toBe(lease.mac);
    expect(a.host).not.toBe(lease.hostname);
    expect(a.ip).not.toBe(lease.ip);
  }
  const [ten, site, net] = (lease.ip as string).split(".").map(Number);
  expect(ten).toBe(10);
  const s = company.sites[site! - 1]!;
  expect(net).toBeGreaterThanOrEqual(s.guest_net);
  expect(lease.network).toBe("guest");
  // An invented vendor's block: a universal address, not a locally administered one.
  expect(Number.parseInt((lease.mac as string).slice(0, 2), 16) & 0x02).toBe(0);
  const random = parseStoryline(DEVICE.replace("where: { vendor: Example Screens }", "where: { random_mac: true }"));
  const rp = placeStorylines([random], company).placed[0]!;
  expect(Number.parseInt((rp.rows.get("dhcp_leases")![0]!.mac as string).slice(0, 2), 16) & 0x02).toBe(2);
});

test("the rows of a storyline are not in the lake built without its source: the lake's digest differs by exactly those rows", () => {
  expect(withRows.digest).not.toBe(without.digest);
  for (const t of TABLES) {
    const a = rowsOf(withRows.file, t.name).map((r) => canonical(r));
    const b = rowsOf(without.file, t.name).map((r) => canonical(r));
    const left = new Map<string, number>();
    for (const x of a) left.set(x, (left.get(x) ?? 0) + 1);
    for (const x of b) {
      const n = left.get(x) ?? 0;
      expect(n).toBeGreaterThan(0);
      left.set(x, n - 1);
    }
    const extra = [...left.entries()].flatMap(([k, n]) => Array.from({ length: n }, () => k)).sort();
    const added = placed.flatMap((p) => p.rows.get(t.name) ?? []).map((r) => {
      const full: Record<string, Json> = {};
      for (const c of t.columns) full[c.name] = c.name === "dt" ? dtOf(Date.parse(r.ts as string)) : (r[c.name] as Json);
      return canonical(full);
    }).sort();
    expect(extra).toEqual(added);
  }
});

test("{{member.mac_tail}} is the last two octets of a host's or a new device's MAC, as the WiFi controller writes them", () => {
  const text = DEVICE.replace('message: "{{device.name}} connected to {{ap.name}}"', 'message: "{{device.name}} {{device.mac_tail}} connected to {{ap.name}}. {{pc.mac_tail}}"')
    .replace("  ap: { pick: access_point }", "  ap: { pick: access_point }\n  pc: { pick: host }");
  const p = placeStorylines([parseStoryline(text)], company).placed[0]!;
  const device = p.cast.device![0]!, pc = p.cast.pc![0]!;
  expect(device.mac_tail).toBe(device.mac!.slice(-5));
  expect(pc.mac_tail).toBe(pc.mac!.slice(-5));
  expect(device.mac_tail).toMatch(/^[0-9a-f]{2}:[0-9a-f]{2}$/);
  expect(p.rows.get("wifi_events")![0]!.message).toBe(`${device.name} ${device.mac_tail} connected to ${p.cast.ap![0]!.name}. ${pc.mac_tail}`);
  refused(spray((o) => { o.events[1].row.user = "{{victim.mac_tail}}"; }), "events[1].row.user uses {{victim.mac_tail}}, and a user has no mac_tail (account, mailbox, name, site, host, ip)");
});

/** The spray fixture with its victim's workstation quiet in the noise's flows and process starts for the storyline's first day. */
const quietSpray = (q: unknown): string => spray((o) => { o.quiet = q; });

test("quiet: a storyline silences a cast member in the noise of the tables it names, on the days it names, and keeps its own rows", () => {
  const s = parseStoryline(quietSpray([{ value: "{{victim.ip}}", tables: ["flows"], days: [0, 0] }, { value: "{{victim.host}}", tables: ["process_start"], days: [0, 0] }]));
  expect(s.quiet).toEqual([{ value: "{{victim.ip}}", tables: ["flows"], days: [0, 0] }, { value: "{{victim.host}}", tables: ["process_start"], days: [0, 0] }]);
  expect(parseStoryline(SPRAY).quiet).toEqual([]);
  refused(quietSpray([{ value: "{{victim.ip}}", tables: ["logins"], days: [0, 0] }]), "quiet[0] names table logins, which is not a table of the lake");
  refused(quietSpray([{ value: "{{victim.ip}}", tables: ["flows"], days: [0, 1] }]), "quiet[0]'s days must be two whole numbers within its span of 1 day, the first not after the second");
  refused(quietSpray([{ value: "{{others.ip}}", tables: ["flows"], days: [0, 0] }]), "quiet[0]'s value must be one {{member.field}} of a cast member that is not a list");
  refused(quietSpray([{ value: "{{victim.ip}}", tables: ["flows"], days: [0, 0], colour: 1 }]), "quiet[0] has an unknown key colour");

  const c = makeCompany(TINY_PARAMS);
  const r = placeStorylines([s], c);
  const p = r.placed[0]!;
  const victim = p.cast.victim![0]!;
  const day = p.start.slice(0, 10);
  const file = buildLake(join(dir, "quiet.sqlite"), c, { sources: [r.source], transforms: [r.quiet] }).file;
  const db = new Database(file, { readonly: true });
  try {
    const n = (sql: string, ...args: string[]): number => Number((db.query(sql).get(...args) as { n: number }).n);
    expect(n("SELECT count(*) AS n FROM flows WHERE dt = ? AND (src_ip = ? OR dst_ip = ?)", day, victim.ip!, victim.ip!)).toBe(0);
    // its own rows stay: the storyline's process start on the victim's host is there, and only it
    const own = p.rows.get("process_start")!.filter((x) => x.host === victim.host && String(x.ts).slice(0, 10) === day).length;
    expect(own).toBeGreaterThan(0);
    expect(n("SELECT count(*) AS n FROM process_start WHERE dt = ? AND host = ?", day, victim.host!)).toBe(own);
    // the noise of the other days, and of the plain lake that day, has the rows
    const plain = new Database(without.file, { readonly: true });
    try {
      expect(Number((plain.query("SELECT count(*) AS n FROM flows WHERE dt = ? AND (src_ip = ? OR dst_ip = ?)").get(day, victim.ip!, victim.ip!) as { n: number }).n)).toBeGreaterThan(0);
    } finally { plain.close(); }
    expect(n("SELECT count(*) AS n FROM flows WHERE dt <> ? AND (src_ip = ? OR dst_ip = ?)", day, victim.ip!, victim.ip!)).toBeGreaterThan(0);
  } finally {
    db.close();
  }
  // with no quiet, the transform changes nothing
  const none = placeStorylines([parseStoryline(SPRAY)], c);
  const rows = [{ ts: "2026-10-01T10:00:00.000Z", src_ip: victim.ip! }];
  expect(none.quiet.apply(TABLES.find((t) => t.name === "flows")!, 0, rows, c)).toEqual(rows);
});

// ---- truth.parts: templated like the claims, checked against the rendered truth.

/** The spray fixture with the four parts of a malicious storyline. */
const withParts = (f: (o: any) => void = () => {}): string => spray((o) => {
  o.truth.claims_weight = 50;
  o.truth.parts = [
    { id: "verdict", scorer: "label", field: "verdict", weight: 30, truth: "hostile" },
    { id: "not-benign", scorer: "forbid", field: "verdict", values: ["benign"] },
    { id: "entities", scorer: "set", field: "entities", weight: 10, truth: [{ key: "address:{{attacker.address}}" }, "Account:{{victim.account}}"], beta2: 1 },
    { id: "window", scorer: "interval", field: "window", weight: 10, truth: { from: "+00:10:00", to: "+01:00:00" }, slack_ms: 900000 },
  ];
  f(o);
});

test("a storyline's parts are rendered with its cast's values, its window from its start, in a format 2 truth", () => {
  const s = parseStoryline(withParts());
  const p = placeStorylines([s], makeCompany(TINY_PARAMS)).placed[0]!;
  const t = p.truth;
  const start = Date.parse(p.start);
  const attacker = p.cast.attacker![0]!.address!, victim = p.cast.victim![0]!.account!;
  expect([t.format, t.kind, t.claims_weight]).toEqual([2, "storyline", 50]);
  expect(t.parts).toEqual([
    { id: "verdict", scorer: "label", field: "verdict", weight: 30, truth: "hostile" },
    { id: "not-benign", scorer: "forbid", field: "verdict", values: ["benign"] },
    { id: "entities", scorer: "set", field: "entities", weight: 10, truth: [{ key: `address:${attacker.toLowerCase()}` }, { key: `account:${victim.toLowerCase()}` }], beta2: 1 },
    { id: "window", scorer: "interval", field: "window", weight: 10, truth: { from: iso(start + 10 * M), to: iso(start + H) }, slack_ms: 900000 },
  ]);
  expect(JSON.stringify(t)).not.toContain("{{");
  expect(readGroundTruth(new TextEncoder().encode(canonical(t as unknown as Json)))).toEqual(t);
});

test("a storyline with no parts renders parts [] and claims_weight 100", () => {
  for (const p of placed) {
    expect([p.truth.format, p.truth.kind, p.truth.claims_weight]).toEqual([2, "storyline", 100]);
    expect(p.truth.parts).toEqual([]);
  }
});

test("each mistake in truth.parts is refused with its sentence when the storyline loads", () => {
  refused(withParts((o) => { o.truth.parts[0].truth = "benign"; }), "truth.parts[0]: a malicious storyline's verdict is hostile, not benign");
  refused(withParts((o) => { o.malicious = false; }), "truth.parts[0]: a storyline that is not malicious has a verdict other than hostile");
  refused(withParts((o) => { o.truth.parts[2].truth[0] = { key: "address:{{victim.ip}}" }; }), "truth.parts[2].truth[0]'s key address:{{victim.ip}} is not the type:value of one of the truth's entities");
  refused(withParts((o) => { o.truth.parts[2].truth[0] = { key: "{{attacker.address}}" }; }), "truth.parts[2].truth[0]'s key {{attacker.address}} is not the type:value of one of the truth's entities");
  refused(withParts((o) => { o.truth.parts[2].truth[0] = { key: "address:{{villain.address}}" }; }), "truth.parts[2].truth[0].key uses {{villain.address}}, and villain is not a param, a cast member, each or event");
  refused(withParts((o) => { o.truth.parts[0].scorer = "interval"; }), "truth.parts[0]: the interval scorer does not read verdict (it reads window)");
  refused(withParts((o) => { o.truth.parts[1].id = "verdict"; }), "truth.parts[1]'s id verdict is used twice");
  refused(withParts((o) => { o.truth.parts[0].field = "disposition"; }), "truth.parts[0]: the label scorer does not read disposition (it reads verdict, route, category, inquiry, deconfliction, notify, referral, claims)");
  refused(withParts((o) => { o.truth.parts[3].truth.from = "soon"; }), "truth.parts[3].truth.from must be an offset (+HH:MM:SS or +Nd HH:MM:SS)");
  refused(withParts((o) => { o.truth.parts[3].truth = { from: "+01:00:00", to: "+00:10:00" }; }), "truth.parts[3].truth must be { from, to }, ISO times with to not before from");
  refused(withParts((o) => { o.truth.parts = Array.from({ length: 9 }, (_, i) => ({ ...o.truth.parts[0], id: `v${i}` })); }), "there are 9 parts, more than 8");
  refused(withParts((o) => { delete o.truth.claims_weight; }), "truth.parts are given without truth.claims_weight");
  refused(withParts((o) => { delete o.truth.parts; }), "truth.claims_weight is given without truth.parts");
  refused(withParts((o) => { o.truth.claims_weight = 101; }), "truth.claims_weight must be a whole number from 0 to 100");
  refused(withParts((o) => { o.truth.parts[2].truth[0] = { key: `address:{{attacker.address}}${"x".repeat(190)}` }; }), "truth.parts[2].truth[0]'s key may be 213 characters long once rendered, over 200");
});

test("a window that is not within the events' span, give or take its slack, is refused when the storyline is placed", () => {
  const late = parseStoryline(withParts((o) => { o.truth.parts[3].truth = { from: "+00:10:00", to: "+01:20:00" }; }));
  let err: unknown = null;
  try { placeStorylines([late], makeCompany(TINY_PARAMS)); } catch (e) { err = e; }
  expect(err).toBeInstanceOf(StorylineError);
  expect((err as Error).message).toMatch(/^storyline fixture-spray: truth\.parts\[3\]'s window \S+ to \S+ is not within the events' span \S+ to \S+, give or take 900000 ms$/);
  // Within the slack, it is placed.
  const near = parseStoryline(withParts((o) => { o.truth.parts[3].truth = { from: "+00:00:00", to: "+01:10:00" }; }));
  expect(placeStorylines([near], makeCompany(TINY_PARAMS)).placed.length).toBe(1);
});
