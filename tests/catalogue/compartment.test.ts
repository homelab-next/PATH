// SPDX-License-Identifier: Apache-2.0
// Slice 23, Task 1: a source manifest may carry `compartment`, a LABEL only: a list of at most four ids from a fixed list, no duplicates, stored sorted.
// Nothing refuses a read because of it. A source without the field loads exactly as before.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMPARTMENTS, MAX_COMPARTMENTS } from "../../src/catalogue/compartments";
import { Registry } from "../../src/catalogue/registry";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const load = (extra: string): Registry => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-compartment-"));
  dirs.push(dir);
  mkdirSync(join(dir, "sources"));
  writeFileSync(join(dir, "sources", "s.yaml"), `kind: source\nid: s\ntitle: T\nconnector: files\nlocation: data\nmarking: "TLP:AMBER"\nwhere: machine\n${extra}`);
  return Registry.load([{ path: dir, trusted: true, credentials: [] }]);
};

test("the fixed list of compartments", () => {
  expect([...COMPARTMENTS]).toEqual(["insider", "privileged-legal", "exercise", "exhibit"]);
  expect(MAX_COMPARTMENTS).toBe(4);
});

test("a source without the field loads exactly as before: no compartment key at all", () => {
  const r = load("");
  expect(r.problems).toEqual([]);
  expect(Object.keys(r.source("s")!)).not.toContain("compartment");
});

test("a source states its compartments; they are stored sorted", () => {
  const r = load("compartment: [privileged-legal, exercise, insider]\n");
  expect(r.problems).toEqual([]);
  expect(r.source("s")!.compartment).toEqual(["exercise", "insider", "privileged-legal"]);
  expect(load("compartment: [exercise]\n").source("s")!.compartment).toEqual(["exercise"]);
});

test("an unknown id, a duplicate, five ids, an empty list and a non-list are each refused with a sentence", () => {
  const bad: [string, RegExp][] = [
    ["compartment: [secret]\n", /compartment/],
    ["compartment: [insider, insider]\n", /duplicate|twice|once/],
    ["compartment: [insider, exercise, privileged-legal, insider, exercise]\n", /compartment/],
    ["compartment: []\n", /compartment/],
    ["compartment: insider\n", /compartment/],
    ["compartment: [1]\n", /compartment/],
  ];
  for (const [text, re] of bad) {
    const r = load(text);
    expect(r.source("s")).toBeNull();
    expect(r.problems.length).toBe(1);
    expect(r.problems[0]!.error).toMatch(re);
  }
});
