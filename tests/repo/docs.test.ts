// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanEnv } from "../helpers/clean-env";

const REPO = join(import.meta.dir, "../..");
const read = (p: string): string => readFileSync(join(REPO, p), "utf8");
/** The pages a reader types commands from: the README, and the pages the README's reference sections moved to. */
const PAGES = ["README.md", "docs/tour.md", "docs/explore.md", "docs/synthetic-company.md", "docs/configuration.md", "docs/adapters.md", "docs/library.md"];
/** The fenced code of some pages: the lines a reader would type. */
const fenced = (pages: string[] = PAGES): string => pages.flatMap((p) => [...read(p).matchAll(/```[a-z]*\n([\s\S]*?)```/g)].map((m) => m[1]!)).join("\n");

test("every test file the security notes name exists", () => {
  const paths = [...new Set([...read("docs/security-notes.md").matchAll(/`(tests\/[^`\s]+?\.test\.ts)`/g)].map((m) => m[1]!))];
  expect(paths.length).toBeGreaterThan(10);
  expect(paths.filter((p) => !existsSync(join(REPO, p)))).toEqual([]);
});

test("every command the README and its docs pages show is a command of the CLI, and every command is shown", () => {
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

test("every option the README and its docs pages show for a command is one the CLI accepts", () => {
  const cli = read("src/cli/pivot.ts");
  const bad: string[] = [];
  for (const m of fenced().matchAll(/^\s*(?:\$ )?(?:bun run pivot|pivot) [a-z-]+(.*)$/gm)) {
    for (const o of m[1]!.matchAll(/(--[a-z-]+)/g)) if (!cli.includes(`"${o[1]!}"`)) bad.push(o[1]!);
  }
  expect(bad).toEqual([]);
});

test("the README's own commands are commands of the CLI, with options the CLI accepts, and the links it names exist", () => {
  const cli = read("src/cli/pivot.ts");
  const commands = ["serve", "catalogue", "describe", "check", "routes", "render", "goals", "run", "follow", "verify"];
  const own = [...fenced(["README.md"]).matchAll(/^\s*(?:\$ )?(?:bun run pivot|pivot) ([a-z-]+)(.*)$/gm)];
  expect(own.length).toBeGreaterThan(3);
  expect(own.filter((m) => !commands.includes(m[1]!))).toEqual([]);
  expect(own.flatMap((m) => [...m[2]!.matchAll(/(--[a-z-]+)/g)].map((o) => o[1]!)).filter((o) => !cli.includes(`"${o}"`))).toEqual([]);
  const readme = read("README.md");
  const pages = [...new Set([...readme.matchAll(/`(docs\/[a-z-]+\.md)`/g)].map((m) => m[1]!))];
  expect(pages.length).toBeGreaterThan(8);
  expect(pages.filter((p) => !existsSync(join(REPO, p)))).toEqual([]);
  // the table lists every command
  for (const c of commands) expect(readme).toContain(`| \`${c}\` |`);
  expect(readme).toContain(`Version ${(JSON.parse(read("package.json")) as { version: string }).version}`);
});
