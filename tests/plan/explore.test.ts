// SPDX-License-Identifier: Apache-2.0
// The route explorer's core: types-only routes over a growing reached set, one hop reaching every type its row yields.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pivotWeight } from "../../src/catalogue/manifests";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import type { PivotManifest } from "../../src/catalogue/registry";
import { EXPLORE_CAPS, EXPLORE_DEFAULTS, explore, reachOf } from "../../src/plan/explore";
import type { ExploreInput, ExplorePlan, ExploreSort } from "../../src/plan/explore";
import { goalKey } from "../../src/plan/search";
import type { Goal } from "../../src/plan/search";
import type { TimeWindow } from "../../src/types";
import { writeExplorerFixture } from "../helpers/explorer-fixture";

const W: TimeWindow = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" };
const type = (t: string): Goal => ({ kind: "type", type: t });
const load = (root: string): Registry => {
  const r = Registry.load([{ path: root, trusted: true, credentials: [] }]);
  expect(r.problems).toEqual([]);
  return r;
};

let dir: string;
let fx: Registry;
let fxObs: Observables;
let synth: Registry;
let synthObs: Observables;
let rank: Registry;
let dense: Registry;

const plan = (input: Partial<ExploreInput> & Pick<ExploreInput, "starts" | "goals">, registry = fx): ExplorePlan =>
  explore(registry, registry === fx ? fxObs : new Observables(registry.types()), { window: W, ...input });
const ids = (p: ExplorePlan, key: string): string[] => p.goals.find((g) => g.key === key)!.routes;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "explore-"));
  fx = load(writeExplorerFixture(join(dir, "fx")));
  fxObs = new Observables(fx.types());
  synth = load(join(import.meta.dir, "..", "..", "synth", "catalogue"));
  synthObs = new Observables(synth.types());

  // ranking: x -> z in one costly hop (three of them, two tied on weight and differing only by - and _) or two free ones
  const r = join(dir, "rank");
  mkdirSync(join(r, "data"), { recursive: true });
  writeFileSync(join(r, "s.yaml"), "kind: source\nid: s\ntitle: Source s\nconnector: files\nlocation: data\nmarking: \"TLP:GREEN\"\nwhere: machine\ncost: { weight: 0, unit: rows }\n");
  writeFileSync(join(r, "types.yaml"), "kind: types\ntypes:\n  - { id: x, title: x, pattern: 'x' }\n  - { id: y, title: y, pattern: 'y' }\n  - { id: z, title: z, pattern: 'z' }\n");
  const piv = (id: string, from: string, to: string, weight: number): string =>
    `  - { id: ${id}, title: P, from: ${from}, to: ${to}, source: s, query: "select v from t where v = {value}", weight: ${weight}, empty_means: not-seen, yields: { v: ${to} } }`;
  writeFileSync(join(r, "pivots.yaml"), `kind: pivots\npivots:\n${[piv("p_costly", "x", "z", 5), piv("a_b", "x", "z", 1), piv("a-b", "x", "z", 1), piv("q1", "x", "y", 0), piv("q2", "y", "z", 0)].join("\n")}\n`);
  rank = load(r);

  // dense: 40 free pivots between every ordered pair of t0..t3, 40 for each step of t3 -> t4 -> t5 -> t6 (so t6, four hops from t0, has
  // 40^4 routes, more than the step cap can walk), and one pivot t6 -> t7, five hops from t0
  const d = join(dir, "dense");
  mkdirSync(join(d, "data"), { recursive: true });
  writeFileSync(join(d, "s.yaml"), "kind: source\nid: s\ntitle: Source s\nconnector: files\nlocation: data\nmarking: \"TLP:GREEN\"\nwhere: machine\n");
  const types = ["t0", "t1", "t2", "t3", "t4", "t5", "t6", "t7"];
  writeFileSync(join(d, "types.yaml"), `kind: types\ntypes:\n${types.map((t) => `  - { id: ${t}, title: ${t}, pattern: '${t}|a' }`).join("\n")}\n`);
  const pivots: string[] = [];
  for (const from of types.slice(0, 4)) for (const to of types.slice(0, 4)) {
    if (from === to) continue;
    for (let i = 0; i < 40; i++) pivots.push(piv(`${from}_${to}_${i}`, from, to, 0));
  }
  for (const [from, to] of [["t3", "t4"], ["t4", "t5"], ["t5", "t6"]]) for (let i = 0; i < 40; i++) pivots.push(piv(`z_${from}_${to}_${i}`, from!, to!, 0));
  pivots.push(piv("z_t6_t7", "t6", "t7", 0));
  writeFileSync(join(d, "pivots.yaml"), `kind: pivots\npivots:\n${pivots.join("\n")}\n`);
  dense = load(d);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("the defaults and caps are the stated numbers", () => {
  expect(EXPLORE_DEFAULTS).toEqual({ max_hops: 6, max_routes: 20, max_weight: null, allow_unconfirmed: false });
  expect(EXPLORE_CAPS).toEqual({ max_hops: 6, max_routes: 20, max_steps: 100000, starts: 50, goals: 20, taken: 20 });
});

