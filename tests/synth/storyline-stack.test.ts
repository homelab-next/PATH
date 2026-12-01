// SPDX-License-Identifier: Apache-2.0
// Stack storylines: events named by kind and rendered by the noise's own renderers, plain rows only in the plain-row
// tables, the guid pool and event guids and uids, placement on the stack's agents, a storyline row the same shape as a
// background row of its kind, quiet over JSON leaves, and the derived tables counted in the truth's events. Generic
// storylines load and place as before.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, type Json } from "../../src/base/canonical";
import { sha256Hex } from "../../src/base/hash";
import { makeCompany, type Company } from "../../src/synth/company";
import { buildLake, type LakeBuild } from "../../src/synth/lake";
import { dayStart, dtOf, iso, TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { SYNTH_STORYLINES } from "../../src/synth/paths";
import { loadStorylines, parseStoryline, placeStorylines, StorylineError, type Placed } from "../../src/synth/storyline";
import { tablesOf, type Row } from "../../src/synth/tables";
import { EVENT_KINDS, kindFields } from "../../src/synth/stack/kinds";

const FIXTURES = join(import.meta.dir, "fixtures");
const STACK = join(FIXTURES, "stack");
const SPRAY = readFileSync(join(STACK, "fixture-stack-spray.yaml"), "utf8");
const SHAPES = readFileSync(join(STACK, "fixture-stack-shapes.yaml"), "utf8");
const P: SynthParams = { ...TINY_PARAMS, layout: "stack" };
const DAY = 86_400_000;

function spray(f: (o: any) => void): string {
  const o = Bun.YAML.parse(SPRAY) as any;
  f(o);
  return JSON.stringify(o);
}
function refusedWith(text: string, layout: "generic" | "stack"): string {
  let err: unknown = null;
  try { parseStoryline(text, layout); } catch (e) { err = e; }
  expect(err).toBeInstanceOf(StorylineError);
  return (err as Error).message;
}
const refused = (text: string, sentence: string, layout: "generic" | "stack" = "stack"): void => {
  expect(refusedWith(text, layout)).toBe(`storyline fixture-stack-spray: ${sentence}`);
};
const digest = (x: unknown): string => sha256Hex(canonical(JSON.parse(JSON.stringify(x)) as Json));

// ---- Step 1: parsing -------------------------------------------------------------------------------------------------

test("generic storylines load to the same objects as v0.5.0", () => {
  // digests of the parsed objects, recorded on the code before stack storylines existed
  expect(digest(parseStoryline(readFileSync(join(FIXTURES, "fixture-spray.yaml"), "utf8")))).toBe("a2b3a884ae4e2830e5faf984124dfa54c5e39cc97c9c1a04db7390ae4d4e0b19");
  expect(digest(parseStoryline(readFileSync(join(FIXTURES, "fixture-device.yaml"), "utf8")))).toBe("d82600f19417d50973fd56557b2c350b3dffd15d3fd4d52e3501d7e358a9198a");
  expect(digest(loadStorylines(SYNTH_STORYLINES))).toBe("9e62ad41f286cad01c54e97e7b1c2f4f8d48be7a8f34afdb01896a85ea7ae3e8");
  for (const s of loadStorylines(SYNTH_STORYLINES)) for (const e of s.events) expect(Object.keys(e)).toEqual(["table", "at", "at_ms", "repeat", "row"]);
});

test("a stack storyline's kind events parse to kind, on and fields; its plain events to table and row", () => {
  const s = parseStoryline(SPRAY, "stack");
  expect(s.events.map((e) => ("kind" in e ? e.kind : e.table))).toEqual(["honeypot_events", "sshd.failed", "sshd.failed", "sshd.accepted", "auditd.execve"]);
  const e = s.events[2]!;
  expect("kind" in e).toBe(true);
  if (!("kind" in e)) return;
  expect(Object.keys(e)).toEqual(["kind", "at", "at_ms", "repeat", "on", "fields"]);
  expect(e.on).toBe("{{server.name}}");
  expect(e.fields).toEqual({ user: "{{victim.account}}", ip: "{{attacker.address}}", method: "password", rule: 100402 });
  expect(loadStorylines(STACK, "stack").map((x) => x.id)).toEqual(["fixture-stack-shapes", "fixture-stack-spray"]);
});

test("each mistake of a stack storyline is refused with its sentence", () => {
  refused(spray((o) => { o.events[1].kind = "sshd.login"; }), `events[1] names kind sshd.login, which is not an event kind (${EVENT_KINDS.join(", ")})`);
  refused(spray((o) => { o.events[1].fields.colour = "red"; }), `events[1].fields has colour, which sshd.failed does not take (${kindFields("sshd.failed").join(", ")})`);
  refused(spray((o) => { o.events[1].fields.user = "{{villain.account}}"; }), "events[1].fields.user uses {{villain.account}}, and villain is not a param, a cast member, each or event");
  refused(spray((o) => { o.events[1].fields.user = true; }), "events[1].fields.user must be text or a number");
  refused(spray((o) => { delete o.events[1].on; }), "events[1] has no on: the agent the event happens on");
  refused(spray((o) => { o.events[1].on = "{{server.colour}}"; }), "events[1].on uses {{server.colour}}, and a host has no colour (name, ip, mac, mac_tail, site, owner, os, vendor)");
  refused(spray((o) => { o.events[1].row = {}; }), "events[1] has an unknown key row");
  refused(spray((o) => { o.events[0].fields = {}; }), "events[0] has an unknown key fields");
});

test("tables a stack storyline may not write, hand-written JSON and kinds in a generic storyline are refused", () => {
  const use = "use kind: with on: and fields:, and its rows are rendered as the background's are";
  refused(spray((o) => { o.events[0].table = "wazuh_events"; }), `events[0] names table wazuh_events, which is written only through event kinds: ${use}`);
  refused(spray((o) => { o.events[0].table = "wazuh_alerts"; }), `events[0] names table wazuh_alerts, which is derived from wazuh_events and cannot be written: ${use}; its derived rows follow`);
  refused(spray((o) => { o.events[0].table = "ocsf_authentication"; }), `events[0] names table ocsf_authentication, which is derived from wazuh_events and cannot be written: ${use}; its derived rows follow`);
  refused(spray((o) => { o.events[0].table = "wazuh_agents"; }), "events[0] names table wazuh_agents, which a stack storyline does not write (its plain-row tables are honeypot_events, itsm_change_request, ocsf_vulnerability_finding, safeline_attack_events, waf_requests)");
  refused(spray((o) => { o.events[0].row.data_json = "{}"; }), `events[0].row.data_json is a JSON or log column, which is never written by hand: ${use}`);
  refused(spray((o) => { o.events[0].row.full_log = "x"; }), `events[0].row.full_log is a JSON or log column, which is never written by hand: ${use}`);
  refused(spray((o) => { o.events[0].row.event_time = "2026-10-01T00:00:00.000Z"; }), "events[0]: the row may not give event_time; at gives the time");
  refused(spray((o) => { o.quiet = [{ value: "{{server.name}}", tables: ["ocsf_authentication"], days: [0, 0] }]; }), "quiet[0] names table ocsf_authentication, which is derived from wazuh_events: quiet wazuh_events and its derived rows follow");
  refused(spray((o) => { delete o.cast.server.where.platform; o.cast.tool = { pick: "guid" }; }), "cast tool picks guid, which is not a pool (user, host, site, external_address, external_domain, access_point, new_device, sha256)", "generic");
  // a host's platform is the stack's: a generic storyline may not pick by it
  refused(spray(() => {}), "cast server.where has an unknown key platform", "generic");
  // a generic storyline: a kind event, event guids and uids are the stack's
  const generic = JSON.stringify(Bun.YAML.parse(readFileSync(join(FIXTURES, "fixture-spray.yaml"), "utf8")));
  const g = (f: (o: any) => void): string => { const o = JSON.parse(generic); f(o); return JSON.stringify(o); };
  const gen = (text: string, sentence: string): void => expect(refusedWith(text, "generic")).toBe(`storyline fixture-spray: ${sentence}`);
  gen(g((o) => { o.events[1] = { kind: "sshd.accepted", at: "+00:12:30", on: "srv-db01", fields: {} }; }), "events[1] names an event kind, which only a stack storyline may; a generic storyline writes rows with table: and row:");
  gen(g((o) => { o.events[1].row.user = "{{event.guid}}"; }), "events[1].row.user uses {{event.guid}}, and an event has no guid (ts, index)");
  expect(refusedWith(spray((o) => { o.events[1].fields.user = "{{event.colour}}"; }), "stack")).toBe("storyline fixture-stack-spray: events[1].fields.user uses {{event.colour}}, and an event has no colour (ts, index, guid, uid, hex, num, size)");
});

// ---- Step 1: placing ---------------------------------------------------------------------------------------------------

let company: Company;
let placedSpray: Placed;
beforeAll(() => {
  company = makeCompany(P);
  const got = placeStorylines([parseStoryline(SPRAY, "stack")], company);
  expect(got.left_out).toEqual([]);
  placedSpray = got.placed[0]!;
});

test("kind events render through the kinds' renderers into wazuh_events; plain events into their table", () => {
  const pl = placedSpray;
  expect([...pl.rows.keys()]).toEqual(["honeypot_events", "wazuh_events"]);
  const archive = pl.rows.get("wazuh_events")!;
  expect(archive.length).toBe(4 + 1 + 1 + 1);
  const attacker = pl.cast.attacker![0]!.address!, server = pl.cast.server![0]!.name!, victim = pl.cast.victim![0]!.account!;
  for (const r of archive) {
    expect(Object.keys(r)).toEqual(["event_timestamp", "agent_id", "agent_name", "agent_ip", "rule_id", "rule_level", "rule_description", "decoder_name", "location", "full_log", "data_json", "ingested_at", "rule_mitre_ids", "rule_mitre_tactics"]);
    expect(r.agent_name).toBe(server);
  }
  expect(archive.map((r) => `${r.decoder_name}:${r.rule_id}`)).toEqual([...Array(4).fill("sshd:100401"), "sshd:100402", "sshd:100404", "auditd:100310"]);
  const accepted = archive[5]!;
  expect(JSON.parse(String(accepted.data_json))).toEqual({ srcip: attacker, srcport: expect.any(String), dstuser: victim });
  expect(String(accepted.full_log)).toContain(`Accepted password for ${victim} from ${attacker} port `);
  const others = pl.cast.others!.map((m) => m.account);
  expect(archive.slice(0, 4).map((r) => JSON.parse(String(r.data_json)).dstuser)).toEqual(others);
  const hp = pl.rows.get("honeypot_events")!;
  expect(hp.length).toBe(1);
  // scheduled on a whole minute, it falls within that minute, as the background's times fall
  const hpAt = Date.parse(String(hp[0]!.event_time)) - (Date.parse(pl.start) + 20 * 60_000);
  expect(hpAt).toBeGreaterThanOrEqual(0);
  expect(hpAt).toBeLessThan(60_000);
  expect(Date.parse(String(hp[0]!.ingested_at))).toBeGreaterThan(Date.parse(String(hp[0]!.event_time)));
  expect(hp[0]!.http_status).toBeNull();
  expect(hp[0]!.cred_username).toBe(victim);
  // placing twice gives the same rows
  const again = placeStorylines([parseStoryline(SPRAY, "stack")], makeCompany(P)).placed[0]!;
  expect(canonical([...again.rows.entries()] as unknown as Json)).toBe(canonical([...pl.rows.entries()] as unknown as Json));
});

test("on must render to an agent of the stack (a gateway only for a UniFi kind)", () => {
  const at = (f: (o: any) => void): string => {
    let err: unknown = null;
    try { placeStorylines([parseStoryline(spray(f), "stack")], company); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(StorylineError);
    return (err as Error).message;
  };
  expect(at((o) => { o.events[3].on = "srv-nowhere01"; })).toBe("storyline fixture-stack-spray: events[3]'s on renders to srv-nowhere01, which is not an agent of the stack");
  expect(at((o) => { o.events[3].on = "gw-a01"; })).toBe("storyline fixture-stack-spray: events[3]'s on renders to gw-a01, which is not an agent of the stack");
  expect(at((o) => { o.events[3].on = "{{victim.host}}"; })).toMatch(/^storyline fixture-stack-spray: events\[3\]: sshd\.accepted: agent ws-\d{4} is not a Linux host$/);
});

test("the guid pool and event guids and uids", () => {
  const got = placeStorylines([parseStoryline(SHAPES, "stack")], company);
  expect(got.left_out).toEqual([]);
  const pl = got.placed[0]!;
  const g = pl.cast.proc![0]!.value!;
  expect(g).toMatch(/^\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$/);
  const archive = pl.rows.get("wazuh_events")!;
  const sysmon1 = archive.map((r) => JSON.parse(String(r.data_json))).filter((d) => d.win?.system?.eventID === "1")[0]!;
  expect(sysmon1.win.eventdata.processGuid).toBe(g);
  expect(sysmon1.win.eventdata.parentProcessGuid).toMatch(/^\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$/);
  expect(sysmon1.win.eventdata.parentProcessGuid).not.toBe(g);
  expect(pl.rows.get("waf_requests")![0]!.request_id).toMatch(/^C[A-Za-z0-9]{17}$/);
  const sl = pl.rows.get("safeline_attack_events")![0]!;
  const secs = Math.floor(Date.parse(String(sl.event_time)) / 1000);
  // start_at is the event's second; end_at its last request's (never before the start); updated_at 1 to 60 s after, as the background's
  const req = Math.floor(Date.parse(String(pl.rows.get("waf_requests")![0]!.event_time)) / 1000);
  expect(sl.start_at).toBe(secs);
  expect(sl.end_at).toBe(Math.max(secs, req));
  expect(Number(sl.updated_at) - Number(sl.end_at)).toBeGreaterThanOrEqual(1);
  expect(Number(sl.updated_at) - Number(sl.end_at)).toBeLessThanOrEqual(60);
});

test("the stack's site and network of a row read agent_ip, src_endpoint_ip, ip, client_ip and src_ip", async () => {
  const { stackSiteOf, stackNetworkOf } = await import("../../src/synth/stack/events");
  const [a, b] = company.sites;
  const wsB = company.hosts.find((h) => h.site === b!.id)!;
  expect(stackSiteOf({ agent_ip: wsB.ip }, company)).toBe(b!.id);
  expect(stackSiteOf({ src_endpoint_ip: wsB.ip }, company)).toBe(b!.id);
  expect(stackSiteOf({ client_ip: "203.0.113.9", src_ip: wsB.ip }, company)).toBe(b!.id);
  expect(stackSiteOf({ ip: "203.0.113.9" }, company)).toBe("");
  expect(stackNetworkOf({ agent_ip: wsB.ip }, company)).toBe("corp");
  const guestIp = `10.${a!.index + 1}.${a!.guest_net}.7`;
  expect(stackNetworkOf({ client_ip: guestIp }, company)).toBe("guest");
  expect(stackSiteOf({ client_ip: guestIp }, company)).toBe(a!.id);
});

// ---- Step 3: shape, quiet, derived ------------------------------------------------------------------------------------

let dir: string;
let build: LakeBuild;
let db: Database;
let shapes: Placed;
let quietOf: ReturnType<typeof placeStorylines>["quiet"];
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pivot-storyline-stack-"));
  const c = makeCompany(P);
  const got = placeStorylines([parseStoryline(SHAPES, "stack"), parseStoryline(SPRAY, "stack")], c);
  expect(got.left_out).toEqual([]);
  shapes = got.placed.find((x) => x.storyline.id === "fixture-stack-shapes")!;
  quietOf = got.quiet;
  build = buildLake(join(dir, "lake.sqlite"), c, { sources: [got.source], transforms: [got.quiet] });
  db = new Database(build.file, { readonly: true });
});
afterAll(() => {
  db?.close();
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
});
const all = (sql: string, ...args: (string | number)[]): Row[] => db.query(sql).all(...args) as Row[];

