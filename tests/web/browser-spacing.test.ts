// SPDX-License-Identifier: Apache-2.0
// Layout in a real Chromium at document zoom 1, 1.25 and 1.5 (a 150% Windows display): with a found-paths list, a three-leg final plan and a
// selected node showing, no line of text in the set-up panel, the paths, the final plan or the node panel is covered by another box (a button,
// a chip, a neighbouring line), nothing that clips its content clips its own text, and the graph keeps at least 480px.
import { afterAll, expect, test } from "bun:test";
import { cpSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SYNTH_CATALOGUE_STACK } from "../../src/synth/paths";
import { findChrome, launch } from "../helpers/chrome";
import { served } from "../helpers/served";

const NONE = "browser run skipped: no Chromium found (set PIVOT_CHROME)";
const chrome = findChrome();
const toStack = (root: string): void => {
  for (const name of readdirSync(root)) if (name !== "data") rmSync(join(root, name), { recursive: true, force: true });
  cpSync(SYNTH_CATALOGUE_STACK, root, { recursive: true });
};
const closers: (() => Promise<void> | void)[] = [];
afterAll(async () => { while (closers.length > 0) await closers.pop()!(); });

/** Runs in the page: returns one line per fault. */
const PROBE = `(() => {
  const out = [];
  const panels = [...document.querySelectorAll("aside.setup, aside.node, section.canvas")];
  const shown = (e) => { for (let n = e; n && n !== document.body; n = n.parentElement) { const c = getComputedStyle(n); if (c.display === "none" || c.visibility === "hidden") return false; } return true; };
  const inView = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const label = (e) => e.tagName.toLowerCase() + (e.className && typeof e.className === "string" ? "." + e.className.split(" ")[0] : "") + " '" + (e.textContent || "").trim().slice(0, 28) + "'";
  const hit = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  /** The part of a rectangle that a scrolling or clipping ancestor leaves visible (null when none). */
  const visible = (e, r) => {
    let x = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    for (let n = e.parentElement; n && n !== document.documentElement; n = n.parentElement) {
      const c = getComputedStyle(n); if (c.overflowX === "visible" && c.overflowY === "visible") continue;
      const b = n.getBoundingClientRect();
      x = { left: Math.max(x.left, b.left), right: Math.min(x.right, b.right), top: Math.max(x.top, b.top), bottom: Math.min(x.bottom, b.bottom) };
      if (x.right - x.left <= 0 || x.bottom - x.top <= 0) return null;
    }
    return x;
  };
  const texts = [];
  for (const p of panels) {
    if (p.matches("section.canvas")) continue;
    const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const el = n.parentElement;
      if (!n.nodeValue.trim() || !shown(el) || el.closest("pre, textarea, select, option, svg")) continue;
      const r = document.createRange(); r.selectNodeContents(n);
      const rects = [...r.getClientRects()].filter((x) => x.width > 0 && x.height > 0).map((x) => visible(el, x)).filter((x) => x !== null);
      if (rects.length > 0) texts.push({ n, el, rects });
    }
  }
  const boxes = [...document.querySelectorAll("aside.setup button, aside.node button, aside.setup input, aside.node input, aside.setup select, aside.setup .tag, aside.node .tag, aside.setup .chip, aside.node li.tag")].filter((e) => shown(e) && inView(e));
  for (const t of texts) {
    for (const b of boxes) {
      if (b.contains(t.n) || t.el.contains(b)) continue;
      const br = visible(b, b.getBoundingClientRect());
      if (br === null) continue;
      if (t.rects.some((r) => hit(r, br))) out.push("TEXT/BOX " + label(t.el) + " covered by " + label(b));
    }
  }
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
    const a = texts[i], b = texts[j];
    if (a.el === b.el) continue;
    if (a.rects.some((r) => b.rects.some((s) => hit(r, s)))) out.push("TEXT/TEXT " + label(a.el) + " over " + label(b.el));
  }
  for (const p of panels) for (const e of p.querySelectorAll("*")) {
    if (!shown(e) || !inView(e) || e.closest("svg") || ["TEXTAREA", "PRE", "ASIDE"].includes(e.tagName)) continue;
    const c = getComputedStyle(e);
    if (c.overflow !== "visible" && e.textContent.trim() && e.scrollHeight > e.clientHeight + 1 && !(c.overflowY === "auto" || c.overflowY === "scroll")) out.push("CLIPPED " + label(e));
  }
  for (const b of document.querySelectorAll("button, input, select")) {
    if (!shown(b) || !inView(b) || b.closest("svg")) continue;
    if (b.scrollHeight > b.clientHeight + 1 && b.tagName === "BUTTON") out.push("BUTTON LABEL CLIPPED " + label(b));
    if (b.tagName === "BUTTON") {
      const br = b.getBoundingClientRect(); const r = document.createRange(); r.selectNodeContents(b);
      if ([...r.getClientRects()].some((x) => x.width > 0 && (x.top < br.top - 0.5 || x.bottom > br.bottom + 0.5))) out.push("BUTTON LABEL OUTSIDE ITS BOX " + label(b));
    }
    const ln = parseFloat(getComputedStyle(b).lineHeight), fs = parseFloat(getComputedStyle(b).fontSize);
    if (ln && ln < fs * 1.2) out.push("BUTTON LINE-HEIGHT TIGHT " + label(b) + " " + ln + "/" + fs);
  }
  const svg = document.querySelector("svg.canvas-svg").getBoundingClientRect();
  if (svg.width < 479.5) out.push("CANVAS " + Math.round(svg.width) + "px wide");
  return [...new Set(out)];
})()`;

