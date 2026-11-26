// SPDX-License-Identifier: Apache-2.0
// What the page knows, in one place: views read `state` and call `update`, and repaint when told. Nothing is saved.
import type { Catalogue } from "../catalogue/views";
import type { GoalProposal } from "../goals/check";
import type { Goal, RoutePlan } from "../plan/search";
import type { Health } from "./api";
import { emptyValues } from "./valuegraph";
import type { ValueGraph } from "./valuegraph";

/** A pasted value and the type it is taken to be (null: no type, not sent). */
export interface StartItem { value: string; type: string | null }
export interface State {
  health: Health | null;
  catalogue: Catalogue | null;
  starts: StartItem[];
  goals: Goal[];
  window: { from: string | null; to: string | null };
  plan: RoutePlan | null;
  planError: string | null;
  /** The route whose hops the Types graph marks. */
  route: { goal: string; index: number } | null;
  proposal: GoalProposal | null;
  tab: "types" | "values";
  values: ValueGraph;
  /** A type id on the Types tab, a value key on the Values tab. */
  selected: string | null;
  /** The service answered 401: the page asks for a token. */
  needToken: boolean;
}

export class Store {
  state: State = {
    health: null, catalogue: null, starts: [], goals: [], window: { from: null, to: null }, plan: null, planError: null, route: null, proposal: null,
    tab: "types", values: emptyValues([]), selected: null, needToken: false,
  };
  private readonly listeners = new Set<() => void>();

  /** True once the page is torn down: a timer that fires after that does nothing. */
  closed = false;

  update(patch: Partial<State>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of [...this.listeners]) fn();
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }
}

/** The starts the service is sent: those with a type. */
export const typedStarts = (state: State): { type: string; value: string }[] => state.starts.filter((s): s is { value: string; type: string } => s.type !== null).map((s) => ({ type: s.type, value: s.value }));
