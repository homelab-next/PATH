// SPDX-License-Identifier: Apache-2.0
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { ConnectorPool } from "../../src/connectors";
import type { PlanDeps } from "../../src/connectors/deps";
import { Secrets } from "../../src/secrets";
import type { Coverage, Observable, TimeWindow } from "../../src/types";
import { followRoute, followRoutes, MAX_PIVOT_RUNS } from "../../src/plan/follow";
import type { FollowOneInput, HopRun } from "../../src/plan/follow";
import { prepare } from "../../src/plan/render";
import { DEFAULT_SEARCH, enumerate } from "../../src/plan/search";
import type { Goal, SearchLimits } from "../../src/plan/search";
import type { Hop } from "../../src/plan/seeker";
import { sampleDeps } from "../helpers/sample-deps";

/** A done run also says whether it found rows, as the workbench's trail did. */
type Run = HopRun & { outcome?: "answered" | "empty" | "partial" };

/** The in-memory executor: renders the pivot and calls the connector directly. No log; a costly pivot is never run. */
function executor(deps: PlanDeps, window: TimeWindow, calls: [string, string][], over?: (r: Run) => Run): (hop: Hop, value: string) => Promise<Run> {
  return async (hop, value) => {
    calls.push([hop.pivot, value]);
    const p = await prepare(deps, { pivot: hop.pivot, value, window });
    if (!("rendered" in p)) return { status: "refused" };
    if (p.rendered.weight > 0) return { status: "needs_budget" };
    try {
      const out = await p.connector.run(p.req);
      const r: Run = { status: "done", coverage: out.coverage, columns: out.columns, rows: out.rows, outcome: out.coverage.kind === "partial" ? "partial" : out.rows.length === 0 ? "empty" : "answered" };
      return over ? over(r) : r;
    } catch {
      return { status: "failed" };
    }
  };
}

// ---- the workbench's walker tests, over the same catalogue ----