// ---- reach

test("one hop reaches every type its row yields", () => {
  expect(reachOf(fx.pivot("address_to_host")!)).toEqual(["account", "host"]);
  expect(reachOf(fx.pivot("email_to_user")!)).toEqual(["account", "name"]);
  expect(reachOf(fx.pivot("account_to_email")!)).toEqual(["email"]);
});

test("from an address alone the account is one hop away, on the host's row; nothing after that row can arrive at it first", () => {
  for (const sort of ["hops", "cost"] as ExploreSort[]) {
    const p = plan({ starts: [{ type: "address" }], goals: [type("account")], sort });
    expect(ids(p, "type:account")).toEqual(["address_to_host"]);
    expect(p.routes.map((r) => r.id)).toEqual(["address_to_host"]);
  }
  const p = plan({ starts: [{ type: "address" }], goals: [type("account")] });
  const r = p.routes[0]!;
  expect(r).toMatchObject({ id: "address_to_host", hop_count: 1, weight: 0, costs: [], free: true, needs_window: false, reaches: ["account", "host"], goals: ["type:account"] });
  expect(r.hops[0]).toMatchObject({ pivot: "address_to_host", title: "The host and its user, by address", source: "hosts", from: "address", to: "host", reaches: ["account", "host"], new: ["account", "host"] });
  expect(r.proof.line).toBe("an empty answer means not seen (not proof of absence)");
});

test("an address and an email together: the name is one hop from the email", () => {
  const p = plan({ starts: [{ type: "address" }, { type: "email" }], goals: [type("name")] });
  expect(ids(p, "type:name")).toEqual(["email_to_user"]);
});

test("an email from an address is two hops, the account coming from the host's row", () => {
  const p = plan({ starts: [{ type: "address" }], goals: [type("email")] });
  expect(ids(p, "type:email")).toEqual(["address_to_host>account_to_email"]);
  const r = p.routes[0]!;
  expect(r.hops.map((h) => h.new)).toEqual([["account", "host"], ["email"]]);
  expect(r.reaches).toEqual(["account", "email", "host"]);
});

test("a goal that is a start type is held and its routes find new values of it", () => {
  const p = plan({ starts: [{ type: "account" }], goals: [type("account")] });
  expect(p.goals[0]).toMatchObject({ status: "held", by: null, reason: null });
  expect(ids(p, "type:account")).toEqual(["account_to_email>email_to_user"]);
});

// ---- the rules

/** Every route of the plan obeys the five rules, read off its hops. */
function obeysRules(p: ExplorePlan, registry: Registry): void {
  const startTypes = p.starts.map((s) => s.type);
  for (const r of p.routes) {
    const pivots = r.hops.map((h) => registry.pivot(h.pivot)!);
    expect(new Set(pivots.map((x) => x.id)).size).toBe(pivots.length);
    let reached = new Set(startTypes);
    pivots.forEach((h, i) => {
      expect(reached.has(h.from)).toBe(true);
      const fresh = reachOf(h).filter((t) => !reached.has(t));
      if (i < pivots.length - 1) expect(fresh.length).toBeGreaterThan(0);
      reached = new Set([...reached, ...reachOf(h)]);
    });
    for (const key of p.goals.filter((g) => g.routes.includes(r.id)).map((g) => g.key)) {
      const g = p.goals.find((x) => x.key === key)!.goal;
      const at = (h: PivotManifest): boolean => (g.kind === "type" ? reachOf(h).includes(g.type) : g.kind === "inventory" && h.inventory === g.inventory);
      expect(at(pivots.at(-1)!)).toBe(true);
      expect(pivots.slice(0, -1).some(at)).toBe(false);
    }
    // minimal: dropping any non-final hop leaves a hop that does not apply
    for (let i = 0; i < pivots.length - 1; i++) {
      const rest = pivots.filter((_, j) => j !== i);
      let set = new Set(startTypes);
      let applies = true;
      for (const h of rest) { if (!set.has(h.from)) applies = false; set = new Set([...set, ...reachOf(h)]); }
      expect(applies).toBe(false);
    }
  }
  // one set, one route
  const sets = p.routes.map((r) => r.hops.map((h) => h.pivot).sort().join(" "));
  const byGoal = p.goals.map((g) => g.routes.map((id) => id.split(">").sort().join(" ")));
  for (const list of byGoal) expect(new Set(list).size).toBe(list.length);
  expect(sets.length).toBe(p.routes.length);
}

