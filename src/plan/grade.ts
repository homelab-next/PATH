// SPDX-License-Identifier: Apache-2.0
// Evidence grades, cost classes and gates for every pivot (explorer v2). Pure: it reads the registry only.
import { pivotWeight } from "../catalogue/manifests";
import type { PivotManifest, SourceManifest } from "../catalogue/manifests";
import type { Registry } from "../catalogue/registry";
import { COST_BOUNDS, COST_CLASSES, GRADES } from "./explorer-types";
import type { CostClass, EvidenceBasis, GateReason, Grade } from "./explorer-types";

/**
 * The grade of a pivot's evidence and why. An unconfirmed source is weak whatever the pivot declares (R4); else a declared grade;
 * else a complete inventory verifies; else a confirmed source is api-model. `tool-name` comes only by declaration.
 */
export function gradeOf(registry: Registry, p: PivotManifest): { evidence: Grade; basis: EvidenceBasis } {
  const source = registry.source(p.source);
  if (source !== null && !source.confirmed) return { evidence: "weak", basis: "unconfirmed-source" };
  if (p.evidence !== undefined) return { evidence: p.evidence, basis: "declared" };
  if (p.inventory !== null && registry.inventory(p.inventory)?.complete === true) return { evidence: "verified", basis: "complete-inventory" };
  return { evidence: "api-model", basis: "confirmed-source" };
}

/** The cost class of a weight (pivotWeight): 0 is free, then the fixed upper bounds, then XL. */
export function costClassOf(weight: number): CostClass {
  if (weight === 0) return "free";
  return weight <= COST_BOUNDS.S ? "S" : weight <= COST_BOUNDS.M ? "M" : weight <= COST_BOUNDS.L ? "L" : "XL";
}

/** A source that bills for a query (a per-lookup or per-terabyte price), which gates its hops even when the estimate rounds to free (C3). */
export function paidSource(source: Pick<SourceManifest, "cost">): boolean {
  return source.cost.per_tb !== undefined || source.cost.per_lookup !== undefined;
}

/** Why a hop needs a person's approval: it costs (a class above free, or a billing source), or its source is unconfirmed. */
export function gateOf(costClass: CostClass, confirmed: boolean, paid = false): GateReason[] {
  const gate: GateReason[] = [];
  if (costClass !== "free" || paid) gate.push("costly");
  if (!confirmed) gate.push("unconfirmed");
  return gate;
}

export const gradeRank = (g: Grade): number => GRADES.indexOf(g);
export const costRank = (c: CostClass): number => COST_CLASSES.indexOf(c);

/** The weakest of the grades (the largest rank). */
export function weakest(gs: readonly Grade[]): Grade {
  if (gs.length === 0) throw new RangeError("no grade given");
  return gs.reduce((a, b) => (gradeRank(b) > gradeRank(a) ? b : a));
}
/** The highest of the cost classes. */
export function highest(cs: readonly CostClass[]): CostClass {
  if (cs.length === 0) throw new RangeError("no cost class given");
  return cs.reduce((a, b) => (costRank(b) > costRank(a) ? b : a));
}

/** A pivot's weight, read from its own weight or its source's (a missing source weighs what the pivot says, else 0). */
export function weightOf(registry: Registry, p: PivotManifest): number {
  const s = registry.source(p.source);
  return s === null ? (p.weight ?? 0) : pivotWeight(p, s);
}