const win: TimeWindow = { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" };
const TYPES = [
  { id: "address", title: "Address", pattern: "(?:\\d{1,3}\\.){3}\\d{1,3}" },
  { id: "domain", title: "Domain", pattern: "(?:[a-z0-9-]+\\.)?example\\.(?:org|net)" },
  { id: "registrar", title: "Registrar", pattern: "Registrar [A-Za-z]+" },
  { id: "owner", title: "Owner", pattern: "Example [A-Za-z]+" },
  { id: "rating", title: "Rating", pattern: "rating-\\d" },
  { id: "tag", title: "Tag", pattern: "tag-\\d" },
  { id: "label", title: "Label", pattern: "label-\\d" },
];
const observables = new Observables(TYPES);

let dir: string;
let pool: ConnectorPool;
let deps: PlanDeps;
let calls: [string, string][];

const csv = (rows: string[]): string => rows.join("\n") + "\n";
const many = Array.from({ length: 8 }, (_, i) => `d${i}.example.org`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "follow-"));
  const root = join(dir, "modules");
  mkdirSync(join(root, "data"), { recursive: true });
  const d = (f: string, rows: string[]): void => writeFileSync(join(root, "data", f), csv(rows));
  d("dns.csv", ["address,domain", "192.0.2.17,example.org", "192.0.2.50," + many[0], ...many.slice(1).map((m) => "192.0.2.50," + m), "192.0.2.60,paid.example.org"]);
  d("owners.csv", ["domain,owner", "nobody.example.net,Example Nobody"]);
  d("registrars.csv", ["domain,registrar", "example.org,Registrar Alpha", ...many.slice(0, 2).map((m) => m + ",Registrar Alpha")]);
  d("regowners.csv", ["registrar,owner", "Registrar Alpha,Example Hosting"]);
  d("ratings.csv", ["domain,rating", "paid.example.org,rating-1"]);
  d("tags.csv", ["address,tag", "192.0.2.70,tag-1", "192.0.2.70,tag-2"]);
  d("labels.csv", ["address,label", "192.0.2.70,label-1"]);
  const source = (id: string, file: string, cols: [string, string][], extra = ""): void => writeFileSync(join(root, `${id}.yaml`), `kind: source
id: ${id}
title: ${id}
connector: files
location: data
marking: "TLP:GREEN"
where: machine
${extra}
tables:
  - { name: ${id}, file: ${file}, format: csv, columns: [${cols.map(([n, t]) => `{ name: ${n}, type: ${t} }`).join(", ")}] }
`);
  source("dns", "dns.csv", [["address", "address"], ["domain", "domain"]]);
  source("owners", "owners.csv", [["domain", "domain"], ["owner", "owner"]]);
  source("registrars", "registrars.csv", [["domain", "domain"], ["registrar", "registrar"]]);
  source("regowners", "regowners.csv", [["registrar", "registrar"], ["owner", "owner"]]);
  source("paid", "ratings.csv", [["domain", "domain"], ["rating", "rating"]], "cost: { weight: 3, unit: lookups }");
  source("small", "tags.csv", [["address", "address"], ["tag", "tag"]], "limits: { max_rows: 1, timeout_ms: 1000 }");
  source("unconf", "labels.csv", [["address", "address"], ["label", "label"]], "confirmed: false");
  writeFileSync(join(root, "types.yaml"), `kind: types\ntypes:\n${TYPES.map((t) => `  - { id: ${t.id}, title: ${t.title}, pattern: '${t.pattern}' }`).join("\n")}\n`);
  const pv = (id: string, from: string, to: string, src: string, col: string, key: string): string =>
    `  - { id: ${id}, title: ${id} title, from: ${from}, to: ${to}, source: ${src}, query: "select ${col} from ${src} where ${key} = {value}", weight: ${src === "paid" ? "null" : "0"}, empty_means: not-seen, yields: { ${col}: ${to} } }`;
  writeFileSync(join(root, "pivots.yaml"), `kind: pivots\npivots:\n${[
    pv("ad", "address", "domain", "dns", "domain", "address"),
    pv("do1", "domain", "owner", "owners", "owner", "domain"),
    pv("dr", "domain", "registrar", "registrars", "registrar", "domain"),
    pv("ro", "registrar", "owner", "regowners", "owner", "registrar"),
    pv("dq", "domain", "rating", "paid", "rating", "domain"),
    pv("at", "address", "tag", "small", "tag", "address"),
    pv("au", "address", "label", "unconf", "label", "address"),
  ].join("\n")}\n`);
  const registry = Registry.load([{ path: root, trusted: true, credentials: [] }]);
  expect(registry.problems).toEqual([]);
  pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
  deps = { registry, pool, observables };
  calls = [];
});
afterEach(() => {
  pool.closeAll();
  rmSync(dir, { recursive: true, force: true });
});

const addr = (value: string): Observable[] => [{ type: "address", value }];
const go = (have: Observable[], want: string, extra: Partial<Omit<FollowOneInput, "limits">> & { limits?: Partial<SearchLimits> } = {}) => {
  const { limits, ...rest } = extra;
  return followRoute(deps.registry, deps.observables, { have, goal: { kind: "type", type: want }, ...rest, limits: { ...DEFAULT_SEARCH, ...limits } }, executor(deps, win, calls));
};
const outcomeOf = (r: Run): string | null => (r.status === "done" ? r.outcome! : null);

test("a route runs hop by hop, feeding each hop's values to the next", async () => {
  const r = await go(addr("192.0.2.17"), "registrar");
  expect(r.outcome).toBe("answered");
  expect(r.trail.map((t) => [t.hop.pivot, t.value, t.found])).toEqual([
    ["ad", "192.0.2.17", ["example.org"]],
    ["dr", "example.org", ["Registrar Alpha"]],
  ]);
  expect(r.reached).toEqual([{ type: "registrar", value: "Registrar Alpha" }]);
  expect(r.trail.every((t) => t.run.status === "done")).toBe(true);
  expect(calls).toEqual(r.trail.map((t) => [t.hop.pivot, t.value]));
});

test("an empty hop is a roadblock: the run re-routes from what it now knows", async () => {
  const r = await go(addr("192.0.2.17"), "owner");
  expect(r.outcome).toBe("answered");
  expect(r.blocked).toEqual(["do1"]);
  expect(r.trail.map((t) => t.hop.pivot)).toEqual(["ad", "do1", "dr", "ro"]);
  expect(r.reached).toEqual([{ type: "owner", value: "Example Hosting" }]);
});

