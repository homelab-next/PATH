// SPDX-License-Identifier: Apache-2.0
// The two tests the cti sweeps use, each with the SEED as its unit, and Holm's correction over every test of a family.
import { stream } from "../../src/synth/rng";

/** Two-sided exact p of seeing `seen` successes in independent trials of probabilities `ps` (the Poisson-binomial distribution): twice the smaller tail, at most 1. */
export function poissonBinomialP(ps: number[], seen: number): number {
  let dist = [1];
  for (const p of ps) {
    if (p === 0) continue;
    const next = new Array<number>(dist.length + 1).fill(0);
    for (let k = 0; k < dist.length; k++) { next[k]! += dist[k]! * (1 - p); next[k + 1]! += dist[k]! * p; }
    dist = next;
  }
  let low = 0, high = 0;
  for (let k = 0; k < dist.length; k++) { if (k <= seen) low += dist[k]!; if (k >= seen) high += dist[k]!; }
  if (seen >= dist.length) high = 0;
  return Math.min(1, 2 * Math.min(low, high));
}

/**
 * A relabelling permutation test. `seeds[s]` holds one number for each operator of seed s, the asked-about one FIRST. Under "the asked-about operator is like the others" any of them could have been it:
 * the statistic is the sum over seeds of (that one's number minus the seed's mean), and its null distribution is drawn by picking one operator a seed, `draws` times. Two-sided; deterministic.
 */
export function relabelP(seeds: number[][], draws = 20000): { p: number; gap: number } {
  const centred = seeds.map((x) => { const mean = x.reduce((a, b) => a + b, 0) / x.length; return x.map((v) => v - mean); });
  const seen = centred.reduce((a, x) => a + x[0]!, 0);
  const r = stream(1, "cti-relabel");
  let as = 0;
  for (let i = 0; i < draws; i++) {
    let t = 0;
    for (const x of centred) t += x[Math.floor(r.next() * x.length)]!;
    if (Math.abs(t) >= Math.abs(seen) - 1e-12) as++;
  }
  return { p: (as + 1) / (draws + 1), gap: seen / seeds.length };
}

/** The names of the tests Holm's step-down rejects at family level `alpha`. */
export function holm(tests: { name: string; p: number }[], alpha = 0.05): string[] {
  const sorted = [...tests].sort((a, b) => a.p - b.p);
  const out: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i]!.p > alpha / (sorted.length - i)) break;
    out.push(`${sorted[i]!.name} p=${sorted[i]!.p.toExponential(1)}`);
  }
  return out;
}
