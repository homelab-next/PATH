// SPDX-License-Identifier: Apache-2.0
// The selected node on the right. A type: its id, title, tags, normalise rule, STIX mapping, what each source calls it, and every column that
// carries it (start and goal per column). A column: its key, type, meaning, the pivots that read and yield it, start, goal and explore as field.
import type { ExplorerColumn, ExplorerGraph, NodeRef } from "../../plan/explorer-types";
import type { Api, GoalRef } from "../api";
import { clear, keepFocus } from "../dom";
import type { H } from "../dom";
import type { S } from "../svg";
import { refKey, withRefsChanged } from "../store";
import type { Store } from "../store";

export function makeNode(h: H, _s: S, store: Store, _api: Api): HTMLElement {
  let filter = "";
  const body = h("div", { class: "node-body" });
  const el = h("section", { class: "node-panel", name: "Selected node" }, body);

  const addRef = (role: "starts" | "goals", ref: NodeRef): void => {
    const st = store.state;
    const list = st.refs[role] as GoalRef[];
    if (list.some((r) => refKey(r) === refKey(ref))) return;
    store.update(withRefsChanged(st, { refs: { ...st.refs, [role]: [...list, ref] } as never }));
  };
  const btn = (action: string, label: string, onClick: () => void): HTMLElement => h("button", { type: "button", data: { action }, on: { click: onClick } }, label);

  const typePanel = (g: ExplorerGraph, id: string): (HTMLElement | string | null)[] => {
    const t = g.types.find((x) => x.id === id);
    if (t === undefined) return [h("p", { class: "muted" }, `${id} is not in the graph.`)];
    const byKey = new Map(g.columns.map((c) => [c.key, c]));
    const cols = t.columns.map((k) => byKey.get(k)).filter((c): c is ExplorerColumn => c !== undefined);
    // each source's own name for the category, where the source states it
    const names = new Map<string, Set<string>>();
    for (const c of cols) if (c.native !== undefined) { const set = names.get(c.source) ?? new Set<string>(); set.add(c.native); names.set(c.source, set); }
    const needle = filter.trim().toLowerCase();
    const shown = cols.filter((c) => needle === "" || c.key.toLowerCase().includes(needle));
    const filterBox = h("input", { type: "text", name: "Filter columns", placeholder: "filter columns", value: filter }) as HTMLInputElement;
    filterBox.addEventListener("input", () => { filter = filterBox.value; repaint(); filterBox.focus(); });
    return [
      h("h2", null, t.id), " ", h("span", { class: "title" }, t.title),
      h("ul", { class: "tags" }, ...t.tags.map((x) => h("li", { class: "tag" }, x))),
      h("p", { class: "normalise" }, `normalise: ${t.normalise === "" ? "not stated" : t.normalise}`),
      h("p", { class: "stix" }, `STIX: ${t.stix.length === 0 ? "none" : t.stix.join(" / ")}`),
      names.size === 0 ? null : h("ul", { class: "mappings" }, ...[...names].sort(([a], [b]) => (a < b ? -1 : 1)).map(([src, set]) => h("li", null, `${src}: ${[...set].sort().join(" / ")}`))),
      h("div", { class: "buttons" }, btn("type-start", "set type as start", () => addRef("starts", { kind: "type", type: t.id })), btn("type-goal", "set type as goal", () => addRef("goals", { kind: "type", type: t.id }))),
      h("h3", null, `Columns that carry it (${cols.length})`), filterBox,
      h("ul", { class: "carriers" }, ...shown.map((c) => h("li", { class: "carrier", data: { column: c.key } },
        h("span", { class: "carrier-key" }, c.key), " ",
        btn("column-start", "start", () => addRef("starts", { kind: "column", column: c.key })), " ",
        btn("column-goal", "goal", () => addRef("goals", { kind: "column", column: c.key }))))),
    ];
  };

  const columnPanel = (g: ExplorerGraph, key: string): (HTMLElement | string | null)[] => {
    const c = g.columns.find((x) => x.key === key);
    if (c === undefined) return [h("p", { class: "muted" }, `${key} is not in the graph.`)];
    const reads = g.pivots.filter((p) => p.in_columns.includes(key)).map((p) => p.id);
    const yields = g.pivots.filter((p) => p.out_columns.includes(key)).map((p) => p.id);
    return [
      h("h2", null, c.key),
      h("p", { class: "column-type" }, `type: ${c.type ?? "none"}`),
      h("p", { class: "meaning" }, c.meaning === "" ? "No meaning is stated." : c.meaning),
      c.native === undefined ? null : h("p", { class: "native" }, `the source calls it: ${c.native}`),
      c.derived ? h("p", { class: "muted" }, `A computed column, named by ${c.via ?? "a pivot"}.`) : null,
      h("h3", null, "Read by"), h("ul", { class: "read-by" }, ...reads.map((id) => h("li", null, id))),
      h("h3", null, "Yielded by"), h("ul", { class: "yielded-by" }, ...yields.map((id) => h("li", null, id))),
      h("div", { class: "buttons" },
        btn("column-start", "start", () => addRef("starts", { kind: "column", column: key })),
        btn("column-goal", "goal", () => addRef("goals", { kind: "column", column: key })),
        btn("explore-field", "explore as field", () => { addRef("starts", { kind: "column", column: key }); store.update({ field: true }); })),
    ];
  };

  function repaint(): void {
    const st = store.state;
    keepFocus(el, () => {
      clear(body);
      if (st.xgraph === null) { body.append(h("p", { class: "muted" }, "The graph is not loaded.")); return; }
      if (st.node === null) { body.append(h("p", { class: "muted" }, "Click a node in the graph to see it here.")); return; }
      body.append(...(st.node.kind === "type" ? typePanel(st.xgraph, st.node.type) : columnPanel(st.xgraph, st.node.column)).filter((x): x is HTMLElement | string => x !== null));
    });
  }
  let last: unknown = null;
  store.subscribe(() => { if (last !== store.state.node) { last = store.state.node; filter = ""; } repaint(); });
  repaint();
  return el;
}
