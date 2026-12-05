// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanEnv } from "../helpers/clean-env";

const REPO = join(import.meta.dir, "../..");
const read = (p: string): string => readFileSync(join(REPO, p), "utf8");
/** The README's fenced code: the lines a reader would type. */
const fenced = (): string => [...read("README.md").matchAll(/```[a-z]*\n([\s\S]*?)```/g)].map((m) => m[1]!).join("\n");

test("every test file the security notes name exists", () => {
  const paths = [...new Set([...read("docs/security-notes.md").matchAll(/`(tests\/[^`\s]+?\.test\.ts)`/g)].map((m) => m[1]!))];
  expect(paths.length).toBeGreaterThan(10);
  expect(paths.filter((p) => !existsSync(join(REPO, p)))).toEqual([]);
});

test("every command the README shows is a command of the CLI", () => {
  const home = mkdtempSync(join(tmpdir(), "docs-"));
  const usage = Bun.spawnSync(["bun", "run", "src/cli/pivot.ts", "--help"], { cwd: REPO, env: cleanEnv(home), stdout: "pipe", stderr: "pipe" });
  rmSync(home, { recursive: true, force: true });
  const text = usage.stdout.toString() + usage.stderr.toString();
  const commands = ["serve", "catalogue", "describe", "check", "routes", "render", "goals", "run", "follow", "verify"];
  for (const c of commands) expect(text).toContain(c);
  const shown = [...fenced().matchAll(/^\s*(?:\$ )?(?:bun run pivot|pivot) ([a-z-]+)/gm)].map((m) => m[1]!);
  expect(shown.length).toBeGreaterThan(5);
  expect(shown.filter((c) => !commands.includes(c))).toEqual([]);
  expect(new Set(shown).size).toBe(commands.length);
});

test("every option the README shows for a command is one the CLI accepts", () => {
  const cli = read("src/cli/pivot.ts");
  const bad: string[] = [];
  for (const m of fenced().matchAll(/^\s*(?:\$ )?(?:bun run pivot|pivot) [a-z-]+(.*)$/gm)) {
    for (const o of m[1]!.matchAll(/(--[a-z-]+)/g)) if (!cli.includes(`"${o[1]!}"`)) bad.push(o[1]!);
  }
  expect(bad).toEqual([]);
});
