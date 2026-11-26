// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dir, "..", "..", "src");
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
}
const sources = files(SRC).map((f) => ({ file: relative(SRC, f), text: readFileSync(f, "utf8") }));

test("a connector's run is called in one file", () => {
  const callers = sources.filter(({ file, text }) => !file.startsWith("connectors/") && /\bconnector\.run\(|\.pool\.for\([^)]*\)\.run\(/.test(text)).map((s) => s.file);
  expect(callers).toEqual([]); // becomes ["run/run.ts"] in Task 8
});
