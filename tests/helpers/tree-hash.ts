// SPDX-License-Identifier: Apache-2.0
// A digest of every regular file under a folder (relative path and bytes, sorted), for pins that say "these bytes did not change".
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sha = (b: Uint8Array | string): string => new Bun.CryptoHasher("sha256").update(b).digest("hex");

function files(dir: string, at = ""): string[] {
  const out: string[] = [];
  for (const n of readdirSync(join(dir, at)).sort(byString)) {
    const rel = at === "" ? n : join(at, n);
    if (lstatSync(join(dir, rel)).isDirectory()) out.push(...files(dir, rel)); else out.push(rel);
  }
  return out;
}

/** One digest over the paths and bytes of the files under `dir`. */
export function treeHash(dir: string): string {
  return sha(files(dir).map((rel) => `${rel}\t${sha(readFileSync(join(dir, rel)))}\n`).join(""));
}