test("the pivot already run successfully is not run again after a re-route", async () => {
  const r = await go(addr("192.0.2.17"), "owner");
  expect(r.trail.filter((t) => t.hop.pivot === "ad")).toHaveLength(1);
  const keys = r.trail.map((t) => `${t.hop.pivot}|${t.value}`);
  expect(new Set(keys).size).toBe(keys.length);
});

test("when every route is blocked the outcome is blocked, with the trail", async () => {
  const r = await go(addr("192.0.2.99"), "owner");
  expect(r.outcome).toBe("blocked");
  expect(r.blocked).toEqual(["ad"]);
  expect(r.trail.map((t) => [t.hop.pivot, t.run.status, outcomeOf(t.run)])).toEqual([["ad", "done", "empty"]]);
  expect(r.reached).toEqual([]);
  expect(r.complete).toBe(true);
});

test("a costly hop with no budget blocks that pivot and moves on", async () => {
  const r = await go(addr("192.0.2.60"), "rating");
  expect(r.outcome).toBe("blocked");
  expect(r.blocked).toEqual(["dq"]);
  expect(r.trail.map((t) => [t.hop.pivot, t.run.status])).toEqual([["ad", "done"], ["dq", "needs_budget"]]);
  expect(r.trail[1]).toMatchObject({ found: [] });
  expect(r.caveats).toEqual(["dq: needs a budget"]);
  expect(r.complete).toBe(false);
});

test("a refused hop is a roadblock", async () => {
  const r = await go([{ type: "address", value: "not an address" }], "owner");
  expect(r.outcome).toBe("blocked");
  expect(r.trail.map((t) => t.run.status)).toEqual(["refused"]);
  expect(r.blocked).toEqual(["ad"]);
  expect(r.complete).toBe(false);
});

test("values given in have never count as reached: holding the goal type asks for other values of it", async () => {
  const r = await go([{ type: "owner", value: "Example Hosting" }], "owner");
  expect(r).toMatchObject({ outcome: "blocked", reached: [], trail: [], blocked: [] });
  // given an owner and an address, the owner found by the route is reached; the given one is not
  const both = await go([{ type: "owner", value: "Example Other" }, ...addr("192.0.2.17")], "owner");
  expect(both.reached).toEqual([{ type: "owner", value: "Example Hosting" }]);
});

test("fan-out is capped", async () => {
  const r = await go(addr("192.0.2.50"), "owner", { max_fanout: 3 });
  expect(r.trail.filter((t) => t.hop.pivot === "ad")).toHaveLength(1);
  expect(r.trail.filter((t) => t.hop.pivot === "do1")).toHaveLength(3);
  expect(r.trail.filter((t) => t.hop.pivot === "do1").map((t) => t.value)).toEqual(many.slice(0, 3));
  expect(r.complete).toBe(false);
});

test("the total number of pivot runs is capped at 50", async () => {
  const many2: Observable[] = Array.from({ length: 60 }, (_, i) => ({ type: "address", value: `192.0.2.${100 + i}` }));
  const r = await go(many2, "owner", { max_fanout: 100 });
  expect(r.outcome).toBe("blocked");
  expect(r.trail).toHaveLength(50);
  expect(calls).toHaveLength(MAX_PIVOT_RUNS);
  expect(r.caveats).toContain("stopped after 50 lookups");
  expect(r.complete).toBe(false);
});

test("a clean answer has no caveats", async () => {
  const r = await go(addr("192.0.2.17"), "owner");
  expect(r.caveats).toEqual([]);
});

test("a partial hop is a caveat on the answer", async () => {
  const r = await go(addr("192.0.2.70"), "tag");
  expect(r.outcome).toBe("answered");
  expect(r.caveats).toEqual(["at: partial coverage (row_limit)"]);
  expect(r.complete).toBe(false);
});

