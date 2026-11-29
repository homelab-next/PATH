// SPDX-License-Identifier: Apache-2.0
// A suite's clean-up that a failing step cannot cut short: every step runs, then the suite's own folder is removed by its exact
// path (never a pattern), then the first error a step threw is thrown, so the test run still reports it.
import { rmSync } from "node:fs";

export function cleanUp(dir: string | undefined, steps: (() => void)[]): void {
  let first: unknown = undefined;
  let failed = false;
  for (const step of steps) {
    try { step(); } catch (e) { if (!failed) { first = e; failed = true; } }
  }
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  if (failed) throw first;
}
