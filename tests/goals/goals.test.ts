// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "../../src/base/canonical";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { ModelError } from "../../src/goals/model";
import type { GoalModel } from "../../src/goals/model";
import { proposeGoals } from "../../src/goals/goals";
import { writeExplorerFixture } from "../helpers/explorer-fixture";
import { sampleRegistry } from "../helpers/sample-root";

let dir: string;
let registry: Registry;
let observables: Observables;
let hits = 0;
let counter: ReturnType<typeof Bun.serve>;
let fixture: Registry;
let fixtureObs: Observables;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "goals-goals-"));
  counter = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { hits++; return new Response("no"); } });
  const s = sampleRegistry(dir);
  const file = join(s.root, "sources", "reputation.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replace(/location: http:\/\/127\.0\.0\.1:\d+/, `location: http://127.0.0.1:${counter.port}`));
  registry = Registry.load([{ path: s.root, trusted: true, credentials: [] }]);
  expect(registry.problems).toEqual([]);
  observables = new Observables(registry.types());
  fixture = Registry.load([{ path: writeExplorerFixture(join(dir, "explorer")), trusted: true, credentials: [] }]);
  expect(fixture.problems).toEqual([]);
  fixtureObs = new Observables(fixture.types());
});
afterAll(() => { void counter.stop(true); rmSync(dir, { recursive: true, force: true }); });

const Q = "is 192.0.2.10 one of ours, and who signed in to it?";
const GOOD: Json = { goals: [{ kind: "inventory", id: "assets", why: "the asset list says what is ours" }, { kind: "type", id: "account", why: "sign-ins name accounts" }], starts: [{ type: "address", value: "192.0.2.10", why: "given" }], start_types: [], note: "" };
const BAD: Json = { goals: [{ kind: "type", id: "assets", why: "x" }], starts: [], start_types: [], note: "" };

function scripted(...answers: (Json | Error)[]): GoalModel & { asked: { system: string; user: string }[] } {
  const queue = [...answers];
  const asked: { system: string; user: string }[] = [];
  return { id: "stand-in", asked, async ask(req) { asked.push({ system: req.system, user: req.user }); const a = queue.shift(); if (a === undefined) throw new Error("no answer left"); if (a instanceof Error) throw a; return a; } };
}

test("a good answer becomes a proposal with reachability", async () => {
  const model = scripted(GOOD);
  const r = await proposeGoals({ registry, observables, model }, { question: Q });
  expect(r).toMatchObject({ ok: true, proposal: { model: "stand-in", goals: [{ key: "inventory:assets", reachable: true }, { key: "type:account", reachable: true }], starts: [{ value: "192.0.2.10", from: "question" }] } });
  expect(model.asked).toHaveLength(1);
  expect(model.asked[0]!.system).toContain("account");
});
test("a goal no route reaches is marked unreachable", async () => {
  const r = await proposeGoals({ registry, observables, model: scripted({ goals: [{ kind: "type", id: "verdict", why: "w" }], starts: [], start_types: [], note: "" }) }, { question: "what about the host abc-1?" });
  expect(r).toMatchObject({ ok: true, proposal: { goals: [{ key: "type:verdict", reachable: false }] } });
});
test("starts are the caller's, the question's, then the model's, without repeats", async () => {
  const q = "look at 192.0.2.10 and evil.example.net";
  const r = await proposeGoals({ registry, observables, model: scripted({ goals: [{ kind: "type", id: "account", why: "w" }], starts: [{ type: "domain", value: "evil.example.net", why: "w" }, { type: "address", value: "192.0.2.10", why: "w" }], start_types: [], note: "" }) }, { question: q, starts: [{ type: "domain", value: "caller.example.net" }, { type: "address", value: "192.0.2.10" }, { type: "domain", value: "192.0.2.10" }] });
  expect(r.ok && r.proposal.starts.map((s) => `${s.type}:${s.value}:${s.from}`)).toEqual(["domain:caller.example.net:question", "address:192.0.2.10:question", "domain:evil.example.net:question"]);
});
test("a bad answer is asked about once, with the problems, then accepted if fixed", async () => {
  const model = scripted(BAD, GOOD);
  const r = await proposeGoals({ registry, observables, model }, { question: Q });
  expect(r.ok).toBe(true);
  expect(model.asked).toHaveLength(2);
  expect(model.asked[1]!.user).toContain("Your last answer was refused: goal 1: assets is not a type");
  expect(model.asked[1]!.user.startsWith(model.asked[0]!.user)).toBe(true);
});
test("two bad answers are a refusal with the reasons", async () => {
  const model = scripted(BAD, BAD);
  expect(await proposeGoals({ registry, observables, model }, { question: Q })).toEqual({ ok: false, reasons: ["goal 1: assets is not a type"] });
  expect(model.asked).toHaveLength(2);
});
test("a model error is a refusal with its message", async () => {
  const model = scripted(new ModelError("the goal model did not answer within 5 ms"));
  expect(await proposeGoals({ registry, observables, model }, { question: Q })).toEqual({ ok: false, reasons: ["the goal model did not answer within 5 ms"] });
  const later = scripted(BAD, new ModelError("down"));
  expect(await proposeGoals({ registry, observables, model: later }, { question: Q })).toEqual({ ok: false, reasons: ["down"] });
});
test("a question over 2000 characters never reaches the model", async () => {
  const model = scripted(GOOD);
  for (const question of ["a".repeat(2001), ""]) {
    expect(await proposeGoals({ registry, observables, model }, { question })).toEqual({ ok: false, reasons: ["the question must be 1 to 2000 characters"] });
  }
  expect(model.asked).toHaveLength(0);
});
test("a window the planner refuses is a reason, not a throw", async () => {
  const r = await proposeGoals({ registry, observables, model: scripted(GOOD) }, { question: Q, window: { from: "yesterday", to: null } });
  expect(r.ok).toBe(false);
});
test("proposing goals reaches no source", async () => {
  hits = 0;
  const r = await proposeGoals({ registry, observables, model: scripted(GOOD) }, { question: Q });
  expect(r.ok).toBe(true);
  expect(hits).toBe(0);
});

