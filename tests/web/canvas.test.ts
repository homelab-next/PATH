// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 10: the canvas. A seeded force layout over the whole graph, satellites, found and planned paths as arrows, All, Layers
// or Path, kind toggles, find, pan, zoom and Field view.
import { afterAll, beforeAll, afterEach, expect, test } from "bun:test";
import { layersOf } from "../../src/plan/layers";
import { addRoute } from "../../src/plan/finalplan";
import { SESSION_KEY } from "../../src/web/session";
import { draftHopOf, draftOf } from "../../src/web/store";
import { makeCanvas } from "../../src/web/views/canvas";
import { dom } from "../helpers/dom";
import type { Dom } from "../helpers/dom";
import { v2Api, v2Page, v2Store } from "../helpers/v2-page";
import type { V2Page } from "../helpers/v2-page";

let p: V2Page;
beforeAll(() => { p = v2Page(); });
afterAll(() => p.close());
let d: Dom;
afterEach(async () => { await d.close(); });

const mem = (): Storage & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); }, clear: () => data.clear(), key: () => null, length: 0 } as never;
};
function mount(asked = false, storage: Storage | null = mem()) {
  d = dom();
  const store = v2Store(p, asked);
  d.root.append(makeCanvas(d.h, d.s, store, v2Api(p), storage));
  return store;
}
const keys = (sel: string): string[] => d.all(sel).map((n) => n.getAttribute("data-key")!);
const at = (key: string): string => d.q(`g.node[data-key="${key}"]`).getAttribute("transform")!;

