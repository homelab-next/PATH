// SPDX-License-Identifier: Apache-2.0
import type { Json } from "../base/canonical";
import { validate } from "../base/schema";
import type { Observables } from "../catalogue/observables";
import type { Catalogue } from "../catalogue/views";
import { CONTROL } from "../connectors/shared";
import type { Goal } from "../plan/search";
import { goalSchema } from "./schema";

export interface ProposedGoal { goal: Goal; key: string; why: string; reachable: boolean }
export interface ProposedStart { type: string; value: string; why: string; from: "question" | "model" }
export interface GoalProposal { goals: ProposedGoal[]; starts: ProposedStart[]; note: string; model: string }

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

/** Disposes of a model's answer: schema, ids of the right kind, then silently drops what the question and the types do not support. */
export function checkAnswer(catalogue: Catalogue, observables: Observables, question: string, answer: Json):
  { goals: { goal: Goal; why: string }[]; starts: ProposedStart[]; note: string } | { problems: string[] } {
  const errors = validate(goalSchema(catalogue), answer);
  if (errors.length > 0) {
    const e = errors[0]!;
    return { problems: [`the answer does not match the schema: ${e.path === "" ? "" : `${e.path} `}${e.message}`] };
  }
  const a = answer as { goals: { kind: string; id: string; why: string }[]; starts: { type: string; value: string; why: string }[]; note: string };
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
  return { goals, starts, note: text(a.note) };
}