test("an unconfirmed source is a caveat when it is allowed", async () => {
  const r = await go(addr("192.0.2.70"), "label", { limits: { allow_unconfirmed: true } });
  expect(r.outcome).toBe("answered");
  expect(r.caveats).toEqual(["au: unconfirmed source unconf"]);
});

test("values beyond the fan-out limit are a caveat", async () => {
  const r = await go(addr("192.0.2.50"), "owner", { max_fanout: 3 });
  expect(r.caveats).toContain("do1: 5 values not tried (fan-out limit 3)");
});

test("once the goal is known, the hop's remaining values are not run, and the answer says so", async () => {
  const have = ["192.0.2.17", "192.0.2.50", "192.0.2.60", "192.0.2.61", "192.0.2.62"].map((value) => ({ type: "address", value }));
  const r = await go(have, "domain");
  expect(r.outcome).toBe("answered");
  expect(r.trail.map((t) => [t.hop.pivot, t.value])).toEqual([["ad", "192.0.2.17"]]);
  expect(r.caveats).toEqual(["ad: 4 values not followed after the goal was reached"]);
  const two = await go(["192.0.2.61", "192.0.2.17", "192.0.2.62"].map((value) => ({ type: "address", value })), "domain");
  expect(two.trail.map((t) => t.value)).toEqual(["192.0.2.61", "192.0.2.17"]);
  expect(two.caveats).toEqual(["ad: 1 value not followed after the goal was reached"]);
});

test("an empty lookup marks only that pivot and value: the pivot runs again on a value found later", async () => {
  // 192.0.2.99 has no domain, so ad runs dry on it; at gives tags, not addresses, so nothing reopens ad, and the run ends
  const dry = await go(addr("192.0.2.99"), "domain");
  expect(dry).toMatchObject({ outcome: "blocked", blocked: ["ad"] });
  // with a second address in hand, ad is tried on each value in turn, not blocked after the first
  const r = await go([...addr("192.0.2.99"), ...addr("192.0.2.17")], "domain");
  expect(r.outcome).toBe("answered");
  expect(r.trail.map((t) => [t.hop.pivot, t.value, outcomeOf(t.run)])).toEqual([["ad", "192.0.2.99", "empty"], ["ad", "192.0.2.17", "answered"]]);
  expect(r.blocked).toEqual([]);
});

test("a route whose first hop ran dry blocks that hop, not the route's last one", async () => {
  // ad finds nothing for 192.0.2.99; the routes to owner are ad>do1 and ad>dr>ro, and it is ad that ran dry
  const r = await go(addr("192.0.2.99"), "owner");
  expect(r.blocked).toEqual(["ad"]);
  expect(r.blocked).not.toContain("do1");
  expect(r.blocked).not.toContain("ro");
});

test("a failed lookup is a roadblock and leaves the walk incomplete", async () => {
  const r = await followRoute(deps.registry, deps.observables, { have: addr("192.0.2.17"), goal: { kind: "type", type: "domain" }, limits: DEFAULT_SEARCH }, async () => ({ status: "failed" }));
  expect(r).toMatchObject({ outcome: "blocked", blocked: ["ad"], complete: false });
});

test("fifty lookups is the most one call sends", async () => {
  // a fan-out catalogue: the first lookup finds sixty domains, each of which finds nothing
  const sixty = Array.from({ length: 60 }, (_, i) => [`d${i}.example.org`]);
  const sent: [string, string][] = [];
  const r = await followRoutes(deps.registry, deps.observables, { starts: addr("192.0.2.17"), goals: [{ kind: "type", type: "owner" }], window: win, max_fanout: 100 },
    async (hop, value): Promise<Run> => {
      sent.push([hop.pivot, value]);
      return { status: "done", coverage: { kind: "full" }, columns: [hop.pivot === "ad" ? "domain" : "x"], rows: hop.pivot === "ad" ? sixty : [] };
    });
  expect(sent).toHaveLength(50);
  expect(r.caveats).toContain("stopped after 50 lookups");
  expect(r.goals[0]!.outcome).toBe("not-seen");
});

// ---- the sample: inventory goals, proof and the shared memo ----

