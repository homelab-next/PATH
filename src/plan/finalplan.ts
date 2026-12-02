// SPDX-License-Identifier: Apache-2.0
// The final plan (explorer v2): the person's picks, a route for a goal or one hop, assembled into a tree from the starts, with a summary
// line and a versioned, deterministic `path-plan/1` JSON that CASE can import later (R9, R19, R21). Pure and browser-safe: it imports
// only types and the constants.
import { COST_CLASSES, GRADES } from "./explorer-types";
import type { CostClass, GateReason, Grade, NodeRef } from "./explorer-types";

export interface DraftHop {
  pivot: string; title: string; pivot_hash: string; source: string; from: string; reaches: string[];
  in_columns: string[]; out_columns: string[]; evidence: Grade; cost_class: CostClass; weight: number; unit: string;
  needs_window: boolean; gate: GateReason[];
  /** The inventory the pivot looks its value up in, when it names one: how a hop arrives at an inventory goal. */
  inventory?: string | null;
}
/** goal: a goal key (`type:<id>`, `column:<key>`, `inventory:<id>`); null for a waypoint (one hop). */
export interface DraftPick { goal: string | null; hops: DraftHop[] }
/** A column start also says the type of its column: the planner needs it to hang the first hop. */
export type DraftStart = { kind: "type"; type: string } | { kind: "column"; column: string; type: string | null };
export type DraftGoal = NodeRef | { kind: "inventory"; inventory: string };
export interface PlanDraft { starts: DraftStart[]; goals: DraftGoal[]; picks: DraftPick[] }

export interface PlanStart { key: string; kind: "type" | "column"; type: string | null; column: string | null }
export interface PlanGoal { key: string; kind: "type" | "column" | "inventory"; type: string | null; column: string | null; inventory: string | null; committed: boolean; reached_by: string[] }
export interface PlanHop {
  id: string; parent: string | null; start: string; pivot: string; pivot_hash: string; title: string; source: string; from_type: string;
  in_columns: string[]; reaches: string[]; out_columns: string[]; goals: string[]; evidence: Grade; cost_class: CostClass; weight: number; unit: string;
  needs_window: boolean; gate: boolean; gate_reasons: GateReason[];
}
export interface PlanSummary { goals_committed: number; lookups: number; weakest_evidence: Grade | null; highest_cost: CostClass | null; gated_hops: number }
/** A pick the plan could not attach: `pick` is its number as the person counts them (1 is the first pick), `reason` says why. */
export interface RefusedPick { pick: number; reason: string }
export interface FinalPlan { starts: PlanStart[]; goals: PlanGoal[]; hops: PlanHop[]; summary: PlanSummary; refused: RefusedPick[] }

const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const aType = (t: string): string => `${/^[aeiou]/i.test(t) ? "an" : "a"} ${t}`;

export const startKey = (s: DraftStart): string => (s.kind === "type" ? `type:${s.type}` : `column:${s.column}`);
export const goalKey = (g: DraftGoal): string => (g.kind === "type" ? `type:${g.type}` : g.kind === "column" ? `column:${g.column}` : `inventory:${g.inventory}`);
const startType = (s: DraftStart): string | null => s.type;

/** A new draft with the route added as a pick for the goal. */
export function addRoute(d: PlanDraft, goal: string, hops: DraftHop[]): PlanDraft {
  return { ...d, picks: [...d.picks, { goal, hops: hops.map((h) => ({ ...h })) }] };
}
/** A new draft with one hop added by itself: it commits no goal. */
export function addWaypoint(d: PlanDraft, hop: DraftHop): PlanDraft {
  return { ...d, picks: [...d.picks, { goal: null, hops: [{ ...hop }] }] };
}
/** A new draft without the pick at `index` (unchanged when there is none). */
export function removePick(d: PlanDraft, index: number): PlanDraft {
  return { ...d, picks: d.picks.filter((_, i) => i !== index) };
}

interface Node { hop: DraftHop; parent: Node | null; start: number; children: Node[]; id: string }

const arrives = (h: DraftHop, g: DraftGoal): boolean =>
  g.kind === "type" ? h.reaches.includes(g.type) : g.kind === "column" ? h.out_columns.includes(g.column) : h.inventory === g.inventory;

