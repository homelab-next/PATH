// SPDX-License-Identifier: Apache-2.0
// The explorer's chain search against its reference search (the walk of v0.5.0 to v0.7.0, which tries every reached hop at every
// position): over random catalogues with self-loops, hops that yield their own from-type, costly and unconfirmed pivots, taken hops,
// weight limits, both sorts and every max_hops from 1 to 6, the two plans are byte-identical but for their step counts whenever the
// reference completes; and the chain search completes whenever the reference does.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { explore } from "../../src/plan/explore";
import { exploreReference } from "../helpers/explore-reference";
import type { ExploreInput, ExplorePlan, ExploreSort } from "../../src/plan/explore";
import type { Goal } from "../../src/plan/search";

const CATALOGUES = 320;
let dir: string;

beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "explore-chain-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A small seeded generator (mulberry32), so every run draws the same catalogues. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Drawn { registry: Registry; input: ExploreInput }

function draw(i: number): Drawn {
  const r = rng(1000 + i);
  const int = (lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)]!;
  const types = Array.from({ length: int(3, 7) }, (_, k) => `t${k}`);
  const root = join(dir, `c${i}`);
  mkdirSync(join(root, "data"), { recursive: true });
  const source = (id: string, confirmed: boolean): string =>
    `kind: source\nid: ${id}\ntitle: Source ${id}\nconnector: files\nlocation: data\nmarking: "TLP:GREEN"\nwhere: machine\ncost: { weight: 0, unit: rows }\n${confirmed ? "" : "confirmed: false\n"}`;
  writeFileSync(join(root, "s.yaml"), source("s", true));
  writeFileSync(join(root, "u.yaml"), source("u", false));
  writeFileSync(join(root, "types.yaml"), `kind: types\ntypes:\n${types.map((t) => `  - { id: ${t}, title: ${t}, pattern: '${t}' }`).join("\n")}\n`);
  const ids: { id: string; from: string }[] = [];
  const lines: string[] = [];
  const n = int(4, 15);
  for (let k = 0; k < n; k++) {
    const from = pick(types);
    // a self-loop now and then, else any type
    const to = r() < 0.15 ? from : pick(types);
    const yields: Record<string, string> = { v: to };
    const extra = int(0, 2);
    // a yield of the hop's own from-type now and then
    for (let y = 0; y < extra; y++) yields[`w${y}`] = r() < 0.25 ? from : pick(types);
    const id = `${pick(["a", "b", "c"])}${k}`;
    const src = r() < 0.1 ? "u" : "s";
    const cols = Object.keys(yields);
    lines.push(`  - { id: ${id}, title: P, from: ${from}, to: ${to}, source: ${src}, query: "select ${cols.join(", ")} from t where v = {value}", weight: ${pick([0, 0, 1, 2, 3])}, empty_means: not-seen, yields: { ${cols.map((c) => `${c}: ${yields[c]}`).join(", ")} } }`);
    ids.push({ id, from });
  }
  writeFileSync(join(root, "pivots.yaml"), `kind: pivots\npivots:\n${lines.join("\n")}\n`);
  const registry = Registry.load([{ path: root, trusted: true, credentials: [] }]);
  expect(registry.problems).toEqual([]);
  const starts = [...new Set(Array.from({ length: int(1, 2) }, () => pick(types)))].map((type) => ({ type }));
  const goals: Goal[] = Array.from({ length: int(1, 3) }, () => ({ kind: "type", type: pick(types) }));
  const sort: ExploreSort = i % 2 === 0 ? "hops" : "cost";
  const max_hops = 1 + (Math.floor(i / 2) % 6);
  const limits: ExploreInput["limits"] = { max_hops, max_routes: pick([1, 2, 3, 5, 20]), allow_unconfirmed: r() < 0.2 };
  if (r() < 0.15) limits.max_weight = int(0, 4);
  // a taken hop from a start, now and then (never one of the unconfirmed source)
  const taken = r() < 0.15 ? ids.filter((p) => starts.some((s) => s.type === p.from) && registry.pivot(p.id)!.source === "s").slice(0, 1).map((p) => p.id) : [];
  return { registry, input: { starts, goals, window: { from: null, to: null }, sort, limits, taken } };
}

const withoutSteps = (p: ExplorePlan): string => JSON.stringify({ ...p, steps: null });

test(`over ${CATALOGUES} random catalogues the chain search's plan is the reference search's, but for its steps`, () => {
  let compared = 0;
  let routes = 0;
  const hops = new Set<number>();
  const sorts = new Set<string>();
  for (let i = 0; i < CATALOGUES; i++) {
    const { registry, input } = draw(i);
    const obs = new Observables(registry.types());
    const want = exploreReference(registry, obs, input);
    const got = explore(registry, obs, input);
    if (!want.complete) continue;
    expect({ i, complete: got.complete }).toEqual({ i, complete: true });
    expect({ i, plan: withoutSteps(got) }).toEqual({ i, plan: withoutSteps(want) });
    expect(got.steps).toBeLessThanOrEqual(want.steps);
    compared++;
    routes += got.routes.length;
    hops.add(input.limits!.max_hops!);
    sorts.add(input.sort!);
  }
  expect(compared).toBeGreaterThanOrEqual(250);
  expect([...hops].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  expect([...sorts].sort()).toEqual(["cost", "hops"]);
  // the catalogues are not trivial: they give routes
  expect(routes).toBeGreaterThan(CATALOGUES);
}, 120000);

// ---- what the search costs: the catalogue's chains, not every ordering of every reached hop

const synth = (): Registry => Registry.load([{ path: join(import.meta.dir, "..", "..", "synth", "catalogue"), trusted: true, credentials: [] }]);
const NINE: Goal[] = ["host", "mac", "hash", "url", "vendor", "access_point", "domain", "account", "address"].map((type) => ({ kind: "type", type }));

test("the owner's scenarios (nine goals at six hops) take under 2,500 steps, where the reference took 35,000 to 70,000", () => {
  const r = synth();
  const obs = new Observables(r.types());
  for (const sort of ["hops", "cost"] as ExploreSort[]) for (const starts of [["address"], ["address", "account"]]) {
    const input: ExploreInput = { starts: starts.map((type) => ({ type })), goals: NINE, window: { from: null, to: null }, sort };
    const p = explore(r, obs, input);
    expect({ sort, starts, complete: p.complete, under: p.steps < 2500 }).toEqual({ sort, starts, complete: true, under: true });
  }
}, 60000);

test("every single-goal plan of the synthetic catalogue at six hops is complete in under 5,000 steps", () => {
  const r = synth();
  const obs = new Observables(r.types());
  const types = r.types().map((t) => t.id);
  let worst = 0;
  for (const a of types) for (const b of types) {
    if (a === b) continue;
    const p = explore(r, obs, { starts: [{ type: a }], goals: [{ kind: "type", type: b }], window: { from: null, to: null } });
    expect({ pair: `${a}->${b}`, complete: p.complete }).toEqual({ pair: `${a}->${b}`, complete: true });
    worst = Math.max(worst, p.steps);
  }
  expect(worst).toBeLessThan(5000);
}, 60000);
