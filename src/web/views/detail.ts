// SPDX-License-Identifier: Apache-2.0
// A selected value: the lookups that take its type. Choosing one renders it (nothing is sent to a source); Run exists only when the service has it on.
import type { Json } from "../../base/canonical";
import type { Rendered } from "../../plan/render";
import type { Api, RunAnswer } from "../api";
import { reasonText } from "../api";
import { clear, keepFocus } from "../dom";
import type { H } from "../dom";
import type { S } from "../svg";
import type { Store } from "../store";
import { addObserved } from "../valuegraph";

/** The most rows of a run's answer the page shows. */
export const MAX_ROWS = 50;

const cell = (v: Json | undefined): string => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

interface Shown { key: string; pivot: string; rendered: Rendered | null; error: string | null; run: RunAnswer | null; runError: string | null; busy: boolean }

export function makeDetail(h: H, _s: S, state: Store, api: Api): HTMLElement {
  const el = h("section", { class: "detail", name: "Selected value" });
  let shown: Shown | null = null;
  let why = "";
  let seen: unknown[] = [];

  const choose = (key: string, pivot: string, value: string): void => {
    const mine: Shown = { key, pivot, rendered: null, error: null, run: null, runError: null, busy: true };
    shown = mine;
    paint();
    api.render({ pivot, value, window: { from: state.state.window.from, to: state.state.window.to } }).then((rendered) => {
      if (shown === mine) { mine.rendered = rendered; mine.busy = false; paint(); }
    }, (err: unknown) => {
      if (shown === mine) { mine.error = reasonText(err); mine.busy = false; paint(); }
    });
  };

  const run = (node: { type: string; value: string }): void => {
    const cur = shown;
    if (cur === null || cur.rendered === null || !cur.rendered.ok) return;
    if (why.trim() === "") { cur.runError = "A reason is needed before a lookup is run."; paint(); return; }
    cur.runError = null;
    cur.busy = true;
    paint();
    api.run({ pivot: cur.pivot, value: node.value, window: { from: state.state.window.from, to: state.state.window.to }, why: why.trim(), pivot_hash: cur.rendered.pivot_hash }).then((answer) => {
      cur.busy = false;
      cur.run = answer;
      if (!answer.ok) cur.runError = answer.reasons.join("; ");
      if (answer.ok) state.update({ values: addObserved(state.state.values, answer.observed, answer.query) });
      else paint();
    }, (err: unknown) => {
      cur.busy = false;
      cur.runError = reasonText(err);
      paint();
    });
  };

  const rendering = (r: Rendered, node: { type: string; value: string }, cur: Shown): HTMLElement => {
    if (!r.ok) return h("div", { class: "render refused" }, h("p", { class: "error" }, "The lookup was refused:"), h("ul", null, r.reasons.map((x) => h("li", null, x))));
    return h("div", { class: "render" },
      h("pre", { class: "query" }, r.text),
      h("p", null, `Cost ${r.weight} ${r.unit}`, r.estimate === null ? "" : ` · estimated ${r.estimate.amount} ${r.estimate.unit}`),
      h("p", { class: "proof" }, r.proof.line),
      r.caveats.length === 0 ? null : h("ul", { class: "caveats" }, r.caveats.map((c) => h("li", null, c))),
      state.state.health?.run_enabled === true ? runControl(node, cur) : null);
  };

  const runControl = (node: { type: string; value: string }, cur: Shown): HTMLElement => h("div", { class: "run" },
    h("label", null, "Why this lookup is run "),
    h("input", { type: "text", class: "why", name: "Why", value: why, on: { input: (e) => { why = (e.target as HTMLInputElement).value; } } }),
    " ", h("button", { type: "button", data: { action: "run" }, disabled: cur.busy, on: { click: () => run(node) } }, "Run"),
    cur.runError === null ? null : h("p", { class: "error" }, cur.runError),
    cur.run !== null && cur.run.ok ? answerOf(cur.run) : null);

  const answerOf = (a: Extract<RunAnswer, { ok: true }>): HTMLElement => h("div", { class: "answer" },
    h("p", { class: "reading" }, a.reading),
    h("p", { class: "muted" }, `${a.rows} ${a.rows === 1 ? "row" : "rows"}${a.rows > MAX_ROWS ? `, the first ${MAX_ROWS} shown` : ""} · found ${a.observed.found.length} ${a.observed.found.length === 1 ? "value" : "values"}`),
    a.data.length === 0 ? null : h("table", null,
      h("thead", null, h("tr", null, a.columns.map((c) => h("th", null, c)))),
      h("tbody", null, a.data.slice(0, MAX_ROWS).map((row) => h("tr", null, row.map((v) => h("td", null, cell(v))))))));

  const paint = (): void => {
    const st = state.state;
    const node = st.tab === "values" && st.selected !== null ? st.values.nodes.find((n) => n.key === st.selected) : undefined;
    if (shown !== null && shown.key !== node?.key) shown = null;
    keepFocus(el, () => {
      clear(el);
      if (node === undefined || st.catalogue === null) { el.append(h("p", { class: "muted" }, "Select a value on the Values tab to pivot from it.")); return; }
      const own = st.catalogue.pivots.filter((p) => p.from === node.type);
      const cur = shown;
      el.append(...[
        h("h2", null, `${st.catalogue.types.find((t) => t.id === node.type)?.title ?? node.type} ${node.value}`),
        own.length === 0 ? h("p", { class: "muted" }, "No lookup takes this type.") : h("ul", { class: "pivots" }, own.map((p) => h("li", null,
          h("button", { type: "button", data: { action: "pivot", pivot: p.id }, current: cur?.pivot === p.id, on: { click: () => choose(node.key, p.id, node.value) } }, p.title),
          p.free ? "" : ` ${p.weight} ${p.unit}`))),
        cur?.busy === true && cur.rendered === null ? h("p", { class: "muted" }, "Rendering…") : null,
        cur?.error != null ? h("p", { class: "error" }, cur.error) : null,
        cur?.rendered != null ? rendering(cur.rendered, node, cur) : null,
      ].filter((x): x is HTMLElement => x !== null));
      const linked = links(node.key);
      if (linked !== null) el.append(linked);
    });
  };

  const links = (key: string): HTMLElement | null => {
    const g = state.state.values;
    const nodes = new Map(g.nodes.map((n) => [n.key, n]));
    const out = g.edges.flatMap((e) => (e.from === key ? [{ arrow: "→", other: nodes.get(e.to)! }] : e.to === key ? [{ arrow: "←", other: nodes.get(e.from)! }] : []));
    if (out.length === 0) return null;
    const type = (id: string): string => state.state.catalogue?.types.find((t) => t.id === id)?.title ?? id;
    return h("div", { class: "links" }, h("h3", null, "Linked values"), h("ul", null, out.map((l) => h("li", null, `${l.arrow} `,
      h("button", { type: "button", class: "link", data: { action: "pick", key: l.other.key }, on: { click: () => state.update({ selected: l.other.key }) } }, `${type(l.other.type)} ${l.other.value}`)))));
  };

  state.subscribe(() => {
    const st = state.state;
    const reads = [st.catalogue, st.health, st.tab, st.selected, st.values];
    if (reads.length === seen.length && reads.every((r, i) => r === seen[i])) return;
    seen = reads;
    paint();
  });
  seen = [state.state.catalogue, state.state.health, state.state.tab, state.state.selected, state.state.values];
  paint();
  return el;
}
