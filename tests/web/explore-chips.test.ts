// SPDX-License-Identifier: Apache-2.0
// Start and goal chips, and the model's proposed start types: added and removed by hand, accepted one by one, dropped ones shown with why.
import { afterEach, expect, test } from "bun:test";
import type { Catalogue } from "../../src/catalogue/views";
import type { GoalProposal } from "../../src/goals/check";
import type { Api, Health } from "../../src/web/api";
import { Store, exploreStarts } from "../../src/web/store";
import { makeGoals } from "../../src/web/views/goals";
import { makeStarts } from "../../src/web/views/starts";
import { dom } from "../helpers/dom";
import type { Dom } from "../helpers/dom";

const EVIL = "<img src=x onerror=1>";
const catalogue = (title = "Email"): Catalogue => ({
  types: [{ id: "address", title: "Address" }, { id: "email", title }, { id: "account", title: "Account" }],
  adapters: [],
  pivots: [
    { id: "address_to_host", title: "Host by address", answers: "", from: "address", to: "host", source: "hosts", free: true, weight: 0, unit: "none", needs_window: false, empty_means: "not-seen", inventory: null, hash: "h1" },
    { id: "email_to_user", title: "User by email", answers: "", from: "email", to: "account", source: "users", free: true, weight: 0, unit: "none", needs_window: false, empty_means: "not-seen", inventory: null, hash: "h2" },
  ],
  playbooks: [],
  inventories: [{ id: "assets", title: "Asset list", holds: "", scope: "", complete: true, basis: "", derived: false }],
  problems: [],
} as unknown as Catalogue);
const health = (over: Partial<Health> = {}): Health => ({ ok: true, version: "0.1.0", run_enabled: true, goals_enabled: false, problems: 0, ...over });

function fakeApi(over: Partial<Api> = {}): Api & { calls: string[] } {
  const calls: string[] = [];
  const no = async (): Promise<never> => { throw new Error("not in this test"); };
  const base = {
    health: async () => health(), catalogue: async () => catalogue(),
    recognise: async (values: string[]) => values.map((value) => ({ value, type: null })),
    routes: no, explore: no, render: no, run: no, follow: no,
    planGoals: async () => ({ ok: false, reasons: ["none"] }),
    setToken: () => {},
  } as unknown as Record<string, unknown>;
  const api = { ...base, ...over } as Record<string, unknown>;
  for (const name of Object.keys(api)) {
    const f = api[name] as (...a: unknown[]) => unknown;
    api[name] = (...args: unknown[]) => { calls.push(name); return f(...args); };
  }
  return Object.assign(api as unknown as Api, { calls });
}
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
const chipTexts = (dd: Dom, cls: string): string[] => dd.all(`.chips .${cls}`).map((c) => c.textContent ?? "");

test("a start type is added as a chip with no value, clears the taken hops, and is removed again", () => {
  const { d, store } = setup();
  const api = fakeApi();
  d.root.append(makeStarts(d.h, d.s, store, api));
  store.update({ taken: ["address_to_host"], chosen: "address_to_host" });
  const adds = d.all("[data-action=add-start-type]");
  expect(adds.map((b) => b.textContent)).toEqual(["Address", "Email", "Account"]);
  d.click(adds[1]!);
  expect(store.state.startTypes).toEqual(["email"]);
  expect(store.state.taken).toEqual([]);
  expect(store.state.chosen).toBeNull();
  expect(d.all(".chips .chip.chip-start").length).toBe(1);
  expect(chipTexts(d, "chip-start")[0]).toContain("Email");
  expect(d.all(".chip-start input[data-action=start-value]").length).toBe(1);
  // the same type twice is one chip
  d.click(d.all("[data-action=add-start-type]")[1]!);
  expect(store.state.startTypes).toEqual(["email"]);
  d.click(".chip-start button[data-action=remove-start]");
  expect(store.state.startTypes).toEqual([]);
  expect(d.all(".chips .chip").length).toBe(0);
});

