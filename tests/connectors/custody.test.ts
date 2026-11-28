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
  expect(callers).toEqual(["run/run.ts"]);
});

test("the fakeathena lake is opened read-only, in two places: the connector's catalog read on the thread and the query child", () => {
  const text = (f: string): string => sources.find(({ file }) => file === f)!.text;
  const onThread = [...text("connectors/fakeathena.ts").matchAll(/new Database\(([^)]*)\)/g)].map((m) => m[1]!);
  const child = /if \(spec\.kind === "fakeathena"\) \{[\s\S]*?new Database\(([^)]*)\)/.exec(text("connectors/local-child.ts"));
  expect(onThread).toHaveLength(1);
  expect(child).not.toBeNull();
  for (const args of [...onThread, child![1]!]) expect(args).toContain("readonly: true");
  // the connector's own run of a statement goes through the local host, never through its handle on this thread
  expect(/\bthis\.db\s*\.\s*(?:query|prepare|run|exec)\(/.test(text("connectors/fakeathena.ts"))).toBe(false);
});
