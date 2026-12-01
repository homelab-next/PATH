// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 11: the set-up column. Filters, find a node, suggest paths, mixed starts and goals (categories and their real fields),
// and the four buttons.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { addRoute } from "../../src/plan/finalplan";
import { ApiError } from "../../src/web/api";
import { draftHopOf, draftOf } from "../../src/web/store";
import { makeSetup } from "../../src/web/views/setup";
import { dom } from "../helpers/dom";
import type { Dom } from "../helpers/dom";
import { GOALS, STARTS, v2Api, v2Page, v2Store } from "../helpers/v2-page";
import type { V2Page } from "../helpers/v2-page";

let p: V2Page;
beforeAll(() => { p = v2Page(); });
afterAll(() => p.close());
let d: Dom;
afterEach(async () => { await d.close(); });
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function mount(asked = false, over: Parameters<typeof v2Api>[1] = {}) {
  d = dom();
  const store = v2Store(p, asked);
  const api = v2Api(p, over);
  d.root.append(makeSetup(d.h, d.s, store, api));
  return { store, api };
}
const sel = (name: string): HTMLSelectElement => d.q(`select[aria-label="${name}"]`) as HTMLSelectElement;
const options = (s: HTMLSelectElement): string[] => [...s.querySelectorAll("option")].map((o) => o.textContent!);

test("the filters have the exact options and defaults; a change updates the filters and marks the paths stale", () => {
  const { store } = mount(true);
  expect(options(sel("Cost ceiling"))).toEqual(["free", "S", "M", "L", "XL"]);
  expect(sel("Cost ceiling").value).toBe("XL");
  expect(options(sel("Weakest link allowed"))).toEqual(["verified", "api-model", "tool-name", "weak"]);
  expect(sel("Weakest link allowed").value).toBe("weak");
  expect(store.state.stale).toBe(false);
  d.fill(sel("Cost ceiling"), "S");
  expect(store.state.filters).toEqual({ max_cost: "S", min_evidence: "weak" });
  expect(store.state.stale).toBe(true);
});

test("starts: + add start adds a row whose select has a Types group then one group per category of source.table.column fields; x removes it", () => {
  const { store } = mount();
  d.click(`button[data-action="add-start"]`);
  expect(d.all("div.ref-row").length).toBe(1);
  const gs = [...d.q("div.ref-row select").querySelectorAll("optgroup")];
  expect(gs[0]!.getAttribute("label")).toBe("Types");
  const row = d.q("div.ref-row select") as HTMLSelectElement;
  expect([...gs[0]!.querySelectorAll("option")].map((o) => o.textContent)).toEqual(p.graph.types.map((t) => t.id));
  // one group per category, labelled by it, holding that category's real source.table.column fields
  const ipGroup = gs.find((g) => g.getAttribute("label") === "ip")!;
  const ipCols = [...ipGroup.querySelectorAll("option")].map((o) => o.textContent!);
  expect(ipCols.length).toBe(29);
  expect(ipCols).toContain("netlog.zone_01.dst_endpoint.ip");
  for (const c of ipCols) expect(p.graph.columns.find((x) => x.key === c)?.type).toBe("ip");
  const all = gs.slice(1).flatMap((g) => [...g.querySelectorAll("option")]);
  expect(all.length).toBe(p.graph.columns.length);
  d.fill(row, "type:ip");
  expect(store.state.refs.starts).toEqual([{ kind: "type", type: "ip" }]);
  d.fill(d.q("div.ref-row select"), "column:cloud.ec2_ips.public_ip");
  expect(store.state.refs.starts).toEqual([{ kind: "column", column: "cloud.ec2_ips.public_ip" }]);
  expect((d.q("div.ref-row select") as HTMLSelectElement).value).toBe("column:cloud.ec2_ips.public_ip");
  d.click(`div.ref-row button[data-action="remove"]`);
  expect(store.state.refs.starts).toEqual([]);
  expect(d.all("div.ref-row").length).toBe(0);
});

test("the field search narrows every chooser's options to the fields that match", () => {
  mount();
  d.click(`button[data-action="add-goal"]`);
  d.fill(d.q(`input[aria-label="Search fields"]`), "ec2_ips");
  const row = d.q("div.ref-row select");
  const gs = [...row.querySelectorAll("optgroup")];
  expect(gs.flatMap((g) => [...g.querySelectorAll("option")].map((o) => o.textContent)).sort()).toEqual(["cloud.ec2_ips.account_id", "cloud.ec2_ips.public_ip"]);
  expect(gs.find((g) => g.getAttribute("label") === "Types")!.querySelectorAll("option").length).toBe(0);
  // the search filters every group, and the groups that empty are those with no match
  expect(gs.every((g) => g.querySelectorAll("option").length > 0 || g.getAttribute("label") === "Types")).toBe(true);
  d.fill(d.q(`input[aria-label="Search fields"]`), "");
  expect(d.q("div.ref-row select").querySelectorAll("option").length).toBeGreaterThan(30);
});