test("a typed start is a chip too, and removing it takes it out of the starts", () => {
  const { d, store } = setup();
  d.root.append(makeStarts(d.h, d.s, store, fakeApi()));
  store.update({ starts: [{ value: "192.0.2.10", type: "address" }, { value: "not a value", type: null }], startTypes: ["email"], taken: ["address_to_host"] });
  const chips = chipTexts(d, "chip-start");
  expect(chips.length).toBe(2);
  expect(chips[0]).toContain("Address");
  expect(chips[0]).toContain("192.0.2.10");
  expect(chips[1]).toContain("Email");
  // a typed chip has no value field: it has its value
  expect(d.all(".chip-start")[0]!.querySelector("input")).toBeNull();
  d.click(d.all(".chip-start button[data-action=remove-start]")[0]!);
  expect(store.state.starts).toEqual([{ value: "not a value", type: null }]);
  expect(store.state.startTypes).toEqual(["email"]);
  expect(store.state.taken).toEqual([]);
  expect(exploreStarts(store.state)).toEqual([{ type: "email", value: null }]);
});

test("a value typed on a type-only chip and Enter moves it to the starts with that type", () => {
  const { d, store } = setup();
  d.root.append(makeStarts(d.h, d.s, store, fakeApi()));
  store.update({ startTypes: ["address", "email"], taken: ["email_to_user"] });
  const field = d.all("input[data-action=start-value]")[1]!;
  d.fill(field, "  a.person@example.net  ");
  expect(store.state.starts).toEqual([]);
  d.key(field, "Enter");
  expect(store.state.starts).toEqual([{ value: "a.person@example.net", type: "email" }]);
  expect(store.state.startTypes).toEqual(["address"]);
  expect(store.state.taken).toEqual([]);
  expect(store.state.values.nodes.map((n) => n.value)).toEqual(["a.person@example.net"]);
  expect(chipTexts(d, "chip-start").length).toBe(2);
  // an empty value does nothing
  d.key(d.all("input[data-action=start-value]")[0]!, "Enter");
  expect(store.state.startTypes).toEqual(["address"]);
});

test("goal chips mirror the checkboxes, and removing one unchecks it", () => {
  const { d, store } = setup();
  d.root.append(makeGoals(d.h, d.s, store, fakeApi()));
  const boxes = d.all("input[type=checkbox]") as HTMLInputElement[];
  expect(d.all(".chips .chip-goal").length).toBe(0);
  d.click(boxes[2]!);
  d.click(boxes[3]!);
  expect(chipTexts(d, "chip-goal")).toEqual([expect.stringContaining("a Account"), expect.stringContaining("the inventory Asset list")]);
  store.update({ taken: ["email_to_user"], chosen: "email_to_user" });
  d.click(d.all(".chip-goal button[data-action=remove-goal]")[0]!);
  expect(store.state.goals).toEqual([{ kind: "inventory", inventory: "assets" }]);
  expect(boxes[2]!.checked).toBe(false);
  expect(boxes[3]!.checked).toBe(true);
  expect(store.state.taken).toEqual([]);
  expect(store.state.chosen).toBeNull();
  expect(d.all(".chips .chip-goal").length).toBe(1);
});

test("the proposal's start types are accepted one by one as chips; dropped items show why and have no Accept", async () => {
  const { d, store } = setup(catalogue(), health({ goals_enabled: true }));
  const proposal: GoalProposal = {
    goals: [
      { goal: { kind: "type", type: "account" }, key: "type:account", why: "who is it", reachable: true },
      { goal: { kind: "inventory", inventory: "assets" }, key: "inventory:assets", why: "is it ours", reachable: false },
    ],
    starts: [], note: "", model: "m",
    start_types: [{ type: "email", why: "the analyst has a mail address", from: "model" }],
    dropped: [{ kind: "start", id: "account", reason: "no pivot takes an account" }, { kind: "goal", id: "inventory:assets", reason: "no pivot asks assets" }],
  };
  const api = fakeApi({ planGoals: async () => ({ ok: true, proposal }) });
  const root = d.h("div", null, makeStarts(d.h, d.s, store, api), makeGoals(d.h, d.s, store, api));
  d.root.append(root);
  d.fill("textarea.question", "who sent this");
  d.click("button.ask");
  await until(() => d.text().includes("the analyst has a mail address"));
  // one Accept for the kept goal, one for the start type; none for the dropped goal or the dropped start type
  expect(d.all("button[data-action=accept]").length).toBe(2);
  const dropped = d.all(".dropped li").map((l) => l.textContent ?? "");
  expect(dropped.length).toBe(2);
  expect(dropped[0]).toContain("no pivot takes an account");
  expect(dropped[1]).toContain("the inventory Asset list");
  expect(dropped[1]).toContain("no pivot asks assets");
  expect(d.q(".dropped").querySelectorAll("button").length).toBe(0);
  const typeItem = d.all(".proposal li.proposed").find((l) => (l.textContent ?? "").includes("the analyst has a mail address"))!;
  d.click(typeItem.querySelector("button[data-action=accept]")!);
  expect(store.state.startTypes).toEqual(["email"]);
  expect(chipTexts(d, "chip-start")).toEqual([expect.stringContaining("Email")]);
  expect(d.all("button[data-action=accept]").length).toBe(1);
  d.click("button[data-action=accept]");
  expect(store.state.goals).toEqual([{ kind: "type", type: "account" }]);
  expect(chipTexts(d, "chip-goal")).toEqual([expect.stringContaining("a Account")]);
});

