// SPDX-License-Identifier: Apache-2.0
// The set-up column: the filters, find a node, describe your situation (Suggest paths), the starts and goals (each a category or one real
// source.table.column, mixed), the four buttons. It plans through POST /v1/explore and never runs anything.
import type { ExplorerGraph, ExploreFilters } from "../../plan/explorer-types";
import { COST_CLASSES, GRADES } from "../../plan/explorer-types";
import { suggestOffline } from "../../plan/suggest";
import { ApiError, reasonText } from "../api";
import type { Api, GoalRef } from "../api";
import { clear, keepFocus } from "../dom";
import type { H } from "../dom";
import type { S } from "../svg";
import { exploreRequestOf, refKey, refLabel, withRefsChanged } from "../store";
import type { Store } from "../store";

/** The longest situation text (the service's MAX_QUESTION; src/web imports no value from the planner's goals). */
const MAX_QUESTION = 2000;
type Role = "starts" | "goals";

/** The value of a chooser option for a ref. */
const valueOf = (r: GoalRef): string => refKey(r);
function refOf(v: string): GoalRef | null {
  if (v.startsWith("type:")) return { kind: "type", type: v.slice(5) };
  if (v.startsWith("column:")) return { kind: "column", column: v.slice(7) };
  if (v.startsWith("inventory:")) return { kind: "inventory", inventory: v.slice(10) };
  return null;
}

