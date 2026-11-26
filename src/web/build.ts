// SPDX-License-Identifier: Apache-2.0
// Server side only (not exported from index.ts): bundles main.ts for the browser and reads the stylesheet.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const HERE = import.meta.dir;

/** Bundles src/web/main.ts for the browser and reads style.css. */
export async function buildApp(): Promise<{ js: string; css: string }> {
  const out = await Bun.build({ entrypoints: [join(HERE, "main.ts")], target: "browser", format: "esm", minify: false, throw: false });
  if (!out.success || out.outputs.length !== 1) throw new Error(`the page did not build: ${out.logs.map((l) => l.message).join("; ")}`);
  return { js: await out.outputs[0]!.text(), css: readFileSync(join(HERE, "style.css"), "utf8") };
}
