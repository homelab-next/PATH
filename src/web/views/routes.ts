// SPDX-License-Identifier: Apache-2.0
// Routes: the explorer. Asked for whenever the starts, the goals, the window, the taken hops or the sort change (after a short wait, so a
// burst is one request). Every goal's status, the ranked routes for all goals at once with what each hop reaches, the hops taken so far,
// and the chosen route's next hop rendered read-only. Nothing here runs a lookup: running is the detail view's, and the workbench's.
import type { ExploreGoal, ExploreHop, ExplorePlan, ExploreRoute, ExploreSort } from "../../plan/explore";
import type { Rendered } from "../../plan/render";
import type { Api } from "../api";
import { reasonText } from "../api";
import { clear, keepFocus } from "../dom";
import type { H } from "../dom";
import type { S } from "../svg";
import { exploreStarts, MAX_EXPLORE_STARTS, startsLeftOut, typedStarts } from "../store";
import type { State, Store } from "../store";
import { goalLabel } from "./goals";

/** The wait before the routes are asked for, in milliseconds. */
export const DEBOUNCE_MS = 300;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const costText = (r: ExploreRoute): string => (r.costs.length === 0 ? "free" : r.costs.map((c) => `${c.amount} ${c.unit}`).join(", "));

/** A value of the type, if the person has one: a typed start first, then a value on the Values graph. */
export function knownValue(state: State, type: string): string | null {
  const typed = typedStarts(state).find((s) => s.type === type);
  if (typed !== undefined) return typed.value;
  return state.values.nodes.find((n) => n.type === type)?.value ?? null;
}

/** The rendered next hop: for one route, hop and value. */
interface Shown { route: string; pivot: string; value: string; rendered: Rendered | null; error: string | null }

