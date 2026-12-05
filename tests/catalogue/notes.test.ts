// SPDX-License-Identifier: Apache-2.0
// Field notes: what a column reveals, and the rules that extract typed values from it.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../../src/catalogue/registry";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "notes-"));
  mkdirSync(join(dir, "sources"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(`${dir}-other`, { recursive: true, force: true });
});

const TYPES = "kind: types\ntypes:\n  - { id: address, pattern: '(?:\\d{1,3}\\.){3}\\d{1,3}' }\n  - { id: host, pattern: '[a-z]{2,6}-\\d{1,3}' }\n"
  + "  - { id: asset, pattern: '[a-z]{2,6}-\\d{1,3}\\.example\\.net' }\n";
const HEAD = `kind: source\nid: wifi\ntitle: WiFi controller\nconnector: files\nlocation: ../data\nmarking: "TLP:GREEN"\nwhere: machine\n`;
/** A wifi source whose message column carries the given extra YAML (indented under the column). */
const source = (messageExtra: string): string => HEAD
  + "tables:\n  - name: wifi\n    file: wifi.jsonl\n    format: jsonl\n    columns:\n      - { name: address, type: address, meaning: The device's address. }\n"
  + `      - name: message\n        meaning: The controller's message.\n${messageExtra}`;
const RULE = (id: string, type: string, pattern: string): string => `          - { id: ${id}, type: ${type}, pattern: ${JSON.stringify(pattern)} }\n`;
const GOOD = "        reveals: The device's host name and the access point it joined.\n        extract:\n"
  + RULE("device", "asset", "^(\\S+) [0-9a-f]{2}:[0-9a-f]{2} connected to") + RULE("access_point", "host", "connected to (\\S+?)\\.");

function load(src: string, pivots: string | null = null, trusted = true): Registry {
  writeFileSync(join(dir, "types.yaml"), TYPES);
  writeFileSync(join(dir, "sources", "wifi.yaml"), src);
  if (pivots !== null) writeFileSync(join(dir, "pivots.yaml"), pivots);
  if (trusted) return Registry.load([{ path: dir, trusted: true, credentials: [] }]);
  const other = `${dir}-other`;
  mkdirSync(join(other, "sources"), { recursive: true });
  writeFileSync(join(other, "sources", "wifi.yaml"), src);
  rmSync(join(dir, "sources", "wifi.yaml"));
  return Registry.load([{ path: dir, trusted: true, credentials: [] }, { path: other, trusted: false, credentials: [] }]);
}
const errors = (r: Registry): string => r.problems.map((p) => p.error).join("\n");

test("a column's reveals and extract rules load", () => {
  const r = load(source(GOOD));
  expect(r.problems).toEqual([]);
  const message = r.source("wifi")!.tables[0]!.columns[1]!;
  expect(message.reveals).toBe("The device's host name and the access point it joined.");
  expect(message.extract).toEqual([
    { id: "device", type: "asset", pattern: "^(\\S+) [0-9a-f]{2}:[0-9a-f]{2} connected to" },
    { id: "access_point", type: "host", pattern: "connected to (\\S+?)\\." },
  ]);
});

test("a column without notes loads as before", () => {
  const r = load(source(""));
  expect(r.problems).toEqual([]);
  expect(r.source("wifi")!.tables[0]!.columns[1]).toEqual({ name: "message", type: null, meaning: "The controller's message." });
});

test("reveals over 300 characters is refused", () => {
  const r = load(source(`        reveals: ${"x".repeat(301)}\n`));
  expect(r.source("wifi")).toBeNull();
  expect(errors(r)).toContain("reveals");
});

test("a control character in reveals is refused", () => {
  const r = load(source('        reveals: "one\\u0007two"\n'));
  expect(r.source("wifi")).toBeNull();
  expect(errors(r)).toContain("control character");
});

test("more than 8 rules is refused", () => {
  const rules = Array.from({ length: 9 }, (_, i) => RULE(`r${i}`, "host", "(\\w+)")).join("");
  const r = load(source(`        extract:\n${rules}`));
  expect(r.source("wifi")).toBeNull();
  expect(errors(r)).toContain("extract");
});

