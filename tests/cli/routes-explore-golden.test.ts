// SPDX-License-Identifier: Apache-2.0
// `pivot routes` in explorer mode (types only) over the explorer fixture, pinned before explorer v2. The literal was computed on
// unmodified v0.7.0 code (7d87f48); no later change edits it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Hex } from "../../src/base/hash";
import { cleanEnv } from "../helpers/clean-env";
import { writeExplorerFixture } from "../helpers/explorer-fixture";

const REPO = join(import.meta.dir, "../..");
let dir: string;
let home: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "cli-routes-golden-"));
  home = join(dir, "home");
  const sample = writeExplorerFixture(join(home, "fx"));
  mkdirSync(join(home, ".config", "pivot"), { recursive: true });
  writeFileSync(join(home, ".config", "pivot", "config.yaml"), `data_dir: ${join(home, "data")}\nroots:\n  - path: ${sample}\n    trusted: true\nrun:\n  enabled: false\n`);
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

function pivot(...args: string[]): { code: number; out: string; err: string } {
  const r = Bun.spawnSync(["bun", "run", "src/cli/pivot.ts", ...args], { cwd: REPO, env: cleanEnv(home), stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode ?? -1, out: r.stdout.toString(), err: r.stderr.toString() };
}

test("routes --start address --start email --goal account (the explorer) prints the same bytes", () => {
  const r = pivot("routes", "--start", "address", "--start", "email", "--goal", "account");
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(Object.keys(JSON.parse(r.out))).toEqual(["ok", "explore"]);
  expect(sha256Hex(r.out)).toBe("c530cf56559dbc8daff2b8391c9ca3d4599c34adbaa5a9ba11a30415ec47fdfb");
});
