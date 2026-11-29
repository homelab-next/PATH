// SPDX-License-Identifier: Apache-2.0
import type { Schema } from "../base/schema";
import type { Catalogue } from "../catalogue/views";

export const MAX_GOALS = 5;
export const MAX_MODEL_STARTS = 10;
export const MAX_MODEL_START_TYPES = 5;

/** The shape a model must answer in. Strict: every property required, nothing else allowed, ids drawn from the loaded catalogue. */
export function goalSchema(catalogue: Catalogue): Schema {
  const ids = [...catalogue.types.map((t) => t.id), ...catalogue.inventories.map((i) => i.id)];
  return {
    type: "object",
    properties: {
      goals: {
        type: "array", minItems: 1, maxItems: MAX_GOALS,
        items: {
          type: "object",
          properties: { kind: { type: "string", enum: ["type", "inventory"] }, id: { type: "string", enum: ids }, why: { type: "string" } },
          required: ["kind", "id", "why"], additionalProperties: false,
        },
      },
      starts: {
        type: "array", minItems: 0, maxItems: MAX_MODEL_STARTS,
        items: {
          type: "object",
          properties: { type: { type: "string", enum: catalogue.types.map((t) => t.id) }, value: { type: "string" }, why: { type: "string" } },
          required: ["type", "value", "why"], additionalProperties: false,
        },
      },
      start_types: {
        type: "array", minItems: 0, maxItems: MAX_MODEL_START_TYPES,
        items: {
          type: "object",
          properties: { type: { type: "string", enum: catalogue.types.map((t) => t.id) }, why: { type: "string" } },
          required: ["type", "why"], additionalProperties: false,
        },
      },
      note: { type: "string" },
    },
    required: ["goals", "starts", "start_types", "note"], additionalProperties: false,
  };
}

/**
 * What the model is told of the catalogue: the types, what each adapter is for and answers, what each inventory holds.
 * Never a location, and never the text of an adapter or inventory from an untrusted root (the catalogue view already withholds it).
 */
export function cataloguePrompt(catalogue: Catalogue): string {
  const lines: string[] = ["Types (a goal of kind type names one of these):"];
  for (const t of catalogue.types) lines.push(`- ${t.id}: ${t.title}`);
  lines.push("", "Adapters (the sources that can answer):");
  for (const a of catalogue.adapters) {
    if (a.text_withheld) { lines.push(`- ${a.id}: no description`); continue; }
    lines.push(`- ${a.id}: ${a.purpose}`);
    for (const x of a.answers) lines.push(`  answers: ${x}`);
  }
  lines.push("", "Inventories (a goal of kind inventory names one of these):");
  for (const i of catalogue.inventories) {
    lines.push(`- ${i.id}: ${i.title}; holds ${i.holds}${i.scope === "" ? "" : `; scope: ${i.scope}`}; ${i.complete ? "complete" : "not complete"}`);
  }
  return lines.join("\n");
}

export const SYSTEM_PROMPT =
  "Propose goals and starting values for the analyst's question. " +
  "Choose goal ids only from the lists given. " +
  "Copy starting values exactly as they appear in the question. " +
  "Never invent a value. " +
  "List in start_types the kinds of value the analyst says they have, even without a value.";
