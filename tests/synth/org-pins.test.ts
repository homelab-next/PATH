// SPDX-License-Identifier: Apache-2.0
// Slice 22, Task 1: with `org` and `variants` off, every byte of a stack or generic build and every checkParams answer is what v0.8.3 made.
// Written first, green on main, and unedited after.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../src/synth/build";
import { checkParams, DEFAULT_PARAMS, TINY_PARAMS } from "../../src/synth/params";

const GOLD = {
  generic: { digest: "ed5ba20f7baf2b5e87d3ca6b32419addf090976547fa0a21293a948e5744d851", lake: "ee562e74c9e3ddb37455ea3d5cbd5824f429573b195c3cd8b40563b5d7785088", root: "1558d5f7fee7f3806668c98a88a7b2eebea95c3b7f31c8a547938a8496ab398f", truth: "d80a9cf99bea37df9ca351ecdad9c95e794ae1040680afbf5c88f527a1514c03", params: '{"seed":15,"start":"2026-10-01","days":4,"users":12,"hosts":16,"sites":2,"volume":0.05,"scale":50000}' },
  stack: { digest: "67534651272c46b011b46b477236adcb402b9be66a7f3850ceef7f059da7c082", lake: "283ffb7a7bdc84067b92ae1e9f1391ca7dc39f87e2f8d9c68c9e57106e8e1ae9", root: "2d6014d5b1423ca98651e737ef44dd59bf235c2b67f00adc7ad7efd1714d8623", truth: "6811b661ad9f8c0e88de634d343a7fa47dbd00ef5da35c2855883c1382aa97fb", params: '{"seed":15,"start":"2026-10-01","days":4,"users":12,"hosts":16,"sites":2,"volume":0.05,"scale":50000,"layout":"stack"}' },
};
const sha = (b: Uint8Array | string): string => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const by = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
function files(dir: string, at = ""): string[] {
  const out: string[] = [];
  for (const n of readdirSync(join(dir, at)).sort(by)) {
    const rel = at === "" ? n : `${at}/${n}`;
    if (statSync(join(dir, rel)).isDirectory()) out.push(...files(dir, rel)); else out.push(rel);
  }
  return out;
}
const tree = (dir: string): string => sha(files(dir).map((rel) => `${rel}\t${sha(readFileSync(join(dir, rel)))}\n`).join(""));

let base = "";
let builds: { generic: SynthBuild; stack: SynthBuild };
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-org-pin-"));
  builds = { generic: buildSynth(join(base, "g"), TINY_PARAMS), stack: buildSynth(join(base, "s"), { ...TINY_PARAMS, layout: "stack" }) };
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

for (const k of ["generic", "stack"] as const) {
  test(`a ${k} build without org keeps its lake, root, truth and recorded params`, () => {
    const b = builds[k], g = GOLD[k];
    expect(b.digest).toBe(g.digest);
    expect(sha(readFileSync(b.lake))).toBe(g.lake);
    expect(tree(b.root)).toBe(g.root);
    expect(tree(b.truth)).toBe(g.truth);
    expect(JSON.stringify(b.params)).toBe(g.params);
  });
}

test("checkParams answers every old input as v0.8.3 did", () => {
  const inputs: Record<string, unknown>[] = [
    {}, { seed: 3 }, { layout: "stack" }, { layout: "generic" }, { seed: -1 }, { start: "2026-02-30" }, { days: 2 }, { users: 7 }, { volume: 5 }, { layout: "x" }, { bogus: 1 }, { sites: 2.5 },
    { ...TINY_PARAMS, layout: "stack" }, { ...DEFAULT_PARAMS },
  ];
  const out = inputs.map((i) => checkParams(i as never));
  expect(sha(JSON.stringify(out))).toBe("b79ba50478add048f8e555b8c33bebf27358fefa1079db6ddb0892ff336b2760");
  expect(Object.keys(checkParams({ layout: "stack" }) as object)).not.toContain("org");
  expect(Object.keys(checkParams({ layout: "stack" }) as object)).not.toContain("variants");
});