async function theRun(path: string): Promise<void> {
  const fx = served({ edit: toStack, run: false });
  closers.push(() => fx.stop());
  const browser = await launch(path);
  closers.push(() => browser.close());
  const tab = await browser.tab(`${fx.url}/`);
  const choose = (selector: string, value: string): Promise<void> => tab.evaluate(`(() => { const s = document.querySelector(${JSON.stringify(selector)}); s.value = ${JSON.stringify(value)}; if (s.value !== ${JSON.stringify(value)}) throw new Error("no option"); s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await tab.waitFor(`document.querySelectorAll("g.node.type").length > 0`);
  await tab.click(`button[data-action="add-start"]`);
  await choose(`div.ref-row[data-role=starts]:last-child select`, "type:address");
  await tab.click(`button[data-action="add-start"]`);
  await choose(`div.ref-row[data-role=starts]:last-child select`, "column:wazuh-archive.wazuh_events.dest_ip");
  for (const g of ["account", "agent", "cve", "url", "rule"]) {
    await tab.click(`button[data-action="add-goal"]`);
    await choose(`div.ref-row[data-role=goals]:last-child select`, `type:${g}`);
  }
  await tab.click(`button[data-action="find"]`);
  await tab.waitFor(`document.querySelectorAll("div.goal-paths li.path").length >= 5`);
  for (let i = 1; i <= 3; i++) {
    await tab.evaluate(`document.querySelector('div.goal-paths li.path button[data-action="add-route"]').click()`);
    await tab.waitFor(`document.querySelectorAll("ol.picks li").length === ${i}`);
  }
  await tab.evaluate(`document.querySelector('g.node.type').dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
  await tab.waitFor(`document.querySelectorAll("li.carrier").length > 0`);

  const faults: string[] = [];
  for (const zoom of ["1", "1.25", "1.5", "1.75"]) {
    await tab.evaluate(`document.documentElement.style.zoom = ${JSON.stringify(zoom)}`);
    await new Promise((r) => setTimeout(r, 150));
    for (const f of await tab.evaluate<string[]>(PROBE)) faults.push(`zoom ${zoom}: ${f}`);
  }
  expect(faults).toEqual([]);
  expect(tab.problems()).toEqual([]);
}

if (chrome === null) {
  if (process.env.PIVOT_REQUIRE_BROWSER === "1") test("layout has no overlapping text at zoom 1 to 1.5", () => { throw new Error(NONE); });
  else { console.log(NONE); test.skip("layout has no overlapping text at zoom 1 to 1.5", () => {}); }
} else {
  test("layout has no overlapping text at zoom 1 to 1.5", async () => { await theRun(chrome); }, 120_000);
}
