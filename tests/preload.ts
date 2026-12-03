// SPDX-License-Identifier: Apache-2.0
// Bun test preload: each test process works in ONE unique temporary folder and removes exactly that folder (by its full path) when it ends.
import { afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.PIVOT_TEST_RUN_DIR || process.env.PIVOT_TEST_RUN_OWNER !== String(process.pid)) {
  const base = process.env.PIVOT_TEST_SCRATCH ?? tmpdir();
  mkdirSync(base, { recursive: true });
  const runDir = mkdtempSync(join(base, "pivot-test-run-"));
  process.env.PIVOT_TEST_RUN_DIR = runDir;
  process.env.PIVOT_TEST_RUN_OWNER = String(process.pid);
  process.env.TMPDIR = runDir;
  let removed = false;
  const cleanup = (): void => {
    if (removed) return;
    removed = true;
    try {
      rmSync(runDir, { recursive: true, force: true });
    } catch {
      // nothing more to do
    }
  };
  // Bun test does not fire "exit" on a normal finish, but runs a preload afterAll once after every file; the rest are backups.
  afterAll(cleanup);
  process.on("exit", cleanup);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(sig, () => {
      cleanup();
      process.exit(128);
    });
  }
}
