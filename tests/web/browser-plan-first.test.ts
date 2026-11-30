// SPDX-License-Identifier: Apache-2.0
// The plan-first flow in a real Chromium over the stack catalogue: starts an address and a real column, five goals, and the same on-screen
// position clicked five times. Each click adds the best route for the next goal (its section leaves the list, nothing above it moves), the
// final plan holds five legs, and the graph highlights exactly the plan's hops. Nothing runs, follows or renders.
import { afterAll, expect, test } from "bun:test";
import { cpSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SYNTH_CATALOGUE_STACK } from "../../src/synth/paths";
import { findChrome, launch } from "../helpers/chrome";
import type { Browser } from "../helpers/chrome";
import { served } from "../helpers/served";
import type { Served } from "../helpers/served";

const NONE = "browser run skipped: no Chromium found (set PIVOT_CHROME)";
const chrome = findChrome();

const toStack = (root: string): void => {
  for (const name of readdirSync(root)) if (name !== "data") rmSync(join(root, name), { recursive: true, force: true });
  cpSync(SYNTH_CATALOGUE_STACK, root, { recursive: true });
};

const closers: (() => Promise<void> | void)[] = [];
afterAll(async () => { while (closers.length > 0) await closers.pop()!(); });

const START_COLUMN = "wazuh-archive.wazuh_events.dest_ip";
const GOALS = ["account", "agent", "cve", "url", "rule"];
const ADD = `div.goal-paths li.path button[data-action="add-route"]`;

async function theRun(path: string): Promise<void> {
  const fx: Served = served({ edit: toStack, run: false });
  closers.push(() => fx.stop());
  const browser: Browser = await launch(path);
  closers.push(() => browser.close());
  const tab = await browser.tab(`${fx.url}/`);
  const choose = (selector: string, value: string): Promise<void> => tab.evaluate(`(() => { const s = document.querySelector(${JSON.stringify(selector)}); if (!s) throw new Error("no select"); s.value = ${JSON.stringify(value)}; if (s.value !== ${JSON.stringify(value)}) throw new Error("no such option " + ${JSON.stringify(value)}); s.dispatchEvent(new Event("change", { bubbles: true })); })()`);

  await tab.waitFor(`document.querySelectorAll("aside.setup, section.canvas, aside.node").length === 3 && document.querySelectorAll("g.node.type").length > 0`);
  await tab.click(`button[data-action="add-start"]`);
  await choose(`div.ref-row[data-role=starts]:last-child select`, "type:address");
  await tab.click(`button[data-action="add-start"]`);
  await choose(`div.ref-row[data-role=starts]:last-child select`, `column:${START_COLUMN}`);
  for (const g of GOALS) {
    await tab.click(`button[data-action="add-goal"]`);
    await choose(`div.ref-row[data-role=goals]:last-child select`, `type:${g}`);
  }
  await tab.click(`button[data-action="find"]`);
  await tab.waitFor(`document.querySelectorAll("div.goal-paths li.path").length >= 5`);

  // before anything is added: no route is drawn on the graph, the Path view shows the starts and goals and the note
  expect(await tab.evaluate<number>(`document.querySelectorAll("path.edge.in-plan, path.edge.on-path").length`)).toBe(0);
  await tab.click(`button.view[data-view="path"]`);
  await tab.waitFor(`document.querySelector("p.canvas-note").textContent.includes("Add a route to the plan to see it here")`);
  expect(await tab.evaluate<number>(`document.querySelectorAll("path.edge").length`)).toBe(0);
  await tab.click(`button.view[data-view="all"]`);

  // scroll the top "Add to plan" into view once, note where it is, then click that one spot five times: no scrolling in between
  const spot = await tab.evaluate<{ x: number; y: number }>(`(() => { const b = document.querySelector(${JSON.stringify(ADD)}); b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const here = `(() => { const e = document.elementFromPoint(${spot.x}, ${spot.y}); const b = e && e.closest('button[data-action="add-route"]'); const sec = b && b.closest("div.goal-paths"); return b ? sec.getAttribute("data-goal") : null; })()`;
  for (let i = 1; i <= 5; i++) {
    expect(await tab.evaluate<string | null>(here)).toBe(`type:${GOALS[i - 1]!}`);
    await tab.clickAt(spot.x, spot.y);
    await tab.waitFor(`document.querySelectorAll("ol.picks li").length === ${i}`);
    expect(await tab.evaluate<number>(`document.querySelectorAll("div.goal-paths").length`)).toBe(5 - i);
  }
  expect(await tab.evaluate<string[]>(`[...document.querySelectorAll("ol.picks li")].map((l) => l.textContent.replace(/ ×$/, "").split(":")[0])`)).toEqual(GOALS);
  expect(await tab.evaluate<string>(`document.querySelector("p.plan-summary").textContent`)).toContain("5 goal(s) committed");

  // the graph's highlighted edges are exactly the plan's hops
  await tab.click(`button[data-action="copy-json"]`);
  await tab.waitFor(`document.querySelector("pre.plan-json").textContent !== ""`);
  const plan = JSON.parse(await tab.evaluate<string>(`document.querySelector("pre.plan-json").textContent`)) as { hops: { from_type: string; reaches: string[] }[]; goals: { committed: boolean }[] };
  expect(plan.goals.filter((g) => g.committed).length).toBe(5);
  const want = [...new Set(plan.hops.flatMap((h) => h.reaches.filter((t) => t !== h.from_type).map((t) => `type:${h.from_type}>type:${t}`)))].sort();
  expect(want.length).toBeGreaterThan(0);
  const lit = await tab.evaluate<string[]>(`[...document.querySelectorAll("path.edge.in-plan")].map((e) => e.getAttribute("data-edge")).sort()`);
  expect(lit).toEqual(want);
  expect(await tab.evaluate<number>(`document.querySelectorAll("path.edge.on-path, path.edge.hint").length`)).toBe(0);
  expect(await tab.evaluate<number>(`document.querySelectorAll("path.edge:not(.link):not(.in-plan):not(.hint)").length`)).toBeGreaterThan(0);

  expect(tab.problems()).toEqual([]);
  expect(tab.requests().filter((u) => /\/v1\/(run|follow|render)\b/.test(u))).toEqual([]);
}

if (chrome === null) {
  if (process.env.PIVOT_REQUIRE_BROWSER === "1") {
    test("the plan-first flow in a browser", () => { throw new Error(NONE); });
  } else {
    console.log(NONE);
    test.skip("the plan-first flow in a browser", () => {});
  }
} else {
  test("the plan-first flow in a browser", async () => { await theRun(chrome); }, 120_000);
}
