// SPDX-License-Identifier: Apache-2.0
// The canvas: the type graph as the main thing. A seeded force layout over the whole graph (so nothing moves when the view, the filters or the
// refs change), column satellites around a selected type, found and planned paths as arrows, three views over the same graph (All, Layers,
// Path), kind toggles, find a node, pan and zoom, and Field view (columns as nodes). It only draws and selects: it plans nothing and runs nothing.
import type { ExplorerColumn, ExplorerGraph, NodeRef } from "../../plan/explorer-types";
import { assemblePlan } from "../../plan/finalplan";
import type { FinalPlan } from "../../plan/finalplan";
import { layersOf } from "../../plan/layers";
import type { Api } from "../api";
import { clear, keepFocus } from "../dom";
import type { H } from "../dom";
import { FORCE, forceLayout, satellites } from "../forcelayout";
import type { ForceEdge, ForceNode } from "../forcelayout";
import { loadView, saveView } from "../session";
import type { ViewState } from "../session";
import type { S } from "../svg";
import { draftOf } from "../store";
import type { Store } from "../store";

type Pos = [number, number];
const ZOOM = { step: 1.2, min: 0.25, max: 4 } as const;
const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sessionStorageOrNull = (): Storage | null => { try { return globalThis.sessionStorage ?? null; } catch { return null; } };

interface Drawn { key: string; kind: "type" | "column" | "source"; at: Pos; label: string; title: string; classes: string[]; satellite?: boolean; more?: boolean }

/** The type layout over every type and every pivot edge, and the field layout over the columns (at most FORCE.columns) and the types. */
function typeLayout(g: ExplorerGraph): Record<string, Pos> {
  const nodes: ForceNode[] = g.types.map((t) => ({ key: `type:${t.id}`, kind: "type" }));
  const edges: ForceEdge[] = [];
  for (const p of g.pivots) for (const t of p.reaches) if (t !== p.from) edges.push({ from: `type:${p.from}`, to: `type:${t}` });
  return forceLayout(nodes, edges);
}
function fieldColumns(g: ExplorerGraph): { keys: string[]; left: number } {
  const used = new Set<string>();
  for (const p of g.pivots) for (const k of [...p.in_columns, ...p.out_columns]) used.add(k);
  const all = g.columns.map((c) => c.key).sort(byCode);
  const ordered = [...all.filter((k) => used.has(k)), ...all.filter((k) => !used.has(k))];
  return { keys: ordered.slice(0, FORCE.columns), left: Math.max(0, ordered.length - FORCE.columns) };
}
function fieldLayout(g: ExplorerGraph, keys: string[]): Record<string, Pos> {
  const have = new Set(keys);
  const byKey = new Map(g.columns.map((c) => [c.key, c]));
  const nodes: ForceNode[] = [...g.types.map((t): ForceNode => ({ key: `type:${t.id}`, kind: "type" })), ...keys.map((k): ForceNode => ({ key: `column:${k}`, kind: "column" }))];
  const edges: ForceEdge[] = [];
  for (const k of keys) { const t = byKey.get(k)?.type; if (t !== null && t !== undefined) edges.push({ from: `column:${k}`, to: `type:${t}` }); }
  for (const p of g.pivots) for (const a of p.in_columns) for (const b of p.out_columns) if (have.has(a) && have.has(b)) edges.push({ from: `column:${a}`, to: `column:${b}` });
  return forceLayout(nodes, edges);
}

