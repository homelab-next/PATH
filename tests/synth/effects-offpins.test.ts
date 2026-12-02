// SPDX-License-Identifier: Apache-2.0
// Effects pins (slice 25, task 1): with `effects` off (absent or false) every build keeps its bytes. The older pin files cover generic, stack, org, variants, insider,
// evidence, evidence+insider and their hardened forms; this file pins the combinations they do not (variants with insider, variants with evidence, hardened with
// insider, hardened with variants) and checks that an explicit `effects: false` changes nothing and writes nothing.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../src/synth/build";
import { TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { treeHash } from "../helpers/tree-hash";

const sha = (b: Uint8Array | string): string => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const ORG: SynthParams = { ...TINY_PARAMS, days: 12, users: 60, hosts: 40, sites: 3, volume: 0.1, layout: "stack", org: true };
const CASES: Record<string, SynthParams> = {
  "stack": { ...TINY_PARAMS, layout: "stack" },
  "variants+insider": { ...ORG, variants: 2, insider: true },
  "variants+evidence": { ...ORG, variants: 2, evidence: true },
  "hardened+insider": { ...ORG, insider: true, hardened: true },
  "hardened+variants": { ...ORG, variants: 2, hardened: true },
};
const GOLD: Record<string, { digest: string; lake: string; root: string; truth: string; params: string }> = {
  "stack": {"digest":"67534651272c46b011b46b477236adcb402b9be66a7f3850ceef7f059da7c082","lake":"283ffb7a7bdc84067b92ae1e9f1391ca7dc39f87e2f8d9c68c9e57106e8e1ae9","root":"2d6014d5b1423ca98651e737ef44dd59bf235c2b67f00adc7ad7efd1714d8623","truth":"6811b661ad9f8c0e88de634d343a7fa47dbd00ef5da35c2855883c1382aa97fb","params":"{\"seed\":15,\"start\":\"2026-10-01\",\"days\":4,\"users\":12,\"hosts\":16,\"sites\":2,\"volume\":0.05,\"scale\":50000,\"layout\":\"stack\"}"},
  "variants+insider": {"digest":"0059eee1f58d0bfdefa316254cf933b26a126d04822667c50c3e5440720ba0e0","lake":"36fb8eb1679bae53a7f863013e914d61a1f17678545e8a92b7235d3c57e686e1","root":"651ed858bce5702fba3171467c870cf5b7e6e5efe04e9a333c9008c6989d9a1d","truth":"8a8919b0ecbbb624a627537a99df29a53f2344f660f812370c944a29e51cd5c6","params":"{\"seed\":15,\"start\":\"2026-10-01\",\"days\":12,\"users\":60,\"hosts\":40,\"sites\":3,\"volume\":0.1,\"scale\":50000,\"layout\":\"stack\",\"org\":true,\"variants\":2,\"insider\":true}"},
  "variants+evidence": {"digest":"0ebc993a0de464e2febed41579392b15a51202176f53f96324ec588fb4d872b6","lake":"b56d031cbc04d8a7abfbc80978da61915d4540e056039b83e5fdcb6cd54a5c9d","root":"1a61c4fefe3732da08ece525b3a6b3c4faa15f05de97489f245dedf75b047854","truth":"c010665e62c541f08af0df325249ad704a1a6994b1a595748872994b17953fff","params":"{\"seed\":15,\"start\":\"2026-10-01\",\"days\":12,\"users\":60,\"hosts\":40,\"sites\":3,\"volume\":0.1,\"scale\":50000,\"layout\":\"stack\",\"org\":true,\"variants\":2,\"evidence\":true}"},
  "hardened+insider": {"digest":"e9ef1b6fe4323cae54ecd63e1801f9cdbe16668481382e4fff9388fab110b160","lake":"853613dde1db20bc00be95abf4a49ad92de04be5c7eb21c292028c49e5621fd7","root":"651ed858bce5702fba3171467c870cf5b7e6e5efe04e9a333c9008c6989d9a1d","truth":"ac9fc233878c31cda1f5a65f33b94838d5a8b20d9f3394260bb2d9fe90a5a4eb","params":"{\"seed\":15,\"start\":\"2026-10-01\",\"days\":12,\"users\":60,\"hosts\":40,\"sites\":3,\"volume\":0.1,\"scale\":50000,\"layout\":\"stack\",\"org\":true,\"insider\":true,\"hardened\":true}"},
  "hardened+variants": {"digest":"5e5e3e935880d52790e25d997e8cfa173908b4894164239c9c7e18d05eeca3a5","lake":"6e25e969fcb8d94d67a7d06aae15444afb3648ffe303bf0c4116d2ebcbe3ac87","root":"fe5dc0435cc71f671bd850568bb0a2aa48d78b08d66d3a9e5525e95b3f1b3630","truth":"9db2ab51e3a76702647ec0dab7d05981e50879334e8af282c9134711da4a904f","params":"{\"seed\":15,\"start\":\"2026-10-01\",\"days\":12,\"users\":60,\"hosts\":40,\"sites\":3,\"volume\":0.1,\"scale\":50000,\"layout\":\"stack\",\"org\":true,\"variants\":2,\"hardened\":true}"},
};

let base = "";
const builds = new Map<string, SynthBuild>();
const off = new Map<string, SynthBuild>();
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-effects-off-"));
  for (const [k, p] of Object.entries(CASES)) builds.set(k, buildSynth(join(base, k), p));
  for (const [k, p] of Object.entries(CASES)) off.set(k, buildSynth(join(base, `${k}-off`), { ...p, effects: false } as never));
}, 280_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

const seen = (b: SynthBuild) => ({ digest: b.digest, lake: sha(readFileSync(b.lake)), root: treeHash(b.root), truth: treeHash(b.truth), params: JSON.stringify(b.params) });

for (const k of Object.keys(CASES)) {
  test(`a ${k} build keeps its lake, root, truth and recorded params with effects absent`, () => {
    const got = seen(builds.get(k)!);
    if (process.env.PIN_PRINT === "1") console.log(`PIN ${k} ${JSON.stringify(got)}`);
    expect(got).toEqual(GOLD[k]!);
  });
  test(`a ${k} build with effects: false is byte-identical, records no effects param and writes no effect table`, () => {
    expect(seen(off.get(k)!)).toEqual(seen(builds.get(k)!));
    expect(Object.keys(off.get(k)!.params)).not.toContain("effects");
    expect(existsSync(join(off.get(k)!.truth, "effects.json"))).toBe(false);
    expect(off.get(k)!.tables.map((t) => t.name)).not.toContain("response_actions");
  });
}
