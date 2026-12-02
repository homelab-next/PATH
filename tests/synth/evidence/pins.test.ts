// SPDX-License-Identifier: Apache-2.0
// Slice 24, Task 1 pins, written first and green on main (v0.10.0): with `evidence` absent, a stack build, an org build, an org build with variants and an
// org+insider build keep their lake digest, lake file, root, truth and recorded params byte for byte. Unedited after.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../../src/synth/build";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { treeHash } from "../../helpers/tree-hash";

const sha = (b: Uint8Array | string): string => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const STACK: SynthParams = { ...TINY_PARAMS, layout: "stack" };
const ORG: SynthParams = { ...TINY_PARAMS, days: 12, users: 60, hosts: 40, sites: 3, volume: 0.1, layout: "stack", org: true };

const GOLD: Record<string, { digest: string; lake: string; root: string; truth: string; params: string }> = {
  stack: {"digest":"67534651272c46b011b46b477236adcb402b9be66a7f3850ceef7f059da7c082","lake":"283ffb7a7bdc84067b92ae1e9f1391ca7dc39f87e2f8d9c68c9e57106e8e1ae9","root":"2d6014d5b1423ca98651e737ef44dd59bf235c2b67f00adc7ad7efd1714d8623","truth":"6811b661ad9f8c0e88de634d343a7fa47dbd00ef5da35c2855883c1382aa97fb","params":"{\"seed\":15,\"start\":\"2026-10-01\",\"days\":4,\"users\":12,\"hosts\":16,\"sites\":2,\"volume\":0.05,\"scale\":50000,\"layout\":\"stack\"}"},
  // root moved in v0.11.1: catalogue overlays gained pivots; lake/truth unchanged
  org: {"digest":"589fd0e023b7b4009941b45f5db04ba75e01443e2362cb62e88cdf42af649d84","lake":"6d1d61c2f190919bb3c3561b68414f461d8b7595b6151cf00aa401d4f8a8e204","root":"fe5dc0435cc71f671bd850568bb0a2aa48d78b08d66d3a9e5525e95b3f1b3630","truth":"faa60aaad5c0d7eee96dbde378b47191a7f1975a55d2eccd7c1b6d37bbd35b70","params":"{\"seed\":15,\"start\":\"2026-10-01\",\"days\":12,\"users\":60,\"hosts\":40,\"sites\":3,\"volume\":0.1,\"scale\":50000,\"layout\":\"stack\",\"org\":true}"},
  // root moved in v0.11.1: catalogue overlays gained pivots; lake/truth unchanged
  variants: {"digest":"f8656fb58f7e7a77003af19c6dc4bc97aaea7bb0da1520a7cc984d615802613b","lake":"efaaf032bfc722159be0c30fdf7bb87d05b84074208b1ab7d3c4bd2d9bdb07d6","root":"fe5dc0435cc71f671bd850568bb0a2aa48d78b08d66d3a9e5525e95b3f1b3630","truth":"baa34cbae4c8706ac14585e974477661f1d82a5b9172b199b6e0fd07e6224a0b","params":"{\"seed\":15,\"start\":\"2026-10-01\",\"days\":12,\"users\":60,\"hosts\":40,\"sites\":3,\"volume\":0.1,\"scale\":50000,\"layout\":\"stack\",\"org\":true,\"variants\":2}"},
  // root moved in v0.11.1: catalogue overlays gained pivots; lake/truth unchanged
  insider: {"digest":"7267c271aed8fabba3465cbddb96360279c79fb2b95d8e00a4f1de770806edd2","lake":"f4248f0e50dc3fe8ca9ee27c2f205d22d3ce10d25ecd717f7aea4b762d8ec096","root":"651ed858bce5702fba3171467c870cf5b7e6e5efe04e9a333c9008c6989d9a1d","truth":"7ec52a2ad91286b722ced6ca122c65ebf18c89bfeef87ebcd6976930cc346ccf","params":"{\"seed\":15,\"start\":\"2026-10-01\",\"days\":12,\"users\":60,\"hosts\":40,\"sites\":3,\"volume\":0.1,\"scale\":50000,\"layout\":\"stack\",\"org\":true,\"insider\":true}"},
};

let base = "";
const builds = new Map<string, SynthBuild>();
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-evidence-pin-"));
  builds.set("stack", buildSynth(join(base, "s"), STACK));
  builds.set("org", buildSynth(join(base, "o"), ORG));
  builds.set("variants", buildSynth(join(base, "v"), { ...ORG, variants: 2 }));
  builds.set("insider", buildSynth(join(base, "i"), { ...ORG, insider: true }));
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

const seen = (b: SynthBuild) => ({ digest: b.digest, lake: sha(readFileSync(b.lake)), root: treeHash(b.root), truth: treeHash(b.truth), params: JSON.stringify(b.params) });

for (const k of ["stack", "org", "variants", "insider"]) {
  test(`a ${k} build without evidence keeps its lake, root, truth and recorded params`, () => {
    const got = seen(builds.get(k)!);
    if (process.env.PIN_PRINT === "1") console.log(`PIN ${k} ${JSON.stringify(got)}`);
    expect(got).toEqual(GOLD[k]!);
  });
}

test("the recorded params of a build without evidence do not mention evidence", () => {
  for (const b of builds.values()) expect(Object.keys(b.params)).not.toContain("evidence");
});
