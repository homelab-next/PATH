// SPDX-License-Identifier: Apache-2.0
// The effects build (slice 25, task 1): response_actions exists and is empty, tagged rows change no byte of the lake, truth/effects.json names them and reads back,
// a mess transform that changes a tagged row is refused (never silently dropped), and every refusal writes nothing. A test-only storyline folder carries the beats.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, SynthRefused } from "../../src/synth/build";
import { makeCompany } from "../../src/synth/company";
import { readEffectTable, type EffectTable } from "../../src/synth/effects/table";
import { iso, TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { loadStorylines, placeStorylines } from "../../src/synth/storyline";
import { tablesOf, timeOf } from "../../src/synth/tables";

const DAY = 86_400_000, H = 3_600_000;
const STACK: SynthParams = { ...TINY_PARAMS, layout: "stack" };
const EFF = { ...STACK, effects: true };

const STORY = (id: string, extra: { effects?: string; events?: string; span?: number } = {}): string => `kind: storyline
id: ${id}
title: A synthetic effects storyline for the effects build tests
malicious: true
case_type: suspicious-signin
span_days: ${extra.span ?? 2}
start: { earliest: 0.0, latest: 0.4, hour: 1 }
params: { attempts: 4 }
cast:
  attacker: { pick: external_address, where: { verdict: unknown } }
  server: { pick: host, where: { role: server, platform: linux } }
  victim: { pick: user, where: { role: staff } }
  others: { pick: user, where: { role: staff }, count: "{{params.attempts}}", distinct_from: [victim] }
${extra.effects ?? `effects:
  beats:
    - { name: spray, role: harm, stops: [{ action: isolate_host, target: { type: host, value: "{{server.name}}" }, until: "+1d 04:00:00" }] }
    - { name: cut, role: collateral, stops: [{ action: disable_account, target: { type: account, value: "{{victim.account}}" }, until: "+1d 04:00:00" }] }
    - { name: shown, role: response, revealed_by: spray }
`}events:
${extra.events ?? `  - table: honeypot_events
    at: "+00:20:00"
    row: { source: ssh-trap, honeypot_host: dmz-hp01, peer_ip: "{{attacker.address}}", event_type: login.failed, src_ip: "{{attacker.address}}", dest_port: 22, proto: tcp, cred_username: "{{victim.account}}", cred_password: synthpw-1a2b }
  - kind: sensor.connection
    at: "+1d 02:00:00"
    beat: spray
    repeat: { count: 5, every_s: 30, jitter_s: 5 }
    on: "{{server.name}}"
    fields: { src_ip: "{{server.ip}}", dst_ip: "{{attacker.address}}", dst_port: 443, bytes_out: 3200, bytes_in: 5400, pkts_out: 12, pkts_in: 10, duration_s: 59, conn_state: SF }
  - kind: sensor.dns
    at: "+1d 02:10:00"
    beat: cut
    on: "{{server.name}}"
    fields: { src_ip: "{{server.ip}}", dst_ip: 198.51.100.53, query: sync.example.test, qtype: A, answer: "{{attacker.address}}" }
  - kind: sensor.connection
    at: "+1d 05:10:00"
    beat: shown
    on: "{{server.name}}"
    fields: { src_ip: "{{server.ip}}", dst_ip: "{{attacker.address}}", dst_port: 443, conn_state: REJ }
`}task:
  title: SSH sign-ins from {{attacker.address}}
  question: Who signed in over SSH from {{attacker.address}}, and did any attempt succeed?
  starting: [{ type: address, value: "{{attacker.address}}" }]
  window: { before_days: 1, after_days: 1 }
  want: account
  seed_route: [address_to_ssh_logins]
truth:
  summary: "{{attacker.address}} tried {{params.attempts}} accounts on {{server.name}} and got into {{victim.account}}."
  entities:
    - { role: attacker, type: address, value: "{{attacker.address}}" }
    - { role: victim, type: account, value: "{{victim.account}}" }
    - { role: target, type: host, value: "{{server.name}}" }
  findings:
    - { claim: "{{attacker.address}} failed SSH sign-ins to many accounts in a few minutes", likelihood: almost certain, confidence: high }
`;

let base = "";
const folder = (name: string, text: string, id = "effects-fixture"): string => {
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.yaml`), text);
  return dir;
};
beforeAll(() => { base = mkdtempSync(join(tmpdir(), "pivot-effects-build-")); });
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

/** The same storyline with its effects block and its beat keys removed (an effects build, with nothing tagged). */
const untagged = (): string => STORY("effects-fixture").replace(/^effects:\n  beats:\n(?:    - .*\n)+/m, "").replace(/^    beat: .*\n/gm, "");

const effectsOf = (b: { truth: string }): EffectTable => {
  const r = readEffectTable(readFileSync(join(b.truth, "effects.json")));
  if (typeof r === "string") throw new Error(r);
  return r;
};

test("an effects build has an empty response_actions table of the ruled columns, and writes truth/effects.json", () => {
  const b = buildSynth(join(base, "one"), EFF as never, { storylines: folder("s-one", STORY("effects-fixture")) });
  expect(b.params.effects).toBe(true);
  expect(b.tables.find((t) => t.name === "response_actions")).toEqual({ name: "response_actions", rows: 0, bytes: 0 });
  expect(b.tables.map((t) => t.name)).toEqual(tablesOf("stack", false, false, false, true).map((t) => t.name));
  const db = new Database(b.lake, { readonly: true });
  try {
    expect((db.query("PRAGMA table_info(response_actions)").all() as { name: string; type: string }[]).map((c) => `${c.name} ${c.type}`)).toEqual(["ts TEXT", "action TEXT", "target TEXT", "actor TEXT", "ticket TEXT", "result TEXT"]);
    expect((db.query("SELECT count(*) AS n FROM response_actions").get() as { n: number }).n).toBe(0);
    const meta = Object.fromEntries((db.query("SELECT key, value FROM _lake_meta").all() as { key: string; value: string }[]).map((r) => [r.key, r.value]));
    expect(JSON.parse(meta.params!).effects).toBe(true);
  } finally { db.close(); }
  expect(existsSync(join(b.truth, "effects.json"))).toBe(true);
  expect(effectsOf(b).lake_digest).toBe(b.digest);
});

test("the source catalogue of an effects build holds response-actions with a pivot by target, and a plain build does not", () => {
  const on = buildSynth(join(base, "cat-on"), EFF as never, { storylines: folder("s-cat", STORY("effects-fixture")) });
  const src = Bun.YAML.parse(readFileSync(join(on.root, "sources", "response-actions.yaml"), "utf8")) as { id: string; tables: { name: string }[]; connector: string };
  expect(src.id).toBe("response-actions");
  expect(src.tables.map((t) => t.name)).toEqual(["response_actions"]);
  expect(readFileSync(join(on.root, "sources", "response-actions.yaml"), "utf8")).toContain("modelled");
  const pivots = Bun.YAML.parse(readFileSync(join(on.root, "pivots-effects.yaml"), "utf8")) as { pivots: { id: string; source: string; query: string }[] };
  expect(pivots.pivots.length).toBe(1);
  expect(pivots.pivots[0]!.source).toBe("response-actions");
  expect(pivots.pivots[0]!.query).toContain("where target = {value}");
  const off = buildSynth(join(base, "cat-off"), STACK as never, { storylines: folder("s-cat2", untagged()) });
  expect(existsSync(join(off.root, "sources", "response-actions.yaml"))).toBe(false);
});

test("tagging changes no byte of the lake: the digest and every row equal the build whose storyline carries no beats", () => {
  const tagged = buildSynth(join(base, "tag"), EFF as never, { storylines: folder("s-tag", STORY("effects-fixture")) });
  const plain = buildSynth(join(base, "plain"), EFF as never, { storylines: folder("s-plain", untagged()) });
  expect(tagged.digest).toBe(plain.digest);
  const dump = (f: string): string => {
    const db = new Database(f, { readonly: true });
    try { return (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name != '_lake_meta' ORDER BY name").all() as { name: string }[]).map((t) => JSON.stringify(db.query(`SELECT * FROM "${t.name}" ORDER BY rowid`).all())).join("\n"); } finally { db.close(); }
  };
  expect(dump(tagged.lake)).toBe(dump(plain.lake));
  expect(existsSync(join(plain.truth, "effects.json"))).toBe(true);
  expect(effectsOf(plain).beats).toEqual([]);
});

test("effects.json: beats numbered b1.. in declaration order, roles, stops with exact targets and instants, response revealed by the harm beat", () => {
  const dir = folder("s-beats", STORY("effects-fixture"));
  const b = buildSynth(join(base, "beats"), EFF as never, { storylines: dir });
  const t = effectsOf(b);
  expect(t.beats.map((x) => [x.id, x.role, x.revealed_by, x.storyline])).toEqual([["b1", "harm", null, "effects-fixture"], ["b2", "collateral", null, "effects-fixture"], ["b3", "response", "b1", "effects-fixture"]]);
  const company = makeCompany(checked(EFF));
  const placed = placeStorylines(loadStorylines(dir, "stack", false, false, false, true), company).placed[0]!;
  const until = iso(Date.parse(placed.start) + DAY + 4 * H);
  const server = placed.cast.server![0]!.name!, victim = placed.cast.victim![0]!.account!;
  expect(t.beats[0]!.stops).toEqual([{ action: "isolate_host", target: { type: "host", value: server }, until }]);
  expect(t.beats[1]!.stops).toEqual([{ action: "disable_account", target: { type: "account", value: victim }, until }]);
  expect(t.beats[2]!.stops).toEqual([]);
  // the spray beat: four failures and one success on the server, each row an archive row (and its derived rows)
  expect(t.beats[0]!.rows.filter((r) => r.table === "wazuh_events").length).toBe(10);
  for (const beat of t.beats) expect(beat.rows.length).toBeGreaterThan(0);
});

import { checkParams } from "../../src/synth/params";
const checked = (p: unknown): SynthParams => { const r = checkParams(p as never); if (typeof r === "string") throw new Error(r); return r; };

test("every {table, rowid, ts} reads back from the built lake with that ts, in rowid order, a derived row inheriting its base row's beat", () => {
  const b = buildSynth(join(base, "readback"), EFF as never, { storylines: folder("s-rb", STORY("effects-fixture")) });
  const t = effectsOf(b);
  const specs = new Map(tablesOf("stack", false, false, false, true).map((x) => [x.name, x]));
  const db = new Database(b.lake, { readonly: true });
  const seen = new Set<string>();
  try {
    for (const beat of t.beats) {
      for (const r of beat.rows) {
        const spec = specs.get(r.table)!;
        const row = db.query(`SELECT "${timeOf(spec)}" AS at FROM "${r.table}" WHERE rowid = ?`).get(r.rowid) as { at: string } | null;
        expect(row).not.toBeNull();
        expect(row!.at).toBe(r.ts);
        expect(seen.has(`${r.table}:${r.rowid}`)).toBe(false);
        seen.add(`${r.table}:${r.rowid}`);
      }
    }
    const derived = new Set([...specs.values()].filter((x) => x.derive?.from === "wazuh_events").map((x) => x.name));
    for (const beat of t.beats) for (const r of beat.rows) expect(r.table === "wazuh_events" || r.table === "honeypot_events" || derived.has(r.table)).toBe(true);
    // the derived rows of the spray's archive rows carry the spray's beat; no tagged row sits in a table with a per-day id sequence
    const count = (b: number, table: string): number => t.beats[b]!.rows.filter((r) => r.table === table).length;
    expect(count(0, "wazuh_events")).toBe(10);
    expect(count(0, "ocsf_network_activity")).toBe(10);
    expect(count(0, "wazuh_alerts")).toBe(0);
    expect(count(2, "wazuh_alerts")).toBe(0);
    expect(t.beats.flatMap((x) => x.rows).filter((r) => specs.get(r.table)!.sequenced === true)).toEqual([]);
  } finally { db.close(); }
});

test("an effects storyline's honeypot-free rows: a row of the storyline without a beat is not tagged", () => {
  const b = buildSynth(join(base, "untag"), EFF as never, { storylines: folder("s-untag", STORY("effects-fixture")) });
  const t = effectsOf(b);
  expect(t.beats.flatMap((x) => x.rows).filter((r) => r.table === "honeypot_events")).toEqual([]);
});

test("with effects off nothing of the effects is read or written: a storyline's effects key or beat key is an unknown key, response_actions is absent", () => {
  const dir = folder("s-off", STORY("effects-fixture"));
  const out = join(base, "off");
  expect(() => buildSynth(out, STACK as never, { storylines: dir })).toThrow(/storyline effects-fixture: the manifest has an unknown key effects/);
  expect(existsSync(out)).toBe(false);
  const noBlock = STORY("effects-fixture").replace(/^effects:\n  beats:\n(?:    - .*\n)+/m, "");
  expect(() => buildSynth(out, STACK as never, { storylines: folder("s-off2", noBlock) })).toThrow(/storyline effects-fixture: events\[1\] has an unknown key beat/);
  const plain = buildSynth(join(base, "off-ok"), STACK as never, { storylines: folder("s-off3", untagged()) });
  expect(plain.tables.map((x) => x.name)).not.toContain("response_actions");
  expect(existsSync(join(plain.truth, "effects.json"))).toBe(false);
});

test("an effects build refuses a layout that is not the stack, and writes nothing", () => {
  const out = join(base, "generic");
  expect(() => buildSynth(out, { ...TINY_PARAMS, effects: true } as never)).toThrow(SynthRefused);
  expect(existsSync(out)).toBe(false);
});

test("a mess transform that changes a row of a beat is refused naming the storyline, the beat and the table, never silently dropped", () => {
  const events = `  - table: itsm_change_request
    at: "+00:00:00"
    beat: spray
    row: { number: "CHG?c3d0", type: standard, state: closed, approval: approved, short_description: "Remote administration", requested_by: "{{victim.account}}", assigned_to: "{{victim.account}}", cmdb_ci: "{{server.name}}", start_date: "+00:00:00", end_date: "+02:00:00", closed_at: "+03:00:00" }
  - kind: sensor.dns
    at: "+1d 02:05:00"
    beat: cut
    on: "{{server.name}}"
    fields: { src_ip: "{{server.ip}}", dst_ip: 198.51.100.53, query: sync.example.test, qtype: A, answer: "{{attacker.address}}" }
  - kind: sensor.connection
    at: "+1d 05:05:00"
    beat: shown
    on: "{{server.name}}"
    fields: { src_ip: "{{server.ip}}", dst_ip: "{{attacker.address}}", dst_port: 443, conn_state: REJ }
`;
  const out = join(base, "changed");
  expect(() => buildSynth(out, EFF as never, { storylines: folder("s-chg", STORY("effects-fixture", { events })) }))
    .toThrow("storyline effects-fixture: a mess transform changed a row of beat spray; an effects storyline may not write table itsm_change_request");
  expect(existsSync(out)).toBe(false);
});

test("the tables an effects storyline writes survive 8 seeds: no transform changes a tagged row, every beat keeps its rows", () => {
  const dir = folder("s-seeds", STORY("effects-fixture"));
  for (let seed = 1; seed <= 8; seed++) {
    const b = buildSynth(join(base, `seed-${seed}`), { ...EFF, seed } as never, { storylines: dir });
    const t = effectsOf(b);
    expect(t.beats.map((x) => x.rows.length > 0)).toEqual([true, true, true]);
    expect(t.beats[0]!.rows.filter((r) => r.table === "wazuh_events").length).toBe(10);
  }
}, 120_000);

test("a beat holds at most 2000 rows: 2000 build, 2001 is refused with the beat and the cap named", () => {
  const rows = (n: number): string => `  - table: honeypot_events
    at: "+00:10:00"
    beat: spray
    repeat: { count: ${n}, every_s: 1, jitter_s: 0 }
    row: { source: ssh-trap, honeypot_host: dmz-hp01, peer_ip: "{{attacker.address}}", event_type: login.failed, src_ip: "{{attacker.address}}", dest_port: 22, proto: tcp, cred_username: "{{victim.account}}", cred_password: synthpw-1a2b }
  - kind: sensor.dns
    at: "+1d 02:05:00"
    beat: cut
    on: "{{server.name}}"
    fields: { src_ip: "{{server.ip}}", dst_ip: 198.51.100.53, query: sync.example.test, qtype: A, answer: "{{attacker.address}}" }
  - kind: sensor.connection
    at: "+1d 05:05:00"
    beat: shown
    on: "{{server.name}}"
    fields: { src_ip: "{{server.ip}}", dst_ip: "{{attacker.address}}", dst_port: 443, conn_state: REJ }
`;
  const ok = buildSynth(join(base, "cap-ok"), EFF as never, { storylines: folder("s-cap1", STORY("effects-fixture", { events: rows(2000) })) });
  expect(effectsOf(ok).beats[0]!.rows.length).toBe(2000);
  const out = join(base, "cap-over");
  expect(() => buildSynth(out, EFF as never, { storylines: folder("s-cap2", STORY("effects-fixture", { events: rows(2001) })) })).toThrow(/storyline effects-fixture: beat spray holds 2001 rows, more than 2000/);
  expect(existsSync(out)).toBe(false);
}, 120_000);

test("beats of a storyline: 8 parse, 9 are refused; a beat without an event, an event naming no beat, a response naming no harm beat are refused", () => {
  const stop = `stops: [{ action: isolate_host, target: { type: host, value: "{{server.name}}" }, until: "+1d 04:00:00" }]`;
  const beats = (n: number): string => `effects:\n  beats:\n${Array.from({ length: n }, (_, i) => `    - { name: beat${i}, role: harm, ${stop} }`).join("\n")}\n`;
  const ev = (n: number): string => Array.from({ length: n }, (_, i) => `  - kind: sshd.accepted\n    at: "+1d 02:0${i}:00"\n    beat: beat${i}\n    on: "{{server.name}}"\n    fields: { user: "{{victim.account}}", ip: "{{attacker.address}}", method: password }\n`).join("");
  const parse = (x: string) => () => loadStorylines(folder(`s-p-${Math.random().toString(36).slice(2)}`, x), "stack", false, false, false, true);
  expect(parse(STORY("effects-fixture", { effects: beats(8), events: ev(8) }))).not.toThrow();
  expect(parse(STORY("effects-fixture", { effects: beats(9), events: ev(9) }))).toThrow("storyline effects-fixture: effects has 9 beats, more than 8");
  expect(parse(STORY("effects-fixture", { effects: beats(2), events: ev(1) }))).toThrow("storyline effects-fixture: beat beat1 has no event");
  expect(parse(STORY("effects-fixture", { effects: beats(1), events: ev(1).replace("beat: beat0", "beat: nope") }))).toThrow("storyline effects-fixture: events[0].beat names nope, which is not a beat of effects");
  expect(parse(STORY("effects-fixture", { effects: `effects:\n  beats:\n    - { name: a, role: response, revealed_by: zzz }\n`, events: ev(1).replace("beat0", "a") }))).toThrow("storyline effects-fixture: beat a is revealed_by zzz, which is not a harm beat");
  expect(parse(STORY("effects-fixture", { effects: beats(1).replace("isolate_host", "Isolate_Host"), events: ev(1) }))).toThrow(/action must be isolate_host or disable_account/);
  expect(parse(STORY("effects-fixture", { effects: beats(1).replace("type: host", "type: account"), events: ev(1) }))).toThrow(/isolate_host takes a host target/);
  expect(parse(STORY("effects-fixture", { effects: beats(1).replace("until: \"+1d 04:00:00\"", "until: \"+1d 4:00:00\""), events: ev(1) }))).toThrow(/until/);
  expect(parse(STORY("effects-fixture", { effects: beats(1).replace("}] }", "}, { action: isolate_host, target: { type: host, value: x }, until: \"+1d 05:00:00\" }, { action: isolate_host, target: { type: host, value: x }, until: \"+1d 05:00:00\" }, { action: isolate_host, target: { type: host, value: x }, until: \"+1d 05:00:00\" }, { action: isolate_host, target: { type: host, value: x }, until: \"+1d 05:00:00\" }] }"), events: ev(1) }))).toThrow("storyline effects-fixture: beat beat0 has 5 stops, more than 4");
});

test("a tagged event whose derivation is a row of the alert index is refused, naming the storyline, the beat and the table; the same beat with a kind that raises no alert builds", () => {
  const alerting = (beat: string, kind: string, fields: string): string => `  - kind: ${kind}
    at: "+1d 02:00:00"
    beat: ${beat}
    on: "{{server.name}}"
    fields: ${fields}
`;
  const rest = `  - kind: sensor.dns
    at: "+1d 02:10:00"
    beat: cut
    on: "{{server.name}}"
    fields: { src_ip: "{{server.ip}}", dst_ip: 198.51.100.53, query: sync.example.test, qtype: A, answer: "{{attacker.address}}" }
  - kind: sensor.connection
    at: "+1d 05:10:00"
    beat: shown
    on: "{{server.name}}"
    fields: { src_ip: "{{server.ip}}", dst_ip: "{{attacker.address}}", dst_port: 443, conn_state: REJ }
`;
  const out = join(base, "alert-refused");
  const accepted = alerting("spray", "sshd.accepted", `{ user: "{{victim.account}}", ip: "{{attacker.address}}", method: password }`);
  expect(() => buildSynth(out, EFF as never, { storylines: folder("s-alert", STORY("effects-fixture", { events: accepted + rest })) }))
    .toThrow("storyline effects-fixture: beat spray writes table wazuh_alerts, which has a per-day id sequence; an effects storyline may not tag rows there");
  expect(existsSync(out)).toBe(false);
  // an alerting kind in a later beat is refused too, with that beat named
  const quiet = alerting("spray", "sensor.connection", `{ src_ip: "{{server.ip}}", dst_ip: "{{attacker.address}}", dst_port: 443, bytes_out: 3200, bytes_in: 5400, pkts_out: 12, pkts_in: 10, duration_s: 59, conn_state: SF }`);
  const loud = rest.replace(/  - kind: sensor.connection\n    at: "\+1d 05:10:00"[^\n]*\n[^\n]*\n[^\n]*\n[^\n]*\n/, `  - kind: auditd.execve
    at: "+1d 05:10:00"
    beat: shown
    on: "{{server.name}}"
    fields: { user: "{{victim.account}}", exe: /tmp/.cache/sync-helper, argv: "/tmp/.cache/sync-helper --quiet", cwd: /tmp, rule: 100310 }
`);
  expect(() => buildSynth(out, EFF as never, { storylines: folder("s-alert2", STORY("effects-fixture", { events: quiet + loud })) }))
    .toThrow("storyline effects-fixture: beat shown writes table wazuh_alerts, which has a per-day id sequence; an effects storyline may not tag rows there");
  expect(existsSync(out)).toBe(false);
  const ok = buildSynth(join(base, "alert-ok"), EFF as never, { storylines: folder("s-alert3", STORY("effects-fixture", { events: quiet + rest })) });
  expect(effectsOf(ok).beats.every((x) => x.rows.length > 0 && x.rows.every((r) => r.table !== "wazuh_alerts"))).toBe(true);
});

test("a table with a per-day id sequence says so: the alert index, SafeLine's attack events, the change numbers and the two registers", () => {
  const all = tablesOf("stack", true, true, true, true).filter((t) => t.sequenced === true).map((t) => t.name).sort();
  expect(all).toEqual(["exercise_registry", "exhibits", "itsm_change_request", "safeline_attack_events", "wazuh_alerts"]);
});

test("a tagged row written straight to a table with a per-day id sequence is refused, naming the storyline, the beat and the table", () => {
  const events = `  - table: safeline_attack_events
    at: "+1d 02:00:00"
    beat: spray
    row: { id: "{{attack.id}}", ip: "{{attacker.address}}", protocol: 2, host: example.test, dst_port: 443, deny_count: 140, pass_count: 3, finished: 1, country: Exampleland, province: Northshire, city: Farworth }
  - kind: sensor.connection
    at: "+1d 02:00:00"
    beat: cut
    on: "{{server.name}}"
    fields: { src_ip: "{{server.ip}}", dst_ip: "{{attacker.address}}", dst_port: 443, bytes_out: 3200, bytes_in: 5400, pkts_out: 12, pkts_in: 10, duration_s: 59, conn_state: SF }
  - kind: sensor.connection
    at: "+1d 03:00:00"
    beat: shown
    on: "{{server.name}}"
    fields: { src_ip: "{{server.ip}}", dst_ip: "{{attacker.address}}", dst_port: 443, bytes_out: 3200, bytes_in: 5400, pkts_out: 12, pkts_in: 10, duration_s: 59, conn_state: SF }
`;
  const text = STORY("effects-fixture", { events }).replace("  server: {", "  attack: { pick: waf_event }\n  server: {");
  expect(() => buildSynth(join(base, "direct"), EFF as never, { storylines: folder("s-direct", text) }))
    .toThrow(/storyline effects-fixture: beat spray writes table safeline_attack_events, which has a per-day id sequence; an effects storyline may not tag rows there/);
});
