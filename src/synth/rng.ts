// SPDX-License-Identifier: Apache-2.0
// Seeded draws for the synthetic company. Every draw the generator makes comes from a stream named for what it draws,
// so the same parameters give the same company, and adding a stream never moves another.
import { sha256Hex } from "../base/hash";

export interface Rng { next(): number; int(lo: number, hi: number): number; pick<T>(xs: readonly T[]): T; chance(p: number): boolean; shuffle<T>(xs: readonly T[]): T[]; hex(n: number): string }

/** A generator of its own for `name`: mulberry32 seeded with the first four bytes of sha256(`${seed}:${name}`). Adding a stream never moves another. */
export function stream(seed: number, name: string): Rng {
  let a = Number.parseInt(sha256Hex(`${seed}:${name}`).slice(0, 8), 16) | 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number): number => lo + Math.floor(next() * (hi - lo + 1));
  return {
    next,
    int,
    pick<T>(xs: readonly T[]): T {
      if (xs.length === 0) throw new Error("pick from an empty list");
      return xs[int(0, xs.length - 1)]!;
    },
    chance: (p: number): boolean => next() < p,
    shuffle<T>(xs: readonly T[]): T[] {
      const out = [...xs];
      for (let i = out.length - 1; i > 0; i--) {
        const j = int(0, i);
        [out[i], out[j]] = [out[j]!, out[i]!];
      }
      return out;
    },
    hex: (n: number): string => Array.from({ length: n }, () => int(0, 15).toString(16)).join(""),
  };
}
