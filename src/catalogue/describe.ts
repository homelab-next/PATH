// SPDX-License-Identifier: Apache-2.0
// What PATH emits, as library-describe/1: its schemas, commands and words. It reads no configuration, root or data folder, so it is
// public and the same wherever it is asked.
import { VERSION } from "../version";
import { GRADES } from "../plan/explorer-types";

/** A command of the command line, as the command line itself knows it. */
export interface CommandShape { name: string; arguments: string[]; emits: string | null; example: string[] | null }

const RUN_STATUS = [
  { word: "done", means: "the lookup was sent and answered" },
  { word: "refused", means: "refused before anything was sent" },
  { word: "failed", means: "sent, or about to be, and it did not answer" },
  { word: "needs_budget", means: "it costs more than the budget allows; nothing was sent for it" },
];
const GOAL_OUTCOME = [
  { word: "answered", means: "a value that meets the goal was found" },
  { word: "proven-negative", means: "every lookup of a route that proves a negative was run in full and found nothing" },
  { word: "not-seen", means: "nothing was found, which is not proof of absence" },
  { word: "blocked", means: "nothing could be run for the goal, or the walk of one route ran out" },
];

export function describeOf(commands: readonly CommandShape[]): Record<string, unknown> {
  return {
    schema: "library-describe/1", contract: 1, library: "path", version: VERSION,
    title: "Routes between the data you have and the answers you want",
    schemas: {
      // made from the configured roots: it names their sources, so it is as private as they are
      "library-catalogue/1": { private: true, hash: { field: "content_sha256", without: ["content_sha256", "taken"] } },
      "library-describe/1": { private: false, hash: null },
    },
    // documents that name their format by their own keys, from before the shared schemas
    formats: [{ format: "path-graph", version: 1 }, { format: "path-plan", version: 1 }],
    commands: commands.map((c) => ({ ...c })),
    tools: [],
    vocab: {
      // a catalogue item carries no trust status
      status: [],
      run_status: RUN_STATUS,
      goal_outcome: GOAL_OUTCOME,
      evidence: [...GRADES],
      kinds: ["inventory", "pivot", "playbook", "source", "type"],
      action_effect: ["read-only"],
      gates: [],
    },
    private_inputs: ["--config", "PIVOT_CONFIG"],
    exit: { "0": "done", "1": "refused or a failed check", "2": "usage or configuration", "3": "served, incomplete" },
  };
}