test("every route on the synthetic catalogue obeys the rules", () => {
  const goals = ["host", "mac", "hash", "url", "vendor", "access_point", "domain", "account", "address"].map(type);
  obeysRules(plan({ starts: [{ type: "address" }], goals, limits: { max_hops: 4 } }, synth), synth);
  obeysRules(plan({ starts: [{ type: "address" }, { type: "account" }], goals, limits: { max_hops: 4 } }, synth), synth);
});

test("orderings of one set are one route, in its least order by pivot id", () => {
  // from an address and an email: address_to_host and email_to_user are independent; neither alone needs the other
  const p = plan({ starts: [{ type: "address" }, { type: "email" }], goals: [type("host"), type("name")] });
  for (const r of p.routes) expect(r.hop_count).toBe(1);
  // the synthetic catalogue at 3 hops, both starts: no two routes share a set, and each is the least valid order of its set
  const goals = ["host", "mac", "hash", "url", "vendor"].map(type);
  const q = plan({ starts: [{ type: "address" }, { type: "account" }], goals, limits: { max_hops: 3 } }, synth);
  const seen = new Map<string, string>();
  for (const g of q.goals) for (const id of g.routes) {
    const set = id.split(">").sort().join(" ");
    expect(seen.get(`${g.key} ${set}`) ?? id).toBe(id);
    seen.set(`${g.key} ${set}`, id);
  }
});

// ---- several goals

test("a route whose hop reaches two goals is one entry, listed under both", () => {
  const p = plan({ starts: [{ type: "address" }], goals: [type("host"), type("account")] });
  const r = p.routes.find((x) => x.id === "address_to_host")!;
  expect(r.goals).toEqual(["type:host", "type:account"]);
  expect(ids(p, "type:host")).toContain("address_to_host");
  expect(ids(p, "type:account")).toContain("address_to_host");
  expect(p.routes.filter((x) => x.id === "address_to_host").length).toBe(1);
});

test("a route lists every goal any of its hops reaches, in goal order", () => {
  const p = plan({ starts: [{ type: "address" }], goals: [type("email"), type("host")] });
  const r = p.routes.find((x) => x.id === "address_to_host>account_to_email")!;
  expect(r.goals).toEqual(["type:email", "type:host"]);
  expect(ids(p, "type:host")).toEqual(["address_to_host"]);
});

test("duplicate goals are kept once, at their first position", () => {
  const p = plan({ starts: [{ type: "address" }], goals: [type("host"), type("email"), type("host")] });
  expect(p.goals.map((g) => g.key)).toEqual(["type:host", "type:email"]);
});

// ---- ranking

test("fewest hops first, then weight, then id by code unit; cheapest first, then hops, then id", () => {
  const hops = plan({ starts: [{ type: "x" }], goals: [type("z")], sort: "hops" }, rank);
  expect(ids(hops, "type:z")).toEqual(["a-b", "a_b", "p_costly", "q1>q2"]);
  expect(hops.routes.map((r) => r.id)).toEqual(["a-b", "a_b", "p_costly", "q1>q2"]);
  const cost = plan({ starts: [{ type: "x" }], goals: [type("z")], sort: "cost" }, rank);
  expect(ids(cost, "type:z")).toEqual(["q1>q2", "a-b", "a_b", "p_costly"]);
  expect(cost.sort).toBe("cost");
  expect(cost.routes.find((r) => r.id === "p_costly")).toMatchObject({ weight: 5, costs: [{ amount: 5, unit: "rows" }], free: false, caveats: ["p_costly: needs a budget (5 rows)"] });
  const two = plan({ starts: [{ type: "x" }], goals: [type("z")], limits: { max_routes: 2 } }, rank);
  expect(ids(two, "type:z")).toEqual(["a-b", "a_b"]);
  expect(two.limits).toEqual({ ...EXPLORE_DEFAULTS, max_routes: 2 });
});