/** Builds the tree: route picks first (the same tree in any order), then each waypoint. A pick no node and no start can feed is refused alone (listed in `refused`); the rest is built. */
export function assemblePlan(d: PlanDraft): FinalPlan {
  const roots: Node[][] = d.starts.map(() => []);
  const childOf = (siblings: Node[], hop: DraftHop, parent: Node | null, start: number): Node => {
    let n = siblings.find((x) => x.hop.pivot === hop.pivot);
    if (n === undefined) {
      n = { hop, parent, start, children: [], id: "" };
      siblings.push(n);
    }
    return n;
  };
  const refused: RefusedPick[] = [];
  const refuse = (i: number, hop: DraftHop): void => {
    refused.push({ pick: i + 1, reason: `pick ${i + 1}: ${hop.pivot} takes ${aType(hop.from)}, which the plan does not have` });
  };
  const firstStart = (type: string): number => d.starts.findIndex((s) => startType(s) === type);

  d.picks.forEach((pick, i) => {
    if (pick.goal === null || pick.hops.length === 0) return;
    const s = firstStart(pick.hops[0]!.from);
    if (s < 0) { refuse(i, pick.hops[0]!); return; }
    let at: Node | null = null;
    for (const h of pick.hops) at = childOf(at === null ? roots[s]! : at.children, h, at, s);
  });

  const order: Node[] = [];
  const walk = (n: Node): void => {
    n.children.sort((a, b) => byCode(a.hop.pivot, b.hop.pivot));
    order.push(n);
    n.children.forEach(walk);
  };
  const visit = (): void => {
    order.length = 0;
    roots.forEach((r) => { r.sort((a, b) => byCode(a.hop.pivot, b.hop.pivot)); r.forEach(walk); });
  };
  visit();
  // waypoints: placed in rounds until nothing more attaches, so a chain (ip>host, then host>user) holds in any click order
  let pending = d.picks.map((pick, i) => ({ pick, i })).filter(({ pick }) => pick.goal === null && pick.hops.length > 0);
  while (pending.length > 0) {
    const snapshot = [...order];
    const left: typeof pending = [];
    let placed = false;
    for (const w of pending) {
      const h = w.pick.hops[0]!;
      const under = snapshot.find((n) => n.hop.reaches.includes(h.from));
      if (under === undefined) { left.push(w); continue; }
      childOf(under.children, h, under, under.start);
      placed = true;
    }
    if (!placed) {
      // nothing hangs under a node: the first start of the from-type takes it; what no start can take is refused
      const still: typeof pending = [];
      for (const w of left) {
        const h = w.pick.hops[0]!;
        const s = firstStart(h.from);
        if (s < 0) { still.push(w); continue; }
        childOf(roots[s]!, h, null, s);
        placed = true;
      }
      if (!placed) { for (const w of still) refuse(w.i, w.pick.hops[0]!); pending = []; } else pending = still;
    } else pending = left;
    visit();
  }
  visit();
  order.forEach((n, i) => { n.id = `h${i + 1}`; });

  const goals = d.goals.filter((g, i) => d.goals.findIndex((x) => goalKey(x) === goalKey(g)) === i);
  const picked = new Set<string>();
  d.picks.forEach((pick, i) => {
    if (pick.goal === null || refused.some((r) => r.pick === i + 1)) return;
    const g = goals.find((x) => goalKey(x) === pick.goal);
    if (g !== undefined && pick.hops.some((h) => arrives(h, g))) picked.add(pick.goal);
  });
  const planGoals: PlanGoal[] = goals.map((g) => ({
    key: goalKey(g), kind: g.kind, type: g.kind === "type" ? g.type : null, column: g.kind === "column" ? g.column : null,
    inventory: g.kind === "inventory" ? g.inventory : null, committed: picked.has(goalKey(g)),
    reached_by: order.filter((n) => arrives(n.hop, g)).map((n) => n.id),
  }));
  const hops: PlanHop[] = order.map((n) => ({
    id: n.id, parent: n.parent === null ? null : n.parent.id, start: startKey(d.starts[n.start]!), pivot: n.hop.pivot, pivot_hash: n.hop.pivot_hash,
    title: n.hop.title, source: n.hop.source, from_type: n.hop.from, in_columns: [...n.hop.in_columns], reaches: [...n.hop.reaches],
    out_columns: [...n.hop.out_columns], goals: goals.filter((g) => arrives(n.hop, g)).map(goalKey), evidence: n.hop.evidence, cost_class: n.hop.cost_class,
    weight: n.hop.weight, unit: n.hop.unit, needs_window: n.hop.needs_window, gate: n.hop.gate.length > 0, gate_reasons: [...n.hop.gate],
  }));
  const rank = (g: Grade): number => GRADES.indexOf(g);
  const costRank = (c: CostClass): number => COST_CLASSES.indexOf(c);
  const summary: PlanSummary = {
    goals_committed: planGoals.filter((g) => g.committed).length, lookups: hops.length,
    weakest_evidence: hops.length === 0 ? null : hops.map((h) => h.evidence).reduce((a, b) => (rank(b) > rank(a) ? b : a)),
    highest_cost: hops.length === 0 ? null : hops.map((h) => h.cost_class).reduce((a, b) => (costRank(b) > costRank(a) ? b : a)),
    gated_hops: hops.filter((h) => h.gate).length,
  };
  const starts: PlanStart[] = d.starts.map((s) => ({ key: startKey(s), kind: s.kind, type: startType(s), column: s.kind === "column" ? s.column : null }));
  return { starts, goals: planGoals, hops, summary, refused: refused.sort((a, b) => a.pick - b.pick) };
}

