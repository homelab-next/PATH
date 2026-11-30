// SPDX-License-Identifier: Apache-2.0
// Suggest paths without a network (explorer v2): words of the situation are matched against the catalogue's own words (type ids and
// titles, tags, column names and meanings), and cue words decide which matches are starts and which goals. Pure over an ExplorerGraph;
// it imports only types, so the page may bundle it.
import type { ExplorerGraph } from "./explorer-types";

export const STOPWORDS: ReadonlySet<string> = new Set(
  "a an and are as at be but by can do for from get had has have i if in into is it its me my of on or our see so that the their them then there these they this those to too was we what when where which who why will with would you".split(" "),
);
const START_CUES: ReadonlySet<string> = new Set(["have", "had", "got", "given", "from", "starting", "know", "known"]);
const GOAL_CUES: ReadonlySet<string> = new Set(["want", "find", "see", "tie", "reach", "get", "related", "linkages", "link", "to"]);
const MAX_PER_ROLE = 5;

const tokensOf = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t !== "");
const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface SuggestMatch { type: string; score: number; words: string[]; role: "start" | "goal" }

/**
 * Score of a type = 3 x distinct text tokens among its id words + 2 x those among its title and tag words (not counted before) + 1 x those
 * among the words of its columns' names and meanings (not counted before); proposed from 2. Roles come from the cues, clause by clause.
 */
export function suggestOffline(graph: ExplorerGraph, text: string): { starts: string[]; goals: string[]; matches: SuggestMatch[]; note: string } {
  const all = tokensOf(text);
  const present = new Set(all.filter((t) => !STOPWORDS.has(t)));
  const columns = new Map(graph.columns.map((c) => [c.key, c]));
  const scored: { type: string; score: number; words: string[] }[] = [];
  for (const t of graph.types) {
    const idWords = new Set(tokensOf(t.id));
    const titleWords = new Set([...tokensOf(t.title), ...t.tags.flatMap(tokensOf)]);
    const noteWords = new Set(t.columns.flatMap((k) => { const c = columns.get(k); return c === undefined ? [] : [...tokensOf(c.column), ...tokensOf(c.meaning)]; }));
    let score = 0;
    const words = new Set<string>();
    const counted = new Set<string>();
    for (const [set, weight] of [[idWords, 3], [titleWords, 2], [noteWords, 1]] as const) {
      for (const w of present) {
        if (!set.has(w) || counted.has(w)) continue;
        counted.add(w);
        score += weight;
        words.add(w);
      }
    }
    if (score >= 2) scored.push({ type: t.id, score, words: [...words].sort(byCode) });
  }

  // roles: per clause, the cue words set the mode; a matched token votes for its types in the current mode (neutral counts as goal)
  const votes = new Map<string, { start: number; goal: number }>();
  for (const clause of text.toLowerCase().split(/[.;!?\n]+/)) {
    let mode: "neutral" | "start" | "goal" = "neutral";
    for (const tok of tokensOf(clause)) {
      if (START_CUES.has(tok)) mode = "start";
      if (GOAL_CUES.has(tok)) mode = "goal";
      if (STOPWORDS.has(tok)) continue;
      for (const m of scored) {
        if (!m.words.includes(tok)) continue;
        const v = votes.get(m.type) ?? { start: 0, goal: 0 };
        if (mode === "start") v.start++;
        else v.goal++;
        votes.set(m.type, v);
      }
    }
  }
  const matches: SuggestMatch[] = scored
    .map((m) => ({ ...m, role: ((votes.get(m.type)?.start ?? 0) > 0 && votes.get(m.type)!.start >= votes.get(m.type)!.goal ? "start" : "goal") as "start" | "goal" }))
    .sort((a, b) => b.score - a.score || byCode(a.type, b.type));
  const starts = matches.filter((m) => m.role === "start").slice(0, MAX_PER_ROLE).map((m) => m.type);
  const goals = matches.filter((m) => m.role === "goal").slice(0, MAX_PER_ROLE).map((m) => m.type);
  const note = matches.length === 0
    ? "offline keyword mapping (no network): no catalogue word matched"
    : `offline keyword mapping (no network): ${starts.length} start(s), ${goals.length} goal(s) from catalogue words`;
  return { starts, goals, matches, note };
}
