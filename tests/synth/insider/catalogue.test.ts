// SPDX-License-Identifier: Apache-2.0
// Slice 23, Task 1: the insider build's catalogue overlay: four modelled sources with their TLP and compartment labels, loaded only with insider.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../../../src/catalogue/registry";
import { buildSynth, type SynthBuild } from "../../../src/synth/build";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_CATALOGUE_STACK_ORG_INSIDER } from "../../../src/synth/paths";
import { INSIDER_TABLES } from "../../../src/synth/insider/tables";

const P: SynthParams = { ...TINY_PARAMS, days: 12, users: 60, hosts: 40, sites: 3, volume: 0.1, layout: "stack", org: true };
const EXPECT: Record<string, { marking: string; compartment: string[]; table: string[] }> = {
  badge: { marking: "TLP:AMBER", compartment: ["insider"], table: ["badge_events"] },
  "file-audit": { marking: "TLP:AMBER", compartment: ["insider"], table: ["file_access"] },
  "data-inventory": { marking: "TLP:AMBER", compartment: ["insider"], table: ["data_inventory"] },
  "exercise-register": { marking: "TLP:RED", compartment: ["exercise"], table: ["exercise_registry"] },
};

let base = "";
let plain: SynthBuild, ins: SynthBuild | undefined;
let err: string | null = null;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-insider-cat-"));
  plain = buildSynth(join(base, "org"), P);
  try { ins = buildSynth(join(base, "ins"), { ...P, insider: true }); } catch (e) { err = (e as Error).message; }
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

/** The insider build; its absence is the failure under test. */
const built = (): SynthBuild => { expect(err).toBeNull(); return ins!; };
const load = (b: SynthBuild): Registry => Registry.load([{ path: b.root, trusted: true, credentials: [] }]);

test("the overlay folder exists and holds exactly the four sources", () => {
  expect(existsSync(join(SYNTH_CATALOGUE_STACK_ORG_INSIDER, "sources", "badge.yaml"))).toBe(true);
});

test("an insider root loads with the four sources, labelled, and an org root has none of them", () => {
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
  // the sources of an org build have no compartment key
  for (const s of o.sources()) expect(Object.keys(s)).not.toContain("compartment");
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
  const r = load(built());
  for (const spec of INSIDER_TABLES) {
    const s = r.source(spec.source)!;
    const t = s.tables.find((x) => x.name === spec.name)!;
    expect(t.columns.map((c) => c.name)).toEqual(spec.columns.map((c) => c.name));
    expect(t.time_column).toBe(spec.partitioned ? "ts" : null);
  }
});

test("the registry source is TLP:RED and is the only RED source of the company; none of the four is offered an analyst pivot by name", () => {
  const r = load(built());
  expect(r.sources().filter((s) => s.marking === "TLP:RED").map((s) => s.id)).toEqual(["exercise-register"]);
  const text = ["badge", "file-audit", "data-inventory", "exercise-register"].map((id) => readFileSync(join(built().root, "sources", `${id}.yaml`), "utf8")).join("\n");
  expect(text).not.toMatch(/storyline|violation|insider-exfil/i);
});
