// SPDX-License-Identifier: Apache-2.0
// The ranked paths per goal. Each hop names its real fields (source.table.column in, source.table.column out), its evidence grade, its cost
// class with the weight and unit, and a gate marker when a person must approve it in CASE. A route is added to the plan whole ("add to
// plan") or one hop at a time; both buttons read "Add to plan". What is added leaves this list (a goal's section once a route for it is in
// the plan, a hop's row once it is), so the same spot adds the next one; removing it from the plan brings it back. Nothing here runs a lookup.
import type { ExploreGoal, ExploreHop, ExploreRoute } from "../../plan/explore";
import type { Api } from "../api";
import { clear, keepFocus } from "../dom";
import type { H } from "../dom";
import type { S } from "../svg";
import { draftHopOf, draftOf, refLabel } from "../store";
import type { Store } from "../store";
import { addRoute, addWaypoint, assemblePlan } from "../../plan/finalplan";

const SHOWN = 5;

export function makePaths(h: H, _s: S, store: Store, _api: Api): HTMLElement {
  const all = new Set<string>();
  let showInPlan = false;
  let drawn: unknown[] = [];
  const title = h("h2", null, "Paths");
  const body = h("div", { class: "paths-body" });
  const el = h("section", { class: "paths", name: "Paths" }, title, body);

  const hopLine = (hop: ExploreHop, onAdd: () => void): HTMLElement => {
    const cols = (hop.in_columns ?? []).length + (hop.out_columns ?? []).length > 0 ? `${(hop.in_columns ?? []).join(", ")} → ${(hop.out_columns ?? []).join(", ")}` : "";
    const cost = `cost ${hop.cost_class ?? "?"} (${hop.weight} ${hop.unit})`;
    return h("li", { class: "hop", data: { pivot: hop.pivot } },
      h("span", { class: "hop-types" }, `${hop.from} → ${hop.reaches.join(", ")}`), " ",
      h("span", { class: "hop-pivot muted" }, `[${hop.pivot}, ${hop.evidence ?? "weak"}, ${cost}]`),
      (hop.gate ?? []).length > 0 ? h("span", { class: "gate-mark", title: (hop.gate ?? []).join(", ") }, " ⚠ gate") : null,
      cols === "" ? null : h("div", { class: "hop-fields muted" }, cols), " ",
      h("button", { type: "button", data: { action: "add-hop" }, name: `Add ${hop.pivot} to plan`, on: { click: onAdd } }, "Add to plan"));
  };

  const routeItem = (goal: ExploreGoal, r: ExploreRoute, taken: Set<string>): HTMLElement => {
    const addRouteNow = (): void => {
      const st = store.state;
      const hops = r.hops.map(draftHopOf);
      const same = st.draft.picks.some((p) => p.goal === goal.key && p.hops.length === hops.length && p.hops.every((x, i) => x.pivot === hops[i]!.pivot));
      if (same) return;
      store.update({ draft: addRoute(draftOf(st), goal.key, hops) });
    };
    return h("li", { class: "path", data: { route: r.id }, on: { mouseover: () => hover(r.id), mouseout: () => hover(null), focusin: () => hover(r.id), focusout: () => hover(null) } },
      // the button comes first so that it is at the same place for every route, whatever the route's name
      h("div", { class: "path-head" },
        h("button", { type: "button", data: { action: "add-route" }, name: `Add ${r.id} to plan`, on: { click: addRouteNow } }, "Add to plan"), " ",
        h("span", { class: "path-id" }, r.id), " ", h("span", { class: "muted" }, `${r.hop_count} hop(s)`)),
      h("ol", { class: "hops" }, ...r.hops.filter((hop) => !taken.has(hop.pivot)).map((hop) => hopLine(hop, () => store.update({ draft: addWaypoint(draftOf(store.state), draftHopOf(hop)) })))));
  };

  const goalBlock = (goal: ExploreGoal, routes: ExploreRoute[], taken: Set<string>): HTMLElement => {
    const open = all.has(goal.key);
    const shown = open ? routes : routes.slice(0, SHOWN);
    const status = goal.status === "open" ? (routes.length > 0 ? `${routes.length} path(s)` : "no path") : goal.status;
    return h("div", { class: "goal-paths", data: { goal: goal.key, status: goal.status } },
      h("h3", null, refLabel(goal.goal), " ", h("span", { class: "tag" }, status)),
      goal.reason !== null ? h("p", { class: "reason muted" }, goal.reason) : null,
      shown.length === 0 ? null : h("ul", { class: "path-list" }, ...shown.map((r) => routeItem(goal, r, taken))),
      routes.length > SHOWN ? h("button", { type: "button", data: { action: "show-all" }, on: { click: () => { if (all.has(goal.key)) all.delete(goal.key); else all.add(goal.key); drawn = []; repaint(); } } }, open ? "show fewer" : `show all ${routes.length}`) : null);
  };

  const hover = (id: string | null): void => { if (store.state.hover !== id) store.update({ hover: id }); };

  /** The goals a route was added for, and the goals the plan reaches by single hops alone: both leave the list. */
  const inPlan = (): Set<string> => {
    const picks = store.state.draft.picks;
    const done = new Set(picks.filter((p) => p.goal !== null).map((p) => p.goal!));
    if (picks.some((p) => p.goal === null)) {
      try { for (const g of assemblePlan({ ...draftOf(store.state), picks: picks.filter((p) => p.goal === null) }).goals) if (g.reached_by.length > 0) done.add(g.key); } catch { /* a refused pick shows in the final plan */ }
    }
    return done;
  };

  function repaint(): void {
    const st = store.state;
    const reads = [st.found, st.foundError, st.stale, st.draft, st.refs.starts, st.refs.goals, st.catalogue];
    if (reads.length === drawn.length && reads.every((r, i) => r === drawn[i])) return;
    drawn = reads;
    keepFocus(el, () => {
      clear(body);
      el.className = st.stale ? "paths stale" : "paths";
      if (st.foundError !== null) body.append(h("p", { class: "error" }, st.foundError));
      if (st.found === null) { if (st.foundError === null) body.append(h("p", { class: "muted" }, "No paths yet: choose starts and goals, then Find paths.")); return; }
      if (st.stale) body.append(h("p", { class: "muted" }, "The starts, goals or filters changed since these paths were found: Find paths again."));
      const byId = new Map(st.found.routes.map((r) => [r.id, r]));
      const done = inPlan();
      const taken = new Set(st.draft.picks.filter((p) => p.goal === null).flatMap((p) => p.hops.map((x) => x.pivot)));
      let hidden = 0;
      for (const goal of st.found.goals) {
        const isDone = done.has(goal.key);
        if (isDone) hidden++;
        if (isDone && !showInPlan) continue;
        body.append(goalBlock(goal, goal.routes.map((id) => byId.get(id)).filter((r): r is ExploreRoute => r !== undefined), taken));
      }
      if (hidden > 0) body.append(h("button", { type: "button", class: "in-plan-toggle", data: { action: "show-in-plan" }, on: { click: () => { showInPlan = !showInPlan; drawn = []; repaint(); } } }, showInPlan ? `hide the ${hidden} in plan` : `${hidden} in plan · show`));
    });
    // the redraw replaced whatever was under the pointer: its hint must not outlive it
    if (store.state.hover !== null) store.update({ hover: null });
  }
  store.subscribe(repaint);
  repaint();
  return el;
}