test("three starts and five goals give the summary line; a column ref shows its key; a duplicate adds nothing", () => {
  const { store } = mount(true);
  expect(d.all("div.ref-row").length).toBe(8);
  expect(d.q("p.path-summary").textContent).toBe("start(s): ip | email | file_hash · goal(s): domain | url | aws_account | actor | retail_customer");
  store.update({ refs: { starts: [...STARTS, { kind: "column", column: "crm.customers.email" }], goals: GOALS } });
  expect(d.q("p.path-summary").textContent).toContain("ip | email | file_hash | crm.customers.email · goal(s)");
  d.click(`button[data-action="add-start"]`);
  d.fill(d.all("div.ref-row select")[4]!, "type:ip");
  expect(store.state.refs.starts.length).toBe(4);
});

test("Find paths calls exploreV2 once with the request of the state and shows nothing else", async () => {
  const { store, api } = mount(true);
  store.update({ found: null });
  d.click(`button[data-action="find"]`);
  await flush();
  const asked = api.calls.filter((c) => c.name === "exploreV2");
  expect(asked.length).toBe(1);
  expect((asked[0]!.args as { starts: unknown[] }).starts).toEqual([{ type: "ip", value: null }, { type: "email", value: null }, { type: "file_hash", value: null }]);
  expect(store.state.found!.routes.length).toBeGreaterThan(0);
  expect(store.state.stale).toBe(false);
});

test("Find paths with no start or no goal says so and asks nothing; a refusal shows its sentence; an older answer is dropped", async () => {
  const { store, api } = mount();
  d.click(`button[data-action="find"]`);
  await flush();
  expect(api.calls.filter((c) => c.name === "exploreV2").length).toBe(0);
  expect(store.state.foundError).toContain("start");
  const bad = mount(true, { exploreV2: async () => { throw new ApiError(400, ["start 1: unknown column nope"]); } });
  d.click(`button[data-action="find"]`);
  await flush();
  expect(bad.store.state.foundError).toBe("start 1: unknown column nope");
  expect(d.text()).toContain("start 1: unknown column nope");
  // two asks: the first answers last and is ignored
  const answers: ((v: never) => void)[] = [];
  const slow = mount(true, { exploreV2: () => new Promise((res) => { answers.push(res as never); }) });
  d.click(`button[data-action="find"]`);
  d.click(`button[data-action="find"]`);
  expect(answers.length).toBe(2);
  answers[1]!({ routes: [], goals: [], marker: "second" } as never);
  await flush();
  answers[0]!({ routes: [], goals: [], marker: "first" } as never);
  await flush();
  expect((slow.store.state.found as unknown as { marker: string }).marker).toBe("second");
});

test("Field view toggles the field state and aria-pressed", () => {
  const { store } = mount();
  const b = d.q(`button[data-action="field"]`);
  expect(b.getAttribute("aria-pressed")).toBe("false");
  d.click(b);
  expect(store.state.field).toBe(true);
  expect(d.q(`button[data-action="field"]`).getAttribute("aria-pressed")).toBe("true");
});

test("Update plan asks again, drops the picks whose pivot the filters no longer allow, and says which", async () => {
  const { store, api } = mount(true);
  const r = (id: string) => store.state.found!.routes.find((x) => x.id === id)!;
  let draft = addRoute(draftOf(store.state), "type:domain", r("ip_to_aws_account>aws_account_to_domain").hops.map(draftHopOf));
  draft = addRoute({ ...draftOf(store.state), picks: draft.picks }, "type:retail_customer", r("email_to_customer").hops.map(draftHopOf));
  store.update({ draft });
  d.fill(sel("Cost ceiling"), "free");
  d.click(`button[data-action="update"]`);
  await flush();
  expect(api.calls.filter((c) => c.name === "exploreV2").length).toBe(1);
  expect(store.state.draft.picks.map((x) => x.goal)).toEqual(["type:retail_customer"]);
  expect(d.q("p.plan-note").textContent).toBe("1 pick(s) dropped: ip_to_aws_account");
  expect(store.state.stale).toBe(false);
});

