// SPDX-License-Identifier: Apache-2.0
// The shapes and constants explorer v2 shares between the planner, the service and the page. Type-only exports plus the constants; it
// imports nothing at run time, so the page may bundle it.

export const GRADES = ["verified", "api-model", "tool-name", "weak"] as const; // strongest first
export type Grade = (typeof GRADES)[number];
export const COST_CLASSES = ["free", "S", "M", "L", "XL"] as const; // cheapest first
export type CostClass = (typeof COST_CLASSES)[number];
/** Upper bounds (inclusive) on pivotWeight for S, M, L; weight 0 is free; above L's bound is XL. */
export const COST_BOUNDS = { S: 0.01, M: 1, L: 10 } as const;
export type GateReason = "costly" | "unconfirmed";
export type EvidenceBasis = "declared" | "complete-inventory" | "confirmed-source" | "unconfirmed-source";
export type NodeRef = { kind: "type"; type: string } | { kind: "column"; column: string };
export interface ExploreFilters { max_cost?: CostClass; min_evidence?: Grade }
export interface ExplorerColumn {
  key: string; source: string; table: string; column: string; type: string | null;
  /** true: a pivot's result column that is not a declared table column (computed, or renamed from an expression). */
  derived: boolean;
  /** The pivot whose result names a derived column (null for a declared one). */
  via: string | null;
  meaning: string; // "" when unsaid or withheld (untrusted root)
  /** The source's own name for what the column holds (controller ruling C2); present only when the source states it. */
  native?: string;
}
export interface ExplorerType { id: string; title: string; normalise: string; stix: string[]; tags: string[]; columns: string[] }
export interface ExplorerSource { id: string; title: string; confirmed: boolean; where: string; columns: string[] }
export interface ExplorerPivot {
  id: string; title: string; hash: string; from: string; to: string; source: string; inventory: string | null;
  reaches: string[]; in_columns: string[]; out_columns: string[];
  evidence: Grade; evidence_basis: EvidenceBasis; cost_class: CostClass; weight: number; unit: string;
  gate: GateReason[]; confirmed: boolean; needs_window: boolean;
}
export interface ExplorerGraph {
  format: "path-graph"; version: 1;
  types: ExplorerType[]; columns: ExplorerColumn[]; sources: ExplorerSource[]; pivots: ExplorerPivot[];
  /** Sentences: a source or table whose id holds a dot, so its columns get no key. */
  notes: string[];
}
/** The annotations a hop gains when the request has `filters`. */
export interface HopNotes { pivot_hash: string; evidence: Grade; cost_class: CostClass; gate: GateReason[]; in_columns: string[]; out_columns: string[] }
/** The annotations a route gains when the request has `filters`. */
export interface RouteNotes { weakest: Grade; highest_cost: CostClass; gates: number }
