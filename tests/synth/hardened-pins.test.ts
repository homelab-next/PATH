// SPDX-License-Identifier: Apache-2.0
// Hardening pins: the default builds the older pins do not cover (org+evidence, org+insider+evidence) keep their bytes; a `hardened: true` build has bytes of its own
// (phase 2a: decoys and drawn values for the older stack storylines; phase 1 changed nothing but the recorded param) pinned here, and its recorded params say so. The generic, stack, org, variants and insider pins live in the
// older pin files (org-pins, evidence/pins, insider/pins, org/stack-pins, generic-golden).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, SynthRefused, type SynthBuild } from "../../src/synth/build";
import { checkParams, TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { treeHash } from "../helpers/tree-hash";

const sha = (b: Uint8Array | string): string => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const STACK: SynthParams = { ...TINY_PARAMS, layout: "stack" };
const ORG: SynthParams = { ...TINY_PARAMS, days: 12, users: 60, hosts: 40, sites: 3, volume: 0.1, layout: "stack", org: true };
const EVI: SynthParams = { ...ORG, evidence: true };
const GOLD: Record<string, { digest: string; lake: string; root: string; truth: string; params: string }> = {
  evidence: { digest: "0a4e38de1d1d135c58b279eb559a65f31c7acce3c53fe653f190afa5d88a9496", lake: "aee84843ed21a7a9e80c0b1aba0a9d4e435b2ade57f0343dbf58b28e4546518c", root: "1a61c4fefe3732da08ece525b3a6b3c4faa15f05de97489f245dedf75b047854", truth: "6df1d712a95a5ddc106a473449a817b13bd274b7330641ae84f91fb7f100e63e", params: '{"seed":15,"start":"2026-10-01","days":12,"users":60,"hosts":40,"sites":3,"volume":0.1,"scale":50000,"layout":"stack","org":true,"evidence":true}' },
  "evidence+insider": { digest: "7c51c8986e19cd16ba122dd69e76c3ec0dfb3cdf9ce662c0afabc2e8130a5641", lake: "b8203c79e1882a0f8689ea0efcc03ad6df59cc8c4fd31bba6c9052605d923e79", root: "f371767a09dffbd8cefd7102178e89333c7aabbd8a9b54acb1524cdd3d24989a", truth: "0e1195ebd94720d76de007124d3344f10af07372b61e076799f292332dec26cb", params: '{"seed":15,"start":"2026-10-01","days":12,"users":60,"hosts":40,"sites":3,"volume":0.1,"scale":50000,"layout":"stack","org":true,"insider":true,"evidence":true}' },
};
const CASES: Record<string, SynthParams> = { stack: STACK, org: ORG, evidence: EVI, "evidence+insider": { ...EVI, insider: true } };

let base = "";
const builds = new Map<string, SynthBuild>();
const hard = new Map<string, SynthBuild>();
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-hardened-pin-"));
  for (const [k, p] of Object.entries(CASES)) builds.set(k, buildSynth(join(base, k), p));
  for (const [k, p] of Object.entries(CASES)) hard.set(k, buildSynth(join(base, `${k}-h`), { ...p, hardened: true }));
}, 240_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

const seen = (b: SynthBuild) => ({ digest: b.digest, lake: sha(readFileSync(b.lake)), root: treeHash(b.root), truth: treeHash(b.truth), params: JSON.stringify(b.params) });

for (const k of ["evidence", "evidence+insider"]) {
  test(`a default ${k} build keeps its lake, root, truth and recorded params`, () => {
    const got = seen(builds.get(k)!);
    if (process.env.PIN_PRINT === "1") console.log(`PIN ${k} ${JSON.stringify(got)}`);
    expect(got).toEqual(GOLD[k]!);
  });
}

