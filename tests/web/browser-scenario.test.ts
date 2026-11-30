// SPDX-License-Identifier: Apache-2.0
// The owner's scenario in a real Chromium, under the page's security policy, against a service over the explorer-v2 fixture with run off:
// starts ip, email and file_hash; five goals (one of them a real source.table.column field); a path per goal added to the final plan; the
// plan's summary and its copied JSON; the views; find; the filters; the view kept for the session. Nothing on the page may run, follow or
// render. With no Chromium on the machine the run is skipped, saying so.
import { afterAll, expect, test } from "bun:test";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import { addRoute, assemblePlan, planJson } from "../../src/plan/finalplan";
import type { PlanDraft } from "../../src/plan/finalplan";
import { VERSION } from "../../src/version";
import { draftHopOf, draftOf, exploreRequestOf } from "../../src/web/store";
import { findChrome, launch } from "../helpers/chrome";
import type { Browser, Tab } from "../helpers/chrome";
import { writeExplorerV2Fixture } from "../helpers/explorer-v2-fixture";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";
import { answerOf, v2Page, v2Store } from "../helpers/v2-page";

const NONE = "browser run skipped: no Chromium found (set PIVOT_CHROME)";
const chrome = findChrome();

/** Replaces the sample's manifests (each by its own path, the generated data kept) with the explorer-v2 fixture. */
const toFixture = (root: string): void => {
  for (const name of readdirSync(root)) if (name !== "data") rmSync(join(root, name), { recursive: true, force: true });
  writeExplorerV2Fixture(root);
};

const closers: (() => Promise<void> | void)[] = [];
afterAll(async () => { while (closers.length > 0) await closers.pop()!(); });

const STARTS = ["ip", "email", "file_hash"];
/** The goals as chosen in the chooser: domain is one real field, the others are categories. */
const GOAL_VALUES = ["column:dnsdb.account_domains.domain", "type:url", "type:aws_account", "type:actor", "type:retail_customer"];
const GOAL_LABELS = ["dnsdb.account_domains.domain", "url", "aws_account", "actor", "retail_customer"];
// R18: the first route of each goal at the defaults
const FIRST_ROUTE = ["ip_to_aws_account>aws_account_to_domain", "email_to_actor", "ip_to_aws_account", "email_to_actor", "email_to_customer"];
const PLAN_LINES = [
  "ip (have)", "  → aws_account [ip_to_aws_account, api-model, cost M] ⚠ gate", "    → domain [aws_account_to_domain, tool-name, cost free]",
  "email (have)", "  → actor, url [email_to_actor, weak, cost free] ⚠ gate", "  → retail_customer [email_to_customer, api-model, cost free]",
  "file_hash (have)",
];
const SUMMARY = "5 goal(s) committed · 4 distinct lookup(s) to run · weakest evidence weak · highest cost M · 2 gated hop(s)";

