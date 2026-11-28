// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { stream } from "../../src/synth/rng";

const draws = (seed: number, name: string, n = 8): number[] => { const r = stream(seed, name); return Array.from({ length: n }, () => r.next()); };

test("stream gives the same draws for the same seed and name, and other draws for another name or seed", () => {
  expect(draws(15, "users")).toEqual(draws(15, "users"));
  expect(draws(15, "users")).not.toEqual(draws(15, "hosts"));
  expect(draws(15, "users")).not.toEqual(draws(16, "users"));
  // adding a stream never moves another: draws from one interleaved with another are the same as alone
  const a = stream(15, "a"), b = stream(15, "b");
  const mixed: number[] = [];
  for (let i = 0; i < 8; i++) { mixed.push(a.next()); b.next(); }
  expect(mixed).toEqual(draws(15, "a"));
  for (const x of draws(15, "range", 200)) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThan(1); }
});

test("a stream's first draws are the ones this test holds", () => {
  expect(draws(15, "users", 3)).toEqual([0.23574613756500185, 0.8796069654636085, 0.23981068842113018]);
});

test("int, pick, chance, shuffle and hex stay in their bounds and draw from the stream", () => {
  const r = stream(1, "helpers");
  for (let i = 0; i < 500; i++) {
    const n = r.int(3, 7);
    expect(Number.isInteger(n) && n >= 3 && n <= 7).toBe(true);
  }
  const seen = new Set<number>();
  for (let i = 0; i < 500; i++) seen.add(r.int(0, 3));
  expect([...seen].sort()).toEqual([0, 1, 2, 3]);
  expect(["x", "y", "z"]).toContain(r.pick(["x", "y", "z"]));
  expect(r.chance(0)).toBe(false);
  expect(r.chance(1)).toBe(true);
  const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const s = r.shuffle(xs);
  expect(xs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect([...s].sort((p, q) => p - q)).toEqual(xs);
  expect(stream(2, "shuffle").shuffle(xs)).toEqual(stream(2, "shuffle").shuffle(xs));
  const h = r.hex(10);
  expect(h).toMatch(/^[0-9a-f]{10}$/);
  expect(() => r.pick([])).toThrow();
});