/** Every key path of a JSON value (objects only; an array is a leaf). */
function paths(v: unknown, at = ""): string[] {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return [at];
  return Object.entries(v).flatMap(([k, x]) => paths(x, at === "" ? k : `${at}.${k}`)).sort();
}
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function format(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "real";
  const s = String(v);
  if (TIME.test(s)) return "time";
  if (/^\d+$/.test(s)) return "digits";
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return "ip";
  if (s.startsWith("{") || s.startsWith("[")) { try { JSON.parse(s); return s.startsWith("{") ? "object" : "array"; } catch { /* text */ } }
  return "text";
}
const shapeOf = (r: Row): string => canonical({ data: paths(JSON.parse(String(r.data_json))), columns: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, format(v)])) } as Json);
const own = (r: Row): string => `${r.event_timestamp}|${r.agent_name}|${r.full_log}`;

test("each storyline row has the shape of a background row of its kind", () => {
  const story = shapes.rows.get("wazuh_events")!;
  const mine = new Set(story.map(own));
  const noise = all("SELECT * FROM wazuh_events").filter((r) => !mine.has(own(r)));
  const byKind = new Map<string, Set<string>>();
  for (const r of noise) {
    const k = `${r.decoder_name}|${r.rule_id}`;
    const s = byKind.get(k) ?? new Set<string>();
    s.add(shapeOf(r));
    byKind.set(k, s);
  }
  let compared = 0;
  const unmatched: string[] = [];
  for (const r of story) {
    const k = `${r.decoder_name}|${r.rule_id}`;
    const seen = byKind.get(k);
    if (seen === undefined) continue; // a kind the TINY background does not render (a group change, a custom rule)
    compared++;
    if (!seen.has(shapeOf(r))) unmatched.push(k);
  }
  expect(unmatched).toEqual([]);
  expect(compared).toBeGreaterThanOrEqual(22);
});

