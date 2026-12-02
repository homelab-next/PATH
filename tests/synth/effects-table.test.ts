// SPDX-License-Identifier: Apache-2.0
// The effect table's strict reader (slice 25): a good file reads back; every alias and malformation is refused with a sentence; every cap is tested at and one over.
import { expect, test } from "bun:test";
import { readEffectTable, writeEffectTable, effectTableProblem, type EffectBeat, type EffectTable } from "../../src/synth/effects/table";

const DIGEST = "a".repeat(64);
const U = "2026-10-02T04:00:00.000Z";
const harm = (over: Partial<EffectBeat> = {}): EffectBeat => ({
  id: "b1", storyline: "story-one", role: "harm",
  stops: [{ action: "isolate_host", target: { type: "host", value: "srv-a01.example" }, until: U }], revealed_by: null,
  rows: [{ table: "wazuh_events", rowid: 4, ts: "2026-10-02T05:00:00.000Z" }, { table: "wazuh_events", rowid: 9, ts: "2026-10-02T06:00:00.000Z" }], ...over,
});
const collateral = (over: Partial<EffectBeat> = {}): EffectBeat => ({ ...harm({ id: "b2", rows: [{ table: "wazuh_events", rowid: 11, ts: "2026-10-02T05:30:00.000Z" }] }), role: "collateral", stops: [{ action: "disable_account", target: { type: "account", value: "u-ana" }, until: U }], ...over });
const response = (over: Partial<EffectBeat> = {}): EffectBeat => ({ id: "b3", storyline: "story-one", role: "response", stops: [], revealed_by: "b1", rows: [{ table: "wazuh_events", rowid: 12, ts: "2026-10-02T07:00:00.000Z" }], ...over });
const good = (): EffectTable => ({ format: 1, lake_digest: DIGEST, beats: [harm(), collateral(), response()] });
const enc = (x: unknown): Uint8Array => new TextEncoder().encode(`${JSON.stringify(x, null, 2)}\n`);
const bad = (x: unknown): string => {
  const r = readEffectTable(typeof x === "string" ? new TextEncoder().encode(x) : enc(x));
  expect(typeof r).toBe("string");
  return r as string;
};

test("a good file reads back, and the canonical writer writes what the reader reads", () => {
  const t = good();
  expect(readEffectTable(enc(t))).toEqual(t);
  const bytes = writeEffectTable(t);
  expect(readEffectTable(bytes)).toEqual(t);
  expect(new TextDecoder().decode(bytes)).toBe(`${JSON.stringify(t, null, 2)}\n`);
  expect(effectTableProblem(t)).toBeNull();
  expect(readEffectTable(enc({ format: 1, lake_digest: DIGEST, beats: [] }))).toEqual({ format: 1, lake_digest: DIGEST, beats: [] });
});

test("the file must be JSON text of exactly the format-1 keys", () => {
  expect(bad("not json")).toMatch(/not JSON/);
  expect(bad("[]")).toMatch(/must be an object/);
  expect(bad({ ...good(), format: 2 })).toMatch(/format must be 1/);
  expect(bad({ ...good(), format: "1" })).toMatch(/format must be 1/);
  expect(bad({ ...good(), extra: 1 })).toMatch(/unknown key extra/);
  const { lake_digest: _d, ...noDigest } = good();
  expect(bad(noDigest)).toMatch(/lake_digest/);
  expect(bad({ ...good(), lake_digest: "A".repeat(64) })).toMatch(/lake_digest/);
  expect(bad({ ...good(), lake_digest: "a".repeat(63) })).toMatch(/lake_digest/);
  expect(bad({ ...good(), beats: "x" })).toMatch(/beats must be a list/);
});

test("a duplicate key anywhere is refused", () => {
  const text = JSON.stringify(good()).replace('"format":1', '"format":1,"format":1');
  expect(bad(text)).toMatch(/duplicate key format/);
  const inner = JSON.stringify(good()).replace('"rowid":4', '"rowid":4,"rowid":5');
  expect(bad(inner)).toMatch(/duplicate key rowid/);
});

