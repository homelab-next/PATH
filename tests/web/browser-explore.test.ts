// SPDX-License-Identifier: Apache-2.0
// The route explorer in a real Chromium, under the page's security policy, against a service over the explorer fixture with run off:
// start and goal chips, the ranked routes in both orders, a taken hop and its undo, a value typed on a chip and the next hop rendered
// read-only. Nothing in the explorer may ask for /v1/run or /v1/follow. With no Chromium on the machine the run is skipped, saying so.
import { afterAll, expect, test } from "bun:test";
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { explore } from "../../src/plan/explore";
import type { ExploreSort } from "../../src/plan/explore";
import type { Goal } from "../../src/plan/search";
import { findChrome, launch } from "../helpers/chrome";
import type { Browser } from "../helpers/chrome";
import { writeExplorerFixture } from "../helpers/explorer-fixture";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

const NONE = "browser run skipped: no Chromium found (set PIVOT_CHROME)";
const chrome = findChrome();

/** Two more pivots over the hosts table, so the two orders differ: a costly one-hop route to an account, and a free first hop to a
 * host only, after which host_to_users (weight 3) is the cheaper way to an account. The R17 pivots alone tie in both orders. */
const EXTRA = `kind: pivots
pivots:
  - id: address_to_hostname
    title: "The host name alone, by address"
    from: address
    to: host
    source: hosts
    query: "select hostname from hosts where ip = {value}"
    weight: 0
    empty_means: not-seen
    yields: { hostname: host }
  - id: address_to_signins
    title: "The accounts seen signing in from the address"
    from: address
    to: account
    source: hosts
    query: "select user from hosts where ip = {value}"
    weight: 4
    empty_means: not-seen
    yields: { user: account }
`;

/** Replaces the sample's manifests (each by its own path, the generated data kept) with the explorer fixture and the two pivots. */
const toFixture = (root: string): void => {
  for (const name of readdirSync(root)) if (name !== "data") rmSync(join(root, name), { recursive: true, force: true });
  writeExplorerFixture(root);
  writeFileSync(join(root, "pivots", "90-extra.yaml"), EXTRA);
};

const closers: (() => Promise<void> | void)[] = [];
afterAll(async () => { while (closers.length > 0) await closers.pop()!(); });

