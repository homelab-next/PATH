// SPDX-License-Identifier: Apache-2.0
// The explorer routes view (happy-dom): it asks /v1/explore after a short wait, shows every goal's status and the ranked routes with what
// each hop reaches, re-plans on a taken hop, sorts, and renders the next hop read-only. It never runs a lookup.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { catalogueOf } from "../../src/catalogue/views";
import type { Catalogue } from "../../src/catalogue/views";
import { explore } from "../../src/plan/explore";
import type { ExplorePlan } from "../../src/plan/explore";
import type { Rendered } from "../../src/plan/render";
import type { Goal } from "../../src/plan/search";
import { ApiError } from "../../src/web/api";
import type { Api, ExploreRequest } from "../../src/web/api";
import { exploreStarts, Store } from "../../src/web/store";
import { addObserved, emptyValues } from "../../src/web/valuegraph";
import { makeRoutes } from "../../src/web/views/routes";
import { dom } from "../helpers/dom";
import type { Dom } from "../helpers/dom";
import { writeExplorerFixture } from "../helpers/explorer-fixture";

const EVIL = "<img src=x onerror=1>";
const account: Goal = { kind: "type", type: "account" };
const name: Goal = { kind: "type", type: "name" };
const ADDR = "192.0.2.10";
const BY_ADDRESS = "The host and its user, by address";
const BY_EMAIL = "The account and display name, by email";

let dir: string;
let registry: Registry;
let catalogue: Catalogue;
const planOf = (input: ExploreRequest): ExplorePlan => explore(registry, new Observables(registry.types()), input);

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "explore-routes-"));
  registry = Registry.load([{ path: writeExplorerFixture(join(dir, "fx")), trusted: true, credentials: [] }]);
  expect(registry.problems).toEqual([]);
  catalogue = JSON.parse(JSON.stringify(catalogueOf(registry))) as Catalogue;
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