test("a pattern over 200 characters is refused", () => {
  const r = load(source(`        extract:\n${RULE("long", "host", `(a)${"b".repeat(198)}`)}`));
  expect(r.source("wifi")).toBeNull();
  expect(errors(r)).toContain("pattern");
});

test("a pattern that does not compile is refused, naming the rule", () => {
  const r = load(source(`        extract:\n${RULE("broken", "host", "(abc")}`));
  expect(r.source("wifi")).toBeNull();
  expect(errors(r)).toMatch(/rule "broken".*does not compile/);
});

test("a pattern must have exactly one capture group", () => {
  for (const pattern of ["abc", "(?:abc)", "(a)(b)", "(?<x>a)(b)"]) {
    const r = load(source(`        extract:\n${RULE("groups", "host", pattern)}`));
    expect(r.source("wifi")).toBeNull();
    expect(errors(r)).toMatch(/rule "groups".*exactly one capture group/);
  }
  for (const pattern of ["(a)", "(?<x>a)(?:b)", "\\(x\\)(y)", "[(](z)"]) {
    const r = load(source(`        extract:\n${RULE("groups", "host", pattern)}`));
    expect(errors(r)).toBe("");
  }
});

test("a rule of an unknown type is refused", () => {
  const r = load(source(`        extract:\n${RULE("what", "mac", "(\\w+)")}`));
  expect(r.source("wifi")).toBeNull();
  expect(errors(r)).toContain('rule "what"');
  expect(errors(r)).toContain('"mac", which is not a known observable type');
});

test("a control character in a pattern or rule id is refused", () => {
  const bad = load(source('        extract:\n          - { id: x, type: host, pattern: "(a)\\u0000" }\n'));
  expect(bad.source("wifi")).toBeNull();
  expect(errors(bad)).toContain("control character");
  const id = load(source('        extract:\n          - { id: "x\\ny", type: host, pattern: "(a)" }\n'));
  expect(id.source("wifi")).toBeNull();
  expect(errors(id)).toContain("id");
});

test("two rules of one id on a column are refused", () => {
  const r = load(source(`        extract:\n${RULE("same", "host", "(a)")}${RULE("same", "host", "(b)")}`));
  expect(r.source("wifi")).toBeNull();
  expect(errors(r)).toContain('rule "same" twice');
});

test("a catastrophic pattern is refused at load", () => {
  for (const pattern of ["^((?:a+)+)$", "((?:a|aa)*)b", "(x(?:\\w+\\s?)*)$"]) {
    const r = load(source(`        extract:\n${RULE("redos", "host", pattern)}`));
    expect(r.source("wifi")).toBeNull();
    expect(errors(r)).toMatch(/rule "redos".*nested quantifier/);
  }
});

test("a pattern with a backreference is refused at load", () => {
  for (const pattern of ["(a)\\1", "(?<x>a)\\k<x>"]) {
    const r = load(source(`        extract:\n${RULE("backref", "host", pattern)}`));
    expect(r.source("wifi")).toBeNull();
    expect(errors(r)).toMatch(/rule "backref".*backreference/);
  }
  expect(errors(load(source(`        extract:\n${RULE("escaped", "host", "(a)\\\\1")}`)))).toBe("");
});

test("a pattern with more than one unbounded repeat is refused at load, with the rule named", () => {
  for (const pattern of ["user=(\\w+)\\w*\\w*;", "(\\S+)\\s*\\S*\\s*\\S*=x", "(a*a*a*b)"]) {
    const r = load(source(`        extract:\n${RULE("cubic", "host", pattern)}`));
    expect(r.source("wifi")).toBeNull();
    expect(errors(r)).toMatch(/rule "cubic".*more than one unbounded repeat/);
  }
});

test("extract rules are accepted only from a trusted root", () => {
  const r = load(source(GOOD), null, false);
  expect(r.source("wifi")).toBeNull();
  expect(errors(r)).toContain("extract rules are accepted only from a trusted root");
  expect(load(source("        reveals: Text.\n"), null, false).source("wifi")).not.toBeNull();
});

