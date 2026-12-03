// SPDX-License-Identifier: Apache-2.0
// The open-source rows of many seeds without writing a lake: the build's own placement and generator, so the sweeps can look at hundreds of seeds.
import { makeCompany } from "../../src/synth/company";
import { buildCti } from "../../src/synth/cti/intel";
import { TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { SYNTH_STORYLINES_STACK } from "../../src/synth/paths";
import { loadStorylines, placeStorylines } from "../../src/synth/storyline";
import type { GroundTruth } from "../../src/synth/truth";

export type R = Record<string, string>;
export interface Gen { seed: number; actor: string; reports: R[]; feed: R[]; history: R[]; truths: GroundTruth[] }

const stories = loadStorylines(SYNTH_STORYLINES_STACK, "stack");

export function generate(seed: number): Gen {
  const company = makeCompany({ ...TINY_PARAMS, layout: "stack", seed, cti: true } as SynthParams);
  const { placed } = placeStorylines(stories, company);
  const data = buildCti(company, placed);
  const rows = data.rows as unknown as Record<string, R[] | undefined>;
  return { seed, actor: data.truths.find((t) => t.storyline === "intel-actor")!.task.starting[0]!.value, reports: rows.intel_reports!, feed: rows.ioc_feed!, history: rows.ioc_history ?? [], truths: data.truths };
}

/** The claim ids a truth's label parts grade, by part id, over the four rollups. */
export function graded(g: Gen): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of g.truths) for (const p of t.parts ?? []) if (p.scorer === "label" && p.field === "claims") out.set(p.id, p.select!);
  return out;
}
