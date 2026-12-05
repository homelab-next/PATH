// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 13: the page put together. Three columns, the graph loaded once, a token asked for on 401, and no run anywhere.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { catalogueOf } from "../../src/catalogue/views";
import { buildApp } from "../../src/web/build";
import { mount } from "../../src/web/main";
import type { App } from "../../src/web/main";
import { dom } from "../helpers/dom";
import type { Dom } from "../helpers/dom";
import { answerOf, v2Page } from "../helpers/v2-page";
import type { V2Page } from "../helpers/v2-page";

let p: V2Page;
beforeAll(() => { p = v2Page(); });
afterAll(() => p.close());
let d: Dom;
let app: App | null = null;
afterEach(async () => { app?.destroy(); app = null; await d.close(); });
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function fetcher(seen: string[], over: Record<string, () => Response> = {}) {
  return async (url: string, init: RequestInit): Promise<Response> => {
    seen.push(`${init.method ?? "GET"} ${url}`);
    if (over[url] !== undefined) return over[url]!();
    const json = (b: unknown, status = 200): Response => new Response(JSON.stringify(b), { status });
    if (url === "/v1/health") return json({ ok: true, version: "0.10.0", run_enabled: false, goals_enabled: false, problems: 0 });
    if (url === "/v1/catalogue") return json({ ok: true, ...catalogueOf(p.registry) });
    if (url === "/v1/graph") return json({ ok: true, ...p.graph });
    if (url === "/v1/explore") return json({ ok: true, ...answerOf(p, JSON.parse(String(init.body))) });
    return json({ ok: false, reasons: ["not found"] }, 404);
  };
}
async function open(seen: string[], over: Record<string, () => Response> = {}): Promise<App> {
  d = dom();
  app = await mount(d.doc, d.root, fetcher(seen, over));
  return app;
}

test("mount builds three columns: set up, the graph, the selected node; the graph is loaded once", async () => {
  const seen: string[] = [];
  const a = await open(seen);
  expect(d.all("aside.setup").length).toBe(1);
  expect(d.all("section.canvas").length).toBe(1);
  expect(d.all("aside.node").length).toBe(1);
  expect(d.q("aside.setup").querySelector("section.paths")).not.toBeNull();
  expect(d.q("aside.setup").querySelector("section.final-plan")).not.toBeNull();
  expect(d.q("section.canvas").querySelectorAll("g.node.type").length).toBe(8);
  expect(a.store.state.xgraph!.types.length).toBe(8);
  expect(a.store.state.catalogue).not.toBeNull();
  expect(seen.filter((s) => s === "GET /v1/graph").length).toBe(1);
});

test("the screenshot's scenario through the page: find paths, add the top route of a goal, see the plan and the summary", async () => {
  const seen: string[] = [];
  const a = await open(seen);
  a.store.update({ refs: { starts: ["ip", "email", "file_hash"].map((type) => ({ kind: "type" as const, type })), goals: ["domain", "retail_customer"].map((type) => ({ kind: "type" as const, type })) } });
  d.click(`button[data-action="find"]`);
  await flush(); await flush();
  expect(seen.filter((s) => s === "POST /v1/explore").length).toBe(1);
  d.click(d.q(`div.goal-paths[data-goal="type:domain"] li.path button[data-action="add-route"]`));
  d.click(d.q(`div.goal-paths[data-goal="type:retail_customer"] li.path button[data-action="add-route"]`));
  expect(d.q("p.plan-summary").textContent).toBe("2 goal(s) committed · 3 distinct lookup(s) to run · weakest evidence tool-name · highest cost M · 1 gated hop(s)");
  expect(d.all("path.edge.in-plan").length).toBeGreaterThan(0);
  d.click(`g.node[data-key="type:ip"]`);
  expect(d.q("aside.node h2").textContent).toBe("ip");
  expect(d.all("aside.node li.carrier").length).toBe(29);
  expect(seen.filter((s) => s === "GET /v1/graph").length).toBe(1);
});

test("no element's text or action names run, follow, render or take; no request goes to them", async () => {
  const seen: string[] = [];
  const a = await open(seen);
  a.store.update({ refs: { starts: [{ kind: "type", type: "ip" }], goals: [{ kind: "type", type: "domain" }] }, node: { kind: "type", type: "ip" } });
  d.click(`button[data-action="find"]`);
  await flush(); await flush();
  const controls = d.all("button, a, input, select, [role=button], [data-action]");
  expect(controls.map((e) => `${e.textContent} ${e.getAttribute("data-action") ?? ""} ${e.getAttribute("aria-label") ?? ""}`).filter((t) => /\b(run|follow|render|take)\b/i.test(t))).toEqual([]);
  expect(seen.filter((s) => /\/v1\/(run|follow|render)\b/.test(s))).toEqual([]);
  expect(d.root.querySelector("main")!.getAttribute("class")).toContain("explorer-page");
});

test("a 401 from /v1/graph asks for the token", async () => {
  const seen: string[] = [];
  await open(seen, { "/v1/graph": () => new Response(JSON.stringify({ ok: false, reasons: ["a token is needed"] }), { status: 401 }) });
  expect(d.q("section.gate").hidden).toBe(false);
  expect(d.q("section.gate").textContent).toContain("needs a token");
  expect(d.all("section.canvas").length).toBe(0);
});

test("a service that cannot be reached is said so; the old views are not mounted", async () => {
  const seen: string[] = [];
  await open(seen, { "/v1/health": () => new Response("x", { status: 500 }) });
  expect(d.q("section.gate").textContent).toContain("could not be reached");
  const src = await Bun.file(`${import.meta.dir}/../../src/web/main.ts`).text();
  expect(src).not.toMatch(/views\/(starts|goals|routes|graph|detail)"/);
});

test("the built app.js asks for /v1/graph and /v1/explore and never for /v1/follow", async () => {
  const { js } = await buildApp();
  expect(js).toContain("/v1/graph");
  expect(js).toContain("/v1/explore");
  expect(js).not.toContain("/v1/follow");
  expect(js).not.toMatch(/\binnerHTML\b/);
});

test("the built page holds no path of a lookup, a render or the old planner", async () => {
  const { js } = await buildApp();
  for (const path of ["/v1/run", "/v1/render", "/v1/routes", "/v1/recognise", "/v1/follow"]) expect({ path, in: js.includes(path) }).toEqual({ path, in: false });
  expect(js).toContain("/v1/explore");
});
