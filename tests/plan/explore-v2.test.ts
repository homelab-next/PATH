// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 4: routes from any mix of types and columns to any mix, under a cost ceiling and a weakest-link floor, every hop
// graded. The chain search is held to the reference search (the oracle) with a column goal and three filter settings.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { columnsOf } from "../../src/plan/columns";
import { explore } from "../../src/plan/explore";
import { exploreReference } from "../helpers/explore-reference";
import type { ExploreInput, ExplorePlan } from "../../src/plan/explore";
import type { Goal } from "../../src/plan/explore";
import { SYNTH_CATALOGUE_STACK } from "../../src/synth/paths";
import { writeExplorerV2Fixture } from "../helpers/explorer-v2-fixture";

const OPEN = { from: null, to: null };
const type = (t: string): Goal => ({ kind: "type", type: t });
const col = (c: string): Goal => ({ kind: "column", column: c });
const load = (root: string): Registry => {
  const r = Registry.load([{ path: root, trusted: true, credentials: [] }]);
  expect(r.problems).toEqual([]);
  return r;
};

let dir: string;
let fx: Registry;
let fxObs: Observables;
let stack: Registry;
let stackObs: Observables;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "explore-v2-"));
  fx = load(writeExplorerV2Fixture(join(dir, "fx")));
  fxObs = new Observables(fx.types());
  stack = load(SYNTH_CATALOGUE_STACK);
  stackObs = new Observables(stack.types());
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const AGENT = "wazuh-archive.wazuh_events.agent_name";
const QUERY = "ocsf.ocsf_dns_activity.query_hostname";
const FIVE = [type("domain"), type("url"), type("aws_account"), type("actor"), type("retail_customer")];
const SCENE = (extra: Partial<ExploreInput> = {}): ExploreInput =>
  ({ starts: [{ type: "ip" }, { type: "email" }, { type: "file_hash" }], goals: FIVE, window: OPEN, sort: "hops", limits: { allow_unconfirmed: true }, filters: {}, ...extra });
const top = (p: ExplorePlan, key: string): string | undefined => p.goals.find((g) => g.key === key)?.routes[0];

test("the owner's mixed case on the stack: a type start and a column start, a type goal and a column goal", () => {
  const p = explore(stack, stackObs, { starts: [{ type: "address" }, { column: AGENT }], goals: [type("account"), col(QUERY)], window: OPEN, filters: {} });
  expect(p.refused).toEqual([]);
  for (const g of p.goals) expect([g.key, g.routes.length > 0]).toEqual([g.key, true]);
  const column = p.goals.find((g) => g.key === `column:${QUERY}`)!;
  const byId = new Map(p.routes.map((r) => [r.id, r]));
  for (const id of column.routes) {
    const last = byId.get(id)!.hops.at(-1)!;
    expect(last.out_columns).toContain(QUERY);
  }
  expect(p.starts).toEqual([{ type: "address", values: [] }, { type: "host", values: [], columns: [AGENT] }]);
  expect(p.filters).toEqual({ max_cost: "XL", min_evidence: "weak" });
  for (const r of p.routes) {
    expect(Object.keys(r).slice(-3)).toEqual(["weakest", "highest_cost", "gates"]);
    for (const h of r.hops) expect(Object.keys(h).slice(-6)).toEqual(["pivot_hash", "evidence", "cost_class", "gate", "in_columns", "out_columns"]);
  }
});

test("a column goal is arrived at only by a hop that yields that column", () => {
  const p = explore(fx, fxObs, { starts: [{ type: "ip" }], goals: [col("cloud.ec2_ips.account_id"), col("crm.customers.account_id"), col("sandbox.detonations.c2_url")], window: OPEN });
  expect(p.goals.map((g) => [g.key, g.routes, g.reason])).toEqual([
    ["column:cloud.ec2_ips.account_id", ["ip_to_aws_account"], null],
    // the type aws_account is reached, but by another column
    ["column:crm.customers.account_id", [], "no pivot reaches the column crm.customers.account_id"],
    ["column:sandbox.detonations.c2_url", [], "no pivot reaches the column sandbox.detonations.c2_url"],
  ]);
  expect("filters" in p).toBe(false);
  expect("pivot_hash" in p.routes[0]!.hops[0]!).toBe(false);
});

