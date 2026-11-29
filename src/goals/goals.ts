// SPDX-License-Identifier: Apache-2.0
import type { Observables } from "../catalogue/observables";
import type { Registry } from "../catalogue/registry";
import { catalogueOf } from "../catalogue/views";
import { aType, explore, EXPLORE_CAPS, reachOf } from "../plan/explore";
import { planRoutes, SEARCH_CAPS, goalKey } from "../plan/search";
import type { Goal, Start } from "../plan/search";
import type { TimeWindow } from "../types";
import { checkAnswer, recogniseStarts, takenTypes } from "./check";
import type { DroppedItem, GoalProposal, ProposedGoal, ProposedStart } from "./check";
import { ModelError } from "./model";
import type { GoalModel } from "./model";
import { cataloguePrompt, goalSchema, SYSTEM_PROMPT } from "./schema";

export const MAX_QUESTION = 2000;

/**
 * A question to proposed goals and starts. The model proposes under an enum schema; a deterministic check disposes.
 * Reachability is planning only (no source is reached): a goal is reachable when the old planner reaches it from the value starts or the
 * explorer finds a route from the value starts, the page's start types and the model's kept start types. A goal with no route keeps its
 * Accept (the person overrules) and carries the explorer's reason. Only a goal the catalogue check refuses (no pivot reaches its type, or
 * none asks its inventory) is listed in `dropped`; it stays in `goals`.
 */
export async function proposeGoals(
  deps: { registry: Registry; observables: Observables; model: GoalModel },
  input: { question: string; starts?: Start[]; start_types?: string[]; window?: TimeWindow },
): Promise<{ ok: true; proposal: GoalProposal } | { ok: false; reasons: string[] }> {
  const { registry, observables, model } = deps;
  const { question } = input;
  if (question.length < 1 || question.length > MAX_QUESTION) return { ok: false, reasons: [`the question must be 1 to ${MAX_QUESTION} characters`] };
  const catalogue = catalogueOf(registry);
  const takes = takenTypes(registry);
  const schema = goalSchema(catalogue);
  const system = `${SYSTEM_PROMPT}\n\n${cataloguePrompt(catalogue)}`;
  const given = (input.starts ?? []).filter((s) => observables.matches(s.type, s.value));
  const recognised = recogniseStarts(question, observables);
  const user = [
    `Question: ${question}`,
    ...(given.length > 0 ? ["", "Values already given:", ...given.map((s) => `- ${s.type}: ${s.value}`)] : []),
    ...(recognised.length > 0 ? ["", "Values found in the question:", ...recognised.map((s) => `- ${s.type}: ${s.value}`)] : []),
  ].join("\n");

  let checked: ReturnType<typeof checkAnswer> | null = null;
  let problems: string[] = [];
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const text = attempt === 0 ? user : `${user}\n\nYour last answer was refused: ${problems.join("; ")}`;
      checked = checkAnswer(catalogue, observables, question, await model.ask({ system, user: text, schema }), takes);
      if ("goals" in checked) break;
      problems = checked.problems;
    }
  } catch (err) {
    if (err instanceof ModelError) return { ok: false, reasons: [err.message] };
    throw err;
  }
  if (checked === null || !("goals" in checked)) return { ok: false, reasons: problems };

  const starts: ProposedStart[] = [];
  const add = (s: ProposedStart): void => {
    if (!starts.some((x) => x.type === s.type && x.value === s.value)) starts.push(s);
  };
  for (const s of given) add({ type: s.type, value: s.value, why: "given with the question", from: "question" });
  for (const s of recognised) add(s);
  for (const s of checked.starts) add(s);
  const capped = starts.slice(0, SEARCH_CAPS.starts);

  // a start type already held as a value is the value start's
  const start_types = checked.start_types.filter((t) => !capped.some((s) => s.type === t.type));
  const window = input.window ?? { from: null, to: null };
  let plan: ReturnType<typeof planRoutes>;
  let explored: ReturnType<typeof explore>;
  try {
    plan = planRoutes(registry, observables, { starts: capped.map((s) => ({ type: s.type, value: s.value })), goals: checked.goals.map((g) => g.goal), window });
    // the value starts, then the page's start types, then the model's: each type with no value once
    const starts: { type: string; value: string | null }[] = capped.map((s) => ({ type: s.type, value: s.value }));
    const seen = new Set(starts.map((s) => s.type));
    for (const t of [...(input.start_types ?? []), ...start_types.map((x) => x.type)]) {
      if (seen.has(t)) continue;
      seen.add(t);
      starts.push({ type: t, value: null });
    }
    explored = explore(registry, observables, { starts: starts.slice(0, EXPLORE_CAPS.starts), goals: checked.goals.map((g) => g.goal), window });
  } catch (err) {
    if (err instanceof RangeError) return { ok: false, reasons: [err.message] };
    throw err;
  }
  const pivots = registry.pivots().filter((p) => p.profile !== true);
  /** The catalogue check: a goal no pivot can ever arrive at. */
  const refusedBy = (g: Goal): string | null => {
    if (g.kind === "type") return pivots.some((p) => reachOf(p).includes(g.type)) ? null : `no pivot reaches ${aType(g.type)}`;
    return pivots.some((p) => p.inventory === g.inventory) ? null : `no pivot asks ${g.inventory}`;
  };
  const dropped: DroppedItem[] = [...checked.dropped];
  const goals: ProposedGoal[] = checked.goals.map((g) => {
    const key = goalKey(g.goal);
    const found = explored.goals.find((x) => x.key === key);
    const reachable = (plan.goals.find((p) => p.key === key)?.routes.length ?? 0) > 0 || (found?.routes.length ?? 0) > 0;
    const refused = refusedBy(g.goal);
    if (refused !== null) dropped.push({ kind: "goal", id: key, reason: refused });
    // the reason and reachable never disagree: a reachable goal has none
    const reason = reachable ? null : refused ?? found?.reason ?? "no route reaches it from the proposed starts";
    return { goal: g.goal, key, why: g.why, reachable, reason };
  });
  return { ok: true, proposal: { goals, starts: capped, note: checked.note, model: model.id, start_types, dropped } };
}
