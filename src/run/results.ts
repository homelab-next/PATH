// SPDX-License-Identifier: Apache-2.0
// Raw results kept beside the run log, each in a file named by the sha256 of its bytes.
import { chmodSync, existsSync, linkSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "../base/hash";

export class ResultStore {
  constructor(private readonly dir: string) {}

  /** Keeps the bytes under their hash, mode 0600. A file already there is never rewritten: it holds the same bytes. */
  put(bytes: Uint8Array): { sha256: string; bytes: number } {
    const sha256 = sha256Hex(bytes);
    const file = join(this.dir, sha256);
    if (!existsSync(file)) {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      // written whole under a temporary name, then linked in: a reader never sees half a file, and a second writer loses quietly
      const tmp = join(this.dir, `.${sha256}.${process.pid}.${Math.random().toString(36).slice(2)}`);
      writeFileSync(tmp, bytes, { mode: 0o600, flag: "wx" });
      chmodSync(tmp, 0o600);
      try {
        linkSync(tmp, file);
      } catch (err) {
        if ((err as { code?: string }).code !== "EEXIST") throw err;
      } finally {
        unlinkSync(tmp);
      }
    }
    return { sha256, bytes: bytes.length };
  }
}
