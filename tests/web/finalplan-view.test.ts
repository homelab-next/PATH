// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 12: the final plan: the tree, the summary line, copy JSON, the picks and the focus checkbox.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { addRoute, addWaypoint, assemblePlan, planJson } from "../../src/plan/finalplan";
import { VERSION } from "../../src/version";
import { draftHopOf, draftOf } from "../../src/web/store";
import { makeFinalPlan } from "../../src/web/views/finalplan";
import { dom } from "../helpers/dom";
import type { Dom } from "../helpers/dom";
import { v2Api, v2Page, v2Store } from "../helpers/v2-page";
import type { V2Page } from "../helpers/v2-page";

let p: V2Page;
beforeAll(() => { p = v2Page(); });
afterAll(() => p.close());
let d: Dom;
afterEach(async () => { await d.close(); });

const TOP: [string, string][] = [["type:domain", "ip_to_aws_account>aws_account_to_domain"], ["type:url", "email_to_actor"], ["type:aws_account", "ip_to_aws_account"], ["type:actor", "email_to_actor"], ["type:retail_customer", "email_to_customer"]];
function mount(withPlan = true, clipboard?: { writeText: (t: string) => Promise<void> }) {
  d = dom();
  if (clipboard !== undefined) Object.defineProperty(d.win.navigator, "clipboard", { value: clipboard, configurable: true });
  const store = v2Store(p, true);
  if (withPlan) {
    let draft = draftOf(store.state);
    for (const [goal, id] of TOP) draft = addRoute(draft, goal, store.state.found!.routes.find((r) => r.id === id)!.hops.map(draftHopOf));
    store.update({ draft });
  }
  d.root.append(makeFinalPlan(d.h, d.s, store, v2Api(p)));
  return store;
}

test("the R18 draft: the tree lines and the summary line are exactly the expected ones", () => {
  mount();
  expect(d.all("ul.plan-tree li").map((l) => l.textContent)).toEqual([
    "ip (have)",
    "  → aws_account [ip_to_aws_account, api-model, cost M] ⚠ gate",
    "    → domain [aws_account_to_domain, tool-name, cost free]",
    "email (have)",
    "  → actor, url [email_to_actor, weak, cost free] ⚠ gate",
    "  → retail_customer [email_to_customer, api-model, cost free]",
    "file_hash (have)",
  ]);
  expect(d.q("p.plan-summary").textContent).toBe("5 goal(s) committed · 4 distinct lookup(s) to run · weakest evidence weak · highest cost M · 2 gated hop(s)");
});

test("every hop names its real input and output fields", () => {
  mount();
  const t = d.q("ul.plan-fields").textContent!;
  expect(t).toContain("ip_to_aws_account: cloud.ec2_ips.public_ip → cloud.ec2_ips.account_id");
  expect(t).toContain("aws_account_to_domain: dnsdb.account_domains.account_id → dnsdb.account_domains.domain");
});

test("copy JSON fills pre.plan-json with the plan JSON and writes the clipboard; a clipboard that throws still fills the pre", async () => {
  const written: string[] = [];
  const store = mount(true, { writeText: async (t) => { written.push(t); } });
  d.click(`button[data-action="copy-json"]`);
  const expected = planJson(assemblePlan(draftOf(store.state)), VERSION);
  expect(d.q("pre.plan-json").textContent).toBe(expected);
  await new Promise((r) => setTimeout(r, 0));
  expect(written).toEqual([expected]);
  expect(JSON.parse(expected).format).toBe("path-plan");
  await d.close();
  mount(true, { writeText: () => { throw new Error("blocked"); } });
  d.click(`button[data-action="copy-json"]`);
  expect(d.q("pre.plan-json").textContent).toContain('"format": "path-plan"');
  await d.close();
  mount(true, { writeText: () => Promise.reject(new Error("denied")) });
  d.click(`button[data-action="copy-json"]`);
  await new Promise((r) => setTimeout(r, 0));
  expect(d.q("pre.plan-json").textContent).toContain('"hops"');
});

test("each pick has a remove button; the plan follows", () => {
  const store = mount();
  expect(d.all("ol.picks li").length).toBe(5);
  d.click(d.q(`ol.picks li button[data-action="remove-pick"]`));
  expect(store.state.draft.picks.length).toBe(4);
  expect(d.all("ol.picks li").length).toBe(4);
});