const PIVOTS = (columns: string, query = "select address as peer, message, ts from wifi where address = {value}"): string =>
  `kind: pivots\npivots:\n  - id: address_to_wifi\n    from: address\n    to: address\n    source: wifi\n    query: ${JSON.stringify(query)}\n    yields: { peer: address }\n${columns}`;

test("a pivot's column inherits the source column's notes when it selects it by the same name", () => {
  const r = load(source(GOOD), PIVOTS(""));
  expect(r.problems).toEqual([]);
  const notes = r.pivot("address_to_wifi")!.columns!;
  expect(notes.message).toEqual({
    means: "The controller's message.", reveals: "The device's host name and the access point it joined.",
    extract: [
      { id: "device", type: "asset", pattern: "^(\\S+) [0-9a-f]{2}:[0-9a-f]{2} connected to" },
      { id: "access_point", type: "host", pattern: "connected to (\\S+?)\\." },
    ],
  });
  expect(notes.peer).toBeUndefined(); // selected under another name
});

test("a column aliased to the name of another source column does not inherit", () => {
  const r = load(source(GOOD), PIVOTS("", "select address as peer, address as message from wifi where address = {value}"));
  expect(r.problems).toEqual([]);
  expect(r.pivot("address_to_wifi")!.columns?.message).toBeUndefined();
});

test("a pivot's own column notes load and override what it inherits", () => {
  const r = load(source(GOOD), PIVOTS("    columns:\n      peer: { means: The device that joined. }\n      message:\n        reveals: Only the access point.\n        extract:\n"
    + RULE("ap", "host", "to (\\S+?)\\.").replace(/^ {10}/, "          ")));
  expect(errors(r)).toBe("");
  const notes = r.pivot("address_to_wifi")!.columns!;
  expect(notes.peer).toEqual({ means: "The device that joined.", reveals: "", extract: [] });
  expect(notes.message).toEqual({ means: "The controller's message.", reveals: "Only the access point.", extract: [{ id: "ap", type: "host", pattern: "to (\\S+?)\\." }] });
});

test("a pivot's column notes are checked as a source column's are", () => {
  const cases: [string, RegExp][] = [
    [`    columns:\n      message:\n        extract:\n${RULE("two", "host", "(a)(b)")}`, /pivot "address_to_wifi".*rule "two".*exactly one capture group/],
    [`    columns:\n      message:\n        extract:\n${RULE("t", "mac", "(a)")}`, /pivot "address_to_wifi".*"mac", which is not a known observable type/],
    [`    columns:\n      message: { means: ${"x".repeat(201)} }\n`, /means/],
    [`    columns:\n      message: { what: x }\n`, /what/],
  ];
  for (const [columns, want] of cases) {
    const r = load(source(""), PIVOTS(columns));
    expect(r.pivot("address_to_wifi")).toBeNull();
    expect(errors(r)).toMatch(want);
  }
});

test("a pivot with no notes and none to inherit has no columns", () => {
  const bare = HEAD + "tables:\n  - name: wifi\n    file: wifi.jsonl\n    format: jsonl\n    columns: [{ name: address, type: address }, { name: message }]\n";
  const r = load(bare, PIVOTS(""));
  expect(r.problems).toEqual([]);
  expect(r.pivot("address_to_wifi")!.columns).toBeUndefined();
});

test("only a column in the select list, outside a function and not renamed, inherits", () => {
  const cases: [string, string[]][] = [
    ["select message from wifi where address = {value}", ["message"]],
    ["select max(message) as last_message from wifi where address = {value}", []],
    ["select address as peer, w.message from wifi w where address = {value}", ["message"]],
    ["select address, message as text from wifi where address = {value}", ["address"]],
  ];
  for (const [query, want] of cases) {
    const r = load(source(GOOD), `kind: pivots\npivots:\n  - id: p\n    from: address\n    to: address\n    source: wifi\n    query: ${JSON.stringify(query)}\n    yields: { peer: address }\n`);
    expect(errors(r)).toBe("");
    expect(Object.keys(r.pivot("p")!.columns ?? {})).toEqual(want);
  }
});
