// SPDX-License-Identifier: Apache-2.0
// The view state the page keeps for the session (design: "per session"): the view, the layer depth, the kind toggles, what Path shows and Field
// view. Nothing else is stored, and every read and write is in try/catch. It never changes the plan.

export interface ViewState {
  view: "all" | "layers" | "path";
  depth: number;
  kinds: { types: boolean; columns: boolean; sources: boolean };
  pathShows: "found" | "plan";
  field: boolean;
}
export const SESSION_KEY = "path-explorer-view/1";
export const DEFAULT_VIEW: ViewState = { view: "all", depth: 1, kinds: { types: true, columns: true, sources: false }, pathShows: "found", field: false };

const copy = (v: ViewState): ViewState => ({ ...v, kinds: { ...v.kinds } });

/** What the storage holds, or the defaults when it is missing, throws, or holds anything that is not a view state. */
export function loadView(storage: Storage | null): ViewState {
  try {
    if (storage === null) return copy(DEFAULT_VIEW);
    const raw = storage.getItem(SESSION_KEY);
    if (raw === null) return copy(DEFAULT_VIEW);
    const o = JSON.parse(raw) as Record<string, unknown>;
    const k = o.kinds as Record<string, unknown> | null;
    if (typeof o !== "object" || o === null || Array.isArray(o) || typeof k !== "object" || k === null) return copy(DEFAULT_VIEW);
    const ok = (o.view === "all" || o.view === "layers" || o.view === "path") && Number.isInteger(o.depth) && (o.depth as number) >= 0 && (o.depth as number) <= 6
      && typeof k.types === "boolean" && typeof k.columns === "boolean" && typeof k.sources === "boolean"
      && (o.pathShows === "found" || o.pathShows === "plan") && typeof o.field === "boolean";
    if (!ok) return copy(DEFAULT_VIEW);
    return { view: o.view as ViewState["view"], depth: o.depth as number, kinds: { types: k.types as boolean, columns: k.columns as boolean, sources: k.sources as boolean }, pathShows: o.pathShows as ViewState["pathShows"], field: o.field as boolean };
  } catch {
    return copy(DEFAULT_VIEW);
  }
}

export function saveView(storage: Storage | null, v: ViewState): void {
  try {
    storage?.setItem(SESSION_KEY, JSON.stringify({ view: v.view, depth: v.depth, kinds: v.kinds, pathShows: v.pathShows, field: v.field }));
  } catch { /* storage is blocked or full: the view simply is not kept */ }
}
