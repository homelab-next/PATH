// SPDX-License-Identifier: Apache-2.0
// Goals: pick types and inventories; or ask a question and review what a model proposes. Nothing is added until the person accepts it.
// Chips: one per goal, removed by hand; the model's start types are accepted one by one; what the catalogue check dropped is shown with why.
import type { Goal } from "../../plan/search";
import type { Api } from "../api";
import { reasonText } from "../api";
import { clear, keepFocus } from "../dom";
import type { H } from "../dom";
import type { S } from "../svg";
import { typedStarts, withStartsChanged } from "../store";
import type { Store } from "../store";
import { withStarts } from "./starts";

const same = (a: Goal, b: Goal): boolean => (a.kind === "type" ? b.kind === "type" && a.type === b.type : b.kind === "inventory" && a.inventory === b.inventory);

export function goalLabel(state: Store, g: Goal | { kind: "column"; column: string }): string {
  const c = state.state.catalogue;
  if (g.kind === "column") return `the column ${g.column}`;
  return g.kind === "type" ? `a ${c?.types.find((t) => t.id === g.type)?.title ?? g.type}` : `the inventory ${c?.inventories.find((i) => i.id === g.inventory)?.title ?? g.inventory}`;
}

export function makeGoals(h: H, _s: S, state: Store, api: Api): HTMLElement {
  const picks = h("fieldset", { class: "goal-picks" }, h("legend", null, "Reach"));
  const chips = h("ul", { class: "chips", name: "Goal chips" });
  const el = h("section", { class: "goals", name: "Goals" }, h("h2", null, "Goals"), picks, chips);
  const proposed = h("div", { class: "proposal" });
  const note = h("p", { class: "muted" });
  let accepted = new Set<string>();
  let shown: unknown = null;

  const has = (g: Goal): boolean => state.state.goals.some((x) => same(x, g));
  const toggle = (g: Goal, on: boolean): void => {
    const goals = on ? (has(g) ? state.state.goals : [...state.state.goals, g]) : state.state.goals.filter((x) => !same(x, g));
    state.update(withStartsChanged(state.state, { goals, route: null }));
  };
  const boxes: { goal: Goal; input: HTMLInputElement }[] = [];
  const box = (g: Goal, label: string): HTMLElement => {
    const input = h("input", { type: "checkbox", checked: has(g), name: label, on: { change: (e) => toggle(g, (e.target as HTMLInputElement).checked) } }) as HTMLInputElement;
    boxes.push({ goal: g, input });
    return h("label", { class: "pick" }, input, ` ${label}`);
  };

  if (state.state.health?.goals_enabled === true) {
    const question = h("textarea", { class: "question", name: "A question in words", placeholder: "A question in words" }) as HTMLTextAreaElement;
    const ask = h("button", { type: "button", class: "ask" }, "Ask");
    ask.addEventListener("click", () => {
      const q = question.value.trim();
      if (q === "") { note.textContent = "Type a question first."; return; }
      note.textContent = "Asking the model…";
      api.planGoals({ question: q, starts: typedStarts(state.state), start_types: state.state.startTypes }).then((a) => {
        note.textContent = a.ok ? "" : a.reasons.join("; ");
        if (a.ok) { accepted = new Set(); state.update({ proposal: a.proposal }); }
      }, (err: unknown) => { note.textContent = reasonText(err); });
    });
    el.append(question, ask);
  }
  el.append(note, proposed);

  const paintPicks = (): void => {
    const c = state.state.catalogue;
    if (c === null) return;
    clear(picks);
    boxes.length = 0;
    picks.append(h("legend", null, "Reach"),
      ...c.types.map((t) => box({ kind: "type", type: t.id }, `a ${t.title}`)),
      ...c.inventories.map((i) => box({ kind: "inventory", inventory: i.id }, `the inventory ${i.title}`)));
  };

  const paintProposal = (): void => {
    const p = state.state.proposal;
    clear(proposed);
    if (p === null) return;
    const dropped = new Set(p.dropped.filter((x) => x.kind === "goal").map((x) => x.id));
    const typeTitle = (type: string): string => state.state.catalogue?.types.find((t) => t.id === type)?.title ?? type;
    const droppedLabel = (kind: "start" | "goal", id: string): string => {
      if (kind === "start") return `start type ${typeTitle(id)}`;
      const g = p.goals.find((x) => x.key === id);
      return g === undefined ? `goal ${id}` : `goal ${goalLabel(state, g.goal)}`;
    };
    const accept = (key: string, run: () => void): HTMLElement => accepted.has(key)
      ? h("span", { class: "tag tag-done" }, "accepted")
      : h("button", { type: "button", data: { action: "accept" }, on: { click: () => { accepted.add(key); run(); paintProposal(); } } }, "Accept");
    proposed.append(
      h("h3", null, "Proposed by a model"),
      h("ul", null,
        p.goals.map((g) => h("li", { class: "proposed" },
          h("span", { class: "tag proposed" }, "proposed by a model"), ` ${goalLabel(state, g.goal)}: `, g.why, " ",
          // only what the catalogue check refused is dropped; a goal with no route keeps its Accept (the person overrules), its reason beside it
          dropped.has(g.key) ? h("span", { class: "tag" }, "dropped") : accept(`goal:${g.key}`, () => toggle(g.goal, true)),
          dropped.has(g.key) || g.reachable || typeof g.reason !== "string" ? null : h("span", { class: "reason muted" }, ` ${g.reason}`))),
        p.starts.map((s) => h("li", { class: "proposed" },
          h("span", { class: "tag proposed" }, "proposed by a model"), ` start ${s.value} as ${state.state.catalogue?.types.find((t) => t.id === s.type)?.title ?? s.type}: `, s.why, " ",
          accept(`start:${s.type}:${s.value}`, () => {
            if (state.state.starts.some((x) => x.value === s.value)) return;
            const starts = [...state.state.starts, { value: s.value, type: s.type }];
            state.update(withStartsChanged(state.state, { starts, values: withStarts(state.state.values, starts), route: null }));
          }))),
        p.start_types.map((t) => h("li", { class: "proposed" },
          h("span", { class: "tag proposed" }, "proposed by a model"), ` start type ${typeTitle(t.type)}: `, t.why, " ",
          accept(`type:${t.type}`, () => {
            if (state.state.startTypes.includes(t.type)) return;
            state.update(withStartsChanged(state.state, { startTypes: [...state.state.startTypes, t.type] }));
          })))));
    if (p.dropped.length > 0) {
      proposed.append(h("h3", null, "Dropped by the catalogue check"),
        h("ul", { class: "dropped" }, p.dropped.map((x) => h("li", null, droppedLabel(x.kind, x.id), ": ", x.reason))));
    }
    if (p.note !== "") proposed.append(h("p", { class: "muted" }, p.note));
  };

  const paintChips = (): void => {
    clear(chips);
    chips.append(...state.state.goals.map((g) => {
      const label = goalLabel(state, g);
      return h("li", { class: "chip chip-goal" }, h("span", null, label), " ",
        h("button", { type: "button", class: "chip-remove", name: `Remove ${label}`, data: { action: "remove-goal" }, on: { click: () => toggle(g, false) } }, "×"));
    }));
  };

  const paint = (): void => {
    const s = state.state;
    if (shown === s.proposal && picksFor === s.catalogue && goalsFor === s.goals) return;
    keepFocus(el, () => {
      if (picksFor !== s.catalogue) paintPicks();
      if (picksFor !== s.catalogue || goalsFor !== s.goals) paintChips();
      for (const b of boxes) b.input.checked = has(b.goal);
      if (shown !== s.proposal) paintProposal();
    });
    shown = s.proposal; picksFor = s.catalogue; goalsFor = s.goals;
  };
  let picksFor: unknown = null;
  let goalsFor: unknown = null;
  state.subscribe(paint);
  paint();
  return el;
}