export function makeCanvas(h: H, s: S, store: Store, _api: Api, storage: Storage | null = sessionStorageOrNull()): HTMLElement {
  // the view state of this session, once, before the first draw
  const kept = loadView(storage);
  store.update({ view: kept.view, depth: kept.depth, kinds: kept.kinds, pathShows: kept.pathShows, field: kept.field });
  const cache: { graph: ExplorerGraph | null; types: Record<string, Pos>; field: Record<string, Pos>; fieldKeys: string[]; fieldLeft: number } = { graph: null, types: {}, field: {}, fieldKeys: [], fieldLeft: 0 };
  const layouts = (g: ExplorerGraph): void => {
    if (cache.graph === g) return;
    cache.graph = g;
    cache.types = typeLayout(g);
    const f = fieldColumns(g);
    cache.fieldKeys = f.keys; cache.fieldLeft = f.left;
    cache.field = fieldLayout(g, f.keys);
  };
  let zoom = { x: 0, y: 0, k: 1 };
  let drag: { x: number; y: number; ox: number; oy: number } | null = null;

  const viewButton = (v: ViewState["view"], label: string): HTMLElement => h("button", { type: "button", class: "view", data: { view: v }, aria: { pressed: String(store.state.view === v) }, on: { click: () => store.update({ view: v }) } }, label);
  const views = h("div", { class: "view-switch", role: "group", name: "Graph view" });
  const depth = h("input", { type: "range", name: "Layer depth", value: "1" }) as HTMLInputElement;
  depth.min = "0";
  depth.addEventListener("input", () => { const n = Number(depth.value); if (Number.isInteger(n)) store.update({ depth: n }); });
  const depthLabel = h("label", { class: "depth" }, "Layer depth ", depth, h("span", { class: "depth-value" }));
  const kindBox = (k: keyof ViewState["kinds"], label: string): HTMLInputElement => {
    const box = h("input", { type: "checkbox", name: `Show ${k}` }) as HTMLInputElement;
    box.addEventListener("change", () => store.update({ kinds: { ...store.state.kinds, [k]: box.checked } }));
    void label;
    return box;
  };
  const boxes = { types: kindBox("types", "types"), columns: kindBox("columns", "columns"), sources: kindBox("sources", "sources") };
  const kindsEl = h("div", { class: "kinds", role: "group", name: "Node kinds" },
    h("label", null, boxes.types, " types"), h("label", null, boxes.columns, " columns"), h("label", null, boxes.sources, " sources"));
  const pathShows = h("select", { name: "Path shows" }, h("option", { value: "found" }, "found paths"), h("option", { value: "plan" }, "plan hops")) as HTMLSelectElement;
  pathShows.addEventListener("change", () => { if (pathShows.value === "found" || pathShows.value === "plan") store.update({ pathShows: pathShows.value }); });
  const pathLabel = h("label", { class: "path-shows" }, "Path shows ", pathShows);
  const zoomBar = h("div", { class: "zoom", role: "group", name: "Zoom" },
    h("button", { type: "button", data: { action: "zoom-in" }, name: "Zoom in", on: { click: () => zoomBy(ZOOM.step) } }, "+"),
    h("button", { type: "button", data: { action: "zoom-out" }, name: "Zoom out", on: { click: () => zoomBy(1 / ZOOM.step) } }, "−"),
    h("button", { type: "button", data: { action: "zoom-reset" }, on: { click: () => setZoom({ x: 0, y: 0, k: 1 }) } }, "reset"));
  const note = h("p", { class: "canvas-note muted" });
  const bar = h("div", { class: "canvas-bar" }, views, depthLabel, kindsEl, pathLabel, zoomBar);

  let viewport = s("g", { class: "viewport", translate: [0, 0], scale: 1 });
  const svg = s("svg", { class: "canvas-svg", role: "group", name: "Type graph", viewBox: [0, 0, FORCE.width, FORCE.height] }, viewport);
  const el = h("section", { class: "canvas", name: "Graph" }, bar, note, h("div", { class: "canvas-frame" }));
  el.querySelector(".canvas-frame")!.append(svg);

  function setZoom(z: { x: number; y: number; k: number }): void {
    zoom = { x: z.x, y: z.y, k: Math.min(ZOOM.max, Math.max(ZOOM.min, z.k)) };
    const next = s("g", { class: "viewport", translate: [zoom.x, zoom.y], scale: zoom.k });
    for (const c of Array.from(viewport.childNodes)) next.appendChild(c);
    viewport.replaceWith(next);
    viewport = next;
  }
  function zoomBy(f: number): void { setZoom({ ...zoom, k: zoom.k * f }); }
  svg.addEventListener("wheel", (e) => { e.preventDefault(); zoomBy((e as WheelEvent).deltaY < 0 ? ZOOM.step : 1 / ZOOM.step); });
  svg.addEventListener("pointerdown", (e) => {
    if ((e.target as Element).closest?.("g.node") != null) return;
    const m = e as MouseEvent;
    drag = { x: m.clientX, y: m.clientY, ox: zoom.x, oy: zoom.y };
  });
  svg.addEventListener("pointermove", (e) => {
    if (drag === null) return;
    const m = e as MouseEvent;
    const w = (svg as unknown as Element).getBoundingClientRect().width;
    const f = w > 0 ? FORCE.width / w : 1;
    setZoom({ x: drag.ox + (m.clientX - drag.x) * f, y: drag.oy + (m.clientY - drag.y) * f, k: zoom.k });
  });
  const endDrag = (): void => { drag = null; };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointerleave", endDrag);

  const select = (ref: NodeRef): void => {
    const st = store.state;
    const patch: Parameters<Store["update"]>[0] = { node: ref, selected: ref.kind === "type" ? ref.type : null };
    if (ref.kind === "type" && st.view === "path") patch.expanded = st.expanded.includes(ref.type) ? st.expanded.filter((t) => t !== ref.type) : [...st.expanded, ref.type];
    if (ref.kind === "column" && st.view === "path") patch.pivotField = ref.column;
    store.update(patch);
  };

  function plan(): FinalPlan | null {
    try { return assemblePlan(draftOf(store.state)); } catch { return null; }
  }

  function draw(): void {
    const st = store.state;
    const g = st.xgraph;
    clear(views);
    views.append(viewButton("all", "All"), viewButton("layers", "Layers"), viewButton("path", "Path"));
    boxes.types.checked = st.kinds.types; boxes.columns.checked = st.kinds.columns; boxes.sources.checked = st.kinds.sources;
    pathShows.value = st.pathShows;
    depthLabel.hidden = st.view !== "layers";
    pathLabel.hidden = st.view !== "path";
    kindsEl.hidden = false;
    clear(viewport as unknown as HTMLElement);
    if (g === null) { note.textContent = st.xgraphError === null ? "Loading the graph." : `The graph could not be loaded: ${st.xgraphError}`; return; }
    layouts(g);

    const starts = st.refs.starts;
    const allowUnconfirmed = st.filters.min_evidence === "weak";
    const layers = layersOf(g, starts, st.filters, allowUnconfirmed);
    depth.max = String(layers.max);
    depth.value = String(Math.min(st.depth, layers.max));
    depthLabel.querySelector(".depth-value")!.textContent = ` ${Math.min(st.depth, layers.max)} of ${layers.max}`;
    const notes: string[] = [];

    // the found routes' and the plan's hops, as type edges and column edges
    type HopLike = { from: string; reaches: string[]; in_columns: string[]; out_columns: string[] };
    const foundHops: HopLike[] = (st.found?.routes ?? []).flatMap((r) => r.hops.map((x) => ({ from: x.from, reaches: x.reaches, in_columns: x.in_columns ?? [], out_columns: x.out_columns ?? [] })));
    const pl = plan();
    const planHops: HopLike[] = (pl?.hops ?? []).map((x) => ({ from: x.from_type, reaches: x.reaches, in_columns: x.in_columns, out_columns: x.out_columns }));
    const sets = (hops: HopLike[]): { nodes: Set<string>; typeEdges: Set<string>; colEdges: Set<string> } => {
      const nodes = new Set<string>(), typeEdges = new Set<string>(), colEdges = new Set<string>();
      for (const x of hops) {
        nodes.add(`type:${x.from}`);
        for (const t of x.reaches) { nodes.add(`type:${t}`); if (t !== x.from) typeEdges.add(`type:${x.from}>type:${t}`); }
        for (const c of [...x.in_columns, ...x.out_columns]) nodes.add(`column:${c}`);
        for (const a of x.in_columns) for (const b of x.out_columns) colEdges.add(`column:${a}>column:${b}`);
      }
      return { nodes, typeEdges, colEdges };
    };
    const onFound = sets(foundHops);
    const onPlan = sets(planHops);
    const shown = st.view === "path" ? (st.pathShows === "plan" ? onPlan : onFound) : null;
    if (st.view === "path" && shown!.nodes.size === 0) notes.push(st.pathShows === "plan" ? "No hop is in the plan yet." : "No paths yet: add starts and goals, then Find paths.");
    if (st.view === "layers" && starts.length === 0) notes.push("Layers grow from the starts: add a start.");
    if (st.found !== null && st.stale) notes.push("The paths are stale: Find paths again.");

    const startKeys = new Set(starts.map((r) => (r.kind === "type" ? `type:${r.type}` : `column:${r.column}`)));
    const goalKeys = new Set(st.refs.goals.map((r) => (r.kind === "type" ? `type:${r.type}` : r.kind === "column" ? `column:${r.column}` : "")));
    const sel = st.node === null ? null : st.node.kind === "type" ? `type:${st.node.type}` : `column:${st.node.column}`;
    const needle = st.find.trim().toLowerCase();
    const byKey = new Map<string, ExplorerColumn>(g.columns.map((c) => [c.key, c]));
    const classesOf = (key: string, extra: string[], text: string[]): string[] => {
      const c = ["node", ...extra];
      if (startKeys.has(key)) c.push("start");
      if (goalKeys.has(key)) c.push("goal");
      if (onFound.nodes.has(key)) c.push("on-path");
      if (onPlan.nodes.has(key)) c.push("in-plan");
      if (needle !== "" && text.some((t) => t.toLowerCase().includes(needle))) c.push("found");
      if (sel === key) c.push("selected");
      if (key === `column:${st.pivotField}`) c.push("pivot-field");
      return c;
    };
    const visible = (key: string, kind: "type" | "column" | "source"): boolean => {
      if (!st.kinds[`${kind}s` as keyof ViewState["kinds"]]) return false;
      if (st.view === "layers") return key in layers.layer && layers.layer[key]! <= st.depth;
      if (shown !== null) return kind === "source" ? false : shown.nodes.has(key);
      return true;
    };

    const nodes: Drawn[] = [];
    const pos: Record<string, Pos> = st.field ? cache.field : cache.types;
    const typeAt = (id: string): Pos => (st.field ? cache.field : cache.types)[`type:${id}`] ?? [FORCE.width / 2, FORCE.height / 2];
    for (const t of g.types) {
      const key = `type:${t.id}`;
      if (visible(key, "type")) nodes.push({ key, kind: "type", at: typeAt(t.id), label: t.id, title: `${t.id}: ${t.title}`, classes: classesOf(key, ["type"], [t.id, t.title]) });
    }
    if (st.field) {
      for (const k of cache.fieldKeys) {
        const key = `column:${k}`;
        const c = byKey.get(k)!;
        if (visible(key, "column")) nodes.push({ key, kind: "column", at: cache.field[key]!, label: c.column, title: `${k}${c.type === null ? "" : ` (${c.type})`}`, classes: classesOf(key, ["column"], [k]) });
      }
      if (cache.fieldLeft > 0) notes.push(`${cache.fieldLeft} more column(s) are not drawn in Field view.`);
    } else if (st.kinds.columns) {
      const open = new Set(st.expanded);
      if (st.view !== "path" && st.node?.kind === "type") open.add(st.node.type);
      for (const t of g.types) {
        if (!open.has(t.id) || !nodes.some((n) => n.key === `type:${t.id}`)) continue;
        for (const sat of satellites(typeAt(t.id), t.columns)) {
          if (sat.key.startsWith("more:")) {
            nodes.push({ key: `more:${t.id}`, kind: "column", at: sat.at, label: `+${sat.key.slice(5)} more`, title: `${sat.key.slice(5)} more columns of ${t.id}: all are listed in the panel`, classes: ["node", "more"], more: true });
            continue;
          }
          const key = `column:${sat.key}`;
          const c = byKey.get(sat.key);
          nodes.push({ key, kind: "column", at: sat.at, label: c?.column ?? sat.key, title: sat.key, classes: classesOf(key, ["column", "satellite"], [sat.key]), satellite: true });
        }
      }
    }
    if (st.kinds.sources) {
      g.sources.forEach((src, i) => {
        const key = `source:${src.id}`;
        if (st.view === "layers" ? !(key in layers.layer && layers.layer[key]! <= st.depth) : st.view === "path") return;
        const tys = [...new Set(src.columns.map((k) => byKey.get(k)?.type).filter((t): t is string => t !== null && t !== undefined))];
        const pts = tys.map((t) => typeAt(t));
        const cx = pts.length === 0 ? FORCE.width / 2 : pts.reduce((a, p) => a + p[0], 0) / pts.length;
        const cy = pts.length === 0 ? FORCE.height / 2 : pts.reduce((a, p) => a + p[1], 0) / pts.length;
        const a = (2 * Math.PI * i) / Math.max(1, g.sources.length);
        nodes.push({ key, kind: "source", at: [Math.round((cx + 30 * Math.cos(a)) * 100) / 100, Math.round((cy + 30 * Math.sin(a)) * 100) / 100], label: src.id, title: `${src.id}: ${src.title}${src.confirmed ? "" : " (unconfirmed)"}`, classes: classesOf(key, ["source"], [src.id, src.title]) });
      });
    }
    void pos;
    const at = new Map(nodes.map((n) => [n.key, n]));
    const radius = (n: Drawn): number => (n.kind === "type" ? FORCE.r.type : n.kind === "source" ? FORCE.r.source : FORCE.r.column);

    // edges: every pivot's type edge (thin), the found ones and the plan's strong; column edges in Field view; links of satellites and sources
    const edgeEls: SVGElement[] = [];
    const arrowEls: SVGElement[] = [];
    const line = (a: Drawn, b: Drawn, classes: string, arrow: boolean): void => {
      const dx = b.at[0] - a.at[0], dy = b.at[1] - a.at[1];
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len;
      const p1: Pos = [a.at[0] + ux * radius(a), a.at[1] + uy * radius(a)];
      const tip: Pos = [b.at[0] - ux * radius(b), b.at[1] - uy * radius(b)];
      edgeEls.push(s("path", { class: `edge ${classes}`, points: [p1, tip] }));
      if (arrow) {
        const base: Pos = [tip[0] - ux * 9, tip[1] - uy * 9];
        arrowEls.push(s("path", { class: `arrow ${classes}`, points: [tip, [base[0] - uy * 4.5, base[1] + ux * 4.5], [base[0] + uy * 4.5, base[1] - ux * 4.5], tip] }));
      }
    };
    const seen = new Set<string>();
    const consider = (a: string, b: string, plain: boolean): void => {
      const id = `${a}>${b}`;
      if (seen.has(id)) return;
      const na = at.get(a), nb = at.get(b);
      if (na === undefined || nb === undefined) return;
      const inFound = onFound.typeEdges.has(id) || onFound.colEdges.has(id);
      const inPlan = onPlan.typeEdges.has(id) || onPlan.colEdges.has(id);
      if (shown !== null && !(st.pathShows === "plan" ? inPlan : inFound)) return;
      seen.add(id);
      const cls = [inFound ? "on-path" : "", inPlan ? "in-plan" : ""].filter((x) => x !== "").join(" ");
      if (plain || cls !== "") line(na, nb, cls, cls !== "");
    };
    for (const p of g.pivots) {
      for (const t of p.reaches) if (t !== p.from) consider(`type:${p.from}`, `type:${t}`, true);
      if (st.field) for (const a of p.in_columns) for (const b of p.out_columns) consider(`column:${a}`, `column:${b}`, true);
    }
    for (const id of [...onFound.typeEdges, ...onPlan.typeEdges, ...onFound.colEdges, ...onPlan.colEdges]) { const [a, b] = id.split(">"); consider(a!, b!, false); }
    if (st.field) for (const k of cache.fieldKeys) { const t = byKey.get(k)?.type; if (t !== null && t !== undefined && at.has(`column:${k}`) && at.has(`type:${t}`) && shown === null) line(at.get(`type:${t}`)!, at.get(`column:${k}`)!, "link", false); }
    for (const n of nodes) {
      if (n.satellite === true || n.more === true) {
        const owner = n.more === true ? n.key.slice(5) : byKey.get(n.key.slice(7))?.type;
        const o = owner === null || owner === undefined ? undefined : at.get(`type:${owner}`);
        if (o !== undefined) line(o, n, "link", false);
      }
      if (n.kind === "source") for (const t of new Set(g.sources.find((x) => `source:${x.id}` === n.key)!.columns.map((k) => byKey.get(k)?.type))) { const to = t === null || t === undefined ? undefined : at.get(`type:${t}`); if (to !== undefined) line(n, to, "link", false); }
    }

    const nodeEls = nodes.map((n): SVGElement => {
      const ref: NodeRef | null = n.more === true ? { kind: "type", type: n.key.slice(5) } : n.key.startsWith("type:") ? { kind: "type", type: n.key.slice(5) } : n.key.startsWith("column:") ? { kind: "column", column: n.key.slice(7) } : null;
      const act = (): void => {
        if (ref === null) return;
        const cur = store.state.node;
        if (n.more === true && cur !== null && cur.kind === "type" && ref.kind === "type" && cur.type === ref.type) return;
        select(ref);
      };
      return s("g", {
        class: n.classes.join(" "), data: { key: n.key }, translate: n.at, tabindex: 0, role: "button", name: n.title,
        on: {
          click: act,
          keydown: (e) => {
            const k = (e as KeyboardEvent).key;
            if (k === "Enter" || k === " ") { e.preventDefault(); act(); return; }
            const step = k === "ArrowRight" || k === "ArrowDown" ? 1 : k === "ArrowLeft" || k === "ArrowUp" ? -1 : 0;
            if (step === 0) return;
            e.preventDefault();
            const all = Array.from(svg.querySelectorAll("g.node")) as unknown as HTMLElement[];
            const i = all.indexOf(e.currentTarget as unknown as HTMLElement);
            all[(i + step + all.length) % all.length]?.focus();
          },
        },
      }, s("circle", { r: radius(n), cx: 0, cy: 0 }), s("text", { class: "label", x: radius(n) + 3, y: 4 }, n.label), s("title", null, n.title));
    });
    viewport.append(s("g", { class: "edges" }, ...edgeEls, ...arrowEls), s("g", { class: "nodes" }, ...nodeEls));
    note.textContent = notes.join(" ");
  }

  let saved = "";
  const repaint = (): void => {
    keepFocus(el, draw);
    const st = store.state;
    const v: ViewState = { view: st.view, depth: st.depth, kinds: st.kinds, pathShows: st.pathShows, field: st.field };
    const text = JSON.stringify(v);
    if (text !== saved) { saved = text; saveView(storage, v); }
  };
  store.subscribe(repaint);
  repaint();
  return el;
}
