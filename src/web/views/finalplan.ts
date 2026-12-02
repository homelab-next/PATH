// SPDX-License-Identifier: Apache-2.0
// The final plan: assembled from the picks the person added, not just found. A tree from the starts (each hop with its pivot, evidence grade and
// cost, and a gate marker), the real fields at every hop, a summary line, the versioned JSON for CASE (copy JSON) and the focus checkbox.
// It plans and shows; nothing here runs a lookup.
import { assemblePlan, planJson, summaryLine, treeLines } from "../../plan/finalplan";
import type { FinalPlan } from "../../plan/finalplan";
import { VERSION } from "../../version";
import type { Api } from "../api";
import { clear, keepFocus } from "../dom";
import type { H } from "../dom";
import type { S } from "../svg";
import { draftOf, refLabel } from "../store";
import type { Store } from "../store";

export function makeFinalPlan(h: H, _s: S, store: Store, _api: Api): HTMLElement {
  const tree = h("ul", { class: "plan-tree" });
  const fields = h("ul", { class: "plan-fields muted" });
  const summary = h("p", { class: "plan-summary" });
  const picks = h("ol", { class: "picks" });
  const json = h("pre", { class: "plan-json" });
  const refusedList = h("ul", { class: "plan-refused error" });
  const problem = h("p", { class: "error", hidden: true });
  const focusSlot = h("label", { class: "focus" });
  const copy = h("button", { type: "button", data: { action: "copy-json" }, on: { click: () => copyJson() } }, "copy JSON");
  const el = h("section", { class: "final-plan", name: "Final plan" }, h("h2", null, "Final plan ", copy), focusSlot, problem, picks, tree, refusedList, fields, summary, json);
  let written = "";

  const current = (): FinalPlan | null => {
    try { return assemblePlan(draftOf(store.state)); } catch { return null; }
  };
  function copyJson(): void {
    let text: string;
    try { text = planJson(assemblePlan(draftOf(store.state)), VERSION); } catch (err) { problem.textContent = err instanceof Error ? err.message : String(err); problem.hidden = false; return; }
    written = text;
    json.textContent = text;
    try {
      const clip = el.ownerDocument.defaultView?.navigator.clipboard;
      const r = clip?.writeText(text) as Promise<void> | undefined;
      if (r !== undefined && typeof r.catch === "function") r.catch(() => { /* the clipboard refused: the JSON is in the page */ });
    } catch { /* no clipboard here: the JSON is in the page */ }
  }
  function setFocus(on: boolean): void {
    const st = store.state;
    if (on) store.update({ prevView: st.view === "path" ? st.prevView : st.view, view: "path" });
    else store.update({ view: st.prevView === "path" ? "all" : st.prevView });
  }

  function repaint(): void {
    const st = store.state;
    keepFocus(el, () => {
      const box = h("input", { type: "checkbox", name: "focus: hide everything off the found path", checked: st.view === "path", on: { change: (e) => setFocus((e.target as HTMLInputElement).checked) } });
      clear(focusSlot);
      focusSlot.append(box, " focus: hide everything off the found path");
      clear(picks); clear(tree); clear(fields); clear(refusedList);
      let plan: FinalPlan | null = null;
      problem.hidden = true; problem.textContent = "";
      try { plan = assemblePlan(draftOf(st)); } catch (err) { problem.textContent = err instanceof Error ? err.message : String(err); problem.hidden = false; }
      st.draft.picks.forEach((pick, i) => {
        const label = pick.goal === null ? `hop ${pick.hops[0]?.pivot ?? ""}` : `${pick.goal.replace(/^[a-z]+:/, "")}: ${pick.hops.map((x) => x.pivot).join(" > ")}`;
        picks.append(h("li", { data: { pick: String(i) } }, label, " ", h("button", { type: "button", data: { action: "remove-pick" }, name: `Remove ${label}`, on: { click: () => store.update({ draft: { ...store.state.draft, picks: store.state.draft.picks.filter((_, j) => j !== i) } }) } }, "×")));
      });
      if (plan === null) { summary.textContent = ""; return; }
      for (const r of plan.refused) {
        refusedList.append(h("li", { data: { pick: String(r.pick - 1) } }, `refused: ${r.reason} `, h("button", { type: "button", data: { action: "remove-pick" }, name: `Remove refused pick ${r.pick}`, on: { click: () => store.update({ draft: { ...store.state.draft, picks: store.state.draft.picks.filter((_, j) => j !== r.pick - 1) } }) } }, "remove")));
      }
      for (const line of treeLines(plan)) tree.append(h("li", null, line));
      for (const hop of plan.hops) fields.append(h("li", { data: { hop: hop.id } }, `${hop.pivot}: ${hop.in_columns.join(", ") || hop.from_type} → ${hop.out_columns.join(", ") || hop.reaches.join(", ")}`));
      summary.textContent = summaryLine(plan);
    });
    void refLabel;
    // the copied JSON is only as current as the plan it was made from
    const now = current();
    if (written !== "" && (now === null || planJson(now, VERSION) !== written)) { written = ""; json.textContent = ""; }
  }
  store.subscribe(repaint);
  repaint();
  return el;
}
