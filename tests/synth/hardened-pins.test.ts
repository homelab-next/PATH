// SPDX-License-Identifier: Apache-2.0
// Hardening pins: the default builds the older pins do not cover (org+evidence, org+insider+evidence) keep their bytes; a `hardened: true` build has bytes of its own
// (phase 2a: decoys and drawn values; phase 2b: decoys spread over other hosts and users, drawn cadence, counts and sizes; phase 1 changed nothing but the recorded param) pinned here, and its recorded params say so. The generic, stack, org, variants and insider pins live in the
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
  stack: { digest: "938f75c642e4e124e5db90a3f4e77e0db9665a3ec876bb5b17c0b98d9a54ae49", lake: "fe9cb0498eaf96a5f073ec38f4b3fa3f03e575552e19bb7dc46321971d2ebf31", root: "2d6014d5b1423ca98651e737ef44dd59bf235c2b67f00adc7ad7efd1714d8623", truth: "ec5ed1afc3719eea5a263c36e67952671a9d49ed2f2a2784d52b7412a2366e2a", params: "{\"seed\":15,\"start\":\"2026-10-01\",\"days\":4,\"users\":12,\"hosts\":16,\"sites\":2,\"volume\":0.05,\"scale\":50000,\"layout\":\"stack\",\"hardened\":true}" },
  org: { digest: "7fcc7db00d99c988fc5918ac4483e531ab4da9b0a24ed9f098e9e3b356123133", lake: "41a4d231b7c24668a7d08ba5f47cc57d08b45d5877a985e8e606e8b59b81a723", root: "fe5dc0435cc71f671bd850568bb0a2aa48d78b08d66d3a9e5525e95b3f1b3630", truth: "56e5a72fdefe96fcd8444aaecea3f256ecc35cf800325b31a6a69671138b380f", params: "{\"seed\":15,\"start\":\"2026-10-01\",\"days\":12,\"users\":60,\"hosts\":40,\"sites\":3,\"volume\":0.1,\"scale\":50000,\"layout\":\"stack\",\"org\":true,\"hardened\":true}" },
  evidence: { digest: "9894952fb46aee295a3ef6a3ac18dc72a91ad92c906508419a0cc82ae95ca5d0", lake: "1556eb8c4d8523421617de8d4d95c0e7c5e3c34c70d8151f6fc614fe39104534", root: "1a61c4fefe3732da08ece525b3a6b3c4faa15f05de97489f245dedf75b047854", truth: "267c303ae63492e554f33028e9ba104004e4ceda82d7aada9abd2cd855a7b9e9", params: "{\"seed\":15,\"start\":\"2026-10-01\",\"days\":12,\"users\":60,\"hosts\":40,\"sites\":3,\"volume\":0.1,\"scale\":50000,\"layout\":\"stack\",\"org\":true,\"evidence\":true,\"hardened\":true}" },
  "evidence+insider": { digest: "41b40651fb677e9100f2f20fd7ebce87f6be719647c15b2ba15492eb5d2fd112", lake: "39fb58eb18ce6640c64b45e8103da87005411dc00c6465a0ab191f17947b8176", root: "f371767a09dffbd8cefd7102178e89333c7aabbd8a9b54acb1524cdd3d24989a", truth: "449aa910184812c08391f299a173fe78da982f75aa2c31f5b88084d25ba02534", params: "{\"seed\":15,\"start\":\"2026-10-01\",\"days\":12,\"users\":60,\"hosts\":40,\"sites\":3,\"volume\":0.1,\"scale\":50000,\"layout\":\"stack\",\"org\":true,\"insider\":true,\"evidence\":true,\"hardened\":true}" },
};

for (const k of Object.keys(CASES)) {
  test(`a hardened ${k} build keeps its own bytes (phase 2c pins), differs from the default build, and records the param`, () => {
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
