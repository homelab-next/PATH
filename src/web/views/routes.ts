// SPDX-License-Identifier: Apache-2.0
// Routes: asked for whenever the starts, the goals or the window change (after a short wait, so a burst is one request). Per goal, its routes or its reason.
import type { Goal, GoalRoutes, PlannedRoute } from "../../plan/search";
import type { Api } from "../api";
import { reasonText } from "../api";
import { clear, keepFocus } from "../dom";
import type { H } from "../dom";
import type { S } from "../svg";
import { typedStarts } from "../store";
import type { Store } from "../store";
import { goalLabel } from "./goals";

/** The wait before the routes are asked for, in milliseconds. */
export const DEBOUNCE_MS = 300;

const costText = (r: PlannedRoute): string => (r.costs.length === 0 ? "free" : r.costs.map((c) => `${c.amount} ${c.unit}`).join(", "));

export function makeRoutes(h: H, _s: S, state: Store, api: Api, delay: number = DEBOUNCE_MS): HTMLElement {
  const from = h("input", { type: "text", class: "window-start", name: "From (UTC, optional)", placeholder: "from 2026-11-16T00:00:00.000Z" }) as HTMLInputElement;
  const to = h("input", { type: "text", class: "window-end", name: "To (UTC, optional)", placeholder: "to 2026-11-23T00:00:00.000Z" }) as HTMLInputElement;
  const bound = (e: Event): void => {
    const f = from.value.trim(), t = to.value.trim();
    state.update({ window: { from: f === "" ? null : f, to: t === "" ? null : t } });
  };
  from.addEventListener("change", bound);
  to.addEventListener("change", bound);
  const body = h("div", { class: "route-goals" });
  const el = h("section", { class: "routes", name: "Routes" }, h("h2", null, "Routes"), h("div", { class: "window" }, h("label", null, "Window "), from, " ", to), body);

  let signature = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let asked = 0;
  let drawn: { plan: unknown; route: unknown; error: unknown } = { plan: undefined, route: undefined, error: undefined };

  const ask = (): void => {
    const s = state.state;
    const goals = s.goals as Goal[];
    const mine = ++asked;
    api.routes({ starts: typedStarts(s), goals, window: s.window }).then((plan) => {
      if (mine === asked && !state.closed) state.update({ plan, planError: null, route: null });
    }, (err: unknown) => {
      if (mine === asked && !state.closed) state.update({ plan: null, planError: reasonText(err), route: null });
    });
  };

  const schedule = (): void => {
    const s = state.state;
    const sig = JSON.stringify([typedStarts(s), s.goals, s.window]);
    if (sig === signature) return;
    signature = sig;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (typedStarts(s).length === 0 || s.goals.length === 0) {
      asked++;
      if (s.plan !== null || s.planError !== null) state.update({ plan: null, planError: null, route: null });
      return;
    }
    timer = setTimeout(() => { timer = null; if (!state.closed) ask(); }, delay);
  };

  const routeItem = (g: GoalRoutes, r: PlannedRoute, i: number): HTMLElement => {
    const chosen = state.state.route?.goal === g.key && state.state.route.index === i;
    return h("li", { class: chosen ? "route chosen" : "route" },
      h("p", null, h("span", { class: "strong" }, `Weight ${r.weight}`), ` · ${costText(r)} · ${r.hops.length} ${r.hops.length === 1 ? "hop" : "hops"}`),
      h("p", { class: "hops" }, r.hops.map((hop) => hop.title ?? hop.pivot).join(" → ")),
      h("p", { class: "proof" }, r.proof.line),
      r.caveats.length === 0 ? null : h("ul", { class: "caveats" }, r.caveats.map((c) => h("li", null, c))),
      h("button", { type: "button", data: { action: "show-route" }, current: chosen, on: { click: () => state.update({ route: chosen ? null : { goal: g.key, index: i } }) } }, chosen ? "Hide on the graph" : "Show on the graph"));
  };

  const paint = (): void => {
    const s = state.state;
    if (drawn.plan === s.plan && drawn.route === s.route && drawn.error === s.planError) return;
    drawn = { plan: s.plan, route: s.route, error: s.planError };
    keepFocus(el, () => {
      clear(body);
      if (s.planError !== null) body.append(h("p", { class: "error" }, s.planError));
      if (s.plan === null) return;
      for (const g of s.plan.goals) {
        body.append(h("article", { class: "route-goal" }, h("h3", null, `To reach ${goalLabel(state, g.goal)}`),
          g.reason !== null ? h("p", { class: "reason" }, g.reason) : null,
          g.routes.length === 0 ? null : h("ol", null, g.routes.map((r, i) => routeItem(g, r, i)))));
      }
      if (s.plan.refused.length > 0) body.append(h("div", { class: "refused" }, h("h3", null, "Left out"), h("ul", null, s.plan.refused.map((r) => h("li", null, r)))));
      if (s.plan.caveats.length > 0) body.append(h("ul", { class: "caveats" }, s.plan.caveats.map((c) => h("li", null, c))));
    });
  };
  state.subscribe(() => { schedule(); paint(); });
  schedule();
  paint();
  return el;
}