// ---- determinism

test("the same input gives the same bytes, whatever order the manifests load in, and with no data folder", () => {
  const input = { starts: [{ type: "address", value: "192.0.2.10" }, { type: "email" }], goals: [type("name"), type("email"), type("host"), type("account")] };
  const a = JSON.stringify(plan(input));
  expect(JSON.stringify(plan(input))).toBe(a);
  const rev = load(writeExplorerFixture(join(dir, "fx-rev"), { reverse: true }));
  expect(rev.pivots().map((p) => p.id)[0]).toBe("name_to_account");
  expect(JSON.stringify(explore(rev, new Observables(rev.types()), { window: W, ...input }))).toBe(a);
  const bare = load(writeExplorerFixture(join(dir, "fx-bare"), { noData: true }));
  expect(JSON.stringify(explore(bare, new Observables(bare.types()), { window: W, ...input }))).toBe(a);
});

// ---- the oracle

/**
 * Brute force from the five rules alone: every sequence of up to `maxHops` distinct edge pivots, kept for a goal when every hop
 * applies, every non-final hop reaches a new type, the last hop is the first to reach the goal, and no hop can be dropped with the
 * rest still applying; per goal, the least order of each set, sorted and cut.
 */
function bruteForce(registry: Registry, starts: string[], goals: Goal[], maxHops: number, maxRoutes: number, sort: ExploreSort): { perGoal: Map<string, string[]>; goalsOf: Map<string, string[]> } {
  const edges = registry.pivots().filter((p) => {
    const s = registry.source(p.source);
    return p.profile !== true && s !== null && s.confirmed;
  }).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const weightOf = (p: PivotManifest): number => pivotWeight(p, registry.source(p.source)!);
  const arrives = (p: PivotManifest, g: Goal): boolean => (g.kind === "type" ? reachOf(p).includes(g.type) : p.inventory === g.inventory);
  const applies = (seq: PivotManifest[]): boolean => {
    const set = new Set(starts);
    for (const h of seq) { if (!set.has(h.from)) return false; for (const t of reachOf(h)) set.add(t); }
    return true;
  };
  const valid = (seq: PivotManifest[], g: Goal): boolean => {
    if (!applies(seq)) return false;
    const set = new Set(starts);
    for (let i = 0; i < seq.length; i++) {
      const fresh = reachOf(seq[i]!).filter((t) => !set.has(t));
      if (i < seq.length - 1 && fresh.length === 0) return false;
      for (const t of reachOf(seq[i]!)) set.add(t);
    }
    if (!arrives(seq.at(-1)!, g) || seq.slice(0, -1).some((h) => arrives(h, g))) return false;
    for (let i = 0; i < seq.length - 1; i++) if (applies(seq.filter((_, j) => j !== i))) return false;
    return true;
  };
  const found = new Map<string, Map<string, PivotManifest[]>>(goals.map((g) => [goalKey(g), new Map()]));
  const lessSeq = (a: PivotManifest[], b: PivotManifest[]): boolean => {
    for (let i = 0; i < a.length; i++) if (a[i]!.id !== b[i]!.id) return a[i]!.id < b[i]!.id;
    return false;
  };
  const visit = (seq: PivotManifest[]): void => {
    if (seq.length > 0) for (const g of goals) if (valid(seq, g)) {
      const byset = found.get(goalKey(g))!;
      const set = seq.map((h) => h.id).sort().join(" ");
      const had = byset.get(set);
      if (had === undefined || lessSeq(seq, had)) byset.set(set, [...seq]);
    }
    if (seq.length === maxHops) return;
    for (const e of edges) if (!seq.includes(e)) { seq.push(e); visit(seq); seq.pop(); }
  };
  visit([]);
  const cmpId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const perGoal = new Map<string, string[]>();
  const goalsOf = new Map<string, string[]>();
  for (const [key, byset] of found) {
    const routes = [...byset.values()].map((seq) => ({ id: seq.map((h) => h.id).join(">"), n: seq.length, w: seq.reduce((s, h) => s + weightOf(h), 0), seq }));
    routes.sort((a, b) => sort === "hops" ? a.n - b.n || a.w - b.w || cmpId(a.id, b.id) : a.w - b.w || a.n - b.n || cmpId(a.id, b.id));
    const kept = routes.slice(0, maxRoutes);
    perGoal.set(key, kept.map((r) => r.id));
    for (const r of kept) goalsOf.set(r.id, goals.filter((g) => r.seq.some((h) => arrives(h, g))).map(goalKey));
  }
  return { perGoal, goalsOf };
}