test("a column goal that is a column start is held; an unknown column goal says so", () => {
  const p = explore(fx, fxObs, { starts: [{ column: "crm.customers.customerid" }], goals: [col("crm.customers.customerid"), col("crm.customers.nope")], window: OPEN });
  expect(p.goals.map((g) => [g.status, g.key === "column:crm.customers.nope" ? g.reason : null])).toEqual([["held", null], ["open", "unknown column: crm.customers.nope"]]);
});

test("every new refusal and refused sentence, word for word", () => {
  const run = (starts: ExploreInput["starts"], filters?: ExploreInput["filters"]): ExplorePlan => explore(fx, fxObs, { starts, goals: [type("domain")], window: OPEN, ...(filters !== undefined ? { filters } : {}) });
  expect(() => run([{ type: "ip" }, { type: "ip", column: "cloud.ec2_ips.public_ip" }])).toThrow(new RangeError("start 2: give a type or a column, not both"));
  expect(() => run([{ value: "x" }])).toThrow(new RangeError("start 1: give a type or a column"));
  expect(() => run([{ type: "ip" }], { max_cost: "XXL" as never })).toThrow(new RangeError("filters.max_cost must be one of free, S, M, L, XL"));
  expect(() => run([{ type: "ip" }], { min_evidence: "strong" as never })).toThrow(new RangeError("filters.min_evidence must be one of verified, api-model, tool-name, weak"));
  expect(run([{ column: "crm.customers.nope" }]).refused).toEqual(["start 1: unknown column crm.customers.nope"]);
  expect(run([{ column: "crm.customers.email", value: "not an email" }]).refused).toEqual(["start 1: the value is not an email"]);
  const typeless = explore(stack, stackObs, { starts: [{ column: "honeypot.honeypot_events.alert_category" }], goals: [type("account")], window: OPEN });
  expect(typeless.refused).toEqual(["start 1: the column honeypot.honeypot_events.alert_category carries no type"]);
  expect(typeless.starts).toEqual([]);
  expect(typeless.goals[0]!.reason).toBe("no start is given");
});

test("R18: the top route per goal, the plan's hops graded, classed and gated", () => {
  const p = explore(fx, fxObs, SCENE());
  expect(FIVE.map((g) => top(p, `type:${g.kind === "type" ? g.type : ""}`))).toEqual([
    "ip_to_aws_account>aws_account_to_domain", "email_to_actor", "ip_to_aws_account", "email_to_actor", "email_to_customer",
  ]);
  const hop = (pivot: string) => p.routes.flatMap((r) => r.hops).find((h) => h.pivot === pivot)!;
  expect([hop("ip_to_aws_account").evidence, hop("ip_to_aws_account").cost_class, hop("ip_to_aws_account").gate]).toEqual(["api-model", "M", ["costly"]]);
  expect([hop("aws_account_to_domain").evidence, hop("aws_account_to_domain").cost_class, hop("aws_account_to_domain").gate]).toEqual(["tool-name", "free", []]);
  expect([hop("email_to_actor").evidence, hop("email_to_actor").gate]).toEqual(["weak", ["unconfirmed"]]);
  expect(hop("ip_to_aws_account").in_columns).toEqual(["cloud.ec2_ips.public_ip"]);
  expect(hop("ip_to_aws_account").out_columns).toEqual(["cloud.ec2_ips.account_id"]);
  const domain = p.routes.find((r) => r.id === "ip_to_aws_account>aws_account_to_domain")!;
  expect([domain.weakest, domain.highest_cost, domain.gates]).toEqual(["tool-name", "M", 1]);
});

