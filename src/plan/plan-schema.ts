// SPDX-License-Identifier: Apache-2.0
// The JSON Schema of `path-plan/1` (explorer v2), for `validate` from src/base/schema. Every object is closed.
import { COST_CLASSES, GRADES } from "./explorer-types";
import type { Schema } from "../base/schema";

const str: Schema = { type: "string" };
const nstr: Schema = { type: ["string", "null"] };
const strings: Schema = { type: "array", items: str };
const closed = (required: string[], properties: Record<string, Schema>): Schema => ({ type: "object", additionalProperties: false, required, properties });

export const PLAN_JSON_SCHEMA: Schema = closed(["format", "version", "path_version", "starts", "goals", "hops", "summary"], {
  format: { const: "path-plan" },
  version: { const: 1 },
  path_version: str,
  starts: { type: "array", items: closed(["key", "kind", "type", "column"], { key: str, kind: { type: "string", enum: ["type", "column"] }, type: nstr, column: nstr }) },
  goals: {
    type: "array",
    items: closed(["key", "kind", "type", "column", "inventory", "committed", "reached_by"], {
      key: str, kind: { type: "string", enum: ["type", "column", "inventory"] }, type: nstr, column: nstr, inventory: nstr, committed: { type: "boolean" }, reached_by: strings,
    }),
  },
  hops: {
    type: "array",
    items: closed(
      ["id", "parent", "start", "pivot", "pivot_hash", "title", "source", "from_type", "in_columns", "reaches", "out_columns", "goals", "evidence", "cost_class", "weight", "unit", "needs_window", "gate", "gate_reasons"],
      {
        id: str, parent: nstr, start: str, pivot: str, pivot_hash: str, title: str, source: str, from_type: str, in_columns: strings, reaches: strings, out_columns: strings, goals: strings,
        evidence: { type: "string", enum: [...GRADES] }, cost_class: { type: "string", enum: [...COST_CLASSES] }, weight: { type: "number", minimum: 0 }, unit: str,
        needs_window: { type: "boolean" }, gate: { type: "boolean" }, gate_reasons: { type: "array", items: { type: "string", enum: ["costly", "unconfirmed"] } },
      },
    ),
  },
  summary: closed(["goals_committed", "lookups", "weakest_evidence", "highest_cost", "gated_hops"], {
    goals_committed: { type: "integer", minimum: 0 }, lookups: { type: "integer", minimum: 0 },
    weakest_evidence: { type: ["string", "null"], enum: [...GRADES, null] }, highest_cost: { type: ["string", "null"], enum: [...COST_CLASSES, null] },
    gated_hops: { type: "integer", minimum: 0 },
  }),
  refused: { type: "array", minItems: 1, items: closed(["pick", "reason"], { pick: { type: "integer", minimum: 1 }, reason: str }) },
});
