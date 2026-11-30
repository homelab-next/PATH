// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, test } from "bun:test";
import type { Catalogue } from "../../src/catalogue/views";
import type { GoalProposal } from "../../src/goals/check";
import type { ExplorePlan } from "../../src/plan/explore";
import type { Rendered } from "../../src/plan/render";
import type { RoutePlan } from "../../src/plan/search";
import type { Api, Health, RunAnswer } from "../../src/web/api";
import { makeApi } from "../../src/web/api";
import { Store, typedStarts } from "../../src/web/store";
import { emptyValues, valueKey } from "../../src/web/valuegraph";
import { makeDetail } from "../../src/web/views/detail";
import { makeGoals } from "../../src/web/views/goals";
import { makeGraph } from "../../src/web/views/graph";
import { makeRoutes } from "../../src/web/views/routes";
import { makeStarts } from "../../src/web/views/starts";
import { mount } from "../../src/web/main";
import { dom } from "../helpers/dom";
import type { Dom } from "../helpers/dom";

const EVIL = "<img src=x onerror=1>";
const A = { type: "address", value: "192.0.2.10" };
const catalogue = (title = "Address"): Catalogue => ({
  types: [{ id: "address", title }, { id: "asset", title: "Asset" }],
  adapters: [],
  pivots: [
    { id: "address_to_asset", title: `Asset by ${title}`, answers: "", from: "address", to: "asset", source: "assets", free: true, weight: 0, unit: "none", needs_window: false, empty_means: "proven-negative", inventory: "assets", hash: "h1" },
    { id: "asset_to_accounts", title: "Accounts", answers: "", from: "asset", to: "account", source: "signins", free: true, weight: 0, unit: "none", needs_window: false, empty_means: "not-seen", inventory: null, hash: "h2" },
  ],
  playbooks: [],
  inventories: [{ id: "assets", title: "Asset list", holds: "", scope: "", complete: true, basis: "", derived: false }],
  problems: [],
} as unknown as Catalogue);
const health = (over: Partial<Health> = {}): Health => ({ ok: true, version: "0.1.0", run_enabled: false, goals_enabled: false, problems: 0, ...over });
const proof = { empty: "not-seen", inventory: null, line: "an empty answer is not a proven negative" };
const rendered = (over: object = {}): Rendered => ({
  ok: true, pivot: "address_to_asset", pivot_hash: "h1", source: "assets", source_hash: "s1", connector: "files", text: "select asset from assets where address = '192.0.2.10'",
  bound: { value: "192.0.2.10" }, window: { from: null, to: null }, weight: 0, unit: "none", estimate: null, proof, caveats: ["c1"], ...over,
} as unknown as Rendered);
const done = (rows: number, over: object = {}): RunAnswer => ({
  ok: true, status: "done", query: "Q-1", seq: 3, outcome: "answered", rows, rows_hash: "x", coverage: { kind: "full" }, columns: ["asset", "ts"],
  data: Array.from({ length: rows }, (_, i) => [`ws-${i}.example.net`, "2026-11-20T00:00:00.000Z"]), empty: null, reading: `read ${EVIL}`,
  observed: { pivot: "address_to_asset", from: A, span: { first: null, last: null, count: null }, found: [{ type: "asset", value: "ws-1.example.net", first: null, last: null, count: null, points: [] }], more: 0, unread: 0 },
  cost: null, ...over,
} as unknown as RunAnswer);

/** An explore answer with the given parts and empty defaults. */
const explorePlan = (over: object = {}): ExplorePlan => ({
  sort: "hops", limits: { max_hops: 6, max_routes: 20, max_weight: null, allow_unconfirmed: false }, starts: [], taken: [], reached: [], goals: [], routes: [], playbooks: [], refused: [], caveats: [], complete: true, steps: 0, ...over,
} as unknown as ExplorePlan);

