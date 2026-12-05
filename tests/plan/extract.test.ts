// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import type { Json } from "../../src/base/canonical";
import type { ColumnNotes } from "../../src/catalogue/manifests";
import { MAX_EXTRACT_CELL, MAX_EXTRACT_VALUES } from "../../src/catalogue/manifests";
import { Observables } from "../../src/catalogue/observables";
import { extractObservables } from "../../src/plan/observe";

const types = new Observables([
  { id: "address", title: "Address", pattern: "(?:\\d{1,3}\\.){3}\\d{1,3}" },
  { id: "host", title: "Host", pattern: "[a-z]{2,6}-\\d{1,3}" },
  { id: "asset", title: "Asset", pattern: "[a-z]{2,6}-\\d{1,3}\\.example\\.net" },
]);
const notes = (extract: ColumnNotes["extract"]): ColumnNotes => ({ means: "", reveals: "", extract });
const WIFI: Record<string, ColumnNotes> = {
  message: notes([
    { id: "device", type: "asset", pattern: "^(\\S+) [0-9a-f]{2}:[0-9a-f]{2} connected to" },
    { id: "access_point", type: "host", pattern: "connected to (\\S+?)\\." },
  ]),
};
const COLUMNS = ["ts", "address", "message"];
const row = (device: string, ap: string): Json[] => ["2026-11-20T03:00:00Z", "192.0.2.17", `${device} 3f:9a connected to ${ap}. Connection Info: band=5GHz rssi=-51`];

test("each rule's capture is extracted, typed, from its column", () => {
  expect(extractObservables(COLUMNS, [row("ws-17.example.net", "ap-2")], WIFI, types)).toEqual([
    { type: "asset", value: "ws-17.example.net", column: "message", rule: "device", row: 0 },
    { type: "host", value: "ap-2", column: "message", rule: "access_point", row: 0 },
  ]);
});

test("values are deduplicated, keeping the first row, in column, rule and row order", () => {
  const rows = [row("ws-17.example.net", "ap-2"), row("ws-12.example.net", "ap-2"), row("ws-17.example.net", "ap-3")];
  const reversedNotes = { message: notes([...WIFI.message!.extract].reverse()) };
  expect(extractObservables(COLUMNS, rows, WIFI, types).map((e) => `${e.rule}:${e.value}@${e.row}`)).toEqual([
    "device:ws-17.example.net@0", "device:ws-12.example.net@1", "access_point:ap-2@0", "access_point:ap-3@2",
  ]);
  expect(extractObservables(COLUMNS, rows, reversedNotes, types).map((e) => e.rule)).toEqual(["access_point", "access_point", "device", "device"]);
  const two = { address: notes([{ id: "net", type: "address", pattern: "^(\\S+)" }]), ...WIFI };
  expect(extractObservables(COLUMNS, [row("ws-17.example.net", "ap-2")], two, types).map((e) => e.column)).toEqual(["address", "message", "message"]);
});

test("a capture is trimmed, and one that is not of the rule's type is dropped", () => {
  const n = { message: notes([{ id: "padded", type: "host", pattern: "host=([^;]*);" }]) };
  const rows: Json[][] = [["", "", "host=  ws-1 ;"], ["", "", "host=NOT A HOST;"], ["", "", "host=;"], ["", "", "nothing here"]];
  expect(extractObservables(COLUMNS, rows, n, types)).toEqual([{ type: "host", value: "ws-1", column: "message", rule: "padded", row: 0 }]);
});

test("only string cells are read, and a missing column or a malformed row gives nothing", () => {
  const rows = [[null, null, 42], [null, null, null], "not a row", [null, null, ["ws-17.example.net 3f:9a connected to ap-2."]]] as unknown as Json[][];
  expect(extractObservables(COLUMNS, rows, WIFI, types)).toEqual([]);
  expect(extractObservables(["ts", "address"], [row("ws-17.example.net", "ap-2")], WIFI, types)).toEqual([]);
  expect(extractObservables(COLUMNS, [row("ws-17.example.net", "ap-2")], {}, types)).toEqual([]);
});

