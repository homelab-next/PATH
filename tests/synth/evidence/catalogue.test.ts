// SPDX-License-Identifier: Apache-2.0
// Slice 24, Task 1: the evidence build's catalogue overlay: three modelled sources with their TLP and compartment labels, loaded only with evidence.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../../../src/catalogue/registry";
import { buildSynth, type SynthBuild } from "../../../src/synth/build";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_CATALOGUE_STACK_ORG_EVIDENCE } from "../../../src/synth/paths";
import { EVIDENCE_TABLES } from "../../../src/synth/evidence/tables";

const P: SynthParams = { ...TINY_PARAMS, days: 12, users: 60, hosts: 40, sites: 3, volume: 0.1, layout: "stack", org: true };
const EXPECT: Record<string, { marking: string; compartment: string[]; table: string[] }> = {
  "remote-sessions": { marking: "TLP:AMBER", compartment: ["exhibit"], table: ["remote_sessions"] },
  "host-artifacts": { marking: "TLP:AMBER", compartment: ["exhibit"], table: ["host_artifacts"] },
  "exhibit-register": { marking: "TLP:AMBER", compartment: ["exhibit"], table: ["exhibits"] },
};

let base = "";
let plain: SynthBuild, ev: SynthBuild | undefined;
let err: string | null = null;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-evidence-cat-"));
  plain = buildSynth(join(base, "org"), P);
  try { ev = buildSynth(join(base, "ev"), { ...P, evidence: true }); } catch (e) { err = (e as Error).message; }
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

const built = (): SynthBuild => { expect(err).toBeNull(); return ev!; };
const load = (b: SynthBuild): Registry => Registry.load([{ path: b.root, trusted: true, credentials: [] }]);

test("the overlay folder exists and holds exactly the three sources", () => {
  expect(existsSync(join(SYNTH_CATALOGUE_STACK_ORG_EVIDENCE, "sources", "remote-sessions.yaml"))).toBe(true);
  expect(existsSync(join(SYNTH_CATALOGUE_STACK_ORG_EVIDENCE, "sources", "host-artifacts.yaml"))).toBe(true);
  expect(existsSync(join(SYNTH_CATALOGUE_STACK_ORG_EVIDENCE, "sources", "exhibit-register.yaml"))).toBe(true);
});

test("an evidence root loads with the three sources, labelled TLP:AMBER, and an org root has none of them", () => {
  const r = load(built());
  expect(r.problems).toEqual([]);
  for (const [id, want] of Object.entries(EXPECT)) {
    const s = r.source(id)!;
    expect(s).not.toBeNull();
    expect(s.marking as string).toBe(want.marking);
    expect(s.compartment as string[] | undefined).toEqual(want.compartment);
    expect(s.tables.map((t) => t.name)).toEqual(want.table);
  }
  const o = load(plain);
  expect(o.problems).toEqual([]);
  for (const id of Object.keys(EXPECT)) expect(o.source(id)).toBeNull();
});

test("each source says it is modelled in its purpose and its quality, names its people as invented, and every column has a meaning", () => {
  const r = load(built());
  for (const id of Object.keys(EXPECT)) {
    const s = r.source(id)!;
    expect(s.purpose).toContain("Modelled");
    expect(s.quality).toContain("Modelled");
    expect(s.quality.toLowerCase()).toContain("invented");
    for (const t of s.tables) for (const c of t.columns) { expect(c.meaning.length).toBeGreaterThan(0); expect(c.reveals ?? "").not.toBe(""); }
  }
});

test("each source's columns are the lake table's columns, in order, and its time column is the table's", () => {
  expect(EVIDENCE_TABLES.length).toBe(3);
  const r = load(built());
  for (const spec of EVIDENCE_TABLES) {
    const s = r.source(spec.source)!;
    const t = s.tables.find((x) => x.name === spec.name)!;
    expect(t.columns.map((c) => c.name)).toEqual(spec.columns.map((c) => c.name));
    expect(t.time_column).toBe(spec.partitioned ? (spec.time ?? "ts") : null);
  }
});

test("the catalogue's text names no storyline, verdict or what the exhibits are for", () => {
  const text = Object.keys(EXPECT).map((id) => readFileSync(join(built().root, "sources", `${id}.yaml`), "utf8")).join("\n");
  expect(text).not.toMatch(/storyline|intrusion|tamper|cybercrime|evidence|malicious|attacker|violation/i);
});
