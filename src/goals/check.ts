// SPDX-License-Identifier: Apache-2.0
import type { Json } from "../base/canonical";
import { isPlainObject } from "../base/canonical";
import { validate } from "../base/schema";
import type { Observables } from "../catalogue/observables";
import type { Registry } from "../catalogue/registry";
import type { Catalogue } from "../catalogue/views";
import { CONTROL } from "../connectors/shared";
import { aType } from "../plan/explore";
import type { Goal } from "../plan/search";
import { goalSchema } from "./schema";

/** `reachable`: the old planner reaches it from the value starts, or the explorer finds a route from every start. `reason`: why there is
 * no route (null when reachable); proposeGoals always sets it. A goal with a reason can still be accepted: the person overrules. */
export interface ProposedGoal { goal: Goal; key: string; why: string; reachable: boolean; reason?: string | null }
export interface ProposedStart { type: string; value: string; why: string; from: "question" | "model" }
export interface ProposedStartType { type: string; why: string; from: "model" }
export interface DroppedItem { kind: "start" | "goal"; id: string; reason: string }
export interface GoalProposal {
  goals: ProposedGoal[]; starts: ProposedStart[]; note: string; model: string;
  /** Kinds of value the analyst has without a value; never a value start's type (that one is merged into it). */
  start_types: ProposedStartType[];
  /** What the catalogue check took out, and why: a start type no pivot takes, a goal no pivot reaches. A dropped goal stays in `goals`. */
  dropped: DroppedItem[];
}

const WHY_MAX = 240;
const CONTROLS = new RegExp(CONTROL.source, "g");
const text = (s: string): string => s.replace(CONTROLS, "").slice(0, WHY_MAX);

const LEADING = /^["'()[\]<>,;:!?]+/;
const TRAILING = /["'()[\]<>,;:!?.]+$/;

/** The values of the question that name a type, found without a model: whitespace-separated pieces with punctuation stripped. */
export function recogniseStarts(question: string, observables: Observables): ProposedStart[] {
  const out: ProposedStart[] = [];
  for (const piece of question.split(/\s+/)) {
    const value = piece.replace(LEADING, "").replace(TRAILING, "");
    if (value === "") continue;
    const type = observables.recognise(value);
    if (type !== null && !out.some((s) => s.type === type && s.value === value)) out.push({ type, value, why: "named in the question", from: "question" });
  }
  return out;
}

/** The types some non-profile pivot takes: the only start types a route can leave from. */
export function takenTypes(registry: Registry): Set<string> {
  return new Set(registry.pivots().filter((p) => p.profile !== true).map((p) => p.from));
}

/**
 * Disposes of a model's answer: schema, ids of the right kind, then silently drops what the question and the types do not support.
 * A proposed start type is dropped, with the reason, when no pivot in `takes` takes it (by default, every catalogue pivot's from-type;
 * the caller with a registry passes `takenTypes`), and merged silently when it is already a value start's type.
 */
export function checkAnswer(catalogue: Catalogue, observables: Observables, question: string, answer: Json, takes?: ReadonlySet<string>):
  { goals: { goal: Goal; why: string }[]; starts: ProposedStart[]; start_types: ProposedStartType[]; dropped: DroppedItem[]; note: string } | { problems: string[] } {
  // An answer written before v0.5.0 has no start_types: it checks as if it had none. The model is still asked for them, strictly.
  if (isPlainObject(answer) && !("start_types" in answer)) answer = { ...answer, start_types: [] } as Json;
  const errors = validate(goalSchema(catalogue), answer);
  if (errors.length > 0) {
    const e = errors[0]!;
    return { problems: [`the answer does not match the schema: ${e.path === "" ? "" : `${e.path} `}${e.message}`] };
  }
  const a = answer as { goals: { kind: string; id: string; why: string }[]; starts: { type: string; value: string; why: string }[]; start_types: { type: string; why: string }[]; note: string };
  const types = new Set(catalogue.types.map((t) => t.id));
  const inventories = new Set(catalogue.inventories.map((i) => i.id));
  const problems: string[] = [];
  const goals: { goal: Goal; why: string }[] = [];
  const seen = new Set<string>();
  a.goals.forEach((g, i) => {
    if (g.kind === "type" ? !types.has(g.id) : !inventories.has(g.id)) {
      problems.push(`goal ${i + 1}: ${g.id} is not ${g.kind === "type" ? "a type" : "an inventory"}`);
      return;
    }
    const key = `${g.kind}:${g.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    goals.push({ goal: g.kind === "type" ? { kind: "type", type: g.id } : { kind: "inventory", inventory: g.id }, why: text(g.why) });
  });
  if (problems.length > 0) return { problems };
  const starts: ProposedStart[] = [];
  for (const s of a.starts) {
    if (!question.includes(s.value) || !observables.matches(s.type, s.value)) continue;
    if (starts.some((x) => x.type === s.type && x.value === s.value)) continue;
    starts.push({ type: s.type, value: s.value, why: text(s.why), from: "model" });
  }
  const takers = takes ?? new Set(catalogue.pivots.map((p) => p.from));
  const start_types: ProposedStartType[] = [];
  const dropped: DroppedItem[] = [];
  for (const t of a.start_types) {
    if (starts.some((s) => s.type === t.type) || start_types.some((x) => x.type === t.type) || dropped.some((d) => d.id === t.type)) continue;
    if (!takers.has(t.type)) dropped.push({ kind: "start", id: t.type, reason: `no pivot takes ${aType(t.type)}` });
    else start_types.push({ type: t.type, why: text(t.why), from: "model" });
  }
  return { goals, starts, start_types, dropped, note: text(a.note) };
}