test("a beat has exactly its keys, and an exact id", () => {
  const t = good(); (t.beats[0] as unknown as Record<string, unknown>).extra = 1;
  expect(bad(t)).toMatch(/beats\[0\] has an unknown key extra/);
  const u = good(); delete (u.beats[0] as unknown as Record<string, unknown>).stops;
  expect(bad(u)).toMatch(/beats\[0\] has no stops/);
  for (const id of ["B1", "b", "b1 ", " b1", "b0001", "1", "b-1", "beat1", "b1.0"]) expect(bad({ ...good(), beats: [harm({ id })] })).toMatch(/id must be b and one to three digits/);
  expect(bad({ ...good(), beats: [harm({ id: 1 as never })] })).toMatch(/id must be/);
  expect(bad({ ...good(), beats: [harm(), harm()] })).toMatch(/two beats have the id b1/);
  expect(bad({ ...good(), beats: [harm({ storyline: "Story" })] })).toMatch(/storyline/);
  expect(bad({ ...good(), beats: [harm({ role: "Harm" as never })] })).toMatch(/role must be harm, collateral or response/);
});

test("stops: exact action, a matching target type, an exact target, a real UTC instant with milliseconds", () => {
  const stop = (o: Record<string, unknown>) => ({ ...harm().stops[0]!, ...o });
  const r = (s: unknown[]) => bad({ ...good(), beats: [harm({ stops: s as never })] });
  expect(r([stop({ action: "Isolate_Host" })])).toMatch(/action must be isolate_host or disable_account/);
  expect(r([stop({ action: "isolate_host ", })])).toMatch(/action must be/);
  expect(r([stop({ target: { type: "account", value: "srv-a01.example" } })])).toMatch(/isolate_host takes a host target/);
  expect(r([stop({ action: "disable_account", target: { type: "host", value: "u-ana" } })])).toMatch(/disable_account takes an account target/);
  expect(r([stop({ target: { type: "host", value: " srv-a01.example" } })])).toMatch(/target.value/);
  expect(r([stop({ target: { type: "host", value: "" } })])).toMatch(/target.value/);
  expect(r([stop({ target: { type: "host", value: 1 } })])).toMatch(/target.value/);
  expect(r([stop({ target: { type: "host", value: "a", extra: 1 } })])).toMatch(/target has an unknown key extra/);
  expect(r([stop({ target: { type: "host" } })])).toMatch(/target has no value/);
  expect(r([{ ...stop({}), extra: 1 }])).toMatch(/stops\[0\] has an unknown key extra/);
  for (const until of ["2026-10-02T04:00:00Z", "2026-10-02T04:00:00.00Z", "2026-10-02 04:00:00.000Z", "2026-10-02T04:00:00.000+00:00", "2026-02-30T04:00:00.000Z", "2026-10-02T24:00:00.000Z", 1760000000000, null]) {
    expect(r([stop({ until })])).toMatch(/until must be a real UTC instant written YYYY-MM-DDTHH:MM:SS.mmmZ/);
  }
});

test("rows: exact keys, whole rowids, real instants with milliseconds, sorted and unique", () => {
  const rows = (x: unknown[]) => bad({ ...good(), beats: [harm({ rows: x as never })] });
  expect(rows([{ table: "wazuh_events", rowid: "4", ts: U }])).toMatch(/rowid must be a whole number of 1 or more/);
  expect(rows([{ table: "wazuh_events", rowid: 0, ts: U }])).toMatch(/rowid must be a whole number of 1 or more/);
  expect(rows([{ table: "wazuh_events", rowid: 1.5, ts: U }])).toMatch(/rowid must be/);
  expect(rows([{ table: "wazuh_events", rowid: 4, ts: "2026-10-02T05:00:00Z" }])).toMatch(/ts must be a real UTC instant/);
  expect(rows([{ table: "wazuh_events", rowid: 4, ts: U, extra: 1 }])).toMatch(/rows\[0\] has an unknown key extra/);
  expect(rows([{ table: "Wazuh", rowid: 4, ts: U }])).toMatch(/table must be a lower-case table name/);
  expect(rows([{ table: "wazuh_events", rowid: 9, ts: U }, { table: "wazuh_events", rowid: 4, ts: U }])).toMatch(/rows must be sorted by table, then rowid, and unique/);
  expect(rows([{ table: "wazuh_events", rowid: 4, ts: U }, { table: "wazuh_events", rowid: 4, ts: U }])).toMatch(/rows must be sorted by table, then rowid, and unique/);
  expect(rows([{ table: "wazuh_events", rowid: 4, ts: U }, { table: "honeypot_events", rowid: 1, ts: U }])).toMatch(/rows must be sorted/);
  expect(readEffectTable(enc({ ...good(), beats: [harm({ rows: [{ table: "honeypot_events", rowid: 4, ts: U }, { table: "wazuh_events", rowid: 4, ts: U }] })] }))).toBeTypeOf("object");
});