const W: TimeWindow = { from: "2026-11-16T00:00:00.000Z", to: "2026-11-23T00:00:00.000Z" };
const A: Observable = { type: "address", value: "192.0.2.10" };
const ABSENT: Observable = { type: "address", value: "203.0.113.250" };
const ASSETS: Goal = { kind: "inventory", inventory: "assets" };
let sdir: string;
let sample: ReturnType<typeof sampleDeps>;

beforeAll(() => {
  sdir = mkdtempSync(join(tmpdir(), "follow-sample-"));
  sample = sampleDeps(sdir);
});
afterAll(() => {
  sample.close();
  rmSync(sdir, { recursive: true, force: true });
});

test("an inventory goal on a listed address is answered; on an absent one it is a proven negative", async () => {
  const { registry, observables: obs } = sample.deps;
  const exec = executor(sample.deps, W, []);
  expect((await followRoutes(registry, obs, { starts: [A], goals: [ASSETS], window: W }, exec)).goals[0]).toMatchObject({ outcome: "answered", reached: [{ type: "asset", value: "ws-10.example.net" }] });
  expect((await followRoutes(registry, obs, { starts: [ABSENT], goals: [ASSETS], window: W }, exec)).goals[0]!.outcome).toBe("proven-negative");
});

test("partial coverage on the way turns a proven negative into not seen", async () => {
  const partial: Coverage = { kind: "partial", reason: "row_limit" };
  const exec = executor(sample.deps, W, [], (r) => (r.status === "done" ? { ...r, coverage: partial } : r));
  const r = await followRoutes(sample.deps.registry, sample.deps.observables, { starts: [ABSENT], goals: [ASSETS], window: W }, exec);
  expect(r.goals[0]!.outcome).toBe("not-seen");
});

test("a goal that only a lookup needing a budget could answer is blocked or not seen, never proven", async () => {
  // one hop: the costly lookup is the only route
  const r = await followRoutes(sample.deps.registry, sample.deps.observables, { starts: [A], goals: [{ kind: "type", type: "verdict" }], window: W, limits: { max_hops: 1 } }, executor(sample.deps, W, []));
  expect(r.goals[0]!.outcome).toBe("not-seen");
  expect(r.caveats).toEqual(["address_to_verdict: needs a budget"]);
  // the default walk goes round by other addresses and meets the same wait on each
  const wide = await followRoutes(sample.deps.registry, sample.deps.observables, { starts: [A], goals: [{ kind: "type", type: "verdict" }], window: W }, executor(sample.deps, W, []));
  expect(wide.goals[0]!.outcome).toBe("not-seen");
  expect(wide.caveats).toContain("address_to_verdict: needs a budget");
});

test("two goals that share a hop send its lookup once", async () => {
  const sent: [string, string][] = [];
  const r = await followRoutes(sample.deps.registry, sample.deps.observables, { starts: [A], goals: [{ kind: "type", type: "account" }, ASSETS], window: W }, executor(sample.deps, W, sent));
  expect(sent.filter(([p, v]) => p === "address_to_asset" && v === "192.0.2.10")).toHaveLength(1);
  expect(r.goals.map((g) => g.outcome)).toEqual([expect.any(String), "answered"]);
  const keys = r.trail.map((t) => `${t.hop.pivot}|${t.value}`);
  expect(new Set(keys).size).toBe(keys.length);
});

test("an asset found by the lease pivot does not answer the assets inventory goal", async () => {
  const exec = async (hop: Hop, value: string): Promise<Run> =>
    hop.pivot === "address_to_asset_by_lease" ? { status: "done", coverage: { kind: "full" }, columns: ["asset"], rows: [["ws-10.example.net"]] }
      : { status: "done", coverage: { kind: "full" }, columns: [], rows: [] };
  const r = await followRoutes(sample.deps.registry, sample.deps.observables, { starts: [A], goals: [ASSETS], window: W, limits: { allow_unconfirmed: true } }, exec);
  expect(r.goals[0]!.outcome).not.toBe("answered");
  expect(r.goals[0]!.reached).toEqual([]);
});

test("a refused start is listed and the rest are followed", async () => {
  const r = await followRoutes(sample.deps.registry, sample.deps.observables, { starts: [{ type: "address", value: "nope" }, A], goals: [ASSETS], window: W }, executor(sample.deps, W, []));
  expect(r.refused).toEqual(["start 1: the value is not a address"]);
  expect(r.goals[0]!.outcome).toBe("answered");
});