test("quiet silences a value in any column and in any JSON leaf, never as a substring, and keeps the storylines' own rows", () => {
  const ws2 = shapes.cast.ws2![0]!;
  const dt = dtOf(Math.floor(Date.parse(shapes.start) / DAY) * DAY);
  const day = all("SELECT * FROM wazuh_events WHERE substr(event_timestamp, 1, 10) = ?", dt);
  const others = all("SELECT * FROM wazuh_events WHERE substr(event_timestamp, 1, 10) <> ?", dt);
  const mine = new Set(shapes.rows.get("wazuh_events")!.map(own));
  const leaf = (r: Row, v: string): boolean => {
    const walk = (x: unknown): boolean => x !== null && typeof x === "object" ? Object.values(x).some(walk) : String(x) === v;
    return walk(JSON.parse(String(r.data_json)));
  };
  // the other days hold such rows, so the quiet day's having none is the quiet's doing
  expect(others.some((r) => r.agent_name === ws2.name)).toBe(true);
  expect(others.some((r) => r.agent_name !== ws2.name && leaf(r, ws2.ip!))).toBe(true);
  expect(day.filter((r) => !mine.has(own(r)) && (r.agent_name === ws2.name || r.agent_ip === ws2.ip || leaf(r, ws2.ip!)))).toEqual([]);
  // the transform itself: a leaf equal to the value goes, a leaf holding it as a substring stays
  const archive = tablesOf("stack").find((t) => t.name === "wazuh_events")!;
  const dayNo = Math.round((Date.parse(`${dt}T00:00:00.000Z`) - dayStart(P, 0)) / DAY);
  const base: Row = { event_timestamp: `${dt}T12:00:00.000Z`, agent_id: "000", agent_name: "sec-mgr01", agent_ip: "198.51.100.1", rule_id: "100900", rule_level: 3, rule_description: "x", decoder_name: "unifi-cef", location: "x", full_log: "x", ingested_at: `${dt}T12:00:01.000Z`, rule_mitre_ids: "[]", rule_mitre_tactics: "[]" };
  const leafRow = { ...base, data_json: canonical({ srcip: ws2.ip! }) };
  const deepRow = { ...base, data_json: canonical({ a: { b: [ws2.name!] } }) };
  const subRow = { ...base, data_json: canonical({ data: `src=${ws2.ip} dst=203.0.113.9`, host: `${ws2.name}.corp.example` }) };
  const kept = quietOf.apply(archive, dayNo, [leafRow, deepRow, subRow], makeCompany(P));
  expect(kept).toEqual([subRow]);
});

