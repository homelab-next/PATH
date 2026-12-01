// SPDX-License-Identifier: Apache-2.0
// Slice 22, Task 2 pins, written first and green on the Task 1 code: the eleven stack storylines' truth files, the stack queue index and the lake digest of a
// stack build without org, byte for byte; and, with org on, the eleven keep their truth files byte for byte (their casts are drawn first and from their own streams).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../../src/synth/build";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";

const P: SynthParams = { ...TINY_PARAMS, days: 12, users: 60, hosts: 40, sites: 3, volume: 0.1, layout: "stack" };
const GOLD = { truths: "7bd99f448cc6478fa991b102ef6f4d50fd0f9e0adf2a6833f8d85593c947ad83", queue: "ac23b0571f49aaad70e82f53662ccd2606b6471d56c454fc3e2686088980e628", digest: "21a8650465eeef1930c20e939e0d7301c722f171977eaa16f7610ab63d6b8f5b" };
const ELEVEN = ["backup-job", "crypto-miner", "firewall-beacon", "insider-exfil", "it-admin", "password-spray", "phish-chain", "smart-tv", "ssh-key", "travel-ssh", "waf-burst"];
const sha = (b: Uint8Array | string): string => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const truthBytes = (b: SynthBuild, id: string): string => readFileSync(join(b.truth, `${id}.json`), "utf8");

let base = "";
let plain: SynthBuild, org: SynthBuild;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-stack-pins-"));
  plain = buildSynth(join(base, "plain"), P);
  org = buildSynth(join(base, "org"), { ...P, org: true });
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

test("a stack build without org keeps its eleven truths, its queue index and its lake digest", () => {
  expect(plain.storylines.map((s) => s.id).sort()).toEqual(ELEVEN);
  expect(sha(ELEVEN.map((id) => `${id}\t${sha(truthBytes(plain, id))}\n`).join(""))).toBe(GOLD.truths);
  expect(sha(readFileSync(join(plain.truth, "triage", "queue.json")))).toBe(GOLD.queue);
  expect(plain.digest).toBe(GOLD.digest);
});

test("with org on, the eleven stack storylines keep their truth files byte for byte", () => {
  for (const id of ELEVEN) expect(truthBytes(org, id)).toBe(truthBytes(plain, id));
});