const NINE = ["host", "mac", "hash", "url", "vendor", "access_point", "domain", "account", "address"].map(type);

for (const starts of [["address"], ["address", "account"]]) for (const sort of ["hops", "cost"] as ExploreSort[]) {
  test(`the oracle: from ${starts.join(" and ")}, nine goals, 3 hops, by ${sort}: the search equals brute force`, () => {
    expect(synth.pivots().length).toBe(56);
    const p = plan({ starts: starts.map((t) => ({ type: t })), goals: NINE, sort, limits: { max_hops: 3, max_routes: 20 } }, synth);
    const want = bruteForce(synth, starts, NINE, 3, 20, sort);
    expect(p.complete).toBe(true);
    const got = new Map(p.goals.map((g) => [g.key, g.routes]));
    expect(got).toEqual(want.perGoal);
    const union: string[] = [];
    for (const list of want.perGoal.values()) for (const id of list) if (!union.includes(id)) union.push(id);
    const key = (id: string): [number, number] => { const r = p.routes.find((x) => x.id === id)!; return [r.hop_count, r.weight]; };
    union.sort((a, b) => {
      const [na, wa] = key(a), [nb, wb] = key(b);
      return (sort === "hops" ? na - nb || wa - wb : wa - wb || na - nb) || (a < b ? -1 : a > b ? 1 : 0);
    });
    expect(p.routes.map((r) => r.id)).toEqual(union);
    for (const r of p.routes) expect(r.goals).toEqual(want.goalsOf.get(r.id)!);
    expect(p.routes.length).toBeGreaterThan(9);
  }, 60000);
}

// ---- starts, refusals and reasons

test("starts: a value is checked and echoed, never planned on; a bad one is refused and its type unused", () => {
  const p = plan({ starts: [{ type: "address", value: "192.0.2.10" }, { type: "address", value: "" }, { type: "email", value: null }, { type: "address", value: "192.0.2.10" }, { type: "address", value: "198.51.100.7" }, { type: "host", value: "not a host" }, { type: "colour" }], goals: [type("host")] });
  expect(p.starts).toEqual([{ type: "address", values: ["192.0.2.10", "198.51.100.7"] }, { type: "email", values: [] }]);
  expect(p.refused).toEqual(["start 6: the value is not a host", "start 7: unknown type colour"]);
  expect(p.reached).toEqual([{ type: "address", by: null }, { type: "email", by: null }]);
  expect(p.goals[0]).toMatchObject({ status: "open", routes: ["address_to_host"] });
  expect(p.taken).toEqual([]);
  expect(p.playbooks).toEqual([]);
  const typesOnly = plan({ starts: [{ type: "address" }, { type: "email" }], goals: [type("host")] });
  expect(typesOnly.routes).toEqual(p.routes);
});

test("each refusal is its sentence", () => {
  const S = [{ type: "address" }];
  const G = [type("host")];
  const refuse = (input: Partial<ExploreInput>, sentence: string): void => {
    expect(() => plan({ starts: S, goals: G, ...input } as ExploreInput)).toThrow(new RangeError(sentence));
  };
  refuse({ starts: Array.from({ length: 51 }, () => ({ type: "address" })) }, "at most 50 starts");
  refuse({ goals: Array.from({ length: 21 }, () => type("host")) }, "at most 20 goals");
  refuse({ taken: Array.from({ length: 21 }, () => "address_to_host") }, "at most 20 taken hops");
  for (const n of [0, 7, 1.5, Number.NaN]) refuse({ limits: { max_hops: n } }, "max_hops must be a whole number from 1 to 6");
  for (const n of [0, 21, 2.5]) refuse({ limits: { max_routes: n } }, "max_routes must be a whole number from 1 to 20");
  for (const n of [-1, Number.NaN]) refuse({ limits: { max_weight: n } }, "max_weight must be null or a number of at least 0");
  refuse({ sort: "fast" as ExploreSort }, "sort must be hops or cost");
  refuse({ window: { from: "2026-11-08T00:00:00.000Z", to: "2026-11-01T00:00:00.000Z" } }, "the window's from is later than its to");
  refuse({ window: { from: "yesterday", to: null } }, "the window's from must be null or a UTC timestamp like 2026-11-20T00:00:00.000Z");
  // 50 starts, 20 goals and the caps themselves are accepted
  expect(plan({ starts: Array.from({ length: 50 }, () => ({ type: "address" })), goals: Array.from({ length: 20 }, () => type("host")), limits: { max_hops: 6, max_routes: 20, max_weight: 0 } }).goals.length).toBe(1);
});

