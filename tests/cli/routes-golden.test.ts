// SPDX-License-Identifier: Apache-2.0
// `pivot routes` with value starts, pinned before the explorer: its stdout bytes and keys. The literals were computed on unmodified
// v0.4.1 code (10ea532); no later change edits them.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Hex } from "../../src/base/hash";
import { cleanEnv } from "../helpers/clean-env";
import { copySample } from "../helpers/sample-root";

const REPO = join(import.meta.dir, "../..");
let dir: string;
let home: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "cli-routes-golden-"));
  home = join(dir, "home");
  const sample = join(home, "sample");
  copySample(sample);
  mkdirSync(join(home, ".config", "pivot"), { recursive: true });
  writeFileSync(join(home, ".config", "pivot", "config.yaml"), `data_dir: ${join(home, "data")}\nroots:\n  - path: ${sample}\n    trusted: true\nrun:\n  enabled: false\n`);
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

function pivot(...args: string[]): { code: number; out: string; err: string } {
  const r = Bun.spawnSync(["bun", "run", "src/cli/pivot.ts", ...args], { cwd: REPO, env: cleanEnv(home), stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode ?? -1, out: r.stdout.toString(), err: r.stderr.toString() };
}

test("routes --start address=192.0.2.10 --goal account prints the same bytes", () => {
  const r = pivot("routes", "--start", "address=192.0.2.10", "--goal", "account");
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(Object.keys(JSON.parse(r.out))).toEqual(["ok", "goals", "starts", "refused", "caveats"]);
  expect(sha256Hex(r.out)).toBe("b9b0d47cab32c74688629506ff74e1674735aaa2b37943e7ad5ae1e025c86996");
});
