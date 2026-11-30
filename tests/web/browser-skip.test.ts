// SPDX-License-Identifier: Apache-2.0
// The browser run, started as its own process on a machine that is said to have no browser: skipped in one printed line each, or, when a
// browser is required, failed with that line.
import { expect, test } from "bun:test";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..", "..");
const SENTENCE = "browser run skipped: no Chromium found (set PIVOT_CHROME)";

function withoutBrowser(require: boolean): { code: number; out: string } {
  const env: Record<string, string | undefined> = { ...process.env, PIVOT_CHROME: "/nonexistent/chromium" };
  if (require) env.PIVOT_REQUIRE_BROWSER = "1"; else delete env.PIVOT_REQUIRE_BROWSER;
  const r = Bun.spawnSync(["bun", "test", join("tests", "web", "browser-explore.test.ts"), join("tests", "web", "browser-scenario.test.ts")], { cwd: REPO, env, stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  return { code: r.exitCode ?? -1, out: r.stdout.toString() + r.stderr.toString() };
}

test("with no browser the explorer's two browser files are skipped, and say so", () => {
  const r = withoutBrowser(false);
  expect(r.code).toBe(0);
  expect(r.out.split("\n").filter((l) => l === SENTENCE)).toHaveLength(2);
  expect(r.out).toMatch(/2 skip/);
});

test("with PIVOT_REQUIRE_BROWSER=1 and no browser the explorer's two browser files fail with that sentence", () => {
  const r = withoutBrowser(true);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain(SENTENCE);
  expect(r.out).toMatch(/2 fail/);
});