async function theRun(path: string): Promise<void> {
  const fx: Served = served({ edit: toFixture, run: false });
  closers.push(() => fx.stop());
  expect(Registry.load([{ path: fx.root, trusted: true, credentials: [] }]).problems).toEqual([]);
  const browser: Browser = await launch(path);
  closers.push(() => browser.close());
  const tab: Tab = await browser.tab(`${fx.url}/`);
  const clean = (): void => {
    expect(tab.problems()).toEqual([]);
    expect(tab.requests().filter((u) => /\/v1\/(run|follow|render)\b/.test(u))).toEqual([]);
  };
  const texts = (selector: string): Promise<string[]> => tab.evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.textContent)`);
  /** Chooses an option of a select by value, as a person does: the value is set and the change event fires. No markup is written. */
  const choose = (selector: string, value: string): Promise<void> => tab.evaluate(`(() => { const s = document.querySelector(${JSON.stringify(selector)}); if (!s) throw new Error("no select"); s.value = ${JSON.stringify(value)}; if (s.value !== ${JSON.stringify(value)}) throw new Error("no such option"); s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  const typeKeys = (): Promise<string[]> => tab.evaluate<string[]>(`[...document.querySelectorAll("g.node.type")].map((g) => g.getAttribute("data-key")).sort()`);
  const positions = (): Promise<Record<string, string>> => tab.evaluate<Record<string, string>>(`Object.fromEntries([...document.querySelectorAll("g.node.type")].map((g) => [g.getAttribute("data-key"), g.getAttribute("transform")]))`);

  await tab.waitFor(`document.querySelectorAll("aside.setup, section.canvas, aside.node").length === 3 && document.querySelectorAll("g.node.type").length > 0`);

  // what the expected JSON is made from: the same fixture, the same explorer, the same refs, the first route of each goal
  const p = v2Page();
  closers.push(() => p.close());
  const store = v2Store(p);
  store.update({ refs: { starts: STARTS.map((type) => ({ kind: "type" as const, type })), goals: GOAL_VALUES.map((v) => (v.startsWith("column:") ? { kind: "column" as const, column: v.slice(7) } : { kind: "type" as const, type: v.slice(5) })) } });
  const answer = answerOf(p, exploreRequestOf(store.state));
  const byId = new Map(answer.routes.map((r) => [r.id, r]));
  let draft: PlanDraft = draftOf(store.state);
  for (const g of answer.goals) draft = addRoute(draft, g.key, byId.get(g.routes[0]!)!.hops.map(draftHopOf));
  const expectedJson = planJson(assemblePlan(draft), VERSION);

  // 1. + add start three times, + add goal five times
  for (const t of STARTS) {
    await tab.click(`button[data-action="add-start"]`);
    await choose(`div.ref-row[data-role=starts]:last-child select`, `type:${t}`);
  }
  for (const v of GOAL_VALUES) {
    await tab.click(`button[data-action="add-goal"]`);
    await choose(`div.ref-row[data-role=goals]:last-child select`, v);
  }
  expect(await texts("p.path-summary")).toEqual([`start(s): ${STARTS.join(" | ")} · goal(s): ${GOAL_LABELS.join(" | ")}`]);

  // 2. Find paths: each goal's first path
  await tab.click(`button[data-action="find"]`);
  await tab.waitFor(`document.querySelectorAll("div.goal-paths li.path").length >= 5`);
  for (const [i, v] of GOAL_VALUES.entries()) {
    expect(await tab.evaluate<string>(`document.querySelector('div.goal-paths[data-goal="${v}"] li.path .path-id').textContent`)).toBe(FIRST_ROUTE[i]!);
  }

  // 3. add to plan, once per goal
  for (const v of GOAL_VALUES) await tab.click(`div.goal-paths[data-goal="${v}"] li.path button[data-action="add-route"]`);
  await tab.waitFor(`document.querySelectorAll("ul.plan-tree li").length === ${PLAN_LINES.length}`);
  expect(await texts("ul.plan-tree li")).toEqual(PLAN_LINES);
  expect(await texts("p.plan-summary")).toEqual([SUMMARY]);

  // 4. copy JSON: the same bytes as the plan the test assembled over the same fixture
  await tab.click(`button[data-action="copy-json"]`);
  await tab.waitFor(`document.querySelector("pre.plan-json").textContent !== ""`);
  expect(await tab.evaluate<string>(`document.querySelector("pre.plan-json").textContent`)).toBe(expectedJson);
  expect(JSON.parse(expectedJson).path_version).toBe(VERSION);
  clean();

  // 5. click ip: the columns that carry it, and the satellites with their "+17 more"
  await tab.click(`g.node[data-key="type:ip"]`);
  await tab.waitFor(`document.querySelector("aside.node h3") !== null && document.querySelectorAll("aside.node li.carrier").length === 29`);
  expect(await texts("aside.node h3")).toContain("Columns that carry it (29)");
  await tab.waitFor(`document.querySelector("g.node.more") !== null`);
  expect(await tab.evaluate<string>(`document.querySelector("g.node.more").textContent`)).toContain("+17 more");
  expect(await tab.evaluate<number>(`document.querySelectorAll("g.node.satellite").length`)).toBe(12);

  // 6. views
  const all = await typeKeys();
  const allAt = await positions();
  await tab.click(`button.view[data-view="layers"]`);
  await tab.waitFor(`document.querySelector('button.view[data-view="layers"]').getAttribute("aria-pressed") === "true"`);
  expect(await typeKeys()).toEqual(["email", "file_hash", "ip", "actor", "aws_account", "retail_customer", "url"].map((t) => `type:${t}`).sort());
  await tab.click(`button.view[data-view="path"]`);
  await tab.waitFor(`document.querySelector('button.view[data-view="path"]').getAttribute("aria-pressed") === "true"`);
  await tab.waitFor(`document.querySelectorAll("g.node.type").length === 8`);
  expect(await typeKeys()).toEqual(["ip", "email", "file_hash", "aws_account", "domain", "actor", "url", "retail_customer"].map((t) => `type:${t}`).sort());
  await tab.click(`button.view[data-view="all"]`);
  await tab.waitFor(`document.querySelector('button.view[data-view="all"]').getAttribute("aria-pressed") === "true"`);
  expect(await typeKeys()).toEqual(all);
  expect(await positions()).toEqual(allAt);
  clean();

  // 7. find a node
  await tab.click(`input[aria-label="Find a node"]`);
  await tab.type("retail");
  await tab.waitFor(`document.querySelector('g.node[data-key="type:retail_customer"]').classList.contains("found")`);
  expect(await tab.evaluate<string[]>(`[...document.querySelectorAll("g.node.type.found")].map((g) => g.getAttribute("data-key"))`)).toEqual(["type:retail_customer"]);

  // 8. weakest link api-model, then Find paths: actor now goes by the sandbox; Update plan drops what no longer passes
  await choose(`select[aria-label="Weakest link allowed"]`, "api-model");
  await tab.click(`button[data-action="find"]`);
  await tab.waitFor(`document.querySelector("section.paths") !== null && !document.querySelector("section.paths.stale")`);
  await tab.click(`button[data-action="update"]`);
  await tab.waitFor(`document.querySelector("p.plan-note").textContent.includes("dropped")`);
  await tab.waitFor(`document.querySelector('div.goal-paths[data-goal="type:actor"] li.path .path-id')?.textContent === "file_hash_to_actor"`);
  expect(await texts("p.plan-note")).toEqual(["3 pick(s) dropped: aws_account_to_domain, email_to_actor"]);

  // 9. reload: the view is the last one chosen; the plan is empty
  await tab.click(`button.view[data-view="path"]`);
  await tab.evaluate(`location.reload()`);
  await tab.waitFor(`document.querySelector('button.view[data-view="path"]')?.getAttribute("aria-pressed") === "true"`);
  expect(await texts("ul.plan-tree li")).toEqual([]);

  // 10. throughout: no problem, nothing asked to run, follow or render, and no control that would
  clean();
  expect(await tab.evaluate<string[]>(`[...document.querySelectorAll("button")].map((b) => b.textContent).filter((t) => /\\b(run|follow|render|take)\\b/i.test(t))`)).toEqual([]);
  expect(tab.requests().some((u) => u.endsWith("/v1/graph"))).toBe(true);
  expect(tab.requests().some((u) => u.endsWith("/v1/explore"))).toBe(true);
}

if (chrome === null) {
  if (process.env.PIVOT_REQUIRE_BROWSER === "1") {
    test("the owner's scenario in a browser", () => { throw new Error(NONE); });
  } else {
    console.log(NONE);
    test.skip("the owner's scenario in a browser", () => {});
  }
} else {
  test("the owner's scenario in a browser", async () => { await theRun(chrome); }, 180_000);
}