/** The columns in the order the chooser lists them: grouped under their category (type id order), then the columns with no type; keys in code order. */
function columnsByCategory(g: ExplorerGraph): string[] {
  const rank = new Map(g.types.map((t, i) => [t.id, i]));
  const key = (t: string | null): number => (t === null ? Infinity : rank.get(t) ?? Infinity);
  return [...g.columns].sort((a, b) => key(a.type) - key(b.type) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map((c) => c.key);
}

export function makeSetup(h: H, _s: S, store: Store, api: Api): HTMLElement {
  let seq = 0;
  let needle = "";
  const pending: Record<Role, number> = { starts: 0, goals: 0 };
  let columnOrder: { graph: ExplorerGraph | null; keys: string[] } = { graph: null, keys: [] };

  // filters
  const costSel = h("select", { name: "Cost ceiling" }, ...COST_CLASSES.map((c) => h("option", { value: c }, c))) as HTMLSelectElement;
  const gradeSel = h("select", { name: "Weakest link allowed" }, ...GRADES.map((g) => h("option", { value: g }, g))) as HTMLSelectElement;
  const setFilters = (): void => {
    const filters: Required<ExploreFilters> = { max_cost: costSel.value as Required<ExploreFilters>["max_cost"], min_evidence: gradeSel.value as Required<ExploreFilters>["min_evidence"] };
    store.update(withRefsChanged(store.state, { filters }));
  };
  costSel.addEventListener("change", setFilters);
  gradeSel.addEventListener("change", setFilters);

  // find a node, the situation
  const findBox = h("input", { type: "text", name: "Find a node", placeholder: "type to highlight" }) as HTMLInputElement;
  findBox.addEventListener("input", () => store.update({ find: findBox.value }));
  const situation = h("textarea", { name: "Describe your situation" }) as HTMLTextAreaElement;
  situation.addEventListener("input", () => {
    if (situation.value.length > MAX_QUESTION) situation.value = situation.value.slice(0, MAX_QUESTION);
    store.update({ situation: situation.value });
  });
  const suggestNote = h("p", { class: "suggest-note muted" });

  async function suggest(): Promise<void> {
    const st = store.state;
    const text = situation.value.slice(0, MAX_QUESTION);
    if (text.trim() === "") { store.update({ suggestNote: "Describe your situation first." }); return; }
    if (st.health?.goals_enabled === true) {
      const startTypes = st.refs.starts.filter((r) => r.kind === "type").map((r) => (r.kind === "type" ? r.type : ""));
      try {
        const answer = await api.planGoals({ question: text, starts: [], start_types: startTypes });
        if (!answer.ok) { store.update({ suggestNote: answer.reasons.join("; ") }); return; }
        const pr = answer.proposal;
        const starts: GoalRef[] = [...store.state.refs.starts];
        const addStart = (t: string): void => { if (!starts.some((r) => r.kind === "type" && r.type === t)) starts.push({ kind: "type", type: t }); };
        for (const t of pr.start_types) addStart(t.type);
        for (const v of pr.starts) addStart(v.type);
        const goals: GoalRef[] = store.state.refs.goals.filter((r) => r.kind === "column");
        for (const g of pr.goals) {
          const r: GoalRef | null = g.goal.kind === "type" ? { kind: "type", type: g.goal.type } : g.goal.kind === "inventory" ? { kind: "inventory", inventory: g.goal.inventory } : null;
          if (r !== null && !goals.some((x) => refKey(x) === refKey(r))) goals.push(r);
        }
        store.update({ ...withRefsChanged(store.state, { refs: { starts: starts as never, goals } }), suggestNote: `asked the configured model (${pr.model}); its answer was checked against the catalogue` });
      } catch (err) {
        store.update({ suggestNote: reasonText(err) });
      }
      return;
    }
    if (st.xgraph === null) { store.update({ suggestNote: "The graph is not loaded." }); return; }
    const r = suggestOffline(st.xgraph, text);
    const refs = r.starts.length + r.goals.length === 0 ? st.refs : { starts: r.starts.map((type) => ({ kind: "type" as const, type })), goals: r.goals.map((type) => ({ kind: "type" as const, type })) };
    store.update({ ...withRefsChanged(st, { refs }), suggestNote: r.note });
  }

  // starts and goals
  const search = h("input", { type: "text", name: "Search fields", placeholder: "search types and source.table.column" }) as HTMLInputElement;
  search.addEventListener("input", () => { needle = search.value.trim().toLowerCase(); rebuildRows(true); });
  const startRows = h("div", { class: "ref-rows starts" });
  const goalRows = h("div", { class: "ref-rows goals" });
  const summary = h("p", { class: "path-summary" });

  // the options are built once per catalogue (and search text) and cloned into each row: a "Types" group, then one group per category
  // holding that category's real source.table.column fields, then the untyped columns, then (for goals) the inventories
  const built = new Map<string, DocumentFragment>();
  let builtFor: unknown[] = [];
  const optionsFor = (role: Role, keep: string): DocumentFragment => {
    const st = store.state;
    const g = st.xgraph;
    if (builtFor[0] !== g || builtFor[1] !== st.catalogue || builtFor[2] !== needle) { built.clear(); builtFor = [g, st.catalogue, needle]; }
    const hit = (text: string): boolean => needle === "" || text.toLowerCase().includes(needle);
    const id = role;
    let frag = built.get(id);
    if (frag === undefined) {
      frag = el.ownerDocument.createDocumentFragment();
      const types = (g?.types ?? []).filter((t) => hit(t.id) || hit(t.title));
      frag.append(h("optgroup", { label: "Types" }, ...types.map((t) => h("option", { value: `type:${t.id}`, title: `${t.title}; ${t.columns.length} column(s)` }, t.id))));
      const byType = new Map<string | null, string[]>();
      for (const k of columnOrder.keys) {
        const t = g?.columns.find((c) => c.key === k)?.type ?? null;
        if (hit(k)) byType.set(t, [...(byType.get(t) ?? []), k]);
      }
      for (const t of g?.types ?? []) {
        const ks = byType.get(t.id);
        if (ks !== undefined) frag.append(h("optgroup", { label: t.id }, ...ks.map((k) => h("option", { value: `column:${k}` }, k))));
      }
      const rest = byType.get(null);
      if (rest !== undefined) frag.append(h("optgroup", { label: "Other columns" }, ...rest.map((k) => h("option", { value: `column:${k}` }, k))));
      const invs = role === "goals" ? (st.catalogue?.inventories ?? []).filter((i) => hit(i.id)) : [];
      if (invs.length > 0) frag.append(h("optgroup", { label: "Inventories" }, ...invs.map((i) => h("option", { value: `inventory:${i.id}`, title: i.title }, `inventory ${i.id}`))));
      built.set(id, frag);
    }
    const out = frag.cloneNode(true) as DocumentFragment;
    // the row's own value stays choosable even when the search hides it
    if (keep !== "" && ![...out.querySelectorAll("option")].some((o) => o.getAttribute("value") === keep)) {
      const r = refOf(keep);
      if (r !== null) out.append(h("optgroup", { label: "Current" }, h("option", { value: keep }, r.kind === "type" ? r.type : r.kind === "column" ? r.column : `inventory ${r.inventory}`)));
    }
    return out;
  };
  const chooser = (role: Role, current: GoalRef | null): HTMLElement => {
    const keep = current === null ? "" : valueOf(current);
    const select = h("select", { name: role === "starts" ? "Start" : "Goal" }, current === null ? h("option", { value: "" }, "choose…") : null) as HTMLSelectElement;
    select.append(optionsFor(role, keep));
    select.value = keep;
    select.addEventListener("change", () => choose(role, current, select.value));
    return h("div", { class: "ref-row", data: { role } }, select, h("button", { type: "button", class: "remove", data: { action: "remove" }, name: "Remove", on: { click: () => remove(role, current) } }, "×"));
  };
  function choose(role: Role, current: GoalRef | null, value: string): void {
    const next = refOf(value);
    const list = [...store.state.refs[role]] as GoalRef[];
    if (next === null || (role === "starts" && next.kind === "inventory")) return;
    if (list.some((r) => refKey(r) === refKey(next))) { rebuildRows(true); return; }
    if (current === null) { pending[role] = Math.max(0, pending[role] - 1); list.push(next); } else list[list.findIndex((r) => refKey(r) === refKey(current))] = next;
    store.update(withRefsChanged(store.state, { refs: { ...store.state.refs, [role]: list } as never }));
  }
  function remove(role: Role, current: GoalRef | null): void {
    if (current === null) { pending[role] = Math.max(0, pending[role] - 1); rebuildRows(true); return; }
    const list = (store.state.refs[role] as GoalRef[]).filter((r) => refKey(r) !== refKey(current));
    store.update(withRefsChanged(store.state, { refs: { ...store.state.refs, [role]: list } as never }));
  }

  let rowsSig = "";
  function rebuildRows(force: boolean): void {
    const st = store.state;
    if (st.xgraph !== columnOrder.graph) columnOrder = { graph: st.xgraph, keys: st.xgraph === null ? [] : columnsByCategory(st.xgraph) };
    const sig = JSON.stringify([st.refs, pending, needle, st.xgraph === null, st.catalogue?.inventories.length ?? 0]);
    if (!force && sig === rowsSig) return;
    rowsSig = sig;
    keepFocus(el, () => {
      for (const [role, box] of [["starts", startRows], ["goals", goalRows]] as const) {
        clear(box);
        for (const r of st.refs[role] as GoalRef[]) box.append(chooser(role, r));
        for (let i = 0; i < pending[role]; i++) box.append(chooser(role, null));
      }
    });
  }

  // paths
  async function ask(): Promise<boolean> {
    const st = store.state;
    if (st.refs.starts.length === 0 || st.refs.goals.length === 0) {
      store.update({ foundError: "Add at least one start and at least one goal, then Find paths." });
      return false;
    }
    const mine = ++seq;
    try {
      const found = await api.exploreV2(exploreRequestOf(st));
      if (mine !== seq) return false;
      store.update({ found, foundError: null, stale: false });
      return true;
    } catch (err) {
      if (mine !== seq) return false;
      store.update({ foundError: err instanceof ApiError || err instanceof Error ? reasonText(err) : String(err) });
      return false;
    }
  }
  async function update(): Promise<void> {
    if (!(await ask())) return;
    const st = store.state;
    const g = st.xgraph;
    if (g === null) return;
    const costOk = (c: string): boolean => COST_CLASSES.indexOf(c as never) <= COST_CLASSES.indexOf(st.filters.max_cost);
    const allowed = new Set(g.pivots.filter((p) => costOk(p.cost_class) && GRADES.indexOf(p.evidence) <= GRADES.indexOf(st.filters.min_evidence) && (p.confirmed || st.filters.min_evidence === "weak")).map((p) => p.id));
    const dropped = st.draft.picks.filter((p) => p.hops.some((x) => !allowed.has(x.pivot)));
    const ids = [...new Set(dropped.flatMap((p) => p.hops.filter((x) => !allowed.has(x.pivot)).map((x) => x.pivot)))];
    if (dropped.length > 0) {
      store.update({ draft: { ...st.draft, picks: st.draft.picks.filter((p) => !dropped.includes(p)) }, planNote: `${dropped.length} pick(s) dropped: ${ids.join(", ")}` });
    } else store.update({ planNote: null });
  }
  function clearAll(): void {
    seq++;
    pending.starts = 0; pending.goals = 0;
    store.update({ refs: { starts: [], goals: [] }, found: null, foundError: null, stale: false, draft: { starts: [], goals: [], picks: [] }, planNote: null, node: null });
  }

  const button = (action: string, label: string, onClick: () => void): HTMLElement => h("button", { type: "button", data: { action }, on: { click: onClick } }, label);
  const fieldButton = h("button", { type: "button", data: { action: "field" }, aria: { pressed: "false" }, on: { click: () => store.update({ field: !store.state.field }) } }, "Field view");
  const fieldSlot = h("span", { class: "field-slot" }, fieldButton);
  const errorNote = h("p", { class: "error", hidden: true });
  const planNote = h("p", { class: "plan-note muted" });
  const el = h("section", { class: "setup-form", name: "Set up" },
    h("h2", null, "Set up"),
    h("label", null, "cost ceiling", costSel),
    h("label", null, "weakest link allowed", gradeSel),
    h("h3", null, "Find a node"), findBox,
    h("h3", null, "Describe your situation"), situation,
    button("suggest", "Suggest paths", () => { void suggest(); }), suggestNote,
    h("h3", null, "Find a path"), search,
    h("h3", null, "starts"), startRows, button("add-start", "+ add start", () => { pending.starts++; rebuildRows(true); }),
    h("h3", null, "goals"), goalRows, button("add-goal", "+ add goal", () => { pending.goals++; rebuildRows(true); }),
    summary,
    h("div", { class: "buttons" }, button("find", "Find paths", () => { void ask(); }), fieldSlot, button("update", "Update plan", () => { void update(); }), button("clear", "Clear", clearAll)),
    h("p", { class: "muted" }, "Field view draws the actual columns. Start from a specific column: choose one in the Columns group, or click a node and use the start button on one of its columns."),
    errorNote, planNote);

  const repaint = (): void => {
    const st = store.state;
    if (costSel.value !== st.filters.max_cost) costSel.value = st.filters.max_cost;
    if (gradeSel.value !== st.filters.min_evidence) gradeSel.value = st.filters.min_evidence;
    if (findBox.value !== st.find) findBox.value = st.find;
    if (situation.value !== st.situation) situation.value = st.situation;
    suggestNote.textContent = st.suggestNote ?? "";
    summary.textContent = `start(s): ${st.refs.starts.map(refLabel).join(" | ")} · goal(s): ${st.refs.goals.map(refLabel).join(" | ")}`;
    planNote.textContent = st.planNote ?? "";
    errorNote.textContent = st.foundError ?? "";
    errorNote.hidden = st.foundError === null;
    keepFocus(el, () => { fieldSlot.replaceChildren(h("button", { type: "button", data: { action: "field" }, aria: { pressed: String(st.field) }, on: { click: () => store.update({ field: !store.state.field }) } }, "Field view")); });
    rebuildRows(false);
  };
  store.subscribe(repaint);
  repaint();
  return el;
}