test("a goal with no route is blocked", async () => {
  const r = await followRoutes(sample.deps.registry, sample.deps.observables, { starts: [{ type: "account", value: "j.doe" }], goals: [{ kind: "type", type: "verdict" }], window: W, limits: { max_hops: 1 } }, executor(sample.deps, W, []));
  expect(r.goals[0]).toEqual({ key: "type:verdict", outcome: "blocked", reached: [] });
});

// ---- design 6.4: a route's proof is judged on that route's hops only ----

const OPEN: TimeWindow = { from: null, to: null };

test("a refused hop on another route leaves the proven route's negative standing, and says why it was refused", async () => {
  // no window: the windowed pivots on the longer routes are refused; the direct complete-inventory lookup runs with full coverage
  const r = await followRoutes(sample.deps.registry, sample.deps.observables, { starts: [ABSENT], goals: [ASSETS], window: OPEN }, executorWithReasons(sample.deps, OPEN));
  expect(r.trail.some((t) => t.run.status === "refused")).toBe(true);
  expect(r.goals[0]!.outcome).toBe("proven-negative");
  expect(r.caveats.some((c) => /^[a-z_]+: refused \(.*needs a window.*\)$/.test(c))).toBe(true);
});

test("a refused hop on the proven route itself is not seen", async () => {
  const inner = executorWithReasons(sample.deps, OPEN);
  const exec = async (hop: Hop, value: string): Promise<Run> => (hop.pivot === "address_to_asset" ? { status: "refused", reasons: ["stand-in refusal"] } : inner(hop, value));
  const r = await followRoutes(sample.deps.registry, sample.deps.observables, { starts: [ABSENT], goals: [ASSETS], window: OPEN }, exec);
  expect(r.goals[0]!.outcome).not.toBe("proven-negative");
  expect(r.caveats).toContain("address_to_asset: refused (stand-in refusal)");
});

test("partial coverage on another route leaves the proven route's negative standing", async () => {
  const inner = executor(sample.deps, W, []);
  const exec = async (hop: Hop, value: string): Promise<Run> => {
    const r = await inner(hop, value);
    return hop.pivot !== "address_to_asset" && r.status === "done" ? { ...r, coverage: { kind: "partial", reason: "row_limit" } } : r;
  };
  const r = await followRoutes(sample.deps.registry, sample.deps.observables, { starts: [ABSENT], goals: [ASSETS], window: W }, exec);
  expect(r.goals[0]!.outcome).toBe("proven-negative");
});

/** As executor, but a refusal carries prepare's reasons. */
function executorWithReasons(deps: PlanDeps, window: TimeWindow): (hop: Hop, value: string) => Promise<Run> {
  const inner = executor(deps, window, []);
  return async (hop, value) => {
    const p = await prepare(deps, { pivot: hop.pivot, value, window });
    if (!("rendered" in p)) return { status: "refused", reasons: p.reasons };
    return inner(hop, value);
  };
}

test("followRoute walks the routes a given seeker returns, and only those", async () => {
  const { registry, observables: obs } = sample.deps;
  const sent: [string, string][] = [];
  const none = await followRoute(registry, obs, { have: [ABSENT], goal: ASSETS, limits: DEFAULT_SEARCH, routes: () => [] }, executor(sample.deps, W, sent));
  expect(none.outcome).toBe("blocked");
  expect(sent).toEqual([]);
  const direct = (have: string[], blocked: ReadonlySet<string>) =>
    (enumerate(registry, have, [ASSETS], DEFAULT_SEARCH, blocked).routes.get("inventory:assets") ?? []).filter((r) => r.hops.length === 1);
  const r = await followRoute(registry, obs, { have: [ABSENT], goal: ASSETS, limits: DEFAULT_SEARCH, routes: direct }, executor(sample.deps, W, sent));
  expect(sent).toEqual([["address_to_asset", "203.0.113.250"]]);
  expect(r.clean).toEqual(["address_to_asset"]);
});
