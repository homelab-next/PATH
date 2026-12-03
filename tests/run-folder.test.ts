// SPDX-License-Identifier: Apache-2.0
// A test process works in its own temporary folder and removes exactly that folder when it ends (tests/preload.ts).
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const REPO = join(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "pivot-run-folder-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("a bun test process removes the one temporary folder it worked in", () => {
  const probe = join(dir, "probe.test.ts");
  const out = join(dir, "seen.json");
  writeFileSync(probe, [
    `import { test } from "bun:test";`,
    `import { writeFileSync } from "node:fs";`,
    `import { tmpdir } from "node:os";`,
    `test("probe", () => { writeFileSync(process.env.PIVOT_PROBE_OUT, JSON.stringify({ tmp: process.env.TMPDIR, osTmp: tmpdir() })); });`,
    "",
  ].join("\n"));
  const r = Bun.spawnSync(["bun", "test", probe], { cwd: REPO, env: { ...process.env, PIVOT_PROBE_OUT: out }, stdout: "pipe", stderr: "pipe", timeout: 120_000 });
  expect(r.exitCode).toBe(0);
  const seen = JSON.parse(readFileSync(out, "utf8")) as { tmp: string; osTmp: string };
  expect(basename(seen.tmp)).toMatch(/^pivot-test-run-/);
  expect(seen.osTmp).toBe(seen.tmp);
  expect(existsSync(seen.tmp)).toBe(false);
});