function fakeApi(over: Partial<Api> = {}): Api & { calls: { name: string; args: unknown }[] } {
  const calls: { name: string; args: unknown }[] = [];
  const base: Api = {
    health: async () => health(),
    catalogue: async () => catalogue(),
    recognise: async (values) => values.map((value) => ({ value, type: /^\d+\.\d+\.\d+\.\d+$/.test(value) ? "address" : null })),
    routes: async () => ({ goals: [], starts: [], refused: [], caveats: [] }) as RoutePlan,
    explore: async () => ({ sort: "hops", limits: { max_hops: 6, max_routes: 20, max_weight: null, allow_unconfirmed: false }, starts: [], taken: [], reached: [], goals: [], routes: [], playbooks: [], refused: [], caveats: [], complete: true, steps: 0 }),
    graph: async () => { throw new Error("no graph"); },
    exploreV2: async () => { throw new Error("no explorer"); },
    render: async () => rendered(),
    run: async () => done(2),
    planGoals: async () => ({ ok: false, reasons: ["none"] }),
    setToken: () => {},
  };
  const api = { ...base, ...over } as Record<string, unknown>;
  // every call is recorded, whether the test replaced its answer or not
  for (const name of Object.keys(api)) {
    const f = api[name] as (...a: unknown[]) => unknown;
    api[name] = (...args: unknown[]) => { calls.push({ name, args: args[0] }); return f(...args); };
  }
  return Object.assign(api as unknown as Api, { calls });
}
const names = (api: { calls: { name: string }[] }): string[] => api.calls.map((c) => c.name);
async function until(f: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

let d: Dom | null = null;
afterEach(async () => { await d?.close(); d = null; });
const setup = (cat = catalogue(), h = health()): { d: Dom; store: Store } => {
  d = dom();
  const store = new Store();
  store.update({ catalogue: cat, health: h });
  return { d, store };
};

test("text from a source, a manifest and a model is put in as text", async () => {
  const { d, store } = setup(catalogue(EVIL), health({ run_enabled: true, goals_enabled: true }));
  const api = fakeApi({
    explore: async () => explorePlan({ goals: [{ goal: { kind: "type", type: "asset" }, key: "type:asset", status: "open", by: null, routes: [], reason: `no route ${EVIL}` }] }),
    planGoals: async () => ({ ok: true, proposal: { goals: [{ goal: { kind: "type", type: "asset" }, key: "type:asset", why: EVIL, reachable: true }], starts: [], note: "", model: "m", start_types: [], dropped: [] } satisfies GoalProposal }),
    run: async () => done(1, { data: [[EVIL, "t"]] }),
  });
  store.update({ starts: [{ value: A.value, type: "address" }], goals: [{ kind: "type", type: "asset" }], values: emptyValues([A]), tab: "values", selected: valueKey(A.type, A.value) });
  d.root.append(makeStarts(d.h, d.s, store, api), makeGoals(d.h, d.s, store, api), makeRoutes(d.h, d.s, store, api, 0), makeGraph(d.h, d.s, store, api), makeDetail(d.h, d.s, store, api));
  d.fill("textarea.question", "what is this");
  d.click("button.ask");
  await until(() => d.text().includes("proposed by a model"));
  await until(() => d.text().includes(`no route ${EVIL}`));
  d.click("button[data-action=pivot]");
  await until(() => d.all("pre").length > 0);
  d.fill("input.why", "because");
  d.click("button[data-action=run]");
  await until(() => d.all("td").some((c) => c.textContent === EVIL));
  expect(d.root.querySelector("img")).toBeNull();
  for (const t of [EVIL, `no route ${EVIL}`, `read ${EVIL}`]) expect(d.text()).toContain(t);
  expect(d.text()).toContain(`Asset by ${EVIL}`);
});

test("starts are recognised on change, listed with a type select, and an untyped one is not sent", async () => {
  const { d, store } = setup();
  const api = fakeApi();
  d.root.append(makeStarts(d.h, d.s, store, api));
  d.fill("textarea", "192.0.2.10\nnot a value\n192.0.2.10");
  await until(() => d.all("select").length === 2);
  expect(api.calls.find((c) => c.name === "recognise")!.args).toEqual(["192.0.2.10", "not a value"]);
  expect(store.state.starts).toEqual([{ value: "192.0.2.10", type: "address" }, { value: "not a value", type: null }]);
  expect(typedStarts(store.state)).toEqual([A]);
  const selects = d.all("select") as HTMLSelectElement[];
  expect(selects.map((s) => s.value)).toEqual(["address", ""]);
  expect([...selects[0]!.options].map((o) => o.textContent)).toEqual(["no type", "Address", "Asset"]);
  expect(d.text()).toContain("no type");
  // a person can correct the type
  d.fill(selects[1]!, "asset");
  expect(store.state.starts).toEqual([{ value: "192.0.2.10", type: "address" }, { value: "not a value", type: "asset" }]);
});

test("there is no Run control when the service has run off, and one when it is on", async () => {
  for (const on of [false, true]) {
    const { d: dd, store } = setup(catalogue(), health({ run_enabled: on }));
    store.update({ values: emptyValues([A]), tab: "values", selected: valueKey(A.type, A.value) });
    const api = fakeApi();
    dd.root.append(makeDetail(dd.h, dd.s, store, api));
    dd.click("button[data-action=pivot]");
    await until(() => dd.all("pre").length > 0);
    expect(dd.all("button[data-action=run]").length).toBe(on ? 1 : 0);
    expect(dd.q("pre").textContent).toContain("select asset");
    expect(dd.text()).toContain("c1");
    expect(dd.text()).toContain("an empty answer is not a proven negative");
    expect(names(api)).toEqual(["render"]);
    await dd.close();
    d = null;
  }
});

test("a refused render shows the guard's reasons and no Run control", async () => {
  const { d, store } = setup(catalogue(), health({ run_enabled: true }));
  store.update({ values: emptyValues([A]), tab: "values", selected: valueKey(A.type, A.value) });
  const api = fakeApi({ render: async () => ({ ok: false, reasons: ["a time filter is needed", "select * is refused"] }) });
  d.root.append(makeDetail(d.h, d.s, store, api));
  d.click("button[data-action=pivot]");
  await until(() => d.text().includes("a time filter is needed"));
  expect(d.text()).toContain("select * is refused");
  expect(d.all("button[data-action=run]").length).toBe(0);
  expect(d.all("pre").length).toBe(0);
});

test("run needs a why, posts the rendered hash, and its rows (at most 50) and found values follow", async () => {
  const { d, store } = setup(catalogue(), health({ run_enabled: true }));
  store.update({ values: emptyValues([A]), tab: "values", selected: valueKey(A.type, A.value), window: { from: "2026-11-16T00:00:00.000Z", to: "2026-11-23T00:00:00.000Z" } });
  const api = fakeApi({ run: async () => done(60) });
  d.root.append(makeDetail(d.h, d.s, store, api));
  d.click("button[data-action=pivot]");
  await until(() => d.all("button[data-action=run]").length === 1);
  d.click("button[data-action=run]");
  expect(names(api)).toEqual(["render"]);
  expect(d.text()).toContain("A reason is needed");
  d.fill("input.why", "checking the host");
  d.click("button[data-action=run]");
  await until(() => d.all("tbody tr").length > 0);
  expect(api.calls[1]).toEqual({ name: "run", args: { pivot: "address_to_asset", value: "192.0.2.10", window: { from: "2026-11-16T00:00:00.000Z", to: "2026-11-23T00:00:00.000Z" }, why: "checking the host", pivot_hash: "h1" } });
  expect(d.all("tbody tr").length).toBe(50);
  expect(d.text()).toContain("read ");
  expect(store.state.values.nodes.map((n) => n.value)).toEqual(["192.0.2.10", "ws-1.example.net"]);
  expect(store.state.values.edges[0]!.via).toEqual([{ pivot: "address_to_asset", query: "Q-1" }]);
});

test("a run that failed or was refused says why and adds nothing", async () => {
  const { d, store } = setup(catalogue(), health({ run_enabled: true }));
  store.update({ values: emptyValues([A]), tab: "values", selected: valueKey(A.type, A.value) });
  const api = fakeApi({ run: async () => ({ ok: false, status: "needs_budget", reasons: ["no ceiling is configured for rows"] }) as RunAnswer });
  d.root.append(makeDetail(d.h, d.s, store, api));
  d.click("button[data-action=pivot]");
  await until(() => d.all("button[data-action=run]").length === 1);
  d.fill("input.why", "x");
  d.click("button[data-action=run]");
  await until(() => d.text().includes("no ceiling is configured"));
  expect(store.state.values.nodes).toHaveLength(1);
});

test("a model's proposal changes the goals only when accepted", async () => {
  const { d, store } = setup(catalogue(), health({ goals_enabled: true }));
  const proposal: GoalProposal = {
    goals: [{ goal: { kind: "type", type: "asset" }, key: "type:asset", why: "to find the host", reachable: true }, { goal: { kind: "inventory", inventory: "assets" }, key: "inventory:assets", why: "is it ours", reachable: true }],
    starts: [{ type: "address", value: "192.0.2.10", why: "named in the question", from: "question" }], note: "", model: "m", start_types: [], dropped: [],
  };
  const api = fakeApi({ planGoals: async () => ({ ok: true, proposal }) });
  d.root.append(makeGoals(d.h, d.s, store, api));
  expect(d.all("button.ask").length).toBe(1);
  d.fill("textarea.question", "is 192.0.2.10 ours");
  d.click("button.ask");
  await until(() => d.all("button[data-action=accept]").length === 3);
  expect(d.text()).toContain("to find the host");
  expect(d.text()).toContain("proposed by a model");
  expect(store.state.goals).toEqual([]);
  expect(store.state.starts).toEqual([]);
  d.click(d.all("button[data-action=accept]")[0]!);
  expect(store.state.goals).toEqual([{ kind: "type", type: "asset" }]);
  expect(d.all("button[data-action=accept]").length).toBe(2);
  d.click(d.all("button[data-action=accept]")[0]!);
  expect(store.state.goals).toEqual([{ kind: "type", type: "asset" }, { kind: "inventory", inventory: "assets" }]);
  expect(store.state.starts).toEqual([]);
  d.click(d.all("button[data-action=accept]")[0]!);
  expect(store.state.starts).toEqual([{ value: "192.0.2.10", type: "address" }]);
  expect(store.state.values.nodes.map((n) => n.value)).toEqual(["192.0.2.10"]);
  expect(d.all("button[data-action=accept]").length).toBe(0);
});

test("the question field and Ask exist only when goals are enabled; goals are picked from types and inventories", () => {
  const { d, store } = setup();
  d.root.append(makeGoals(d.h, d.s, store, fakeApi()));
  expect(d.all("button.ask").length).toBe(0);
  const boxes = d.all("input[type=checkbox]");
  expect(boxes.length).toBe(3);
  d.click(boxes[1]!);
  d.click(boxes[2]!);
  expect(store.state.goals).toEqual([{ kind: "type", type: "asset" }, { kind: "inventory", inventory: "assets" }]);
  d.click(boxes[1]!);
  expect(store.state.goals).toEqual([{ kind: "inventory", inventory: "assets" }]);
});

test("the explorer is asked when starts, goals or the window change, once for a burst", async () => {
  const { d, store } = setup();
  const hop = { pivot: "address_to_asset", title: "Asset by Address", source: "assets", from: "address", to: "asset", free: false, weight: 1, unit: "rows", needs_window: true, reaches: ["asset"], new: ["asset"] };
  const plan = explorePlan({
    goals: [
      { goal: { kind: "type", type: "asset" }, key: "type:asset", status: "open", by: null, routes: ["address_to_asset"], reason: null },
      { goal: { kind: "type", type: "account" }, key: "type:account", status: "open", by: null, routes: [], reason: "no pivot reaches an account" },
    ],
    routes: [{ id: "address_to_asset", hops: [hop], hop_count: 1, weight: 1, costs: [{ amount: 2, unit: "rows" }], free: false, needs_window: true, reaches: ["asset"], goals: ["type:asset"], proof, caveats: ["needs a window"] }],
  });
  const api = fakeApi({ explore: async () => plan });
  d.root.append(makeRoutes(d.h, d.s, store, api, 20));
  store.update({ starts: [{ value: A.value, type: "address" }] });
  store.update({ goals: [{ kind: "type", type: "asset" }] });
  await until(() => d.text().includes("needs a window"));
  expect(names(api)).toEqual(["explore"]);
  expect(api.calls[0]!.args).toEqual({ starts: [A], goals: [{ kind: "type", type: "asset" }], window: { from: null, to: null }, taken: [], sort: "hops" });
  expect(d.text()).toContain("an empty answer is not a proven negative");
  expect(d.text()).toContain("no pivot reaches an account");
  expect(d.text()).toContain("2 rows");
  store.update({ window: { from: "2026-11-16T00:00:00.000Z", to: null } });
  await until(() => names(api).length === 2);
  // an untyped start is not sent
  store.update({ starts: [{ value: A.value, type: "address" }, { value: "x", type: null }] });
  await new Promise((r) => setTimeout(r, 60));
  expect(names(api)).toEqual(["explore", "explore"]);
});

test("choosing a route's Show marks its hops on the Types graph", async () => {
  const { d, store } = setup();
  const hop = { pivot: "address_to_asset", title: "Asset by Address", source: "assets", from: "address", to: "asset", free: true, weight: 0, unit: "none", needs_window: false, reaches: ["asset"], new: ["asset"] };
  const plan = explorePlan({
    goals: [{ goal: { kind: "type", type: "asset" }, key: "type:asset", status: "open", by: null, routes: ["address_to_asset"], reason: null }],
    routes: [{ id: "address_to_asset", hops: [hop], hop_count: 1, weight: 0, costs: [], free: true, needs_window: false, reaches: ["asset"], goals: ["type:asset"], proof, caveats: [] }],
  });
  store.update({ starts: [{ value: A.value, type: "address" }], goals: [{ kind: "type", type: "asset" }] });
  const api = fakeApi({ explore: async () => plan });
  d.root.append(makeRoutes(d.h, d.s, store, api, 0), makeGraph(d.h, d.s, store, api));
  await until(() => d.all("button[data-action=show-route]").length === 1);
  expect(d.all("g.edge.on-route").length).toBe(0);
  d.click("button[data-action=show-route]");
  expect(store.state.chosen).toBe("address_to_asset");
  expect(d.all("g.edge.on-route").length).toBe(1);
  expect(d.all("g.node.starting").length).toBe(1);
  expect(d.all("g.node.goal").length).toBe(1);
});

test("graph nodes are focusable and selected by Enter; the Types tab lists the pivots of a type", () => {
  const { d, store } = setup();
  store.update({ starts: [{ value: A.value, type: "address" }] });
  d.root.append(makeGraph(d.h, d.s, store, fakeApi()));
  const nodes = d.all("g.node");
  expect(nodes.length).toBe(2);
  expect(nodes.every((n) => n.getAttribute("role") === "button")).toBe(true);
  expect(nodes.filter((n) => n.getAttribute("tabindex") === "0").length).toBe(1);
  d.key(nodes[0]!, "Enter");
  expect(store.state.selected).toBe("address");
  expect(d.text()).toContain("Asset by Address");
  d.click("button[data-tab=values]");
  expect(store.state.tab).toBe("values");
});

test("past 60 nodes the values not drawn are listed and can be selected", () => {
  const { d, store } = setup();
  const starts = Array.from({ length: 80 }, (_, i) => ({ type: "address", value: `192.0.2.${i + 1}` }));
  store.update({ tab: "values", values: emptyValues(starts) });
  d.root.append(makeGraph(d.h, d.s, store, fakeApi()), makeDetail(d.h, d.s, store, fakeApi()));
  expect(d.all("g.node").length).toBe(60);
  const listed = d.all("button[data-action=pick]");
  expect(listed.length).toBe(20);
  expect(listed[0]!.textContent).toContain("192.0.2.61");
  d.click(listed[19]!);
  expect(store.state.selected).toBe(valueKey("address", "192.0.2.80"));
  expect(d.text()).toContain("192.0.2.80");
  expect(d.all("button[data-action=pivot]").length).toBe(1);
});

test("a value's links to other values are listed and can be selected", () => {
  const { d, store } = setup();
  let g = emptyValues([A]);
  g = { ...g, nodes: [...g.nodes, { key: valueKey("asset", "ws-1.example.net"), type: "asset", value: "ws-1.example.net", starting: false, queries: ["Q-1"] }],
    edges: [{ key: "e", from: g.nodes[0]!.key, to: valueKey("asset", "ws-1.example.net"), via: [{ pivot: "address_to_asset", query: "Q-1" }] }] };
  store.update({ tab: "values", values: g, selected: g.nodes[0]!.key });
  d.root.append(makeDetail(d.h, d.s, store, fakeApi()));
  d.click("button[data-action=pick]");
  expect(store.state.selected).toBe(valueKey("asset", "ws-1.example.net"));
});

test("the token is sent as a header and is in neither storage nor the URL", async () => {
  const dd = dom();
  d = dd;
  const seen: { url: string; auth: string | null }[] = [];
  const TOKEN = "t".repeat(40);
  const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  let token = "" as string;
  const fetcher = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const auth = new Headers(init.headers).get("authorization");
    seen.push({ url, auth });
    if (auth !== `Bearer ${TOKEN}`) return json({ ok: false, reasons: ["a valid token is needed"] }, 401);
    token = TOKEN;
    if (url.endsWith("/v1/graph")) return json({ ok: true, format: "path-graph", version: 1, types: [], columns: [], sources: [], pivots: [], notes: [] });
    return url.endsWith("/v1/health") ? json(health()) : json({ ok: true, ...catalogue() });
  };
  const app = await mount(dd.doc, dd.root, fetcher);
  await until(() => dd.all("input[type=password]").length === 1);
  expect(dd.text()).toContain("token");
  dd.fill("input[type=password]", TOKEN);
  dd.click("button[data-action=token]");
  await until(() => dd.all("textarea").length > 0);
  expect(token).toBe(TOKEN);
  expect(seen.filter((s) => s.auth === `Bearer ${TOKEN}`).length).toBeGreaterThan(0);
  expect(seen.every((s) => !s.url.includes(TOKEN))).toBe(true);
  expect(dd.win.location.href).not.toContain(TOKEN);
  expect(dd.win.location.search + dd.win.location.hash).toBe("");
  for (const store of [dd.win.localStorage, dd.win.sessionStorage]) expect(store.length).toBe(0);
  expect(dd.doc.cookie).toBe("");
  app.destroy();
});

test("makeApi sends the token only after it is set, and reports a 401 as one", async () => {
  const sent: (string | null)[] = [];
  const api = makeApi(async (_url, init) => { sent.push(new Headers(init?.headers).get("authorization")); return new Response(JSON.stringify({ ok: false, reasons: ["no"] }), { status: 401 }); });
  await expect(api.health()).rejects.toMatchObject({ status: 401 });
  api.setToken("abc");
  await expect(api.health()).rejects.toMatchObject({ status: 401 });
  expect(sent).toEqual([null, "Bearer abc"]);
});