test("Clear empties refs, paths and the plan, and keeps the view state", () => {
  const { store } = mount(true);
  store.update({ view: "layers", depth: 2, draft: { starts: [], goals: [], picks: [{ goal: "type:domain", hops: [] }] } });
  d.click(`button[data-action="clear"]`);
  expect(store.state.refs).toEqual({ starts: [], goals: [] });
  expect([store.state.found, store.state.foundError, store.state.draft.picks, store.state.stale]).toEqual([null, null, [], false]);
  expect([store.state.view, store.state.depth]).toEqual(["layers", 2]);
  expect(d.all("div.ref-row").length).toBe(0);
});

test("Find a node writes the text to the state", () => {
  const { store } = mount();
  d.fill(d.q(`input[aria-label="Find a node"]`), "retail");
  expect(store.state.find).toBe("retail");
});

test("Suggest with no model: the offline mapping fills the refs, shows its note, and the model is never asked", async () => {
  const { store, api } = mount();
  d.fill(d.q(`textarea[aria-label="Describe your situation"]`), "I have an IP address and an email address. I want to find the related actor and the cloud account.");
  d.click(`button[data-action="suggest"]`);
  await flush();
  expect(api.calls.filter((c) => c.name === "planGoals").length).toBe(0);
  expect(store.state.refs.starts.map((r) => (r.kind === "type" ? r.type : ""))).toEqual(expect.arrayContaining(["ip", "email"]));
  expect(store.state.refs.goals.map((r) => (r.kind === "type" ? r.type : ""))).toEqual(expect.arrayContaining(["actor", "aws_account"]));
  expect(d.q("p.suggest-note").textContent).toStartWith("offline keyword mapping (no network)");
  expect(store.state.stale).toBe(true);
});

test("Suggest with a model configured calls planGoals and fills from the checked proposal", async () => {
  d = dom();
  const store = v2Store(p);
  store.update({ health: { ok: true, version: "0.10.0", run_enabled: false, goals_enabled: true, problems: 0 }, refs: { starts: [{ kind: "type", type: "ip" }], goals: [] } });
  const api = v2Api(p, {
    planGoals: async () => ({ ok: true, proposal: { goals: [{ goal: { kind: "type", type: "domain" }, key: "type:domain", why: "w", reachable: true }, { goal: { kind: "inventory", inventory: "actor_kb" }, key: "inventory:actor_kb", why: "w", reachable: true }], starts: [], start_types: [{ type: "email", why: "w", from: "model" }], dropped: [], note: "n", model: "stand-in" } }),
  });
  d.root.append(makeSetup(d.h, d.s, store, api));
  d.fill(d.q(`textarea[aria-label="Describe your situation"]`), "x".repeat(2500));
  expect((d.q(`textarea[aria-label="Describe your situation"]`) as HTMLTextAreaElement).value.length).toBe(2000);
  d.click(`button[data-action="suggest"]`);
  await flush();
  const call = api.calls.find((c) => c.name === "planGoals")!;
  expect((call.args as { start_types: string[] }).start_types).toEqual(["ip"]);
  expect(store.state.refs.starts).toEqual([{ kind: "type", type: "ip" }, { kind: "type", type: "email" }]);
  expect(store.state.refs.goals).toEqual([{ kind: "type", type: "domain" }, { kind: "inventory", inventory: "actor_kb" }]);
  expect(d.q("p.suggest-note").textContent).toBe("asked the configured model (stand-in); its answer was checked against the catalogue");
});

test("no run, follow, render or take control or text; the api's run and render are never called", async () => {
  const { api } = mount(true);
  d.click(`button[data-action="find"]`);
  await flush();
  expect(d.text()).not.toMatch(/\b(run|follow|render|take)\b/i);
  expect(d.all("[data-action]").map((e) => e.getAttribute("data-action")).filter((a) => /run|follow|render|take/.test(a!))).toEqual([]);
  expect(api.calls.filter((c) => ["run", "render", "follow"].includes(c.name))).toEqual([]);
});

test("start and goal rows offer the same category groups (the options are built once per catalogue); goals add Inventories", () => {
  mount();
  d.click(`button[data-action="add-start"]`);
  d.click(`button[data-action="add-goal"]`);
  const labels = (r: string): (string | null)[] => [...d.q(`div.ref-row[data-role="${r}"] select`).querySelectorAll("optgroup")].map((g) => g.getAttribute("label")).filter((l) => l !== "Inventories");
  expect(labels("goals")).toEqual(labels("starts"));
  expect(labels("starts")[0]).toBe("Types");
});
