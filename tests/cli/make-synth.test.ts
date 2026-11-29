// SPDX-License-Identifier: Apache-2.0
// Slice 15, Task 10: `bun run synth <dir>` builds a synthetic company. Spawned with cleanEnv, in the foreground, with a time limit,
// in a fresh temporary folder the test removes.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanEnv } from "../helpers/clean-env";

const REPO = join(import.meta.dir, "../..");
let dir: string;

function synth(...args: string[]): { code: number; out: string; err: string } {
  const r = Bun.spawnSync(["bun", "run", "scripts/make-synth.ts", ...args], { cwd: REPO, env: cleanEnv(join(dir, "home")), stdout: "pipe", stderr: "pipe", timeout: 100_000 });
  return { code: r.exitCode ?? -1, out: r.stdout.toString(), err: r.stderr.toString() };
}

/**
 * The temp folder's entries, less the test HOME when all it holds is Bun's own cache (Bun caches the transpiled form of
 * a large source file under $HOME/.bun): nothing of the script's.
 */
function entries(): string[] {
  const home = join(dir, "home");
  const bunOnly = existsSync(home) && readdirSync(home).every((x) => x === ".bun");
  return readdirSync(dir).filter((x) => !(x === "home" && bunOnly)).sort();
}

beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "make-synth-")); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

test("the script builds a tiny company, prints the digest and exits 0; a refusal exits 1; --help exits 2 with the usage", () => {
  const out = join(dir, "tiny");
  const r = synth(out, "--seed", "15", "--start", "2026-10-01", "--days", "4", "--users", "12", "--hosts", "16", "--sites", "2", "--volume", "0.05", "--scale", "50000", "--only", "smart-tv,vpn-travel");
  expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: "" });
  expect(readdirSync(out).sort()).toEqual(["lake.sqlite", "root", "truth"]);
  expect(entries()).toEqual(["tiny"]);
  expect(r.out).toMatch(/digest [0-9a-f]{64}/);
  expect(r.out).toContain(join(out, "lake.sqlite"));
  expect(r.out).toContain(join(out, "root"));
  expect(r.out).toContain(join(out, "truth"));
  expect(r.out).toMatch(/signins\s+\d+ rows/);
  expect(r.out).toContain("smart-tv");
  expect(r.out).toContain("vpn-travel");
  expect(r.out).toContain("left out: none");

  const again = synth(out, "--days", "4", "--users", "12", "--hosts", "16", "--sites", "2", "--volume", "0.05");
  expect(again.code).toBe(1);
  expect(again.err).toContain("is not empty");

  const two = synth(join(dir, "two"), "--days", "2");
  expect(two.code).toBe(1);
  expect(two.err).toContain("days must be a whole number from 3 to 90, not 2");
  expect(existsSync(join(dir, "two"))).toBe(false);

  for (const bad of [["--help"], [], [join(dir, "x"), "--days"], [join(dir, "x"), "--days", "four"], [join(dir, "x"), "--colour", "red"], [join(dir, "x"), join(dir, "y")]]) {
    const h = synth(...bad);
    expect({ bad, code: h.code }).toEqual({ bad, code: 2 });
    expect(h.err).toContain("usage: bun run synth <dir>");
  }
  expect(entries()).toEqual(["tiny"]);
}, 120_000);
