// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 6: the final plan assembled from the person's picks, its summary and its `path-plan/1` JSON (R9, R19, R21).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "../../src/base/hash";
import { validate } from "../../src/base/schema";
import { addRoute, addWaypoint, assemblePlan, planJson, removePick, summaryLine, treeLines } from "../../src/plan/finalplan";
import type { DraftHop, PlanDraft } from "../../src/plan/finalplan";
import { PLAN_JSON_SCHEMA } from "../../src/plan/plan-schema";

const hop = (pivot: string, from: string, reaches: string[], inCol: string, outCols: string[], rest: Partial<DraftHop> = {}): DraftHop => ({
  pivot, title: pivot, pivot_hash: sha256Hex(pivot), source: inCol.split(".")[0]!, from, reaches, in_columns: [inCol], out_columns: outCols,
  evidence: "api-model", cost_class: "free", weight: 0, unit: "rows", needs_window: false, gate: [], ...rest,
});
const IP_ACC = hop("ip_to_aws_account", "ip", ["aws_account"], "cloud.ec2_ips.public_ip", ["cloud.ec2_ips.account_id"], { cost_class: "M", weight: 0.5, unit: "USD", gate: ["costly"] });
const ACC_DOM = hop("aws_account_to_domain", "aws_account", ["domain"], "dnsdb.account_domains.account_id", ["dnsdb.account_domains.domain"], { evidence: "tool-name" });
const ACC_CUST = hop("aws_account_to_customer", "aws_account", ["retail_customer"], "crm.customers.account_id", ["crm.customers.customerid"]);
const MAIL_ACTOR = hop("email_to_actor", "email", ["actor", "url"], "intel.indicators.email", ["intel.indicators.actor", "intel.indicators.url"], { evidence: "weak", gate: ["unconfirmed"] });
const MAIL_CUST = hop("email_to_customer", "email", ["retail_customer"], "crm.customers.email", ["crm.customers.customerid"]);
const ACTOR_URLS = hop("actor_to_urls", "actor", ["actor", "url"], "actor_kb.actor_urls.actor", ["actor_kb.actor_urls.actor", "actor_kb.actor_urls.url"], { evidence: "verified", cost_class: "L", weight: 2, unit: "lookups", gate: ["costly"] });

const goals = ["domain", "url", "aws_account", "actor", "retail_customer"].map((t) => ({ kind: "type" as const, type: t }));
const empty: PlanDraft = { starts: [{ kind: "type", type: "ip" }, { kind: "type", type: "email" }, { kind: "type", type: "file_hash" }], goals, picks: [] };
const PICKS: [string, DraftHop[]][] = [
  ["type:domain", [IP_ACC, ACC_DOM]], ["type:url", [MAIL_ACTOR]], ["type:aws_account", [IP_ACC]], ["type:actor", [MAIL_ACTOR]], ["type:retail_customer", [MAIL_CUST]],
];
const five = (order: number[] = [0, 1, 2, 3, 4]): PlanDraft => order.reduce((d, i) => addRoute(d, PICKS[i]![0], PICKS[i]![1]), empty);

