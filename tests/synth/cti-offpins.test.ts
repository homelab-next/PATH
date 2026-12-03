// SPDX-License-Identifier: Apache-2.0
// With `cti` off (absent or false) every build keeps v0.13.0's bytes. Plain, org, insider, evidence and hardened builds are pinned by the older pin files (generic-golden, org-pins, org/stack-pins,
// insider/pins, evidence/pins, hardened-pins, effects-offpins), which run unchanged; this file pins effects builds (recorded from v0.13.0 before the option existed) and checks `cti: false`.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../src/synth/build";
import { TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { treeHash } from "../helpers/tree-hash";

const sha = (b: Uint8Array): string => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const ORG: SynthParams = { ...TINY_PARAMS, days: 12, users: 60, hosts: 40, sites: 3, volume: 0.1, layout: "stack", org: true };
const CASES: Record<string, SynthParams> = {
  effects: { ...TINY_PARAMS, layout: "stack", effects: true },
  "effects+hardened": { ...TINY_PARAMS, layout: "stack", effects: true, hardened: true },
  "effects+org": { ...ORG, effects: true },
};
const GOLD: Record<string, { digest: string; lake: string; root: string; truth: string; params: string }> = {
  effects: { digest: "b8d2dc528ab886ee1d48f6e4d715b091b8faffd261550febc7a954dc93f9d4a9", lake: "1f29fb00294ae27a8f168285c241f521bb5bcb80ac80ba998f1184d405b96933", root: "47025e8909dbf9189d1cf8f969a4a0334535e2b5562baa5e9feb73006610b790", truth: "7139525459cf7abedc6a1443fa794096f18f7f3a19161ee10c403f745bfe7d0c", params: '{"seed":15,"start":"2026-10-01","days":4,"users":12,"hosts":16,"sites":2,"volume":0.05,"scale":50000,"layout":"stack","effects":true}' },
  "effects+hardened": { digest: "dbf3fd0f15aa2ce5452e0bb030d4baeb122ec92959f31733fa9ff75f4091834d", lake: "3953b200de5db4894699f17bed4a104ca91a75ffcc282229ab17ed37d2edc449", root: "47025e8909dbf9189d1cf8f969a4a0334535e2b5562baa5e9feb73006610b790", truth: "e2e480a3fb3aabe3276726671af4bdc4833acfb043f2c75b808f9dd288472730", params: '{"seed":15,"start":"2026-10-01","days":4,"users":12,"hosts":16,"sites":2,"volume":0.05,"scale":50000,"layout":"stack","hardened":true,"effects":true}' },
  "effects+org": { digest: "0506d4274efc14022446526b17c7d0f269d33c317148ca08b819b7e3409dee39", lake: "21d8cc4d7202cc0cc630483bb823d097e214024c5648e0381c5af5f577e5db68", root: "502b9fa1d1d224240768a44f98272ca1a8fc6c752ae5d08fddab9849282c8ae4", truth: "560a5fa8f54f42447bd1b46dcfe0b47837642d11c6871eda2e297707af9bba8a", params: '{"seed":15,"start":"2026-10-01","days":12,"users":60,"hosts":40,"sites":3,"volume":0.1,"scale":50000,"layout":"stack","org":true,"effects":true}' },
};

let base = "";
const builds = new Map<string, SynthBuild>();
const off = new Map<string, SynthBuild>();
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-cti-off-"));
  for (const [k, p] of Object.entries(CASES)) builds.set(k, buildSynth(join(base, k), p));
  for (const [k, p] of Object.entries(CASES)) off.set(k, buildSynth(join(base, `${k}-off`), { ...p, cti: false } as never));
}, 240_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

const seen = (b: SynthBuild) => ({ digest: b.digest, lake: sha(new Uint8Array(readFileSync(b.lake))), root: treeHash(b.root), truth: treeHash(b.truth), params: JSON.stringify(b.params) });

for (const k of Object.keys(CASES)) {
  test(`a ${k} build keeps v0.13.0's lake, root, truth and params`, () => {
    expect(seen(builds.get(k)!)).toEqual(GOLD[k]!);
  });
  test(`a ${k} build with cti: false is byte-identical and holds nothing of the option`, () => {
    expect(seen(off.get(k)!)).toEqual(seen(builds.get(k)!));
    expect(off.get(k)!.tables.map((t) => t.name).filter((n) => n === "intel_reports" || n === "ioc_feed" || n === "ioc_history")).toEqual([]);
    expect(existsSync(join(off.get(k)!.truth, "intel-actor.json"))).toBe(false);
    expect(existsSync(join(off.get(k)!.root, "sources", "intel-reports.yaml"))).toBe(false);
  });
}