test("a floor of api-model drops email_to_actor; a ceiling of S hides the costly hops with a reason; verified shows the weaker reason", () => {
  const floor = explore(fx, fxObs, SCENE({ filters: { min_evidence: "api-model" } }));
  expect(top(floor, "type:actor")).toBe("file_hash_to_actor");
  expect(top(floor, "type:url")).toBe("file_hash_to_actor>actor_to_urls");
  expect(floor.routes.some((r) => r.id.includes("email_to_actor"))).toBe(false);
  const u = floor.routes.find((r) => r.id === "file_hash_to_actor>actor_to_urls")!;
  expect([u.weakest, u.highest_cost, u.gates]).toEqual(["api-model", "L", 1]);
  expect(u.hops[1]!.evidence).toBe("verified");

  const ceiling = explore(fx, fxObs, SCENE({ filters: { max_cost: "S" } }));
  const why = (p: ExplorePlan, k: string): string | null => p.goals.find((g) => g.key === k)!.reason;
  expect(why(ceiling, "type:aws_account")).toBe("the only routes have a hop costlier than S");
  expect(why(ceiling, "type:domain")).toBe("the only routes have a hop costlier than S");
  expect(top(ceiling, "type:url")).toBe("email_to_actor");

  const verified = explore(fx, fxObs, SCENE({ filters: { min_evidence: "verified" } }));
  expect(why(verified, "type:aws_account")).toBe("the only routes have a hop weaker than verified");
  expect(why(verified, "type:retail_customer")).toBe("the only routes have a hop weaker than verified");
});

test("unconfirmed sources: with the floor at weak and none allowed, a goal only intel reaches says so", () => {
  const p = explore(fx, fxObs, { starts: [{ type: "email" }], goals: [type("url")], window: OPEN, filters: {} });
  expect(p.goals[0]!.reason).toBe("the only routes use unconfirmed sources: intel");
  // above a weak floor the unconfirmed retry is not made: intel would be filtered anyway
  const above = explore(fx, fxObs, { starts: [{ type: "email" }], goals: [type("url")], window: OPEN, filters: { min_evidence: "api-model" } });
  expect(above.goals[0]!.reason).toBe("no route within 6 hops");
});

test("filters: {} only adds fields: delete them and the plan deep-equals the request without", () => {
  const base: ExploreInput = SCENE();
  const { filters: _f, ...plain } = base;
  const a = explore(fx, fxObs, plain);
  const b = JSON.parse(JSON.stringify(explore(fx, fxObs, base))) as ExplorePlan;
  delete b.filters;
  for (const r of b.routes) {
    delete r.weakest; delete r.highest_cost; delete r.gates;
    for (const h of r.hops) { delete h.pivot_hash; delete h.evidence; delete h.cost_class; delete h.gate; delete h.in_columns; delete h.out_columns; }
  }
  expect(b).toEqual(JSON.parse(JSON.stringify(a)));
  // and key order: filters after limits
  expect(Object.keys(explore(fx, fxObs, base)).slice(0, 3)).toEqual(["sort", "limits", "filters"]);
});

test("taken hops are annotated too when filters are given", () => {
  const p = explore(fx, fxObs, SCENE({ taken: ["ip_to_aws_account"], goals: [type("domain")] }));
  expect(p.taken[0]!.cost_class).toBe("M");
  expect(Object.keys(p.taken[0]!).slice(-6)).toEqual(["pivot_hash", "evidence", "cost_class", "gate", "in_columns", "out_columns"]);
});

test("oracle: the chain search equals the reference search on the stack with a column goal under three filter settings", () => {
  for (const filters of [{}, { max_cost: "S" }, { min_evidence: "api-model" }] as const) {
    const input: ExploreInput = {
      starts: [{ type: "address" }, { column: AGENT }], goals: [type("account"), type("domain"), col(QUERY), type("host")],
      window: OPEN, limits: { max_hops: 3 }, filters,
    };
    const a = explore(stack, stackObs, input);
    const b = exploreReference(stack, stackObs, input);
    expect([JSON.stringify(filters), a.complete]).toEqual([JSON.stringify(filters), true]);
    expect(a).toEqual({ ...b, steps: a.steps });
  }
});