test("the question is sent with the start types; a goal with no route keeps its Accept with the reason beside it; only a dropped one has none", async () => {
  const { d, store } = setup(catalogue(), health({ goals_enabled: true }));
  const proposal: GoalProposal = {
    goals: [
      { goal: { kind: "type", type: "account" }, key: "type:account", why: "who is it", reachable: false, reason: "no route found before the search stopped" },
      { goal: { kind: "type", type: "email" }, key: "type:email", why: "the mail", reachable: true, reason: null },
      { goal: { kind: "inventory", inventory: "assets" }, key: "inventory:assets", why: "is it ours", reachable: false, reason: "no pivot asks assets" },
    ],
    starts: [], note: "", model: "m", start_types: [],
    dropped: [{ kind: "goal", id: "inventory:assets", reason: "no pivot asks assets" }],
  };
  const sent: unknown[] = [];
  const api = fakeApi({ planGoals: async (input) => { sent.push(input); return { ok: true, proposal }; } });
  d.root.append(makeStarts(d.h, d.s, store, api), makeGoals(d.h, d.s, store, api));
  store.update({ starts: [{ value: "192.0.2.10", type: "address" }], startTypes: ["email"] });
  d.fill("textarea.question", "who is it");
  d.click("button.ask");
  await until(() => d.text().includes("is it ours"));
  expect(sent).toEqual([{ question: "who is it", starts: [{ type: "address", value: "192.0.2.10" }], start_types: ["email"] }]);
  const item = (why: string): HTMLElement => d.all(".proposal li.proposed").find((l) => (l.textContent ?? "").includes(why))!;
  // no route: still acceptable, and the reason is beside its Accept; the old "no route reaches it" is not said
  const open = item("who is it");
  expect(open.querySelector("button[data-action=accept]")).not.toBeNull();
  expect(open.querySelector(".reason")!.textContent).toContain("no route found before the search stopped");
  expect(open.textContent).not.toContain("no route reaches it");
  expect(open.textContent).not.toContain("dropped");
  // reachable: Accept and no reason
  expect(item("the mail").querySelector("button[data-action=accept]")).not.toBeNull();
  expect(item("the mail").querySelector(".reason")).toBeNull();
  // the catalogue check refused it: dropped, no Accept
  expect(item("is it ours").querySelector("button[data-action=accept]")).toBeNull();
  expect(item("is it ours").textContent).toContain("dropped");
  d.click(open.querySelector("button[data-action=accept]")!);
  expect(store.state.goals).toEqual([{ kind: "type", type: "account" }]);
});

test("with no model the question box is hidden, and chips are still added from the catalogue's types", () => {
  const { d, store } = setup();
  d.root.append(makeStarts(d.h, d.s, store, fakeApi()), makeGoals(d.h, d.s, store, fakeApi()));
  expect(d.all("textarea.question").length).toBe(0);
  expect(d.all("button.ask").length).toBe(0);
  d.click(d.all("[data-action=add-start-type]")[0]!);
  expect(store.state.startTypes).toEqual(["address"]);
});