test("a capture group that took no part in the match gives nothing", () => {
  const n = { message: notes([{ id: "maybe", type: "host", pattern: "connected(?: to (\\S+?)\\.)?" }]) };
  expect(extractObservables(COLUMNS, [["", "", "ws-1 connected"]], n, types)).toEqual([]);
});

test(`at most ${MAX_EXTRACT_VALUES} values per rule`, () => {
  expect(MAX_EXTRACT_VALUES).toBe(200);
  const rows: Json[][] = Array.from({ length: 300 }, (_, i) => ["", "", `seen ws-${i % 1000}`]);
  const n = { message: notes([{ id: "host", type: "host", pattern: "seen (\\S+)" }, { id: "again", type: "host", pattern: "(ws-\\d+)" }]) };
  const out = extractObservables(COLUMNS, rows, n, types);
  expect(out.filter((e) => e.rule === "host")).toHaveLength(200);
  expect(out.filter((e) => e.rule === "again")).toHaveLength(200);
  expect(out.filter((e) => e.rule === "host").at(-1)).toMatchObject({ value: "ws-199", row: 199 });
});

test(`a cell is read only to ${MAX_EXTRACT_CELL} characters`, () => {
  expect(MAX_EXTRACT_CELL).toBe(4096);
  const n = { message: notes([{ id: "tail", type: "host", pattern: "(ws-\\d+)$" }, { id: "head", type: "host", pattern: "^(ws-\\d+)" }]) };
  const long = `ws-1${"x".repeat(MAX_EXTRACT_CELL - 4)}`;
  expect(extractObservables(COLUMNS, [["", "", `${long}ws-2`]], n, types).map((e) => e.value)).toEqual(["ws-1"]);
  expect(extractObservables(COLUMNS, [["", "", `${long.slice(0, -4)}ws-2`]], n, types).map((e) => e.value)).toEqual(["ws-2", "ws-1"]);
});

test("a pattern that backtracks on a huge cell is bounded by the cell limit", () => {
  // quadratic over the text it searches: over a million characters it would not finish; over the 4096 it reads it does
  const n = { message: notes([{ id: "slow", type: "host", pattern: "(a*b)" }]) };
  const rows: Json[][] = Array.from({ length: 20 }, () => ["", "", `${"a".repeat(1_000_000)}b`]);
  const started = performance.now();
  expect(extractObservables(COLUMNS, rows, n, types)).toEqual([]);
  expect(performance.now() - started).toBeLessThan(2000);
});

test("the slowest shape the rule allows, one unbounded repeat that never matches, ends quickly on a full cell", () => {
  const n = { message: notes([{ id: "worst", type: "host", pattern: "(\\w+);" }]) };
  const started = performance.now();
  expect(extractObservables(COLUMNS, [["", "", "a".repeat(MAX_EXTRACT_CELL)]], n, types)).toEqual([]);
  expect(performance.now() - started).toBeLessThan(100);
});

test("a catastrophic or malformed rule handed in directly is refused, not run", () => {
  for (const pattern of ["((?:a+)+)b", "(a)(b)", "(abc", "(a)\u0000"]) {
    expect(() => extractObservables(COLUMNS, [["", "", "aaaa"]], { message: notes([{ id: "bad", type: "host", pattern }]) }, types)).toThrow(/rule "bad"/);
  }
});

test("extraction is pure: the same input gives the same output and nothing is changed", () => {
  const rows = [row("ws-17.example.net", "ap-2"), row("ws-12.example.net", "ap-3")];
  const before = JSON.stringify([rows, WIFI]);
  const a = extractObservables(COLUMNS, rows, WIFI, types);
  expect(extractObservables(COLUMNS, rows, WIFI, types)).toEqual(a);
  expect(JSON.stringify([rows, WIFI])).toBe(before);
});