test("a harm or collateral beat has one to four stops, a response beat none", () => {
  expect(bad({ ...good(), beats: [harm({ stops: [] })] })).toMatch(/a harm beat needs at least one stop/);
  expect(bad({ ...good(), beats: [collateral({ stops: [] })] })).toMatch(/a collateral beat needs at least one stop/);
  const s = harm().stops[0]!;
  expect(readEffectTable(enc({ ...good(), beats: [harm({ stops: [s, s, s, s] })] }))).toBeTypeOf("object");
  expect(bad({ ...good(), beats: [harm({ stops: [s, s, s, s, s] })] })).toMatch(/more than 4 stops/);
  expect(bad({ ...good(), beats: [harm(), response({ stops: [s] })] })).toMatch(/a response beat has no stops/);
});

test("revealed_by: null for harm and collateral; for a response a harm beat of the same storyline", () => {
  expect(bad({ ...good(), beats: [harm({ revealed_by: "b2" })] })).toMatch(/only a response beat has revealed_by/);
  expect(bad({ ...good(), beats: [harm(), response({ revealed_by: null })] })).toMatch(/a response beat names the harm beat that reveals it/);
  expect(bad({ ...good(), beats: [harm(), response({ revealed_by: "b9" })] })).toMatch(/revealed_by names b9, which is not a beat/);
  expect(bad({ ...good(), beats: [harm(), collateral(), response({ revealed_by: "b2" })] })).toMatch(/revealed_by names b2, which is not a harm beat/);
  expect(bad({ ...good(), beats: [harm(), response({ revealed_by: "b3" })] })).toMatch(/revealed_by names b3, which is not a harm beat/);
  expect(bad({ ...good(), beats: [harm({ storyline: "other-story" }), response()] })).toMatch(/revealed_by names b1, which is not a harm beat of storyline story-one/);
  expect(bad({ ...good(), beats: [harm(), response({ revealed_by: 1 as never })] })).toMatch(/revealed_by/);
});

test("caps at and one over: 2000 rows a beat, 8 beats a storyline, 32 storylines, 256 KiB", () => {
  const manyRows = (n: number) => Array.from({ length: n }, (_, i) => ({ table: "wazuh_events", rowid: i + 1, ts: U }));
  expect(readEffectTable(enc({ ...good(), beats: [harm({ rows: manyRows(2000) })] }))).toBeTypeOf("object");
  expect(bad({ ...good(), beats: [harm({ rows: manyRows(2001) })] })).toMatch(/2001 rows, more than 2000/);
  const beats = (n: number, story = "story-one") => Array.from({ length: n }, (_, i) => harm({ id: `b${i + 1}`, storyline: story, rows: [] }));
  expect(readEffectTable(enc({ ...good(), beats: beats(8) }))).toBeTypeOf("object");
  expect(bad({ ...good(), beats: beats(9) })).toMatch(/storyline story-one has 9 beats, more than 8/);
  const stories = (n: number) => Array.from({ length: n }, (_, i) => harm({ id: `b${i + 1}`, storyline: `story-${String(i).padStart(2, "0")}`, rows: [] }));
  expect(readEffectTable(enc({ ...good(), beats: stories(32) }))).toBeTypeOf("object");
  expect(bad({ ...good(), beats: stories(33) })).toMatch(/33 storylines, more than 32/);
  // the byte cap: a file of exactly 256 KiB reads, one byte more does not (padded with whitespace after the closing brace)
  const bytes = enc(good());
  const pad = (n: number): Uint8Array => { const b = new Uint8Array(n); b.set(bytes); b.fill(0x20, bytes.length - 1, n - 1); b[n - 1] = 0x0a; return b; };
  expect(readEffectTable(pad(262144))).toBeTypeOf("object");
  expect(bad(new TextDecoder().decode(pad(262145)))).toMatch(/262145 bytes, more than 262144/);
});

test("bytes that are not UTF-8 JSON text, or hold a byte-order mark, are refused", () => {
  expect(readEffectTable(new Uint8Array([0xff, 0xfe, 0x00]))).toBeTypeOf("string");
  expect(readEffectTable(new Uint8Array([0xef, 0xbb, 0xbf, ...enc(good())]))).toBeTypeOf("string");
});
