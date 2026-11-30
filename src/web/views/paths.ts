// SPDX-License-Identifier: Apache-2.0
// The ranked paths per goal. Each hop names its real fields (source.table.column in, source.table.column out), its evidence grade, its cost
// class with the weight and unit, and a gate marker when a person must approve it in CASE. A route is added to the plan whole ("add to
// plan") or one hop at a time ("add hop"). Nothing here runs a lookup.
import type { ExploreGoal, ExploreHop, ExploreRoute } from "../../plan/explore";
import type { Api } from "../api";
import { clear, keepFocus } from "../dom";
import type { H } from "../dom";
import type { S } from "../svg";
import { draftHopOf, draftOf, refLabel } from "../store";
import type { Store } from "../store";
import { addRoute, addWaypoint } from "../../plan/finalplan";

const SHOWN = 5;

export function makePaths(h: H, _s: S, store: Store, _api: Api): HTMLElement {
  const all = new Set<string>();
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
      h("button", { type: "button", data: { action: "add-hop" }, on: { click: onAdd } }, "add hop"));
  };

  const routeItem = (goal: ExploreGoal, r: ExploreRoute): HTMLElement => {
    const addRouteNow = (): void => {
      const st = store.state;
      const hops = r.hops.map(draftHopOf);
      const same = st.draft.picks.some((p) => p.goal === goal.key && p.hops.length === hops.length && p.hops.every((x, i) => x.pivot === hops[i]!.pivot));
      if (same) return;
      store.update({ draft: addRoute(draftOf(st), goal.key, hops) });
    };
    return h("li", { class: "path", data: { route: r.id } },
      h("div", { class: "path-head" }, h("span", { class: "path-id" }, r.id), " ",
        h("span", { class: "muted" }, `${r.hop_count} hop(s)`), " ",
        h("button", { type: "button", data: { action: "add-route" }, on: { click: addRouteNow } }, "add to plan")),
      h("ol", { class: "hops" }, ...r.hops.map((hop) => hopLine(hop, () => store.update({ draft: addWaypoint(draftOf(store.state), draftHopOf(hop)) })))));
  };

  const goalBlock = (goal: ExploreGoal, routes: ExploreRoute[]): HTMLElement => {
    const open = all.has(goal.key);
    const shown = open ? routes : routes.slice(0, SHOWN);
    const status = goal.status === "open" ? (routes.length > 0 ? `${routes.length} path(s)` : "no path") : goal.status;
    return h("div", { class: "goal-paths", data: { goal: goal.key, status: goal.status } },
      h("h3", null, refLabel(goal.goal), " ", h("span", { class: "tag" }, status)),
      goal.reason !== null ? h("p", { class: "reason muted" }, goal.reason) : null,
      shown.length === 0 ? null : h("ul", { class: "path-list" }, ...shown.map((r) => routeItem(goal, r))),
      routes.length > SHOWN ? h("button", { type: "button", data: { action: "show-all" }, on: { click: () => { if (all.has(goal.key)) all.delete(goal.key); else all.add(goal.key); repaint(); } } }, open ? "show fewer" : `show all ${routes.length}`) : null);
  };

  function repaint(): void {
    const st = store.state;
    keepFocus(el, () => {
      clear(body);
      el.className = st.stale ? "paths stale" : "paths";
      if (st.foundError !== null) body.append(h("p", { class: "error" }, st.foundError));
      if (st.found === null) { if (st.foundError === null) body.append(h("p", { class: "muted" }, "No paths yet: choose starts and goals, then Find paths.")); return; }
      if (st.stale) body.append(h("p", { class: "muted" }, "The starts, goals or filters changed since these paths were found: Find paths again."));
      const byId = new Map(st.found.routes.map((r) => [r.id, r]));
      for (const goal of st.found.goals) body.append(goalBlock(goal, goal.routes.map((id) => byId.get(id)).filter((r): r is ExploreRoute => r !== undefined)));
    });
  }
  store.subscribe(repaint);
  repaint();
  return el;
}
