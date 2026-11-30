// SPDX-License-Identifier: Apache-2.0
// Explorer v2, Task 5: Suggest paths from catalogue words alone, no network.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STOPWORDS, suggestOffline } from "../../src/plan/suggest";
import type { ExplorerGraph, ExplorerType } from "../../src/plan/explorer-types";
import { V2_GRAPH } from "./v2-graph-literal";

const TEXT = "I have an ip, an email and a file_hash and want to tie them to an aws_account, a domain and related actor and url activity";

test("the screenshot's sentence: starts and goals, by score then id", () => {
  const r = suggestOffline(V2_GRAPH, TEXT);
  // scores by the rules: file_hash 6 (id words file, hash), aws_account 6 (aws, account), the single-word ids 3 each
  expect(r.starts).toEqual(["file_hash", "email", "ip"]);
  expect(r.goals).toEqual(["aws_account", "actor", "domain", "url"]);
  expect(r.matches).toEqual([
    { type: "aws_account", score: 6, words: ["account", "aws"], role: "goal" },
    { type: "file_hash", score: 6, words: ["file", "hash"], role: "start" },
    { type: "actor", score: 3, words: ["actor"], role: "goal" },
    { type: "domain", score: 3, words: ["domain"], role: "goal" },
    { type: "email", score: 3, words: ["email"], role: "start" },
    { type: "ip", score: 3, words: ["ip"], role: "start" },
    { type: "url", score: 3, words: ["url"], role: "goal" },
  ]);
  expect(r.note).toBe("offline keyword mapping (no network): 3 start(s), 4 goal(s) from catalogue words");
});
test("text with no catalogue word: the no-match note", () => {
  const r = suggestOffline(V2_GRAPH, "something entirely different, with zebra");
  expect(r).toEqual({ starts: [], goals: [], matches: [], note: "offline keyword mapping (no network): no catalogue word matched" });
  expect(suggestOffline(V2_GRAPH, "").note).toBe("offline keyword mapping (no network): no catalogue word matched");
});
const small = (types: Partial<ExplorerType>[], columns: ExplorerGraph["columns"] = []): ExplorerGraph =>
  ({ ...V2_GRAPH, pivots: [], sources: [], columns, types: types.map((t) => ({ id: "x", title: "X", normalise: "", stix: [], tags: [], columns: [], ...t })) });
test("a word only in a column's meaning (score 1) is not proposed; in a column's name and meaning it is still one point", () => {
  const g = small([{ id: "thing", title: "Thing", columns: ["s.t.c"] }], [{ key: "s.t.c", source: "s", table: "t", column: "c", type: "thing", derived: false, via: null, meaning: "holds a zebra" }]);
  expect(suggestOffline(g, "zebra").matches).toEqual([]);
  expect(suggestOffline(g, "thing")).toMatchObject({ goals: ["thing"] });
});
test("title and tag words score 2, id words 3, and a word is counted once", () => {
  const g = small([{ id: "alpha", title: "Widget", tags: ["gadget"] }, { id: "beta", title: "Beta thing", tags: ["beta"] }]);
  expect(suggestOffline(g, "widget").matches).toEqual([{ type: "alpha", score: 2, words: ["widget"], role: "goal" }]);
  expect(suggestOffline(g, "gadget").matches).toEqual([{ type: "alpha", score: 2, words: ["gadget"], role: "goal" }]);
  expect(suggestOffline(g, "beta").matches).toEqual([{ type: "beta", score: 3, words: ["beta"], role: "goal" }]);
});
test("cues: neutral counts as goal; a clause boundary resets the mode; start wins a tie", () => {
  expect(suggestOffline(V2_GRAPH, "email").goals).toEqual(["email"]);
  expect(suggestOffline(V2_GRAPH, "I have an email. Find the domain").starts).toEqual(["email"]);
  expect(suggestOffline(V2_GRAPH, "I have an email. Find the domain").goals).toEqual(["domain"]);
  // after "have" in a clause, a type is a start; the next clause begins neutral, so a bare type is a goal
  expect(suggestOffline(V2_GRAPH, "have ip; domain").starts).toEqual(["ip"]);
  expect(suggestOffline(V2_GRAPH, "have ip; domain").goals).toEqual(["domain"]);
  // a type voted for as start and as goal in equal numbers is a start, and never both
  const r = suggestOffline(V2_GRAPH, "have ip. find ip");
  expect(r.starts).toEqual(["ip"]);
  expect(r.goals).toEqual([]);
  expect(suggestOffline(V2_GRAPH, "given ip, from email, know domain").starts).toEqual(["domain", "email", "ip"]);
});
test("at most five starts and five goals", () => {
  const many = small(Array.from({ length: 12 }, (_, i) => ({ id: `t${String(i).padStart(2, "0")}`, title: "Widget" })));
  expect(suggestOffline(many, "have widget").starts).toEqual(["t00", "t01", "t02", "t03", "t04"]);
  expect(suggestOffline(many, "find widget").goals).toEqual(["t00", "t01", "t02", "t03", "t04"]);
  expect(suggestOffline(many, "find widget").starts).toEqual([]);
});
test("hostile text is never echoed except as [a-z0-9] tokens inside `words`", () => {
  const r = suggestOffline(V2_GRAPH, '<script>alert("ip")</script> ip & "><img src=x onerror=1>');
  expect(JSON.stringify(r)).not.toContain("<");
  for (const m of r.matches) for (const w of m.words) expect(w).toMatch(/^[a-z0-9]+$/);
  expect(r.goals).toEqual(["ip"]);
});
test("the stop words are exactly the listed ones", () => {
  expect([...STOPWORDS].sort()).toEqual("a an and are as at be but by can do for from get had has have i if in into is it its me my of on or our see so that the their them then there these they this those to too was we what when where which who why will with would you".split(" ").sort());
});
test("suggest.ts imports only types and ./explorer-types", () => {
  const src = readFileSync(join(import.meta.dir, "..", "..", "src", "plan", "suggest.ts"), "utf8");
  const imports = [...src.matchAll(/^import\s+(type\s+)?[^;]*?from\s+"([^"]+)";/gm)].filter((m) => m[1] === undefined).map((m) => m[2]);
  expect(imports.filter((i) => i !== "./explorer-types")).toEqual([]);
});