test("determinism: the pivot files loaded in reverse order give the same bytes", () => {
  const rev = load(writeExplorerV2Fixture(join(dir, "fx-rev"), { reverse: true }));
  const a = JSON.stringify(explore(fx, fxObs, SCENE()));
  const b = JSON.stringify(explore(rev, new Observables(rev.types()), SCENE()));
  expect(b).toBe(a);
});

const DEST = "wazuh-archive.wazuh_events.dest_ip";
const DST = "ocsf.ocsf_network_activity.dst_endpoint_ip";

test("the owner's case: a column start takes any pivot that takes its type, and shows the start field as the source", () => {
  const p = explore(stack, stackObs, { starts: [{ column: DEST, value: null }], goals: [col(DST)], window: OPEN, filters: {} });
  const g = p.goals[0]!;
  expect(g.reason).toBeNull();
  expect(g.routes).toContain("address_conns_out");
  const r = p.routes.find((x) => x.id === "address_conns_out")!;
  expect(r.hops[0]!.from_column).toBe(DEST);
  expect(r.hops[0]!.out_columns).toContain(DST);
  expect(p.starts).toEqual([{ type: "address", values: [], columns: [DEST] }]);
  const t = explore(stack, stackObs, { starts: [{ type: "address" }], goals: [col(DST)], window: OPEN, filters: {} });
  expect(t.goals[0]!.routes).toContain("address_conns_out");
  expect(t.routes.every((x) => x.hops.every((h) => h.from_column === undefined))).toBe(true);
});

test("mixed: a column start and a type start, a column goal and a type goal; the column goal stays exact", () => {
  const goals = [type("account"), col(DST)];
  const p = explore(stack, stackObs, { starts: [{ column: DEST }, { type: "host" }], goals, window: OPEN, filters: {} });
  for (const g of p.goals) expect(g.routes.length).toBeGreaterThan(0);
  for (const id of p.goals[1]!.routes) expect(p.routes.find((r) => r.id === id)!.hops.at(-1)!.out_columns).toContain(DST);
  const hostFirst = p.routes.flatMap((r) => r.hops.slice(0, 1)).filter((h) => h.from === "host");
  for (const h of hostFirst) expect(h.from_column).toBeUndefined();
});

test("an open goal's reason never lists no unconfirmed sources", () => {
  const goals = [col(DST), col(QUERY), type("account"), type("domain")];
  for (const starts of [[{ column: DEST }], [{ column: AGENT }], [{ type: "address" }]] as ExploreInput["starts"][]) {
    for (const allow of [false, true]) {
      const p = explore(stack, stackObs, { starts, goals, window: OPEN, filters: {}, limits: { allow_unconfirmed: allow, max_hops: 1 } });
      for (const g of p.goals) if (g.reason !== null) expect(g.reason).not.toMatch(/unconfirmed sources: *$/);
    }
  }
});

test("property: no column start finds fewer routes than its type start to the same goals", () => {
  const goals = [type("account"), type("domain"), type("host"), type("address"), col(DST), col(QUERY)];
  const cols = columnsOf(stack).filter((c) => c.type !== null);
  expect(cols.length).toBeGreaterThan(20);
  const cache = new Map<string, ExplorePlan>();
  for (const c of cols) {
    const t = c.type!;
    if (!cache.has(t)) cache.set(t, explore(stack, stackObs, { starts: [{ type: t }], goals, window: OPEN, filters: {} }));
    const byCol = explore(stack, stackObs, { starts: [{ column: c.key }], goals, window: OPEN, filters: {} });
    const byType = cache.get(t)!;
    byType.goals.forEach((g, i) => expect(byCol.goals[i]!.routes.length).toBeGreaterThanOrEqual(g.routes.length));
  }
});
