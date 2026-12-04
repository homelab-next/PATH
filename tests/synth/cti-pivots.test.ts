// SPDX-License-Identifier: Apache-2.0
// PATH 0.14.1: from a report to the indicators it names, in the cti overlay only: report_to_addresses, report_to_domains and report_to_hashes.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import { buildSynth, type SynthBuild } from "../../src/synth/build";
import { TINY_PARAMS, type SynthParams } from "../../src/synth/params";

const NEW = [["report_to_addresses", "address"], ["report_to_domains", "domain"], ["report_to_hashes", "hash"]] as const;
const STACK: SynthParams = { ...TINY_PARAMS, layout: "stack" };
let base = "";
let cti: SynthBuild;
let plain: SynthBuild;
const load = (b: SynthBuild): Registry => Registry.load([{ path: b.root, trusted: true, credentials: [] }]);

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-cti-pivots-"));
  cti = buildSynth(join(base, "cti"), { ...STACK, cti: true } as SynthParams);
  plain = buildSynth(join(base, "plain"), STACK);
}, 240_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

test("a cti build leads from a report to its addresses, domains and hashes; a build without cti has none of the three", () => {
  const registry = load(cti);
  expect(registry.problems).toEqual([]);
  for (const [id, type] of NEW) {
    const p = registry.pivots().find((x) => x.id === id);
    expect(p, id).toMatchObject({ from: "intel_report", to: type, source: "intel-reports", weight: 0 });
    expect(load(plain).pivots().map((x) => x.id), id).not.toContain(id);
  }
});

test("each of the three returns the claims of the report that name an indicator of its type, and no others", () => {
  const registry = load(cti);
  const db = new Database(cti.lake, { readonly: true });
  try {
    for (const [id, type] of NEW) {
      const pivot = registry.pivots().find((x) => x.id === id);
      expect(pivot, id).toBeDefined();
      const { report_id } = db.query("select report_id from intel_reports where indicator_type = ?1 order by report_id limit 1").get(type) as { report_id: string };
      const want = (db.query("select indicator, claim_id from intel_reports where report_id = ?1 and indicator_type = ?2 order by claim_id").all(report_id, type) as { indicator: string; claim_id: string }[]).map((r) => `${r.claim_id} ${r.indicator}`);
      const rows = db.query(pivot!.query.replaceAll("{value}", "?1")).all(report_id) as Record<string, string>[];
      expect(rows.map((r) => `${r.claim_id} ${r[type]}`).sort(), id).toEqual(want);
      expect(pivot!.yields?.[type], id).toBe(type);
    }
  } finally {
    db.close();
  }
});
