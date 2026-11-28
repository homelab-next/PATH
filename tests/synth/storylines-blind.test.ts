// SPDX-License-Identifier: Apache-2.0
// A case's window must not tell an analyst which kind of storyline it is: every storyline pads its task window the same.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(import.meta.dir, "../../synth/storylines");

test("every storyline pads its task window by the same days before and after", () => {
  const windows = readdirSync(DIR).filter((f) => f.endsWith(".yaml")).sort().map((f) => {
    const m = /window:\s*\{\s*before_days:\s*(\d+),\s*after_days:\s*(\d+)\s*\}/.exec(readFileSync(join(DIR, f), "utf8"));
    expect(m, `${f} has a task window`).not.toBeNull();
    return `${m![1]}/${m![2]}`;
  });
  expect(windows.length).toBe(9);
  expect(new Set(windows).size).toBe(1);
});
