// SPDX-License-Identifier: Apache-2.0
// The acceptance suites' clean-up: the folder a suite made is removed by its exact path even when a step before it throws,
// or when the suite's setup stopped before it opened what it closes.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanUp } from "../helpers/temp-dir";

test("cleanUp runs every step, removes the folder by its exact path even when a step throws, then throws the first error", () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-cleanup-"));
  writeFileSync(join(dir, "lake.sqlite"), "x");
  const ran: string[] = [];
  expect(() => cleanUp(dir, [
    () => { ran.push("a"); throw new Error("the pool was never opened"); },
    () => { ran.push("b"); throw new Error("second"); },
    () => { ran.push("c"); },
  ])).toThrow("the pool was never opened");
  expect(ran).toEqual(["a", "b", "c"]);
  expect(existsSync(dir)).toBe(false);
});

test("cleanUp with no folder yet (setup stopped before it made one) runs its steps and removes nothing", () => {
  const ran: string[] = [];
  cleanUp(undefined, [() => { ran.push("a"); }]);
  expect(ran).toEqual(["a"]);
});