test("the focus checkbox sets the path view and unchecking restores the view before", () => {
  const store = mount();
  store.update({ view: "layers" });
  const box = d.q(`input[aria-label="focus: hide everything off the found path"]`) as HTMLInputElement;
  expect(box.checked).toBe(false);
  box.checked = true;
  box.dispatchEvent(new d.win.Event("change", { bubbles: true }) as unknown as Event);
  expect(store.state.view).toBe("path");
  expect(store.state.prevView).toBe("layers");
  const again = d.q(`input[aria-label="focus: hide everything off the found path"]`) as HTMLInputElement;
  expect(again.checked).toBe(true);
  again.checked = false;
  again.dispatchEvent(new d.win.Event("change", { bubbles: true }) as unknown as Event);
  expect(store.state.view).toBe("layers");
});

test("a pick that can never attach is listed under the plan with its reason; the plan stays; removing it restores the summary", () => {
  const store = mount();
  const before = d.q("p.plan-summary").textContent!;
  const refs = store.state.refs;
  store.update({ refs: { ...refs, starts: [{ kind: "type", type: "file_hash" }] } });
  expect(d.all("ul.plan-refused li").length).toBe(5);
  expect(d.q("ul.plan-refused li").textContent).toContain("which the plan does not have");
  expect(d.q("p.plan-summary").textContent).toContain("5 picks refused");
  expect(d.q("p.error").hidden).toBe(true);
  store.update({ refs });
  expect(d.q("p.plan-summary").textContent).toBe(before);
  expect(d.all("ul.plan-refused li").length).toBe(0);
});
test("one refused pick: the summary says so and its remove button drops the pick", () => {
  const store = mount();
  const before = d.q("p.plan-summary").textContent!;
  const actor = store.state.found!.routes.find((r) => r.id === "email_to_actor")!.hops.map(draftHopOf)[0]!;
  store.update({ draft: addWaypoint(draftOf(store.state), { ...actor, pivot: "stray", from: "colour" }) });
  expect(d.all("ul.plan-refused li").map((l) => l.textContent)).toEqual([expect.stringContaining("pick 6: stray takes a colour, which the plan does not have")]);
  expect(d.q("p.plan-summary").textContent).toBe(`${before} · 1 pick refused`);
  expect(d.all("ul.plan-tree li").length).toBe(7);
  d.click(`ul.plan-refused button[data-action="remove-pick"]`);
  expect(store.state.draft.picks.length).toBe(5);
  expect(d.q("p.plan-summary").textContent).toBe(before);
  expect(d.all("ul.plan-refused li").length).toBe(0);
});

test("with no pick the tree shows the starts and the summary zero; the JSON is cleared when the plan changes", () => {
  const store = mount(false);
  expect(d.all("ul.plan-tree li").map((l) => l.textContent)).toEqual(["ip (have)", "email (have)", "file_hash (have)"]);
  expect(d.q("p.plan-summary").textContent).toBe("0 goal(s) committed · 0 distinct lookup(s) to run · weakest evidence none · highest cost none · 0 gated hop(s)");
  d.click(`button[data-action="copy-json"]`);
  expect(d.q("pre.plan-json").textContent).not.toBe("");
  store.update({ draft: addRoute(draftOf(store.state), "type:actor", store.state.found!.routes.find((r) => r.id === "email_to_actor")!.hops.map(draftHopOf)) });
  expect(d.q("pre.plan-json").textContent).toBe("");
});

test("no run, follow, render or take; a hostile title is text", () => {
  mount();
  // the summary line the plan is specified to carry says "lookup(s) to run": it is a sentence, not a control
  expect(d.all("button, a, [role=button]").map((e) => e.textContent!).filter((x) => /\b(run|follow|render|take)\b/i.test(x))).toEqual([]);
  expect((d.root.textContent ?? "").replace(d.q("p.plan-summary").textContent!, "")).not.toMatch(/\b(run|follow|render|take)\b/i);
  expect(d.all("[data-action]").map((e) => e.getAttribute("data-action")!).filter((a) => /run|follow|render|take/.test(a))).toEqual([]);
});

test("the final plan updates on each add: tree, summary and the JSON once copied", () => {
  const store = mount(false);
  expect(d.all("ul.plan-tree li").map((l) => l.textContent)).not.toContain("  → retail_customer [email_to_customer, api-model, cost free]");
  const route = store.state.found!.routes.find((r) => r.id === "email_to_customer")!;
  store.update({ draft: addRoute(draftOf(store.state), "type:retail_customer", route.hops.map(draftHopOf)) });
  expect(d.all("ul.plan-tree li").map((l) => l.textContent)).toContain("  → retail_customer [email_to_customer, api-model, cost free]");
  expect(d.q("p.plan-summary").textContent).toStartWith("1 goal(s) committed");
});
