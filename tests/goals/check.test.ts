// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "../../src/base/canonical";
import { Observables } from "../../src/catalogue/observables";
import { catalogueOf } from "../../src/catalogue/views";
import type { Catalogue } from "../../src/catalogue/views";
import { checkAnswer, recogniseStarts } from "../../src/goals/check";
import { sampleRegistry } from "../helpers/sample-root";

let dir: string;
let c: Catalogue;
let observables: Observables;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "goals-check-"));
  const { registry } = sampleRegistry(dir);
  c = catalogueOf(registry);
  observables = new Observables(registry.types());
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const Q = "is 192.0.2.10 one of ours, and who signed in to it?";
const ans = (goal: { kind: string; id: string; why?: string }, starts: Json[] = []): Json => ({
  goals: [{ why: "because", ...goal }], starts, note: "",
});

test("the question's own values are recognised without a model", () => {
  expect(recogniseStarts(Q, observables)).toEqual([{ type: "address", value: "192.0.2.10", why: "named in the question", from: "question" }]);
});
test("punctuation around a value is stripped and repeats are one", () => {
  expect(recogniseStarts('see (192.0.2.10), "192.0.2.10". And evil.example.net.', observables)).toEqual([
    { type: "address", value: "192.0.2.10", why: "named in the question", from: "question" },
    { type: "domain", value: "evil.example.net", why: "named in the question", from: "question" },
  ]);
});
test("a well-formed answer passes", () => {
  expect(checkAnswer(c, observables, Q, { goals: [{ kind: "inventory", id: "assets", why: "the asset list says what is ours" }, { kind: "type", id: "account", why: "sign-ins name accounts" }], starts: [{ type: "address", value: "192.0.2.10", why: "given" }], note: "" })).toMatchObject({ goals: [{ goal: { kind: "inventory", inventory: "assets" } }, { goal: { kind: "type", type: "account" } }], starts: [{ type: "address", value: "192.0.2.10", from: "model" }] });
});
test("a kind that disagrees with its id is a problem", () => {
  expect(checkAnswer(c, observables, Q, ans({ kind: "type", id: "assets" }))).toEqual({ problems: ["goal 1: assets is not a type"] });
  expect(checkAnswer(c, observables, Q, ans({ kind: "inventory", id: "account" }))).toEqual({ problems: ["goal 1: account is not an inventory"] });
});
test("a duplicate goal is dropped silently", () => {
  const r = checkAnswer(c, observables, Q, { goals: [{ kind: "type", id: "account", why: "a" }, { kind: "type", id: "account", why: "b" }], starts: [], note: "" });
  expect("goals" in r && r.goals).toHaveLength(1);
});
test("a start the question does not contain is dropped", () => {
  expect(checkAnswer(c, observables, Q, ans({ kind: "type", id: "account" }, [{ type: "address", value: "198.51.100.7", why: "x" }]))).toMatchObject({ starts: [] });
});
test("a start that is not of its type is dropped", () => {
  expect(checkAnswer(c, observables, Q, ans({ kind: "type", id: "account" }, [{ type: "domain", value: "192.0.2.10", why: "x" }]))).toMatchObject({ starts: [] });
});
test("markup and control characters in a why are text, cut to 240", () => {
  const r = checkAnswer(c, observables, Q, ans({ kind: "type", id: "account", why: "<img src=x onerror=1>\u0007" + "a".repeat(400) }));
  expect("goals" in r && r.goals[0]!.why).toBe(("<img src=x onerror=1>" + "a".repeat(400)).slice(0, 240));
});
test("a note is cleaned and cut the same way", () => {
  const r = checkAnswer(c, observables, Q, { goals: [{ kind: "type", id: "account", why: "w" }], starts: [], note: "n\u0000" + "b".repeat(300) });
  expect("note" in r && r.note).toBe(("n" + "b".repeat(300)).slice(0, 240));
});
test("an id outside the enum fails the schema", () => {
  expect(checkAnswer(c, observables, Q, ans({ kind: "type", id: "widget" }))).toEqual({ problems: [expect.stringContaining("the answer does not match the schema")] });
});
test("an extra property, no goals, or six goals fail the schema", () => {
  const g = { kind: "type", id: "account", why: "w" };
  for (const a of [{ goals: [g], starts: [], note: "", extra: 1 }, { goals: [], starts: [], note: "" }, { goals: [g, g, g, g, g, g], starts: [], note: "" }, "nonsense", null]) {
    expect(checkAnswer(c, observables, Q, a as Json)).toEqual({ problems: [expect.stringContaining("the answer does not match the schema: ")] });
  }
});
