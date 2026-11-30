// SPDX-License-Identifier: Apache-2.0
// The explorer's second searches (for the reasons) and the step cap; and the article in its sentences.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { explore } from "../../src/plan/explore";
import type { Goal } from "../../src/plan/search";
import type { TimeWindow } from "../../src/types";
import { writeExplorerFixture } from "../helpers/explorer-fixture";

const W: TimeWindow = { from: null, to: null };
const type = (t: string): Goal => ({ kind: "type", type: t });
const load = (root: string): Registry => {
  const r = Registry.load([{ path: root, trusted: true, credentials: [] }]);
  expect(r.problems).toEqual([]);
  return r;
};
const source = (id: string, confirmed: boolean): string =>
  `kind: source\nid: ${id}\ntitle: Source ${id}\nconnector: files\nlocation: data\nmarking: "TLP:GREEN"\nwhere: machine\n${confirmed ? "" : "confirmed: false\n"}`;
const piv = (id: string, from: string, to: string, src: string): string =>
  `  - { id: ${id}, title: P, from: ${from}, to: ${to}, source: ${src}, query: "select v from t where v = {value}", weight: 0, empty_means: not-seen, yields: { v: ${to} } }`;
const dense = (from: string[], src: string, prefix: string): string[] => {
  const out: string[] = [];
  for (const a of from) for (const b of from) {
    if (a === b) continue;
    for (let i = 0; i < 40; i++) out.push(piv(`${prefix}_${a}_${b}_${i}`, a, b, src));
  }
  return out;
};
/** 40 pivots for each step of a chain of types: 40^(n-1) routes from its first type to its last. */
const layers = (chain: string[], src: string, prefix: string): string[] => {
  const out: string[] = [];
  for (let k = 0; k + 1 < chain.length; k++) for (let i = 0; i < 40; i++) out.push(piv(`${prefix}_${chain[k]}_${chain[k + 1]}_${i}`, chain[k]!, chain[k + 1]!, src));
  return out;
};
const write = (root: string, types: string[], sources: [string, boolean][], pivots: string[]): Registry => {
  mkdirSync(join(root, "data"), { recursive: true });
  for (const [id, confirmed] of sources) writeFileSync(join(root, `${id}.yaml`), source(id, confirmed));
  writeFileSync(join(root, "types.yaml"), `kind: types\ntypes:\n${types.map((t) => `  - { id: ${t}, title: ${t}, pattern: '${t}|a' }`).join("\n")}\n`);
  writeFileSync(join(root, "pivots.yaml"), `kind: pivots\npivots:\n${pivots.join("\n")}\n`);
  return load(root);
};

let dir: string;
let fx: Registry;
let stopsMain: Registry;
let stopsAgain: Registry;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "explore-stops-"));
  fx = load(writeExplorerFixture(join(dir, "fx")));
  // the main search stops: a dense t0..t3, a goal t7 four hops on with 40^4 routes, and a goal t6 no confirmed route reaches; an
  // unconfirmed pivot reaches t6 in one hop
  stopsMain = write(join(dir, "main"), ["t0", "t1", "t2", "t3", "t4", "t5", "t6", "t7"], [["s", true], ["u", false]],
    [...dense(["t0", "t1", "t2", "t3"], "s", "d"), ...layers(["t3", "t4", "t5", "t7"], "s", "l"), piv("u_t0_t6", "t0", "t6", "u")]);
  // the main search is small (it finds t1); the second search, with the unconfirmed source allowed, walks t5's 40^4 routes and stops; z
  // is reached only from w
  stopsAgain = write(join(dir, "again"), ["t0", "t1", "t2", "t3", "t4", "t5", "w", "z"], [["s", true], ["u", false]],
    [piv("a_t0_t1", "t0", "t1", "s"), piv("w_z", "w", "z", "s"), ...layers(["t1", "t2", "t3", "t4", "t5"], "u", "l")]);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("when the main search stops, the second searches are not run and the reason says the search stopped", () => {
  const p = explore(stopsMain, new Observables(stopsMain.types()), { starts: [{ type: "t0" }], goals: [type("t3"), type("t6"), type("t7")], window: W });
  expect(p.complete).toBe(false);
  expect(p.goals[1]).toMatchObject({ routes: [], reason: "no route found before the search stopped" });
  // no second search added its steps
  expect(p.steps).toBe(100000);
});

test("a second search that stops says so in the reason, and its steps are counted", () => {
  const p = explore(stopsAgain, new Observables(stopsAgain.types()), { starts: [{ type: "t0" }], goals: [type("z"), type("t5"), type("t1")], window: W });
  // the main search itself is complete
  expect(p.complete).toBe(true);
  expect(p.goals[0]).toMatchObject({ routes: [], reason: "no route found before the search stopped" });
  expect(p.steps).toBeGreaterThan(100000);
});

test("a reason uses an before a type that starts with a vowel, a before one that does not", () => {
  const obs = new Observables(fx.types());
  const p = explore(fx, obs, { starts: [{ type: "email" }, { type: "host", value: "192.0.2.10" }], goals: [type("address")], window: W });
  expect(p.goals[0]!.reason).toBe("no pivot reaches an address");
  expect(p.refused).toEqual(["start 2: the value is not a host"]);
  expect(explore(fx, obs, { starts: [{ type: "account", value: "not one" }], goals: [], window: W }).refused).toEqual(["start 1: the value is not an account"]);
  expect(() => explore(fx, obs, { starts: [{ type: "address" }], goals: [], taken: ["email_to_user"], window: W })).toThrow("taken 1: email_to_user takes an email, which is not reached");
  expect(() => explore(fx, obs, { starts: [{ type: "address" }], goals: [], taken: ["host_to_users", "address_to_host"], window: W })).toThrow("taken 1: host_to_users takes a host, which is not reached");
});