async function theRun(path: string): Promise<void> {
  const fx: Served = served({ edit: toFixture, run: false });
  closers.push(() => fx.stop());
  const registry = Registry.load([{ path: fx.root, trusted: true, credentials: [] }]);
  expect(registry.problems).toEqual([]);
  const observables = new Observables(registry.types());
  const GOALS: Goal[] = [{ kind: "type", type: "account" }];
  const STARTS = [{ type: "address" }, { type: "email" }];
  const W = { from: null, to: null };
  const order = (sort: ExploreSort, taken: string[] = []): string[] =>
    explore(registry, observables, { starts: STARTS, goals: GOALS, window: W, sort, taken }).routes.map((r) => r.id);
  const byHops = order("hops");
  const byCost = order("cost");
  // the fixture is chosen so that the order changes; the test would prove nothing otherwise
  expect(byHops[0]).toBe("address_to_host");
  expect(byCost).not.toEqual(byHops);
  const goalKey = explore(registry, observables, { starts: STARTS, goals: GOALS, window: W }).goals[0]!.key;

  const browser: Browser = await launch(path);
  closers.push(() => browser.close());
  const tab = await browser.tab(`${fx.url}/`);
  const js = (s: string): string => JSON.stringify(s);
  const routeIds = `[...document.querySelectorAll(".route-list > li.route")].map((li) => li.dataset.route)`;
  const listed = (ids: string[]): string => `JSON.stringify(${routeIds}) === ${js(JSON.stringify(ids))}`;
  const clean = (): void => {
    expect(tab.problems()).toEqual([]);
    expect(tab.requests().filter((u) => /\/v1\/(run|follow)\b/.test(u))).toEqual([]);
  };

  // 1. start types address and email, and the goal account
  await tab.waitFor(`document.querySelector("[data-action=add-start-type][data-type=address]") !== null`);
  await tab.click("[data-action=add-start-type][data-type=address]");
  await tab.waitFor(`document.querySelector("[data-action=start-value][data-type=address]") !== null`);
  await tab.click("[data-action=add-start-type][data-type=email]");
  await tab.waitFor(`document.querySelector("[data-action=start-value][data-type=email]") !== null`);
  await tab.click(`input[type=checkbox][aria-label="a Account"]`);
  await tab.waitFor(`document.querySelector(".chip-goal") !== null`);
  clean();

  // 2. the ranked routes, fewest hops first: the first is address_to_host
  await tab.waitFor(listed(byHops));
  expect(await tab.evaluate<string | undefined>(`document.querySelector(".route-list > li.route")?.dataset.route`)).toBe("address_to_host");
  expect(await tab.evaluate<string>(`document.querySelector("[data-action=sort-hops]").getAttribute("aria-pressed")`)).toBe("true");
  clean();

  // 3. Cheapest: the order changes as explore computes it; back to Fewest hops
  await tab.click("[data-action=sort-cost]");
  await tab.waitFor(listed(byCost));
  await tab.click("[data-action=sort-hops]");
  await tab.waitFor(listed(byHops));
  clean();

  // 4. Take first hop of the first route: the goal is reached, and host and account were reached by address_to_host
  await tab.click(`.route-list > li.route[data-route="address_to_host"] [data-action=take-hop]`);
  await tab.waitFor(`document.querySelector(${js(`.goal-status[data-goal="${goalKey}"][data-status=reached]`)}) !== null`);
  const title = registry.pivot("address_to_host")!.title;
  const reached = await tab.evaluate<string[]>(`[...document.querySelectorAll(".reached .chip")].map((c) => c.textContent)`);
  expect(reached).toEqual(["Address (a start)", "Email (a start)", `Account (by ${title})`, `Host (by ${title})`]);
  expect(await tab.evaluate<string>(routeIds + `.join(" ")`)).not.toContain("address_to_host");
  clean();

  // 5. Undo: the routes are those of the first question again
  await tab.click("[data-action=undo-taken]");
  await tab.waitFor(listed(byHops));
  await tab.waitFor(`document.querySelector(${js(`.goal-status[data-goal="${goalKey}"][data-status=open]`)}) !== null`);
  expect(await tab.evaluate<number>(`document.querySelectorAll(".reached .chip").length`)).toBe(2);
  clean();

  // 6. a value typed on the address chip; the chosen route's next hop rendered read-only, as /v1/render renders it
  await tab.click("[data-action=start-value][data-type=address]");
  await tab.type("192.0.2.10");
  await tab.press("Enter");
  await tab.waitFor(`[...document.querySelectorAll(".chip-start code")].some((c) => c.textContent === "192.0.2.10")`);
  await tab.waitFor(listed(byHops));
  await tab.click(`.route-list > li.route[data-route="address_to_host"] [data-action=show-route]`);
  await tab.waitFor(`document.querySelector("li.route.chosen [data-action=render-hop]")?.disabled === false`);
  await tab.click("li.route.chosen [data-action=render-hop]");
  await tab.waitFor(`document.querySelector("li.route.chosen pre.query") !== null`);
  const expected = await fx.post("/v1/render", { pivot: "address_to_host", value: "192.0.2.10", window: W });
  expect(expected.ok).toBe(true);
  expect(await tab.evaluate<string>(`document.querySelector("li.route.chosen pre.query").textContent`)).toBe(expected.text as string);

  // 7. throughout: no problem, and nothing asked to run or follow
  clean();
  expect(tab.requests().some((u) => u.endsWith("/v1/explore"))).toBe(true);
  expect(tab.requests().some((u) => u.endsWith("/v1/render"))).toBe(true);
}

if (chrome === null) {
  if (process.env.PIVOT_REQUIRE_BROWSER === "1") {
    test("the route explorer in a browser", () => { throw new Error(NONE); });
  } else {
    console.log(NONE);
    test.skip("the route explorer in a browser", () => {});
  }
} else {
  test("the route explorer in a browser", async () => { await theRun(chrome); }, 120_000);
}
