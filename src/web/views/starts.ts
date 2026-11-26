// SPDX-License-Identifier: Apache-2.0
// Starts: paste values; each is recognised by type, and the person can correct the type. A value with no type is listed and not sent.
import type { Api } from "../api";
import { reasonText } from "../api";
import { clear, keepFocus } from "../dom";
import type { H } from "../dom";
import type { S } from "../svg";
import type { Store, StartItem } from "../store";
import { valueKey } from "../valuegraph";
import type { ValueGraph } from "../valuegraph";

/** The most starts one request takes. */
export const MAX_STARTS = 50;

/** The graph with a node for each typed start it does not hold yet; nothing it holds is dropped. */
export function withStarts(graph: ValueGraph, starts: StartItem[]): ValueGraph {
  const have = new Set(graph.nodes.map((n) => n.key));
  const added = starts.filter((s): s is { value: string; type: string } => s.type !== null && !have.has(valueKey(s.type, s.value)))
    .map((s) => ({ key: valueKey(s.type, s.value), type: s.type, value: s.value, starting: true, queries: [] as string[] }));
  return added.length === 0 ? graph : { ...graph, nodes: [...graph.nodes, ...added] };
}

export function makeStarts(h: H, _s: S, state: Store, api: Api): HTMLElement {
  const text = h("textarea", { class: "starts-text", name: "Starting values, one a line", placeholder: "One value a line" }) as HTMLTextAreaElement;
  const note = h("p", { class: "muted" });
  const list = h("ul", { class: "starts-list" });
  const el = h("section", { class: "starts", name: "Starts" }, h("h2", null, "Starts"), text, note, list);
  let sequence = 0;
  let listed: StartItem[] | null = null;

  const setStarts = (starts: StartItem[]): void => {
    state.update({ starts, values: withStarts(state.state.values, starts), route: null });
  };

  const recognise = async (): Promise<void> => {
    const all = [...new Set(text.value.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== ""))];
    const values = all.slice(0, MAX_STARTS);
    note.textContent = all.length > values.length ? `Only the first ${MAX_STARTS} values are used.` : "";
    const mine = ++sequence;
    if (values.length === 0) { setStarts([]); return; }
    try {
      const found = await api.recognise(values);
      if (mine !== sequence) return;
      const typeOf = new Map(found.map((f) => [f.value, f.type]));
      setStarts(values.map((value) => ({ value, type: typeOf.get(value) ?? null })));
    } catch (err) {
      if (mine === sequence) note.textContent = reasonText(err);
    }
  };
  text.addEventListener("change", () => { void recognise(); });

  const item = (s: StartItem, i: number): HTMLElement => {
    const select = h("select", { name: `Type of ${s.value}`, on: { change: (e) => {
      const v = (e.target as HTMLSelectElement).value;
      setStarts(state.state.starts.map((x, j) => (j === i ? { ...x, type: v === "" ? null : v } : x)));
    } } }, h("option", { value: "" }, "no type"), (state.state.catalogue?.types ?? []).map((t) => h("option", { value: t.id }, t.title))) as HTMLSelectElement;
    select.value = s.type ?? "";
    return h("li", { class: s.type === null ? "untyped" : "typed" }, h("code", null, s.value), " ", select, s.type === null ? h("span", { class: "muted" }, " not sent") : null);
  };

  const paint = (): void => {
    if (listed === state.state.starts) return;
    listed = state.state.starts;
    keepFocus(el, () => { clear(list); list.append(...state.state.starts.map(item)); });
  };
  state.subscribe(paint);
  paint();
  return el;
}