test("All: one g.node.type per type, at the same positions on every mount, and a viewport group", () => {
  mount();
  expect(keys("g.node.type").sort()).toEqual(p.graph.types.map((t) => `type:${t.id}`).sort());
  const first = at("type:ip");
  expect(first).toMatch(/^translate\(/);
  const a = d; mount();
  expect(at("type:ip")).toBe(first);
  void a.close();
  expect(d.q("g.viewport").getAttribute("transform")).toBe("translate(0 0) scale(1)");
});

test("satellites: selecting ip shows 12 and one more-node; clicking the more-node keeps ip selected", () => {
  const store = mount();
  expect(d.all("g.node.satellite").length).toBe(0);
  d.click(`g.node[data-key="type:ip"]`);
  expect(store.state.node).toEqual({ kind: "type", type: "ip" });
  expect(d.all("g.node.satellite").length).toBe(12);
  expect(d.all("g.node.more").length).toBe(1);
  expect(d.q("g.node.more").textContent).toContain("+17 more");
  d.click("g.node.more");
  expect(store.state.node).toEqual({ kind: "type", type: "ip" });
  expect(d.q(`g.node[data-key="type:ip"]`).getAttribute("class")).toContain("selected");
});

test("found routes are not drawn red: no on-path class anywhere; start and goal nodes still carry their classes", () => {
  mount(true);
  expect(d.all("path.edge.on-path").length).toBe(0);
  expect(d.all("g.node.on-path").length).toBe(0);
  expect(d.q(`g.node[data-key="type:ip"]`).getAttribute("class")).toContain("start");
  expect(d.q(`g.node[data-key="type:domain"]`).getAttribute("class")).toContain("goal");
  expect(d.all("path.edge.in-plan").length).toBe(0);
});

test("hovering a found route draws a faint neutral hint of it, nothing red, and leaving clears it", () => {
  const store = mount(true);
  store.update({ hover: "ip_to_aws_account>aws_account_to_domain" });
  expect(d.all("path.edge.hint").length).toBe(2);
  expect(d.all("path.edge.in-plan").length).toBe(0);
  store.update({ hover: null });
  expect(d.all("path.edge.hint").length).toBe(0);
});

test("plan hops draw in-plan edges and mark nodes in-plan", () => {
  const store = mount(true);
  const route = store.state.found!.routes.find((r) => r.id === "ip_to_aws_account>aws_account_to_domain")!;
  store.update({ draft: addRoute(draftOf(store.state), "type:domain", route.hops.map(draftHopOf)) });
  expect(d.all("path.edge.in-plan").length).toBe(2);
  expect(d.q(`g.node[data-key="type:domain"]`).getAttribute("class")).toContain("in-plan");
});

test("Layers: depth 1 shows exactly the layer-0 and layer-1 types", () => {
  const store = mount(true);
  d.click(`button[data-view="layers"]`);
  expect(store.state.view).toBe("layers");
  const l = layersOf(p.graph, store.state.refs.starts, store.state.filters, true);
  const upTo = (n: number): string[] => Object.entries(l.layer).filter(([k, v]) => k.startsWith("type:") && v <= n).map(([k]) => k).sort();
  expect(keys("g.node.type").sort()).toEqual(upTo(1));
  expect(keys("g.node.type")).not.toContain("type:domain");
  const slider = d.q(`input[aria-label="Layer depth"]`) as HTMLInputElement;
  expect(slider.max).toBe(String(l.max));
  d.fill(slider, "2");
  expect(store.state.depth).toBe(2);
  expect(keys("g.node.type").sort()).toEqual(upTo(2));
  expect(keys("g.node.type")).toContain("type:domain");
});

test("Path: before anything is added only the starts and goals show, with a one-line note; then only the plan", () => {
  const store = mount(true);
  d.click(`button[data-view="path"]`);
  const ends = [...store.state.refs.starts, ...store.state.refs.goals].map((r) => `type:${(r as { type: string }).type}`);
  expect(keys("g.node.type").sort()).toEqual([...new Set(ends)].sort());
  expect(d.q("p.canvas-note").textContent).toContain("Add a route to the plan to see it here");
  expect(d.all("path.edge.in-plan").length).toBe(0);
  const route = store.state.found!.routes.find((r) => r.id === "email_to_customer")!;
  store.update({ draft: addRoute(draftOf(store.state), "type:retail_customer", route.hops.map(draftHopOf)) });
  expect(keys("g.node.type").sort()).toEqual([...new Set([...ends, "type:email", "type:retail_customer"])].sort());
  expect(d.all("path.edge").length).toBe(1);
  expect(d.all("path.edge.in-plan").length).toBe(1);
  expect(d.q("p.canvas-note").textContent).not.toContain("Add a route");
});

test("the kind toggles hide columns and sources, and show sources when on", () => {
  const store = mount();
  d.click(`g.node[data-key="type:ip"]`);
  expect(d.all("g.node.satellite").length).toBe(12);
  d.click(`input[aria-label="Show columns"]`);
  expect(store.state.kinds.columns).toBe(false);
  expect(d.all("g.node.satellite").length).toBe(0);
  expect(d.all("g.node.source").length).toBe(0);
  d.click(`input[aria-label="Show sources"]`);
  expect(d.all("g.node.source").length).toBe(p.graph.sources.length);
  d.click(`input[aria-label="Show types"]`);
  expect(d.all("g.node.type").length).toBe(0);
});

test("switching views keeps every node's position; the view state is written to the session storage", () => {
  const st = mem();
  mount(true, st);
  const before = keys("g.node.type").map((k) => [k, at(k)]);
  d.click(`button[data-view="layers"]`);
  d.click(`button[data-view="all"]`);
  expect(keys("g.node.type").map((k) => [k, at(k)])).toEqual(before);
  d.click(`button[data-view="path"]`);
  for (const k of keys("g.node.type")) expect(at(k)).toBe(before.find(([x]) => x === k)![1]!);
  expect(JSON.parse(st.data.get(SESSION_KEY)!).view).toBe("path");
});

test("a stored view is restored at mount", () => {
  const st = mem();
  st.setItem(SESSION_KEY, JSON.stringify({ view: "layers", depth: 2, kinds: { types: true, columns: false, sources: false }, pathShows: "plan", field: false }));
  const store = mount(true, st);
  expect([store.state.view, store.state.depth, store.state.pathShows, store.state.kinds.columns]).toEqual(["layers", 2, "plan", false]);
  expect(d.q(`button[data-view="layers"]`).getAttribute("aria-pressed")).toBe("true");
});

test("focus is the path view: clicking a type toggles its satellites, clicking a satellite marks the pivot field and changes no ref", () => {
  const store = mount(true);
  store.update({ view: "path", prevView: "all" });
  d.click(`g.node[data-key="type:ip"]`);
  expect(d.all("g.node.satellite").length).toBe(12);
  const refs = JSON.stringify(store.state.refs);
  const sat = d.q("g.node.satellite");
  const key = sat.getAttribute("data-key")!.replace(/^column:/, "");
  d.click(sat);
  expect(store.state.pivotField).toBe(key);
  expect(store.state.node).toEqual({ kind: "column", column: key });
  expect(JSON.stringify(store.state.refs)).toBe(refs);
  expect(d.q(`g.node[data-key="column:${key}"]`).getAttribute("class")).toContain("pivot-field");
  d.click(`g.node[data-key="type:ip"]`);
  expect(d.all("g.node.satellite").length).toBe(0);
});

test("Find a node: the text marks matching nodes found, and only them", () => {
  const store = mount();
  store.update({ find: "retail" });
  expect(keys("g.node.found")).toEqual(["type:retail_customer"]);
  store.update({ find: "" });
  expect(d.all("g.node.found").length).toBe(0);
});

test("zoom buttons, the wheel and a pointer drag change the viewport transform; reset restores it", () => {
  mount();
  const t = (): string => d.q("g.viewport").getAttribute("transform")!;
  d.click(`button[data-action="zoom-in"]`);
  expect(t()).toBe("translate(0 0) scale(1.2)");
  d.click(`button[data-action="zoom-out"]`);
  d.click(`button[data-action="zoom-out"]`);
  expect(t()).toBe("translate(0 0) scale(0.83)");
  d.click(`button[data-action="zoom-reset"]`);
  expect(t()).toBe("translate(0 0) scale(1)");
  const svg = d.q("svg.canvas-svg");
  svg.dispatchEvent(new d.win.WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true }) as unknown as Event);
  expect(t()).toBe("translate(0 0) scale(1.2)");
  const ev = (type: string, x: number, y: number): Event => new d.win.MouseEvent(type, { clientX: x, clientY: y, bubbles: true }) as unknown as Event;
  svg.dispatchEvent(ev("pointerdown", 10, 10));
  svg.dispatchEvent(ev("pointermove", 40, 30));
  svg.dispatchEvent(ev("pointerup", 40, 30));
  expect(t()).not.toBe("translate(0 0) scale(1.2)");
  expect(t()).toMatch(/^translate\(\d/);
  for (let i = 0; i < 30; i++) d.click(`button[data-action="zoom-in"]`);
  expect(t()).toMatch(/scale\(4\)$/);
});

