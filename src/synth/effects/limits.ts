// SPDX-License-Identifier: Apache-2.0
// The caps on an effects build (slice 25) and its refusal. The workbench holds the same numbers (a test there keeps them equal).
import { layoutOf, type SynthParams } from "../params";

export const EFFECTS_LIMITS = { beats_per_storyline: 8, rows_per_beat: 2000, stops_per_beat: 4, file_bytes: 256 * 1024, storylines: 32 } as const;
/** An effects build's lake is copied into a world lake, so the disk it takes doubles: a build projected over this is refused. */
export const EFFECTS_MAX_LAKE_BYTES = 1_200_000_000;

/** The refusal for an effects build that is not of the stack layout, or whose lake is projected over EFFECTS_MAX_LAKE_BYTES (`projected`, from projectedBytes); null for a build without effects. */
export function effectsRefusal(p: SynthParams, projected: number): string | null {
  if (p.effects !== true) return null;
  if (layoutOf(p) !== "stack") return 'effects needs the stack layout (layout: "stack")';
  if (projected > EFFECTS_MAX_LAKE_BYTES) {
    return `the effects build's lake is projected at ${projected} bytes, over the effects limit of ${EFFECTS_MAX_LAKE_BYTES}; the world lake is a copy of it, so the disk is twice that; take fewer days, hosts, users or less volume`;
  }
  return null;
}