test("the truth's events count every table the storyline's rows reach, the derived ones included", () => {
  const t = shapes.truth.events;
  const story = shapes.rows.get("wazuh_events")!;
  const times = new Set(story.map((r) => `${r.event_timestamp}|${r.agent_name}|${r.ingested_at}`));
  const logs = new Set(story.map((r) => String(r.full_log)));
  const expected: Record<string, number> = {
    wazuh_events: story.length,
    wazuh_alerts: all("SELECT full_log FROM wazuh_alerts").filter((r) => logs.has(String(r.full_log))).length,
    safeline_attack_events: 1, waf_requests: 1,
  };
  for (const name of ["ocsf_authentication", "ocsf_network_activity", "ocsf_dns_activity", "ocsf_http_activity", "ocsf_file_activity", "ocsf_detection_finding"]) {
    const n = all(`SELECT time, agent_name, ingested_at FROM ${name}`).filter((r) => times.has(`${r.time}|${r.agent_name}|${r.ingested_at}`)).length;
    if (n > 0) expected[name] = n;
  }
  expect(Object.fromEntries(t.map((e) => [e.table, e.rows]))).toEqual(expected);
  expect(t.map((e) => e.table)).toEqual([...t.map((e) => e.table)].sort());
  for (const name of ["wazuh_alerts", "ocsf_authentication", "ocsf_network_activity", "ocsf_dns_activity", "ocsf_http_activity", "ocsf_file_activity", "ocsf_detection_finding"]) expect(expected[name]).toBeGreaterThan(0);
  const alerts = t.find((e) => e.table === "wazuh_alerts")!;
  expect(Date.parse(alerts.first)).toBeGreaterThanOrEqual(Date.parse(shapes.start));
  // the spray: sshd and the /tmp command reach the alerts, authentication and detection findings
  const sp = placeStorylines([parseStoryline(SPRAY, "stack")], makeCompany(P)).placed[0]!.truth.events;
  expect(Object.fromEntries(sp.map((e) => [e.table, e.rows]))).toEqual({ honeypot_events: 1, wazuh_events: 7, wazuh_alerts: 7, ocsf_authentication: 6, ocsf_detection_finding: 3 });
});