test("Field view: column nodes, with edges from in columns to out columns for found hops", () => {
  const store = mount(true);
  store.update({ field: true });
  expect(d.all("g.node.column").length).toBeGreaterThan(0);
  expect(d.all("g.node.column").length).toBeLessThanOrEqual(200);
  expect(d.all("g.node.satellite").length).toBe(0);
  expect(keys("g.node.column")).toContain("column:cloud.ec2_ips.account_id");
  const route = store.state.found!.routes.find((r) => r.id === "ip_to_aws_account>aws_account_to_domain")!;
  store.update({ draft: addRoute(draftOf(store.state), "type:domain", route.hops.map(draftHopOf)) });
  expect(d.all("path.edge.in-plan").length).toBeGreaterThan(0);
  expect(d.q(`g.node[data-key="column:cloud.ec2_ips.public_ip"]`).getAttribute("class")).toContain("in-plan");
});

test("keyboard: nodes are focusable, arrows move between them and Enter selects", () => {
  const store = mount();
  const nodes = d.all("g.node.type");
  expect(nodes[0]!.getAttribute("tabindex")).toBe("0");
  nodes[0]!.focus();
  d.key(nodes[0]!, "ArrowRight");
  expect(d.doc.activeElement).toBe(nodes[1]!);
  d.key(nodes[1]!, "Enter");
  expect(store.state.node).toEqual({ kind: "type", type: nodes[1]!.getAttribute("data-key")!.replace("type:", "") });
});

test("a hostile type title is text, never markup", () => {
  d = dom();
  const store = v2Store(p);
  store.update({ xgraph: { ...p.graph, types: p.graph.types.map((t) => (t.id === "ip" ? { ...t, title: `<img src=x onerror=alert(1)>` } : t)) } });
  d.root.append(makeCanvas(d.h, d.s, store, v2Api(p), mem()));
  expect(d.root.querySelector("img")).toBeNull();
  expect(d.q(`g.node[data-key="type:ip"] title`).textContent).toContain("<img");
});

test("an empty graph says so; no node, run or follow control exists", () => {
  d = dom();
  const store = v2Store(p);
  store.update({ xgraph: null });
  d.root.append(makeCanvas(d.h, d.s, store, v2Api(p), mem()));
  expect(d.text()).toContain("graph");
  expect(d.all("g.node").length).toBe(0);
  expect(d.text()).not.toMatch(/\b(run|follow|render|take)\b/i);
});
