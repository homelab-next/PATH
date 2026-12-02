// SPDX-License-Identifier: Apache-2.0
// The one table an effects build adds to the stack lake (slice 25): `response_actions`, built EMPTY. It is MODELLED (the owner's stack records no response actions
// in a lake table; the name and columns are ours) and it is written later only by the workbench, which inserts one row for each action it executes in the simulator.
import type { ColumnSpec, TableSpec } from "../tables";

const T = (name: string, width: number): ColumnSpec => ({ name, sql: "TEXT", width });

/** One small table, one partition, no `dt`; its rows are the workbench's, so the generator's per-day count is zero. */
export const RESPONSE_ACTIONS: TableSpec = {
  source: "response-actions", name: "response_actions", partitioned: false, dt: false,
  columns: [T("ts", 24), T("action", 14), T("target", 32), T("actor", 16), T("ticket", 12), T("result", 12)],
  keys: ["target", "action"], per_day: () => 0,
};
export const EFFECTS_TABLE_NAMES: ReadonlySet<string> = new Set([RESPONSE_ACTIONS.name]);
