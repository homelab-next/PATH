// SPDX-License-Identifier: Apache-2.0
// The explorer page in a real Chromium, under the page's security policy, against a service over the explorer-v2 fixture with run off:
// the three columns, the force-directed graph with its satellites, a start and a goal chosen, the paths found and added to the plan.
// Nothing on the page may ask for /v1/run, /v1/follow or /v1/render. With no Chromium on the machine the run is skipped, saying so.
import { afterAll, expect, test } from "bun:test";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import { findChrome, launch } from "../helpers/chrome";
import type { Browser } from "../helpers/chrome";
import { writeExplorerV2Fixture } from "../helpers/explorer-v2-fixture";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

const NONE = "browser run skipped: no Chromium found (set PIVOT_CHROME)";
const chrome = findChrome();

/** Replaces the sample's manifests (each by its own path, the generated data kept) with the explorer-v2 fixture. */
const toFixture = (root: string): void => {
  for (const name of readdirSync(root)) if (name !== "data") rmSync(join(root, name), { recursive: true, force: true });
  writeExplorerV2Fixture(root);
};

const closers: (() => Promise<void> | void)[] = [];
afterAll(async () => { while (closers.length > 0) await closers.pop()!(); });

async function theRun(path: string): Promise<void> {
  const fx: Served = served({ edit: toFixture, run: false });
  closers.push(() => fx.stop());
  expect(Registry.load([{ path: fx.root, trusted: true, credentials: [] }]).problems).toEqual([]);
  const browser: Browser = await launch(path);
  closers.push(() => browser.close());
  const tab = await browser.tab(`${fx.url}/`);
  const clean = (): void => {
    expect(tab.problems()).toEqual([]);
    expect(tab.requests().filter((u) => /\/v1\/(run|follow|render)\b/.test(u))).toEqual([]);
  };

  // 1. the three columns and the graph, one node per type
  await tab.waitFor(`document.querySelectorAll("aside.setup, section.canvas, aside.node").length === 3 && document.querySelectorAll("g.node.type").length === 8`);
  clean();

  // 2. a type node: its columns and its satellites, 12 and a "+17 more"
  await tab.click(`g.node[data-key="type:ip"]`);
  await tab.waitFor(`document.querySelectorAll("aside.node li.carrier").length === 29 && document.querySelectorAll("g.node.satellite").length === 12`);
  expect(await tab.evaluate<string>(`document.querySelector("g.node.more").textContent`)).toContain("+17 more");

  // 3. ip as a start (right panel), domain as a goal (a goal row), then Find paths
  await tab.click(`aside.node button[data-action="type-start"]`);
  await tab.click(`button[data-action="add-goal"]`);
  await tab.waitFor(`document.querySelector("div.ref-row[data-role=goals] select") !== null`);
  await tab.evaluate(`(() => { const s = document.querySelector("div.ref-row[data-role=goals] select"); s.value = "type:domain"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await tab.waitFor(`document.querySelector("p.path-summary").textContent === "start(s): ip · goal(s): domain"`);
  await tab.click(`button[data-action="find"]`);
  await tab.waitFor(`document.querySelector('div.goal-paths[data-goal="type:domain"] li.path') !== null`);
  expect(await tab.evaluate<number>(`document.querySelectorAll("path.edge.on-path, path.edge.in-plan").length`)).toBe(0);
  clean();

  // 4. add the route to the plan: the tree, the summary and the planned edges
  await tab.click(`div.goal-paths[data-goal="type:domain"] li.path button[data-action="add-route"]`);
  await tab.waitFor(`document.querySelector("p.plan-summary").textContent.startsWith("1 goal(s) committed")`);
  await tab.waitFor(`document.querySelectorAll("path.edge.in-plan").length === 2`);
  expect(await tab.evaluate<number>(`document.querySelectorAll('div.goal-paths[data-goal="type:domain"]').length`)).toBe(0);
  expect(await tab.evaluate<string[]>(`[...document.querySelectorAll("ul.plan-tree li")].map((l) => l.textContent)`)).toEqual([
    "ip (have)", "  → aws_account [ip_to_aws_account, api-model, cost M] ⚠ gate", "    → domain [aws_account_to_domain, tool-name, cost free]",
  ]);

  // 5. throughout: no problem, and nothing asked to run, follow or render
  clean();
  expect(tab.requests().some((u) => u.endsWith("/v1/graph"))).toBe(true);
  expect(tab.requests().some((u) => u.endsWith("/v1/explore"))).toBe(true);
}

if (chrome === null) {
  if (process.env.PIVOT_REQUIRE_BROWSER === "1") {
    test("the explorer page in a browser", () => { throw new Error(NONE); });
  } else {
    console.log(NONE);
    test.skip("the explorer page in a browser", () => {});
  }
} else {
  test("the explorer page in a browser", async () => { await theRun(chrome); }, 120_000);
}