test("R18's five picks give exactly R18's tree and summary", () => {
  const p = assemblePlan(five());
  expect(treeLines(p)).toEqual([
    "ip (have)",
    "  → aws_account [ip_to_aws_account, api-model, cost M] ⚠ gate",
    "    → domain [aws_account_to_domain, tool-name, cost free]",
    "email (have)",
    "  → actor, url [email_to_actor, weak, cost free] ⚠ gate",
    "  → retail_customer [email_to_customer, api-model, cost free]",
    "file_hash (have)",
  ]);
  expect(summaryLine(p)).toBe("5 goal(s) committed · 4 distinct lookup(s) to run · weakest evidence weak · highest cost M · 2 gated hop(s)");
});
test("the JSON: ids in preorder, goals per hop in plan goal order, reached_by, key order, and the schema holds", () => {
  const text = planJson(assemblePlan(five()), "0.11.1");
  expect(text.endsWith("}\n")).toBe(true);
  const j = JSON.parse(text);
  expect(Object.keys(j)).toEqual(["format", "version", "path_version", "starts", "goals", "hops", "summary"]);
  expect(j.format).toBe("path-plan");
  expect(j.version).toBe(1);
  expect(j.path_version).toBe("0.11.1");
  expect(j.hops.map((h: { id: string; pivot: string; parent: string | null }) => [h.id, h.pivot, h.parent])).toEqual([
    ["h1", "ip_to_aws_account", null], ["h2", "aws_account_to_domain", "h1"], ["h3", "email_to_actor", null], ["h4", "email_to_customer", null],
  ]);
  expect(Object.keys(j.hops[0])).toEqual(["id", "parent", "start", "pivot", "pivot_hash", "title", "source", "from_type", "in_columns", "reaches", "out_columns", "goals", "evidence", "cost_class", "weight", "unit", "needs_window", "gate", "gate_reasons"]);
  expect(j.hops[2].goals).toEqual(["type:url", "type:actor"]);
  expect(j.hops[2].start).toBe("type:email");
  expect(j.hops[0]).toMatchObject({ gate: true, gate_reasons: ["costly"], from_type: "ip", in_columns: ["cloud.ec2_ips.public_ip"], pivot_hash: sha256Hex("ip_to_aws_account") });
  expect(j.goals.find((g: { key: string }) => g.key === "type:domain")).toEqual({ key: "type:domain", kind: "type", type: "domain", column: null, inventory: null, committed: true, reached_by: ["h2"] });
  expect(j.starts[0]).toEqual({ key: "type:ip", kind: "type", type: "ip", column: null });
  expect(j.summary).toEqual({ goals_committed: 5, lookups: 4, weakest_evidence: "weak", highest_cost: "M", gated_hops: 2 });
  expect(validate(PLAN_JSON_SCHEMA, j)).toEqual([]);
  expect(validate(PLAN_JSON_SCHEMA, { ...j, extra: 1 }).length).toBeGreaterThan(0);
  expect(validate(PLAN_JSON_SCHEMA, { ...j, hops: [{ ...j.hops[0], surprise: true }] }).length).toBeGreaterThan(0);
  expect(validate(PLAN_JSON_SCHEMA, { ...j, version: 2 }).length).toBeGreaterThan(0);
});
test("the 120 orders of the five picks give identical bytes", () => {
  const perms = (xs: number[]): number[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])));
  const all = perms([0, 1, 2, 3, 4]);
  expect(all.length).toBe(120);
  const want = planJson(assemblePlan(five()), "0.10.0");
  for (const o of all) expect(planJson(assemblePlan(five(o)), "0.10.0")).toBe(want);
});
test("picks aws_account and domain share their first hop (it merges)", () => {
  const d = addRoute(addRoute(empty, "type:aws_account", [IP_ACC]), "type:domain", [IP_ACC, ACC_DOM]);
  expect(assemblePlan(d).hops.map((h) => h.id + ":" + h.pivot)).toEqual(["h1:ip_to_aws_account", "h2:aws_account_to_domain"]);
});
test("a waypoint hangs under the first plan node that reaches its from-type, and commits nothing", () => {
  const d = addWaypoint(addRoute(empty, "type:aws_account", [IP_ACC]), ACC_CUST);
  const p = assemblePlan(d);
  expect(p.hops.map((h) => [h.id, h.pivot, h.parent])).toEqual([["h1", "ip_to_aws_account", null], ["h2", "aws_account_to_customer", "h1"]]);
  expect(p.summary.goals_committed).toBe(1);
  expect(p.goals.find((g) => g.key === "type:retail_customer")).toMatchObject({ committed: false, reached_by: ["h2"] });
  // with no node that reaches it, a waypoint hangs under the first start of its from-type
  const w = assemblePlan(addWaypoint(empty, MAIL_CUST));
  expect(w.hops.map((h) => [h.id, h.parent, h.start])).toEqual([["h1", null, "type:email"]]);
  expect(w.summary.goals_committed).toBe(0);
});
test("a pick whose first hop takes a type the plan lacks is refused alone, with the reason, and the plan is still built", () => {
  const r = assemblePlan(addRoute(empty, "type:url", [ACTOR_URLS]));
  expect(r.refused).toEqual([{ pick: 1, reason: "pick 1: actor_to_urls takes an actor, which the plan does not have" }]);
  expect(r.hops).toEqual([]);
  const w = assemblePlan(addWaypoint(addRoute(empty, "type:domain", [IP_ACC, ACC_DOM]), ACTOR_URLS));
  expect(w.refused).toEqual([{ pick: 2, reason: "pick 2: actor_to_urls takes an actor, which the plan does not have" }]);
  expect(w.hops.map((h) => h.pivot)).toEqual(["ip_to_aws_account", "aws_account_to_domain"]);
  expect(assemblePlan(addWaypoint(empty, hop("x", "email_addr", ["a"], "s.t.c", []))).refused.map((x) => x.reason)).toEqual(["pick 1: x takes an email_addr, which the plan does not have"]);
});
test("committed means a pick names the goal and arrives at it (R9): a goal reached on the way is not counted", () => {
  const p = assemblePlan(addRoute(empty, "type:domain", [IP_ACC, ACC_DOM]));
  expect(p.summary.goals_committed).toBe(1);
  const g = Object.fromEntries(p.goals.map((x) => [x.key, x]));
  expect(g["type:aws_account"]).toMatchObject({ committed: false, reached_by: ["h1"] });
  expect(g["type:domain"]).toMatchObject({ committed: true, reached_by: ["h2"] });
  expect(g["type:url"]).toMatchObject({ committed: false, reached_by: [] });
  // a pick that names a goal its hops never arrive at commits nothing
  expect(assemblePlan(addRoute(empty, "type:domain", [IP_ACC])).summary.goals_committed).toBe(0);
});
test("the empty plan: zero summary, nulls in the JSON", () => {
  const p = assemblePlan({ starts: [], goals: [], picks: [] });
  expect(summaryLine(p)).toBe("0 goal(s) committed · 0 distinct lookup(s) to run · weakest evidence none · highest cost none · 0 gated hop(s)");
  expect(treeLines(p)).toEqual([]);
  const j = JSON.parse(planJson(p, "0.10.0"));
  expect(j.summary).toEqual({ goals_committed: 0, lookups: 0, weakest_evidence: null, highest_cost: null, gated_hops: 0 });
  expect(validate(PLAN_JSON_SCHEMA, j)).toEqual([]);
});
test("a column start and a column goal, and an inventory goal", () => {
  const d: PlanDraft = {
    starts: [{ kind: "column", column: "netlog.zone_01.client_ip", type: "ip" }],
    goals: [{ kind: "column", column: "cloud.ec2_ips.account_id" }, { kind: "inventory", inventory: "actor_kb" }],
    picks: [],
  };
  const p = assemblePlan(addRoute(d, "column:cloud.ec2_ips.account_id", [IP_ACC]));
  const j = JSON.parse(planJson(p, "0.10.0"));
  expect(j.starts).toEqual([{ key: "column:netlog.zone_01.client_ip", kind: "column", type: "ip", column: "netlog.zone_01.client_ip" }]);
  expect(j.goals[0]).toEqual({ key: "column:cloud.ec2_ips.account_id", kind: "column", type: null, column: "cloud.ec2_ips.account_id", inventory: null, committed: true, reached_by: ["h1"] });
  expect(j.goals[1]).toEqual({ key: "inventory:actor_kb", kind: "inventory", type: null, column: null, inventory: "actor_kb", committed: false, reached_by: [] });
  expect(j.hops[0].start).toBe("column:netlog.zone_01.client_ip");
  expect(treeLines(p)).toEqual(["netlog.zone_01.client_ip (have)", "  → aws_account [ip_to_aws_account, api-model, cost M] ⚠ gate"]);
  expect(validate(PLAN_JSON_SCHEMA, j)).toEqual([]);
  const inv = assemblePlan(addRoute(d, "inventory:actor_kb", [{ ...ACTOR_URLS, from: "ip", inventory: "actor_kb" }]));
  expect(inv.goals[1]).toMatchObject({ committed: true, reached_by: ["h1"] });
});
test("removePick, then adding it back, gives the same bytes; the draft is never mutated", () => {
  const d = five();
  const frozen = JSON.stringify(d);
  const bytes = planJson(assemblePlan(d), "0.10.0");
  const less = removePick(d, 2);
  expect(JSON.stringify(d)).toBe(frozen);
  expect(less.picks.length).toBe(4);
  expect(planJson(assemblePlan(addRoute(less, "type:aws_account", [IP_ACC])), "0.10.0")).toBe(bytes);
  expect(JSON.stringify(d)).toBe(frozen);
  assemblePlan(d);
  expect(JSON.stringify(d)).toBe(frozen);
  expect(removePick(d, 99).picks.length).toBe(5);
});
test("finalplan.ts and plan-schema.ts import only types and ./explorer-types", () => {
  for (const f of ["finalplan.ts", "plan-schema.ts"]) {
    const src = readFileSync(join(import.meta.dir, "..", "..", "src", "plan", f), "utf8");
    const imports = [...src.matchAll(/^import\s+(type\s+)?[^;]*?from\s+"([^"]+)";/gm)].filter((m) => m[1] === undefined).map((m) => m[2]);
    expect(imports.filter((i) => i !== "./explorer-types")).toEqual([]);
  }
});
test("docs/plan-json.md holds the example JSON this test generates, byte for byte", () => {
  const doc = readFileSync(join(import.meta.dir, "..", "..", "docs", "plan-json.md"), "utf8");
  const example = planJson(assemblePlan(five()), "0.11.1");
  expect(doc).toContain("```json\n" + example + "```");
});
const DOM_X = hop("domain_to_whois", "domain", ["whois_record"], "dnsdb.whois.domain", ["dnsdb.whois.registrant"]);
test("waypoints chain: ip>account, account>domain, domain>whois give one plan in any click order", () => {
  const w = [IP_ACC, ACC_DOM, DOM_X];
  const orders = [[0, 1, 2], [2, 1, 0], [1, 2, 0], [2, 0, 1]];
  const texts = orders.map((o) => planJson(assemblePlan(o.reduce((d, i) => addWaypoint(d, w[i]!), empty)), "t"));
  for (const t of texts) expect(t).toBe(texts[0]!);
  expect(assemblePlan(addWaypoint(addWaypoint(addWaypoint(empty, DOM_X), ACC_DOM), IP_ACC)).hops.map((h) => [h.id, h.pivot, h.parent])).toEqual([["h1", "ip_to_aws_account", null], ["h2", "aws_account_to_domain", "h1"], ["h3", "domain_to_whois", "h2"]]);
});
test("a waypoint that can never attach is refused alone; the two good legs and the plan stay", () => {
  const rest = addRoute(empty, "type:domain", [IP_ACC, ACC_DOM]);
  const bad = addWaypoint(addWaypoint(rest, ACTOR_URLS), ACC_CUST);
  const p = assemblePlan(bad);
  expect(p.refused).toEqual([{ pick: 2, reason: "pick 2: actor_to_urls takes an actor, which the plan does not have" }]);
  expect(p.hops.map((h) => h.pivot)).toEqual(["ip_to_aws_account", "aws_account_to_customer", "aws_account_to_domain"]);
  expect(p.summary.goals_committed).toBe(1);
  expect(summaryLine(p)).toBe(`${summaryLine(assemblePlan({ ...bad, picks: bad.picks.filter((_, i) => i !== 1) }))} · 1 pick refused`);
  const kept = assemblePlan({ ...bad, picks: bad.picks.filter((_, i) => i !== 1) });
  expect(kept.hops).toEqual(p.hops);
  expect(kept.refused).toEqual([]);
});
test("refused is additive in the JSON: present only when non-empty, and the schema holds either way", () => {
  const good = addRoute(empty, "type:domain", [IP_ACC, ACC_DOM]);
  expect(Object.keys(JSON.parse(planJson(assemblePlan(good), "t")))).toEqual(["format", "version", "path_version", "starts", "goals", "hops", "summary"]);
  const j = JSON.parse(planJson(assemblePlan(addWaypoint(good, ACTOR_URLS)), "t"));
  expect(Object.keys(j)).toEqual(["format", "version", "path_version", "starts", "goals", "hops", "summary", "refused"]);
  expect(j.refused).toEqual([{ pick: 2, reason: "pick 2: actor_to_urls takes an actor, which the plan does not have" }]);
  expect(validate(PLAN_JSON_SCHEMA, j)).toEqual([]);
});
