// SPDX-License-Identifier: Apache-2.0
// Starts: paste values; each is recognised by type, and the person can correct the type. A value with no type is listed and not sent.
// Chips: every start with a type, with a value or without one; a type is added from the catalogue, a value typed on it, a chip removed.
import type { Api } from "../api";
import { reasonText } from "../api";
import { clear, keepFocus } from "../dom";
import type { H } from "../dom";
import type { S } from "../svg";
import { withStartsChanged } from "../store";
import type { Store, StartItem } from "../store";
import { valueKey } from "../valuegraph";
import type { ValueGraph } from "../valuegraph";

/** The most starts one request takes. */
export const MAX_STARTS = 50;
/** Past this many types, the add-a-start-type buttons sit behind a text filter, and at most this many are shown. */
export const FILTER_AFTER = 12;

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
  const chips = h("ul", { class: "chips", name: "Start chips" });
  const adds = h("div", { class: "chip-adds", name: "Add a start type" });
  const filter = h("input", { type: "text", class: "chip-filter", name: "Filter start types", placeholder: "type to narrow" }) as HTMLInputElement;
  const el = h("section", { class: "starts", name: "Starts" }, h("h2", null, "Starts"), text, note, list, chips, adds);
  let sequence = 0;
  let listed: StartItem[] | null = null;
  let chipped: unknown[] = [];

  /** Every change of the starts or start types goes through here: a real change clears the taken hops and the chosen route. */
  const change = (starts: StartItem[], startTypes = state.state.startTypes): void => {
    state.update(withStartsChanged(state.state, { starts, startTypes, values: withStarts(state.state.values, starts), route: null }));
  };
  const setStarts = (starts: StartItem[]): void => { change(starts); };
  const titleOf = (type: string): string => state.state.catalogue?.types.find((t) => t.id === type)?.title ?? type;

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

  const remove = (label: string, run: () => void): HTMLElement =>
    h("button", { type: "button", class: "chip-remove", name: `Remove ${label}`, data: { action: "remove-start" }, on: { click: run } }, "×");

  const typedChip = (s: StartItem, i: number): HTMLElement | null => {
    if (s.type === null) return null;
    const label = `${titleOf(s.type)} ${s.value}`;
    return h("li", { class: "chip chip-start" }, h("span", null, titleOf(s.type)), " ", h("code", null, s.value), " ",
      remove(label, () => { change(state.state.starts.filter((_, j) => j !== i)); }));
  };
  const typeChip = (type: string): HTMLElement => {
    const field = h("input", { type: "text", class: "chip-value", name: `A value of ${titleOf(type)}`, placeholder: "a value", data: { action: "start-value", type } }) as HTMLInputElement;
    field.addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key !== "Enter") return;
      e.preventDefault();
      const value = field.value.trim();
      if (value === "") return;
      const now = state.state.starts;
      const starts = now.some((x) => x.value === value && x.type === type) ? now : [...now, { value, type }];
      change(starts, state.state.startTypes.filter((t) => t !== type));
    });
    return h("li", { class: "chip chip-start" }, h("span", null, titleOf(type)), " ", field, " ",
      remove(titleOf(type), () => { change(state.state.starts, state.state.startTypes.filter((t) => t !== type)); }));
  };
  const addType = (type: string): void => {
    if (state.state.startTypes.includes(type)) return;
    change(state.state.starts, [...state.state.startTypes, type]);
  };

  const paintChips = (): void => {
    const s = state.state;
    const key = [s.starts, s.startTypes, s.catalogue];
    if (key.every((k, i) => k === chipped[i])) return;
    chipped = key;
    clear(chips);
    chips.append(...s.starts.map(typedChip).filter((c): c is HTMLElement => c !== null), ...s.startTypes.map(typeChip));
    paintAdds();
  };
  /** The per-type buttons; past FILTER_AFTER types, behind a text filter that keeps its text across repaints. */
  const paintAdds = (): void => {
    clear(adds);
    const types = state.state.catalogue?.types ?? [];
    if (types.length === 0) return;
    adds.append(h("span", { class: "muted" }, "Add a start type: "));
    const button = (t: { id: string; title: string }): HTMLElement =>
      h("button", { type: "button", class: "chip-add", data: { action: "add-start-type", type: t.id }, on: { click: () => { addType(t.id); } } }, t.title);
    if (types.length <= FILTER_AFTER) { adds.append(...types.map(button)); return; }
    const words = filter.value.trim().toLowerCase();
    const matching = types.filter((t) => words === "" || t.title.toLowerCase().includes(words) || t.id.toLowerCase().includes(words));
    const shown = matching.slice(0, FILTER_AFTER);
    adds.append(filter, ...shown.map(button));
    if (matching.length === 0) adds.append(h("span", { class: "muted chip-more" }, "No type matches."));
    else if (matching.length > shown.length) adds.append(h("span", { class: "muted chip-more" }, `${matching.length - shown.length} more: type to narrow`));
  };
  filter.addEventListener("input", () => { keepFocus(el, paintAdds); });

  const paint = (): void => {
    keepFocus(el, () => {
      paintChips();
      if (listed === state.state.starts) return;
      listed = state.state.starts;
      clear(list); list.append(...state.state.starts.map(item));
    });
  };
  state.subscribe(paint);
  paint();
  return el;
}