const asked = (goals: string[], start_types: string[]): Json => ({
  goals: goals.map((id) => ({ kind: "type", id, why: "asked" })), starts: [], start_types: start_types.map((type) => ({ type, why: "named" })), note: "",
});

test("an answer without start_types is refused with the schema sentence and asked again", async () => {
  const model = scripted({ goals: [{ kind: "type", id: "account", why: "w" }], starts: [], note: "" }, GOOD);
  const r = await proposeGoals({ registry, observables, model }, { question: Q });
  expect(r.ok).toBe(true);
  expect(model.asked).toHaveLength(2);
  expect(model.asked[1]!.user).toContain("Your last answer was refused: the answer does not match the schema: ");
});
test("the prompt asks for start types", async () => {
  const model = scripted(GOOD);
  await proposeGoals({ registry, observables, model }, { question: Q });
  expect(model.asked[0]!.system).toContain("List in start_types the kinds of value the analyst says they have, even without a value.");
});
test("users on a box from an ip and an email address: start types address and email, goal account, nothing dropped", async () => {
  const r = await proposeGoals({ registry: fixture, observables: fixtureObs, model: scripted(asked(["account"], ["address", "email"])) }, { question: "users on a box from an ip and an email address" });
  expect(r).toEqual({ ok: true, proposal: {
    goals: [{ goal: { kind: "type", type: "account" }, key: "type:account", why: "asked", reachable: false }],
    starts: [],
    start_types: [{ type: "address", why: "named", from: "model" }, { type: "email", why: "named", from: "model" }],
    dropped: [], note: "", model: "stand-in",
  } });
});
test("with the values in the question, the start types merge into the value starts and goals, starts and reachable are as before", async () => {
  const q = "users on the box behind 192.0.2.10 and a.person@example.net";
  const r = await proposeGoals({ registry: fixture, observables: fixtureObs, model: scripted(asked(["account"], ["address", "email"])) }, { question: q });
  expect(r).toEqual({ ok: true, proposal: {
    goals: [{ goal: { kind: "type", type: "account" }, key: "type:account", why: "asked", reachable: true }],
    starts: [
      { type: "address", value: "192.0.2.10", why: "named in the question", from: "question" },
      { type: "email", value: "a.person@example.net", why: "named in the question", from: "question" },
    ],
    start_types: [], dropped: [], note: "", model: "stand-in",
  } });
});
test("a goal no route reaches from the proposed starts is dropped and kept in goals; a held goal is not dropped", async () => {
  const r = await proposeGoals({ registry: fixture, observables: fixtureObs, model: scripted(asked(["host", "account", "email"], ["email"])) }, { question: "who has this mail address" });
  expect(r.ok && r.proposal.goals.map((g) => g.key)).toEqual(["type:host", "type:account", "type:email"]);
  expect(r.ok && r.proposal.dropped).toEqual([{ kind: "goal", id: "type:host", reason: "no route reaches it from the proposed starts" }]);
});
test("a goal with no start at all is dropped", async () => {
  const r = await proposeGoals({ registry, observables, model: scripted({ goals: [{ kind: "type", id: "verdict", why: "w" }], starts: [], start_types: [], note: "" }) }, { question: "what about the host abc-1?" });
  expect(r.ok && r.proposal.dropped).toEqual([{ kind: "goal", id: "type:verdict", reason: "no route reaches it from the proposed starts" }]);
});
test("a start type no pivot takes is dropped and not planned from", async () => {
  const r = await proposeGoals({ registry, observables, model: scripted(asked(["account"], ["host"])) }, { question: "accounts on a host" });
  expect(r.ok && r.proposal.start_types).toEqual([]);
  expect(r.ok && r.proposal.dropped).toEqual([
    { kind: "start", id: "host", reason: "no pivot takes a host" },
    { kind: "goal", id: "type:account", reason: "no route reaches it from the proposed starts" },
  ]);
});