test("a goal with no route says why: unknown, no start, no pivot reaches it, no route within N hops", () => {
  const p = plan({ starts: [{ type: "email" }], goals: [type("colour"), { kind: "inventory", inventory: "assets" }, type("address"), type("host")] });
  expect(p.goals.map((g) => [g.status, g.routes, g.reason])).toEqual([
    ["open", [], "unknown type: colour"],
    ["open", [], "unknown inventory: assets"],
    ["open", [], "no pivot reaches an address"],
    ["open", [], "no route within 6 hops"],
  ]);
  const none = plan({ starts: [{ type: "colour" }], goals: [type("host"), type("colour")] });
  expect(none.goals.map((g) => g.reason)).toEqual(["no start is given", "unknown type: colour"]);
  expect(none.steps).toBe(0);
  const short = plan({ starts: [{ type: "address" }], goals: [type("name")], limits: { max_hops: 2 } });
  expect(short.goals[0]!.reason).toBe("no route within 2 hops");
  expect(plan({ starts: [{ type: "address" }], goals: [type("name")] }).goals[0]!.routes).toEqual(["address_to_host>account_to_email>email_to_user"]);
});

test("blocked pivots are not edges; unconfirmed sources are not edges unless allowed", () => {
  const blocked = plan({ starts: [{ type: "address" }], goals: [type("email")], blocked: new Set(["account_to_email"]) });
  expect(blocked.goals[0]).toMatchObject({ routes: [], reason: "no route within 6 hops" });
  const shut = plan({ starts: [{ type: "name" }], goals: [type("account")] });
  expect(shut.goals[0]!.routes).toEqual([]);
  const open = plan({ starts: [{ type: "name" }], goals: [type("account")], limits: { allow_unconfirmed: true } });
  expect(open.goals[0]!.routes).toEqual(["name_to_account"]);
  expect(open.routes[0]!.caveats).toEqual(["name_to_account: unconfirmed source names"]);
});

test("a weight limit drops the routes over it", () => {
  const p = plan({ starts: [{ type: "x" }], goals: [type("z")], limits: { max_weight: 1 } }, rank);
  expect(ids(p, "type:z")).toEqual(["a-b", "a_b", "q1>q2"]);
});

// ---- the step cap

test("a dense catalogue stops at the step cap and says so; the goals it found keep their routes", () => {
  const p = explore(dense, new Observables(dense.types()), { starts: [{ type: "t0" }], goals: [type("t3"), type("t6"), type("t7")], window: W });
  expect(p.complete).toBe(false);
  expect(p.steps).toBe(100000);
  expect(p.caveats).toEqual(["the search stopped after 100000 steps: some routes may be missing"]);
  expect(p.goals[0]!.routes.length).toBe(20);
  expect(p.goals[1]!.routes.length).toBe(20);
  expect(p.goals[2]).toMatchObject({ routes: [], reason: "no route found before the search stopped" });
  const small = explore(dense, new Observables(dense.types()), { starts: [{ type: "t0" }], goals: [type("t3")], window: W });
  expect(small.complete).toBe(true);
  expect(small.caveats).toEqual([]);
  expect(small.steps).toBeLessThan(100000);
});

test("the owner's scenario sizes stay under the step cap", () => {
  for (const sort of ["hops", "cost"] as ExploreSort[]) {
    for (const starts of [["address"], ["address", "account"]]) {
      const p = plan({ starts: starts.map((t) => ({ type: t })), goals: NINE, sort }, synth);
      expect([sort, starts, p.complete]).toEqual([sort, starts, true]);
    }
  }
}, 60000);