const renderedText = (pivot: string, value: string): string => `select from ${pivot} where x = '${value}'`;
type Calls = { name: string; args: unknown }[];
/** A fake api whose explore is the real planner over the fixture (a RangeError becomes a 400, as the service answers). */
function fakeApi(over: Partial<Api> = {}): Api & { calls: Calls } {
  const calls: Calls = [];
  const no = (what: string) => async (): Promise<never> => { throw new Error(`the explorer called ${what}`); };
  const base: Api = {
    health: no("health"), catalogue: no("catalogue"), recognise: no("recognise"), routes: no("routes"), planGoals: no("planGoals"),
    run: no("run"), graph: no("graph"), exploreV2: no("exploreV2"),
    explore: async (input) => {
      try { return JSON.parse(JSON.stringify(planOf(input))) as ExplorePlan; } catch (err) {
        if (err instanceof RangeError) throw new ApiError(400, [err.message]);
        throw err;
      }
    },
    render: async (input) => ({ ok: true, pivot: input.pivot, text: renderedText(input.pivot, input.value), proof: { line: "" }, caveats: [] }) as unknown as Rendered,
    setToken: () => {},
  };
  const api = { ...base, ...over } as Record<string, unknown>;
  for (const n of Object.keys(api)) {
    const f = api[n] as (...a: unknown[]) => unknown;
    api[n] = (...args: unknown[]) => { calls.push({ name: n, args: args[0] }); return f(...args); };
  }
  return Object.assign(api as unknown as Api, { calls });
}
const asked = (api: { calls: Calls }): ExploreRequest[] => api.calls.filter((c) => c.name === "explore").map((c) => c.args as ExploreRequest);
async function until(f: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let d: Dom | null = null;
afterEach(async () => { await d?.close(); d = null; });
const setup = (api: Api, delay = 0): { d: Dom; store: Store } => {
  d = dom();
  const store = new Store();
  store.update({ catalogue });
  d.root.append(makeRoutes(d.h, d.s, store, api, delay));
  return { d, store };
};
const items = (dd: Dom): HTMLElement[] => dd.all("li.route");
const item = (dd: Dom, id: string): HTMLElement => {
  const it = items(dd).find((li) => li.getAttribute("data-route") === id);
  if (it === undefined) throw new Error(`no route ${id}`);
  return it;
};
const button = (el: HTMLElement, action: string): HTMLButtonElement => {
  const b = el.querySelector(`button[data-action=${action}]`);
  if (b === null) throw new Error(`no ${action} button`);
  return b as HTMLButtonElement;
};

test("it asks explore after the wait, once for a burst, with the starts, goals, window, taken and sort; not at all with no start or no goal", async () => {
  const api = fakeApi();
  const { d, store } = setup(api, 20);
  store.update({ startTypes: ["address"] });
  await pause(60);
  expect(asked(api)).toEqual([]);
  store.update({ goals: [account] });
  store.update({ starts: [{ value: "a.person@example.net", type: "email" }] });
  store.update({ goals: [account, name] });
  await until(() => d.all("li.route").length > 0);
  expect(asked(api)).toEqual([{ starts: exploreStarts(store.state), goals: [account, name], window: { from: null, to: null }, taken: [], sort: "hops" }]);
  expect(asked(api)[0]!.starts).toEqual([{ type: "email", value: "a.person@example.net" }, { type: "address", value: null }]);
  expect(store.state.explore).not.toBeNull();
  expect(store.state.exploreError).toBeNull();
  // the old planner is not asked and its state is not filled
  expect(api.calls.some((c) => c.name === "routes")).toBe(false);
  expect(store.state.plan).toBeNull();
  // the window is part of the question
  store.update({ window: { from: "2026-11-16T00:00:00.000Z", to: null } });
  await until(() => asked(api).length === 2);
  expect(asked(api)[1]!.window).toEqual({ from: "2026-11-16T00:00:00.000Z", to: null });
  // no goal: nothing is asked and the answer is cleared
  store.update({ goals: [] });
  await pause(60);
  expect(asked(api).length).toBe(2);
  expect(store.state.explore).toBeNull();
  expect(items(d)).toEqual([]);
  // no start: likewise
  store.update({ goals: [account], starts: [], startTypes: [] });
  await pause(60);
  expect(asked(api).length).toBe(2);
});

test("the per-goal summary shows each goal's status and its route count, or its reason", async () => {
  const api = fakeApi();
  const { d, store } = setup(api);
  store.update({ startTypes: ["address", "email"], goals: [account, name, { kind: "type", type: "address" }] });
  await until(() => items(d).length > 0);
  const summary = (): string[] => d.all("li.goal-status").map((li) => li.textContent ?? "");
  expect(summary()[0]).toContain("a Account");
  expect(summary()[0]).toContain("open");
  expect(summary()[0]).toContain("2 routes");
  expect(summary()[1]).toContain("1 route");
  expect(summary()[1]).not.toContain("1 routes");
  // a goal whose type is a start is held
  expect(summary()[2]).toContain("held");
  // a goal with no route says why, in the planner's words
  store.update({ startTypes: ["name"], goals: [{ kind: "type", type: "email" }] });
  const want = planOf({ starts: [{ type: "name", value: null }], goals: [{ kind: "type", type: "email" }], window: { from: null, to: null }, taken: [], sort: "hops" }).goals[0]!.reason!;
  expect(want).not.toBeNull();
  await until(() => summary().length === 1 && summary()[0]!.includes(want));
  expect(items(d)).toEqual([]);
});

test("each route shows its hops with every type reached, the new ones marked, free or costly, its goals, its proof and its caveats", async () => {
  const api = fakeApi();
  const { d, store } = setup(api);
  store.update({ startTypes: ["address", "email"], goals: [account, name] });
  await until(() => items(d).length === 2);
  const plan = store.state.explore!;
  // the merged list, in the planner's order, each route once
  expect(items(d).map((li) => li.getAttribute("data-route"))).toEqual(plan.routes.map((r) => r.id));
  const first = item(d, "address_to_host");
  expect(first.textContent).toContain(BY_ADDRESS);
  expect(first.textContent).toContain("hosts");
  expect(first.textContent).toContain("1 hop");
  expect(first.textContent).toContain("free");
  expect([...first.querySelectorAll("li.hop .new")].map((s) => s.textContent)).toEqual(["Account", "Host"]);
  expect([...first.querySelectorAll(".route-goals .chip.chip-goal")].map((s) => s.textContent)).toEqual(["a Account"]);
  const second = item(d, "email_to_user");
  expect([...second.querySelectorAll(".route-goals .chip.chip-goal")].map((s) => s.textContent)).toEqual(["a Account", "a Name"]);
  expect(second.querySelector("p.proof")!.textContent).toBe(plan.routes[1]!.proof.line);

  // a taken hop: what is already reached is shown, not marked new
  store.update({ taken: ["address_to_host"] });
  await until(() => items(d).length === 1);
  const again = item(d, "email_to_user");
  expect(again.querySelector("li.hop")!.textContent).toContain("Account");
  expect([...again.querySelectorAll("li.hop .new")].map((s) => s.textContent)).toEqual(["Name"]);

  // a costly hop, a three-hop route
  store.update({ startTypes: ["host"], goals: [name], taken: [] });
  await until(() => items(d).length === 1 && items(d)[0]!.getAttribute("data-route")!.startsWith("host_to_users"));
  const long = items(d)[0]!;
  expect(long.querySelectorAll("li.hop").length).toBe(3);
  expect(long.textContent).toContain("3 hops");
  expect(long.querySelectorAll("li.hop")[0]!.textContent).toContain("costly");
  expect(long.textContent).toContain("3 rows");
});

test("a route that needs a window says so, and its caveats and a hostile text are shown as text", async () => {
  const base = (): ExplorePlan => planOf({ starts: [{ type: "address", value: null }], goals: [account], window: { from: null, to: null } });
  const api = fakeApi({
    explore: async () => {
      const p = base();
      const r = p.routes[0]!;
      r.needs_window = true;
      r.hops[0]!.needs_window = true;
      r.caveats = [`mind ${EVIL}`];
      p.goals[0]!.reason = null;
      p.refused = [`start 2: ${EVIL}`];
      p.caveats = ["the search stopped after 100000 steps: some routes may be missing"];
      return p;
    },
  });
  const { d, store } = setup(api);
  store.update({ startTypes: ["address"], goals: [account] });
  await until(() => items(d).length === 1);
  expect(items(d)[0]!.querySelector("li.hop")!.textContent).toContain("needs a window");
  expect([...items(d)[0]!.querySelectorAll("ul.caveats li")].map((l) => l.textContent)).toEqual([`mind ${EVIL}`]);
  expect(d.text()).toContain(`start 2: ${EVIL}`);
  expect(d.text()).toContain("the search stopped after 100000 steps");
  expect(d.root.querySelector("img")).toBeNull();
});

test("the sort buttons re-ask, are pressed for the current sort, and keep the taken hops", async () => {
  const api = fakeApi();
  const { d, store } = setup(api);
  store.update({ startTypes: ["address", "email"], goals: [account, name] });
  await until(() => items(d).length === 2);
  expect(d.q("button[data-action=sort-hops]").getAttribute("aria-pressed")).toBe("true");
  expect(d.q("button[data-action=sort-cost]").getAttribute("aria-pressed")).toBe("false");
  d.click(button(item(d, "address_to_host"), "take-hop"));
  await until(() => asked(api).length === 2);
  d.click("button[data-action=sort-cost]");
  expect(store.state.sort).toBe("cost");
  expect(store.state.taken).toEqual(["address_to_host"]);
  await until(() => asked(api).length === 3);
  expect(asked(api)[2]).toMatchObject({ sort: "cost", taken: ["address_to_host"] });
  expect(d.q("button[data-action=sort-cost]").getAttribute("aria-pressed")).toBe("true");
  expect(d.q("button[data-action=sort-hops]").getAttribute("aria-pressed")).toBe("false");
  // the list is the planner's order for that sort
  const order = (): (string | null)[] => items(d).map((li) => li.getAttribute("data-route"));
  await until(() => store.state.explore?.sort === "cost");
  expect(order()).toEqual(store.state.explore!.routes.map((r) => r.id));
  d.click("button[data-action=sort-hops]");
  await until(() => asked(api).length === 4);
  expect(asked(api)[3]!.sort).toBe("hops");
});

test("take first hop appends, take route sets the route's hops, undo pops, clear empties; the reached chips say by what; show marks the route", async () => {
  const api = fakeApi();
  const { d, store } = setup(api);
  store.update({ startTypes: ["address", "email"], goals: [account, name] });
  await until(() => items(d).length === 2);
  expect(button(d.root, "undo-taken").disabled).toBe(true);
  expect(button(d.root, "clear-taken").disabled).toBe(true);
  const chips = (): string[] => d.all(".reached .chip").map((c) => c.textContent ?? "");
  expect(chips()).toEqual(["Address (a start)", "Email (a start)"]);

  // show on the graph toggles chosen
  d.click(button(item(d, "email_to_user"), "show-route"));
  expect(store.state.chosen).toBe("email_to_user");
  expect(item(d, "email_to_user").className).toBe("route chosen");
  expect(button(item(d, "email_to_user"), "show-route").getAttribute("aria-current")).toBe("true");
  d.click(button(item(d, "email_to_user"), "show-route"));
  expect(store.state.chosen).toBeNull();
  expect(item(d, "email_to_user").className).toBe("route");

  d.click(button(item(d, "address_to_host"), "take-hop"));
  expect(store.state.taken).toEqual(["address_to_host"]);
  await until(() => asked(api).length === 2 && chips().length === 4);
  expect(asked(api)[1]!.taken).toEqual(["address_to_host"]);
  expect(chips()).toEqual(["Address (a start)", "Email (a start)", `Account (by ${BY_ADDRESS})`, `Host (by ${BY_ADDRESS})`]);
  expect(d.all("li.goal-status")[0]!.textContent).toContain(`reached by ${BY_ADDRESS}`);
  expect(button(d.root, "undo-taken").disabled).toBe(false);

  d.click(button(item(d, "email_to_user"), "take-route"));
  expect(store.state.taken).toEqual(["address_to_host", "email_to_user"]);
  await until(() => asked(api).length === 3 && items(d).length === 0);
  expect(chips()).toContain(`Name (by ${BY_EMAIL})`);

  d.click("button[data-action=undo-taken]");
  expect(store.state.taken).toEqual(["address_to_host"]);
  await until(() => asked(api).length === 4);
  d.click("button[data-action=clear-taken]");
  expect(store.state.taken).toEqual([]);
  await until(() => asked(api).length === 5 && chips().length === 2);

  // take route from nothing taken sets taken to the route's pivots, in order
  store.update({ startTypes: ["host"], goals: [name] });
  await until(() => items(d).length === 1 && items(d)[0]!.getAttribute("data-route")!.startsWith("host_to_users"));
  d.click(button(items(d)[0]!, "take-route"));
  expect(store.state.taken).toEqual(["host_to_users", "account_to_email", "email_to_user"]);
});

test("render next hop is enabled only when a value of its from type is known, shows the query read-only, and never runs", async () => {
  const api = fakeApi();
  const { d, store } = setup(api);
  store.update({ startTypes: ["address", "email"], goals: [account, name] });
  await until(() => items(d).length === 2);
  // only the chosen route offers it
  expect(d.all("button[data-action=render-hop]")).toEqual([]);
  d.click(button(item(d, "address_to_host"), "show-route"));
  expect(button(item(d, "address_to_host"), "render-hop").disabled).toBe(true);
  // a typed value of the from type: the hop can be rendered
  store.update({ starts: [{ value: ADDR, type: "address" }] });
  await until(() => asked(api).length === 2 && store.state.explore?.starts[0]?.values[0] === ADDR);
  // the chosen route stays chosen across the re-plan
  expect(store.state.chosen).toBe("address_to_host");
  const b = button(item(d, "address_to_host"), "render-hop");
  expect(b.disabled).toBe(false);
  d.click(b);
  await until(() => d.all("pre.query").length === 1);
  expect(api.calls.find((c) => c.name === "render")!.args).toEqual({ pivot: "address_to_host", value: ADDR, window: { from: null, to: null } });
  expect(d.q("pre.query").textContent).toBe(renderedText("address_to_host", ADDR));

  // a value from the value graph (found by a run in the detail view) counts too
  d.click(button(item(d, "address_to_host"), "show-route"));
  d.click(button(item(d, "email_to_user"), "show-route"));
  expect(button(item(d, "email_to_user"), "render-hop").disabled).toBe(true);
  const found = addObserved(emptyValues([{ type: "address", value: ADDR }]), {
    pivot: "address_to_host", from: { type: "address", value: ADDR }, span: { first: null, last: null, count: null },
    found: [{ type: "email", value: "a.person@example.net", first: null, last: null, count: null, points: [] }], more: 0, unread: 0,
  } as never, "Q-1");
  store.update({ values: found });
  expect(button(item(d, "email_to_user"), "render-hop").disabled).toBe(false);
  d.click(button(item(d, "email_to_user"), "render-hop"));
  await until(() => d.all("pre.query")[0]?.textContent === renderedText("email_to_user", "a.person@example.net"));

  // read-only: no run, no follow, no run or pivot control anywhere in the explorer
  expect(api.calls.map((c) => c.name).filter((n) => n !== "explore" && n !== "render")).toEqual([]);
  expect(d.all("button[data-action=run], button[data-action=pivot], button[data-action=follow]")).toEqual([]);
});

test("a refused render shows its reasons", async () => {
  const api = fakeApi({ render: async () => ({ ok: false, reasons: [`a time filter is needed ${EVIL}`] }) });
  const { d, store } = setup(api);
  store.update({ starts: [{ value: ADDR, type: "address" }], goals: [account] });
  await until(() => items(d).length === 1);
  d.click(button(items(d)[0]!, "show-route"));
  d.click(button(items(d)[0]!, "render-hop"));
  await until(() => d.text().includes("a time filter is needed"));
  expect(d.all("pre.query")).toEqual([]);
  expect(d.root.querySelector("img")).toBeNull();
});

test("an answer to an older question is ignored", async () => {
  const waiting: { input: ExploreRequest; resolve: (p: ExplorePlan) => void }[] = [];
  const api = fakeApi({ explore: (input) => new Promise<ExplorePlan>((resolve) => { waiting.push({ input, resolve }); }) });
  const { d, store } = setup(api);
  store.update({ startTypes: ["address"], goals: [account] });
  await until(() => waiting.length === 1);
  store.update({ goals: [account, name], startTypes: ["address", "email"] });
  await until(() => waiting.length === 2);
  waiting[1]!.resolve(planOf(waiting[1]!.input));
  await until(() => items(d).length === 2);
  waiting[0]!.resolve(planOf(waiting[0]!.input));
  await pause(20);
  expect(items(d).length).toBe(2);
  expect(store.state.explore!.goals.length).toBe(2);
});

test("an answer for an older question that lands while the new one waits out its delay is dropped", async () => {
  const waiting: { input: ExploreRequest; resolve: (p: ExplorePlan) => void }[] = [];
  const api = fakeApi({ explore: (input) => new Promise<ExplorePlan>((resolve) => { waiting.push({ input, resolve }); }) });
  const { d, store } = setup(api, 60);
  store.update({ startTypes: ["address"], goals: [account] });
  await until(() => waiting.length === 1);
  // a new question: its request is not sent yet when the old answer comes back
  store.update({ goals: [account, name], startTypes: ["address", "email"] });
  waiting[0]!.resolve(planOf(waiting[0]!.input));
  await pause(10);
  expect(waiting.length).toBe(1);
  expect(store.state.explore).toBeNull();
  expect(items(d)).toEqual([]);
  await until(() => waiting.length === 2);
  waiting[1]!.resolve(planOf(waiting[1]!.input));
  await until(() => store.state.explore !== null);
  expect(store.state.explore!.goals.length).toBe(2);
});

test("more than 50 starts: the first 50 are sent and the page says how many were left out", async () => {
  const api = fakeApi();
  const { d, store } = setup(api);
  store.update({ starts: Array.from({ length: 52 }, (_, i) => ({ value: `192.0.2.${i + 1}`, type: "address" })), startTypes: ["email"], goals: [account] });
  await until(() => items(d).length > 0);
  expect(asked(api)[0]!.starts.length).toBe(50);
  expect(d.q("p.left-out").textContent).toBe("3 starts were left out: the explorer takes at most 50.");
  store.update({ starts: [{ value: "192.0.2.1", type: "address" }], startTypes: [] });
  await until(() => d.all("p.left-out").length === 0);
});

test("a refusal's reason is shown, and the next answer clears it", async () => {
  const api = fakeApi();
  const { d, store } = setup(api);
  store.update({ startTypes: ["address"], goals: [account], taken: ["host_to_users"] });
  await until(() => d.all("p.error").length === 1);
  expect(d.q("p.error").textContent).toBe("taken 1: host_to_users takes a host, which is not reached");
  expect(store.state.exploreError).toBe("taken 1: host_to_users takes a host, which is not reached");
  expect(store.state.explore).toBeNull();
  store.update({ taken: [] });
  await until(() => items(d).length === 1);
  expect(d.all("p.error")).toEqual([]);
  expect(store.state.exploreError).toBeNull();
});