/** Every table of a lake but its meta (which records the params), in rowid order. */
function lakeRows(file: string): string {
  const db = new Database(file, { readonly: true });
  try {
    const names = (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name != '_lake_meta' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    return sha(names.map((n) => `${n}\n${(db.query(`SELECT * FROM "${n}" ORDER BY rowid`).all() as object[]).map((r) => JSON.stringify(r)).join("\n")}\n`).join(""));
  } finally { db.close(); }
}
const metaOf = (file: string): Record<string, string> => {
  const db = new Database(file, { readonly: true });
  try { return Object.fromEntries((db.query("SELECT key, value FROM _lake_meta").all() as { key: string; value: string }[]).map((r) => [r.key, r.value])); } finally { db.close(); }
};

test("a default build's recorded params do not mention hardened", () => {
  for (const b of builds.values()) expect(Object.keys(b.params)).not.toContain("hardened");
});

const HARD_GOLD: Record<string, { digest: string; lake: string; root: string; truth: string; params: string }> = {
  stack: { digest: "93e8b84e09903e00dedd107ab5295dd3228f51c9361c59a629462fe4de602813", lake: "7f2d8596a8db6542d6086c476b1731f5d28d7e72750393e57da5f1fbfc41788a", root: "2d6014d5b1423ca98651e737ef44dd59bf235c2b67f00adc7ad7efd1714d8623", truth: "aa1863179af17d6ead3669a18688d86db806b033e0ed3e027a5b27536b157943", params: "{\"seed\":15,\"start\":\"2026-10-01\",\"days\":4,\"users\":12,\"hosts\":16,\"sites\":2,\"volume\":0.05,\"scale\":50000,\"layout\":\"stack\",\"hardened\":true}" },
  org: { digest: "979235dbafe5e96d218c32487b5a00d2e37ae24d595a72e64bda041cad5e5c64", lake: "2c46542c0191f17f9d76091293f043de973ea32388b2f9832c27d6d7f5956e40", root: "fe5dc0435cc71f671bd850568bb0a2aa48d78b08d66d3a9e5525e95b3f1b3630", truth: "b2a99be816d9911e9e6a0521c3bd7b3978156ce0e0212ab217b03b99764c9bc7", params: "{\"seed\":15,\"start\":\"2026-10-01\",\"days\":12,\"users\":60,\"hosts\":40,\"sites\":3,\"volume\":0.1,\"scale\":50000,\"layout\":\"stack\",\"org\":true,\"hardened\":true}" },
  evidence: { digest: "9fdc342922de53097c7f54039adc70a1b76629b667e4b032a834f54c32c038ec", lake: "327fae2b06e138c009c2211530b986f0dcb3e544cd5e82ae2673c1ac56f8bf87", root: "1a61c4fefe3732da08ece525b3a6b3c4faa15f05de97489f245dedf75b047854", truth: "de73b3c24efcf2a74828fe5ae26d30fe99e844c0c50f950c7f3522765800b2a3", params: "{\"seed\":15,\"start\":\"2026-10-01\",\"days\":12,\"users\":60,\"hosts\":40,\"sites\":3,\"volume\":0.1,\"scale\":50000,\"layout\":\"stack\",\"org\":true,\"evidence\":true,\"hardened\":true}" },
  "evidence+insider": { digest: "4f323242e30c3c882b754beed5351dd675d7ee854eeb147b65d43d5ec3f75acb", lake: "724b17e83b553ae8dac9aa9362aba48ccd73c303dda295088e7b5f6d11175097", root: "f371767a09dffbd8cefd7102178e89333c7aabbd8a9b54acb1524cdd3d24989a", truth: "05e80445c80221909d8b364972be9db615832f6970a037ac734c1ae9bba57376", params: "{\"seed\":15,\"start\":\"2026-10-01\",\"days\":12,\"users\":60,\"hosts\":40,\"sites\":3,\"volume\":0.1,\"scale\":50000,\"layout\":\"stack\",\"org\":true,\"insider\":true,\"evidence\":true,\"hardened\":true}" },
};

for (const k of Object.keys(CASES)) {
  test(`a hardened ${k} build keeps its own bytes (phase 2a pins), differs from the default build, and records the param`, () => {
    const a = seen(builds.get(k)!), h = seen(hard.get(k)!);
    if (process.env.PIN_PRINT === "1") console.log(`HARDPIN ${k} ${JSON.stringify(h)}`);
    expect(h.params).toBe(JSON.stringify({ ...JSON.parse(a.params), hardened: true }));
    expect(h.digest).not.toBe(a.digest);
    expect(h.lake).not.toBe(a.lake);
    expect(h).toEqual(HARD_GOLD[k]!);
    expect(hard.get(k)!.params.hardened).toBe(true);
    const ma = metaOf(builds.get(k)!.lake), mh = metaOf(hard.get(k)!.lake);
    expect(JSON.parse(mh.params!)).toEqual({ ...JSON.parse(ma.params!), hardened: true });
    expect(Object.keys(mh).sort()).toEqual(Object.keys(ma).sort());
    // the root (catalogue and its quality notes) is the default build's: hardening writes rows, never the catalogue
    expect(h.root).toBe(a.root);
  });
}
void lakeRows;

test("hardened is refused on the generic layout and when it is not a boolean; false records nothing", () => {
  expect(checkParams({ hardened: true } as never)).toBe('hardened needs the stack layout (layout: "stack"); only the stack storylines are hardened');
  expect(checkParams({ layout: "stack", hardened: 1 } as never)).toBe("hardened must be true or false, not 1");
  expect(checkParams({ layout: "stack", hardened: "yes" } as never)).toBe('hardened must be true or false, not "yes"');
  expect(Object.keys(checkParams({ layout: "stack", hardened: false }) as object)).not.toContain("hardened");
  expect((checkParams({ layout: "stack", hardened: true }) as SynthParams).hardened).toBe(true);
  expect((checkParams({ layout: "stack", org: true, hardened: true }) as SynthParams).hardened).toBe(true);
  expect(() => buildSynth(join(base, "never"), { ...TINY_PARAMS, hardened: true } as never)).toThrow(SynthRefused);
});