test("a hostile title, value and why are shown as text", async () => {
  const { d, store } = setup(catalogue(EVIL), health({ goals_enabled: true }));
  const proposal: GoalProposal = {
    goals: [], starts: [], note: "", model: "m",
    start_types: [{ type: "email", why: EVIL, from: "model" }],
    dropped: [{ kind: "start", id: "address", reason: `no pivot takes a ${EVIL}` }],
  };
  const api = fakeApi({ planGoals: async () => ({ ok: true, proposal }) });
  d.root.append(makeStarts(d.h, d.s, store, api), makeGoals(d.h, d.s, store, api));
  store.update({ starts: [{ value: EVIL, type: "address" }], startTypes: ["email"], goals: [{ kind: "type", type: "email" }] });
  d.fill("textarea.question", "q");
  d.click("button.ask");
  await until(() => d.all(".dropped li").length === 1);
  expect(d.root.querySelector("img")).toBeNull();
  expect(chipTexts(d, "chip-start").some((t) => t.includes(EVIL))).toBe(true);
  expect(chipTexts(d, "chip-goal").some((t) => t.includes(EVIL))).toBe(true);
  expect(d.text()).toContain(`no pivot takes a ${EVIL}`);
});

test("nothing in the chips or the proposal runs a lookup", async () => {
  const { d, store } = setup(catalogue(), health({ goals_enabled: true }));
  const proposal: GoalProposal = { goals: [], starts: [], note: "", model: "m", start_types: [{ type: "email", why: "w", from: "model" }], dropped: [] };
  const api = fakeApi({ planGoals: async () => ({ ok: true, proposal }) });
  d.root.append(makeStarts(d.h, d.s, store, api), makeGoals(d.h, d.s, store, api));
  for (const b of d.all("[data-action=add-start-type]")) d.click(b);
  d.fill("textarea.question", "q");
  d.click("button.ask");
  await until(() => d.all("button[data-action=accept]").length === 1);
  d.click("button[data-action=accept]");
  d.fill(d.all("input[data-action=start-value]")[0]!, "192.0.2.10");
  d.key(d.all("input[data-action=start-value]")[0]!, "Enter");
  for (const b of d.all("input[type=checkbox]")) d.click(b);
  for (const b of d.all("button[data-action=remove-goal]")) d.click(b);
  for (const b of d.all("button[data-action=remove-start]")) d.click(b);
  expect(api.calls.filter((c) => c !== "planGoals")).toEqual([]);
  expect(store.state.startTypes).toEqual([]);
  expect(store.state.starts).toEqual([]);
});

test("more than 12 types: the add-start-type buttons sit behind a text filter that narrows them (a 30-type catalogue)", () => {
  const many = catalogue();
  const types = Array.from({ length: 30 }, (_, i) => ({ id: `t${String(i).padStart(2, "0")}`, title: i % 3 === 0 ? `Mail kind ${i}` : `Kind ${i}` }));
  const { d, store } = setup({ ...many, types } as Catalogue);
  d.root.append(makeStarts(d.h, d.s, store, fakeApi()));
  const filter = d.q("input.chip-filter") as HTMLInputElement;
  expect(filter.getAttribute("aria-label")).toBe("Filter start types");
  const shown = (): string[] => d.all("[data-action=add-start-type]").map((b) => b.textContent ?? "");
  expect(shown()).toHaveLength(12);
  expect(d.q(".chip-adds .chip-more").textContent).toBe("18 more: type to narrow");
  d.fill(filter, "mail");
  expect(shown()).toEqual(types.filter((_, i) => i % 3 === 0).map((t) => t.title));
  expect(d.all(".chip-adds .chip-more")).toHaveLength(0);
  d.fill(filter, "T07");
  expect(shown()).toEqual(["Kind 7"]);
  d.click(d.q("[data-action=add-start-type]"));
  expect(store.state.startTypes).toEqual(["t07"]);
  // the filter keeps its text across a repaint
  expect((d.q("input.chip-filter") as HTMLInputElement).value).toBe("T07");
  expect(shown()).toEqual(["Kind 7"]);
  d.fill(filter, "nothing like it");
  expect(shown()).toEqual([]);
  expect(d.text()).toContain("No type matches.");
});
test("with 12 types or fewer there is no filter and every type has its button", () => {
  const types = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, title: `Kind ${i}` }));
  const { d, store } = setup({ ...catalogue(), types } as Catalogue);
  d.root.append(makeStarts(d.h, d.s, store, fakeApi()));
  expect(d.all("input.chip-filter")).toHaveLength(0);
  expect(d.all("[data-action=add-start-type]")).toHaveLength(12);
});
