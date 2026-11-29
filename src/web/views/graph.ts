// SPDX-License-Identifier: Apache-2.0
// The graph: two tabs, Types (the catalogue) and Values (what the person has met), each laid out by layoutGraph and drawn with the SVG builder.
import type { Api } from "../api";
import { clear, keepFocus } from "../dom";
import type { H } from "../dom";
import { layoutGraph } from "../graphlayout";
import type { GraphLayout, LayoutModel, PlacedNode } from "../graphlayout";
import type { S } from "../svg";
import { exploreStarts } from "../store";
import type { Store } from "../store";
import { reachGraph } from "../typegraph";
import type { ReachGraph } from "../typegraph";
import type { ValueGraph } from "../valuegraph";

const COLOURS = 8;
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function makeGraph(h: H, s: S, state: Store, _api: Api): HTMLElement {
  let layout: GraphLayout | null = null;
  let cursor: string | null = null;

  const tab = (id: "types" | "values", label: string): HTMLElement => h("button", {
    type: "button", class: "tab", data: { tab: id }, aria: { pressed: String(state.state.tab === id) },
    on: { click: () => { if (state.state.tab !== id) state.update({ tab: id, selected: null }); } },
  }, label);
  const tabs = h("div", { class: "tabs", role: "group", name: "Graph view" });
  const count = h("span", { class: "graph-count" });
  const scroll = h("div", { class: "graph-scroll" });
  const empty = h("p", { class: "muted" }, "Nothing to draw yet.");
  const unreachedText = h("summary", null);
  const unreachedList = h("ul", { class: "graph-unreached-list" });
  const unreached = h("details", { class: "graph-unreached", hidden: true }, unreachedText, unreachedList);
  const side = h("aside", { class: "graph-side" });
  const el = h("section", { class: "graph", name: "Graph" },
    h("div", { class: "tabs-row" }, tabs, count), empty, h("div", { class: "graph-body" }, scroll, side), unreached);

  const typeTitle = (id: string): string => state.state.catalogue?.types.find((t) => t.id === id)?.title ?? id;
  const pivotTitle = (id: string): string => state.state.catalogue?.pivots.find((p) => p.id === id)?.title ?? id;

  const select = (key: string): void => { cursor = key; state.update({ selected: key }); };
  const focusNode = (key: string): void => {
    for (const n of el.querySelectorAll("g.node")) if (n.getAttribute("data-key") === key) (n as unknown as HTMLElement).focus();
  };
  const onKey = (e: Event): void => {
    const ev = e as KeyboardEvent;
    const at = (ev.target as Element).closest?.("g.node")?.getAttribute("data-key");
    if (at === null || at === undefined || layout === null) return;
    const order = layout.nodes.map((n) => n.key);
    const i = order.indexOf(at);
    const go = (to: number): void => { ev.preventDefault(); cursor = order[Math.max(0, Math.min(order.length - 1, to))]!; paint(); focusNode(cursor); };
    switch (ev.key) {
      case "ArrowRight": case "ArrowDown": go(i + 1); break;
      case "ArrowLeft": case "ArrowUp": go(i - 1); break;
      case "Home": go(0); break;
      case "End": go(order.length - 1); break;
      case "Enter": case " ": ev.preventDefault(); select(at); break;
    }
  };

  const draw = (lay: GraphLayout, model: LayoutModel, extra: { goals: ReadonlySet<string>; onRoute: ReadonlySet<string>; also: ReadonlySet<string>; reached: ReadonlySet<string>; label: (key: string) => string; edgeTitle: (key: string) => string }): SVGElement => {
    const first = lay.nodes.some((p) => p.key === cursor) ? cursor : lay.nodes[0]?.key ?? null;
    const selected = state.state.selected;
    const types = [...new Set(model.nodes.map((n) => n.type))].sort();
    const byKey = new Map(model.nodes.map((n) => [n.key, n]));
    const edges = lay.edges.map((pe) => {
      const end = pe.points[pe.points.length - 1]!;
      const classes = ["edge", extra.also.has(pe.key) ? "also" : "", extra.onRoute.has(pe.key) ? "on-route" : "", selected !== null && (pe.from === selected || pe.to === selected) ? "selected" : ""].filter((c) => c !== "").join(" ");
      return s("g", { class: classes },
        s("title", null, extra.edgeTitle(pe.key)), s("path", { points: pe.points }), s("circle", { class: "edge-end", cx: end[0], cy: end[1], r: 3 }));
    });
    const nodes = lay.nodes.map((p: PlacedNode) => {
      const n = byKey.get(p.key)!;
      const classes = ["node", `t${types.indexOf(n.type) % COLOURS}`, n.starting ? "starting" : "", extra.reached.has(p.key) ? "reached" : "", extra.goals.has(p.key) ? "goal" : "", p.key === selected ? "selected" : ""].filter((c) => c !== "").join(" ");
      const label = [extra.label(p.key), n.starting ? "starting" : null, extra.reached.has(p.key) && !n.starting ? "reached" : null, extra.goals.has(p.key) ? "a goal" : null, p.more > 0 ? `${p.more} more linked not drawn` : null].filter((x) => x !== null).join(", ");
      return s("g", { class: classes, translate: [p.x, p.y], role: "button", tabindex: p.key === first ? 0 : -1, name: label, data: { key: p.key }, aria: { pressed: String(p.key === selected) }, on: { click: () => select(p.key) } },
        s("title", null, label),
        s("rect", { width: 180, height: 26, rx: 6 }),
        s("text", { class: "node-type", x: 8, y: 10 }, typeTitle(n.type)),
        s("text", { class: "node-value", x: 8, y: 21 }, p.label),
        p.more > 0 ? s("text", { class: "more", x: 172, y: 9, anchor: "end" }, `+${p.more}`) : null);
    });
    return s("svg", { class: "graph-svg", role: "group", name: "The graph", width: lay.width, height: lay.height, viewBox: [0, 0, lay.width, lay.height], on: { keydown: onKey } }, edges, nodes);
  };

  const typeSide = (g: ReachGraph): void => {
    const c = state.state.catalogue;
    const sel = state.state.selected;
    const node = g.nodes.find((n) => n.key === sel);
    if (node === undefined || c === null) { side.append(h("p", { class: "muted" }, "Select a type to see the lookups that take it.")); return; }
    const own = c.pivots.filter((p) => p.from === node.key);
    side.append(h("h3", null, node.value), own.length === 0 ? h("p", { class: "muted" }, "No lookup takes this type.") : h("ul", null,
      own.map((p) => h("li", null, h("span", { class: "strong" }, p.title), ` → ${typeTitle(p.to)}`, p.free ? "" : ` · ${p.weight} ${p.unit}`))));
  };

  const paint = (): void => {
    const st = state.state;
    keepFocus(el, () => {
      clear(tabs);
      tabs.append(tab("types", "Types"), tab("values", "Values"));
      clear(scroll); clear(side); clear(unreachedList);
      if (st.catalogue === null) return;
      let model: LayoutModel;
      let extra: Parameters<typeof draw>[2];
      let tg: ReachGraph | null = null;
      if (st.tab === "types") {
        // the chosen explore route; the old planner's route only when no explore route is chosen
        const old = st.route === null ? null : st.plan?.goals.find((g) => g.key === st.route!.goal)?.routes[st.route.index] ?? null;
        const route = st.chosen !== null ? st.explore?.routes.find((r) => r.id === st.chosen) ?? null : old;
        tg = reachGraph(st.catalogue, exploreStarts(st), st.goals, route, st.explore?.reached ?? []);
        const edges = new Map(tg.edges.map((e) => [e.key, e]));
        model = tg;
        extra = {
          goals: new Set(tg.goals), onRoute: new Set(tg.onRoute), also: new Set(tg.edges.filter((e) => e.also).map((e) => e.key)),
          reached: new Set(tg.nodes.filter((n) => n.reached).map((n) => n.key)), label: (k) => typeTitle(k),
          edgeTitle: (k) => (edges.get(k)?.pivots ?? []).map(pivotTitle).join(", ") + (edges.get(k)?.also === true ? " (on the same row)" : ""),
        };
      } else {
        const vg: ValueGraph = st.values;
        const edges = new Map(vg.edges.map((e) => [e.key, e]));
        const nodes = new Map(vg.nodes.map((n) => [n.key, n]));
        model = vg;
        extra = {
          goals: new Set(), onRoute: new Set(), also: new Set(), reached: new Set(),
          label: (k) => `${typeTitle(nodes.get(k)?.type ?? "")} ${nodes.get(k)?.value ?? ""}`,
          edgeTitle: (k) => [...new Set((edges.get(k)?.via ?? []).map((v) => pivotTitle(v.pivot)))].join(", "),
        };
      }
      layout = layoutGraph(model, { dir: "wide", types: null, focus: null });
      empty.hidden = layout.nodes.length > 0;
      count.textContent = `Showing ${layout.shown} of ${layout.of}`;
      if (layout.nodes.length > 0) scroll.append(draw(layout, model, extra));
      if (tg !== null) typeSide(tg);
      else side.append(h("p", { class: "muted" }, "Select a value to pivot from it."));
      const byKey = new Map(model.nodes.map((n) => [n.key, n]));
      const far = layout.unreached.map((k) => byKey.get(k)!);
      unreached.hidden = far.length === 0;
      unreachedText.textContent = `${plural(far.length, "more value is", "more values are")} not drawn`;
      for (const n of far) {
        unreachedList.append(h("li", null, h("button", { type: "button", class: "link", data: { action: "pick", key: n.key }, title: `Select ${n.value}`, on: { click: () => select(n.key) } },
          `${typeTitle(n.type)} ${n.value}`)));
      }
    }, () => { if (cursor !== null) focusNode(cursor); });
  };

  let seen: unknown[] = [];
  const changed = (): void => {
    const st = state.state;
    const reads = [st.catalogue, st.starts, st.startTypes, st.goals, st.route, st.plan, st.explore, st.chosen, st.tab, st.values, st.selected];
    if (reads.length === seen.length && reads.every((r, i) => r === seen[i])) return;
    seen = reads;
    paint();
  };
  state.subscribe(changed);
  changed();
  return el;
}
