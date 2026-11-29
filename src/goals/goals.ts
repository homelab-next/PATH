// SPDX-License-Identifier: Apache-2.0
import type { Observables } from "../catalogue/observables";
import type { Registry } from "../catalogue/registry";
import { catalogueOf } from "../catalogue/views";
import { explore, EXPLORE_CAPS } from "../plan/explore";
import { planRoutes, SEARCH_CAPS, goalKey } from "../plan/search";
import type { Start } from "../plan/search";
import type { TimeWindow } from "../types";
import { checkAnswer, recogniseStarts, takenTypes } from "./check";
import type { DroppedItem, GoalProposal, ProposedStart } from "./check";
import { ModelError } from "./model";
import type { GoalModel } from "./model";
import { cataloguePrompt, goalSchema, SYSTEM_PROMPT } from "./schema";

export const MAX_QUESTION = 2000;

/**
 * A question to proposed goals and starts. The model proposes under an enum schema; a deterministic check disposes.
 * Reachability is the route planner's (no source is reached: planning only). The explorer, from the value starts and the kept start
 * types, says which goals no route reaches; those are listed in `dropped` and stay in `goals`.
 */
export async function proposeGoals(
  deps: { registry: Registry; observables: Observables; model: GoalModel },
  input: { question: string; starts?: Start[]; window?: TimeWindow },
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
    const starts = [...capped.map((s) => ({ type: s.type, value: s.value })), ...start_types.map((t) => ({ type: t.type, value: null }))];
    explored = explore(registry, observables, { starts: starts.slice(0, EXPLORE_CAPS.starts), goals: checked.goals.map((g) => g.goal), window });
  } catch (err) {
    if (err instanceof RangeError) return { ok: false, reasons: [err.message] };
    throw err;
  }
  const goals = checked.goals.map((g) => {
    const key = goalKey(g.goal);
    return { goal: g.goal, key, why: g.why, reachable: (plan.goals.find((p) => p.key === key)?.routes.length ?? 0) > 0 };
  });
  const dropped: DroppedItem[] = [...checked.dropped];
  for (const g of explored.goals) {
    if (g.status !== "held" && g.routes.length === 0) dropped.push({ kind: "goal", id: g.key, reason: "no route reaches it from the proposed starts" });
  }
  return { ok: true, proposal: { goals, starts: capped, note: checked.note, model: model.id, start_types, dropped } };
}