/** The plan as text: stable key order, no timestamps, two-space indent and a final newline. */
export function planJson(p: FinalPlan, pathVersion: string): string {
  const obj = {
    format: "path-plan", version: 1, path_version: pathVersion,
    starts: p.starts.map((s) => ({ key: s.key, kind: s.kind, type: s.type, column: s.column })),
    goals: p.goals.map((g) => ({ key: g.key, kind: g.kind, type: g.type, column: g.column, inventory: g.inventory, committed: g.committed, reached_by: g.reached_by })),
    hops: p.hops.map((h) => ({
      id: h.id, parent: h.parent, start: h.start, pivot: h.pivot, pivot_hash: h.pivot_hash, title: h.title, source: h.source, from_type: h.from_type,
      in_columns: h.in_columns, reaches: h.reaches, out_columns: h.out_columns, goals: h.goals, evidence: h.evidence, cost_class: h.cost_class,
      weight: h.weight, unit: h.unit, needs_window: h.needs_window, gate: h.gate, gate_reasons: h.gate_reasons,
    })),
    summary: {
      goals_committed: p.summary.goals_committed, lookups: p.summary.lookups, weakest_evidence: p.summary.weakest_evidence,
      highest_cost: p.summary.highest_cost, gated_hops: p.summary.gated_hops,
    },
  };
  const out = p.refused.length === 0 ? obj : { ...obj, refused: p.refused.map((r) => ({ pick: r.pick, reason: r.reason })) };
  return `${JSON.stringify(out, null, 2)}\n`;
}

export function summaryLine(p: FinalPlan): string {
  const s = { ...p.summary, refused: p.refused.length };
  return `${s.goals_committed} goal(s) committed · ${s.lookups} distinct lookup(s) to run · weakest evidence ${s.weakest_evidence ?? "none"} · highest cost ${s.highest_cost ?? "none"} · ${s.gated_hops} gated hop(s)${s.refused === 0 ? "" : ` · ${s.refused} pick${s.refused === 1 ? "" : "s"} refused`}`;
}

/** One line per start and per hop: the hop's reached types are those its path to the start has not reached yet (all of them if none is new). */
export function treeLines(p: FinalPlan): string[] {
  const lines: string[] = [];
  const typeOfStart = new Map(p.starts.map((s) => [s.key, s.type]));
  const emit = (h: PlanHop, depth: number, seen: Set<string>): void => {
    const fresh = h.reaches.filter((t) => t !== h.from_type && !seen.has(t));
    const shown = (fresh.length > 0 ? fresh : h.reaches).join(", ");
    lines.push(`${"  ".repeat(depth)}→ ${shown} [${h.pivot}, ${h.evidence}, cost ${h.cost_class}]${h.gate ? " ⚠ gate" : ""}`);
    const next = new Set([...seen, ...h.reaches]);
    for (const c of p.hops.filter((x) => x.parent === h.id)) emit(c, depth + 1, next);
  };
  for (const s of p.starts) {
    lines.push(`${s.kind === "column" ? s.column! : s.type!} (have)`);
    const seen = new Set<string>(typeOfStart.get(s.key) === null ? [] : [typeOfStart.get(s.key)!]);
    for (const h of p.hops.filter((x) => x.parent === null && x.start === s.key)) emit(h, 1, seen);
  }
  return lines;
}