export function makeRoutes(h: H, _s: S, state: Store, api: Api, delay: number = DEBOUNCE_MS): HTMLElement {
  const from = h("input", { type: "text", class: "window-start", name: "From (UTC, optional)", placeholder: "from 2026-11-16T00:00:00.000Z" }) as HTMLInputElement;
  const to = h("input", { type: "text", class: "window-end", name: "To (UTC, optional)", placeholder: "to 2026-11-23T00:00:00.000Z" }) as HTMLInputElement;
  const bound = (): void => {
    const f = from.value.trim(), t = to.value.trim();
    state.update({ window: { from: f === "" ? null : f, to: t === "" ? null : t } });
  };
  from.addEventListener("change", bound);
  to.addEventListener("change", bound);
  const body = h("div", { class: "explorer" });
  const el = h("section", { class: "routes", name: "Routes" }, h("h2", null, "Routes"), h("div", { class: "window" }, h("label", null, "Window "), from, " ", to), body);

  let signature = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let asked = 0;
  let shown: Shown | null = null;
  let drawn: unknown[] = [];

  const typeTitle = (id: string): string => state.state.catalogue?.types.find((t) => t.id === id)?.title ?? id;
  const pivotTitle = (id: string): string => state.state.catalogue?.pivots.find((p) => p.id === id)?.title ?? id;

  const ask = (): void => {
    const s = state.state;
    const mine = ++asked;
    api.explore({ starts: exploreStarts(s), goals: s.goals, window: s.window, taken: s.taken, sort: s.sort }).then((plan) => {
      if (mine === asked && !state.closed) state.update({ explore: plan, exploreError: null });
    }, (err: unknown) => {
      if (mine === asked && !state.closed) state.update({ explore: null, exploreError: reasonText(err) });
    });
  };

  const schedule = (): void => {
    const s = state.state;
    const sig = JSON.stringify([exploreStarts(s), s.goals, s.window, s.taken, s.sort]);
    if (sig === signature) return;
    signature = sig;
    // an answer still on its way is for an older question: dropped, even while the new one waits out its delay
    asked++;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (exploreStarts(s).length === 0 || s.goals.length === 0) {
      if (s.explore !== null || s.exploreError !== null) state.update({ explore: null, exploreError: null });
      return;
    }
    timer = setTimeout(() => { timer = null; if (!state.closed) ask(); }, delay);
  };

  const renderHop = (route: ExploreRoute, hop: ExploreHop, value: string): void => {
    const mine: Shown = { route: route.id, pivot: hop.pivot, value, rendered: null, error: null };
    shown = mine;
    paint(true);
    api.render({ pivot: hop.pivot, value, window: { from: state.state.window.from, to: state.state.window.to } }).then((rendered) => {
      if (shown === mine && !state.closed) { mine.rendered = rendered; paint(true); }
    }, (err: unknown) => {
      if (shown === mine && !state.closed) { mine.error = reasonText(err); paint(true); }
    });
  };

  const sortButton = (sort: ExploreSort, label: string): HTMLElement => h("button", {
    type: "button", data: { action: `sort-${sort}` }, aria: { pressed: String(state.state.sort === sort) },
    on: { click: () => { if (state.state.sort !== sort) state.update({ sort }); } },
  }, label);

  const reachedSet = (plan: ExplorePlan | null): HTMLElement => {
    const taken = state.state.taken;
    return h("div", { class: "reached" },
      h("h3", null, "Reached"),
      plan === null ? null : h("ul", { class: "chips" }, plan.reached.map((r) => h("li", { class: "chip" }, `${typeTitle(r.type)} (${r.by === null ? "a start" : `by ${pivotTitle(r.by)}`})`))),
      h("button", { type: "button", data: { action: "undo-taken" }, disabled: taken.length === 0, on: { click: () => state.update({ taken: state.state.taken.slice(0, -1), chosen: null }) } }, "Undo"),
      " ",
      h("button", { type: "button", data: { action: "clear-taken" }, disabled: taken.length === 0, on: { click: () => state.update({ taken: [], chosen: null }) } }, "Clear"));
  };

  const goalStatus = (g: ExploreGoal): HTMLElement => {
    const status = g.status === "reached" ? `reached by ${g.by === null ? "a start" : pivotTitle(g.by)}`
      : g.status === "held" ? "held: a start is of this type; routes find more of it" : "open";
    const tail = g.status === "reached" ? null : g.routes.length > 0 ? plural(g.routes.length, "route", "routes") : g.reason;
    return h("li", { class: "goal-status", data: { goal: g.key, status: g.status } },
      h("span", { class: "strong" }, goalLabel(state, g.goal)), ` · ${status}`, tail === null ? null : h("span", { class: g.routes.length > 0 ? "count" : "reason" }, ` · ${tail}`));
  };

  const hopItem = (hop: ExploreHop): HTMLElement => {
    const fresh = new Set(hop.new);
    const reaches: (string | HTMLElement)[] = [];
    hop.reaches.forEach((t, i) => {
      if (i > 0) reaches.push(", ");
      reaches.push(fresh.has(t) ? h("span", { class: "strong new" }, typeTitle(t)) : typeTitle(t));
    });
    return h("li", { class: "hop", data: { pivot: hop.pivot } },
      h("span", { class: "strong" }, hop.title), ` · ${hop.source} · ${typeTitle(hop.from)} → `, ...reaches,
      ` · ${hop.free ? "free" : `costly: ${hop.weight} ${hop.unit}`}`, hop.needs_window ? " · needs a window" : "");
  };

  const nextHop = (r: ExploreRoute): HTMLElement => {
    const first = r.hops[0]!;
    const value = knownValue(state.state, first.from);
    const mine = shown !== null && shown.route === r.id && shown.pivot === first.pivot && shown.value === value ? shown : null;
    return h("div", { class: "next-hop" },
      h("button", {
        type: "button", data: { action: "render-hop" }, disabled: value === null,
        title: value === null ? `No ${typeTitle(first.from)} value is known: type one on its start` : `Render ${first.title} for ${value}`,
        on: { click: () => { if (value !== null) renderHop(r, first, value); } },
      }, "Render next hop"),
      value === null ? h("span", { class: "muted" }, ` needs a ${typeTitle(first.from)} value`) : null,
      mine === null ? null
        : mine.error !== null ? h("p", { class: "error" }, mine.error)
        : mine.rendered === null ? h("p", { class: "muted" }, "Rendering…")
        : mine.rendered.ok ? h("pre", { class: "query" }, mine.rendered.text)
        : h("div", { class: "render refused" }, h("p", { class: "error" }, "The lookup was refused:"), h("ul", null, mine.rendered.reasons.map((x) => h("li", null, x)))));
  };

  const routeItem = (plan: ExplorePlan, r: ExploreRoute): HTMLElement => {
    const chosen = state.state.chosen === r.id;
    const goals = new Map(plan.goals.map((g) => [g.key, g]));
    const first = r.hops[0]!;
    return h("li", { class: chosen ? "route chosen" : "route", data: { route: r.id } },
      h("p", null, h("span", { class: "strong" }, plural(r.hop_count, "hop", "hops")), ` · weight ${r.weight} · ${costText(r)}`, r.needs_window ? " · needs a window" : ""),
      h("ol", { class: "hops" }, r.hops.map(hopItem)),
      r.goals.length === 0 ? null : h("p", { class: "route-goals" }, "Reaches ", ...r.goals.map((k) => {
        const g = goals.get(k);
        return h("span", { class: "chip chip-goal" }, g === undefined ? k : goalLabel(state, g.goal));
      })),
      h("p", { class: "proof" }, r.proof.line),
      r.caveats.length === 0 ? null : h("ul", { class: "caveats" }, r.caveats.map((c) => h("li", null, c))),
      h("div", { class: "route-actions" },
        h("button", { type: "button", data: { action: "show-route" }, current: chosen, on: { click: () => state.update({ chosen: state.state.chosen === r.id ? null : r.id }) } }, chosen ? "Hide on the graph" : "Show on the graph"),
        " ",
        h("button", { type: "button", data: { action: "take-hop" }, title: `Take ${first.title}`, on: { click: () => state.update({ taken: [...state.state.taken, first.pivot], chosen: null }) } }, "Take first hop"),
        " ",
        // the route was planned from the hops already taken, so taking it adds its hops after them
        h("button", { type: "button", data: { action: "take-route" }, on: { click: () => state.update({ taken: [...state.state.taken, ...r.hops.map((x) => x.pivot)], chosen: null }) } }, "Take route")),
      chosen ? nextHop(r) : null);
  };

  const paint = (force = false): void => {
    const s = state.state;
    const reads = [s.explore, s.exploreError, s.chosen, s.taken, s.sort, s.starts, s.startTypes, s.values, s.catalogue, s.window];
    if (!force && reads.length === drawn.length && reads.every((r, i) => r === drawn[i])) return;
    drawn = reads;
    if (shown !== null && shown.route !== s.chosen) shown = null;
    keepFocus(el, () => {
      clear(body);
      body.append(h("div", { class: "sort", role: "group", name: "Order the routes" }, "Order by ", sortButton("hops", "Fewest hops"), " ", sortButton("cost", "Cheapest")));
      body.append(reachedSet(s.explore));
      const left = startsLeftOut(s);
      if (left > 0) body.append(h("p", { class: "left-out muted" }, `${plural(left, "start was", "starts were")} left out: the explorer takes at most ${MAX_EXPLORE_STARTS}.`));
      if (s.exploreError !== null) body.append(h("p", { class: "error" }, s.exploreError));
      const plan = s.explore;
      if (plan === null) return;
      body.append(h("ul", { class: "goal-summary" }, plan.goals.map(goalStatus)));
      if (plan.routes.length > 0) body.append(h("ol", { class: "route-list" }, plan.routes.map((r) => routeItem(plan, r))));
      if (plan.refused.length > 0) body.append(h("div", { class: "refused" }, h("h3", null, "Left out"), h("ul", null, plan.refused.map((r) => h("li", null, r)))));
      if (plan.caveats.length > 0) body.append(h("ul", { class: "caveats" }, plan.caveats.map((c) => h("li", null, c))));
    });
  };
  state.subscribe(() => { schedule(); paint(); });
  schedule();
  paint();
  return el;
}
