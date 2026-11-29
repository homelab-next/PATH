// SPDX-License-Identifier: Apache-2.0
// The generic layout's bytes, pinned on v0.5.0 before the stack layout: the lake file, its digest, root/ and truth/
// file for file (mess.json among them), the projected sizes and five prices. Every later change keeps this file green, unedited.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pricingOf, scanOf } from "../../src/connectors/fakeathena-cost";
import { buildSynth, type SynthBuild } from "../../src/synth/build";
import { readLakeCatalog, type LakeCatalog } from "../../src/synth/format";
import { DEFAULT_PARAMS, TINY_PARAMS } from "../../src/synth/params";
import { projectedBytes } from "../../src/synth/tables";

const GOLDEN = {
  digest: "ed5ba20f7baf2b5e87d3ca6b32419addf090976547fa0a21293a948e5744d851",
  lake_file: "ee562e74c9e3ddb37455ea3d5cbd5824f429573b195c3cd8b40563b5d7785088",
  root: "1558d5f7fee7f3806668c98a88a7b2eebea95c3b7f31c8a547938a8496ab398f",
  truth: "d80a9cf99bea37df9ca351ecdad9c95e794ae1040680afbf5c88f527a1514c03",
  mess: "6a3acaafb1531ee07a756061c41f99a1ab9fc2e4de5aeb49849f707936742d47",
  projected_default: 1091741040,
  projected_tiny: 450310,
  scans: [
    { bytes_scanned: 318250000, billed_bytes: 318250000, partitions: 1, usd: 0.001591 },
    { bytes_scanned: 199500000, billed_bytes: 199500000, partitions: 2, usd: 0.000997 },
    { bytes_scanned: 1075500000, billed_bytes: 1075500000, partitions: 4, usd: 0.005378 },
    { bytes_scanned: 1295733334, billed_bytes: 1295733334, partitions: 4, usd: 0.006479 },
    { bytes_scanned: 29468750, billed_bytes: 29468750, partitions: 2, usd: 0.000147 },
  ],
};

const sha = (b: Uint8Array | string): string => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const by = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function files(dir: string, at = ""): string[] {
  const out: string[] = [];
  for (const n of readdirSync(join(dir, at)).sort(by)) {
    const rel = at === "" ? n : `${at}/${n}`;
    if (statSync(join(dir, rel)).isDirectory()) out.push(...files(dir, rel));
    else out.push(rel);
  }
  return out;
}
const treeHash = (dir: string): string => sha(files(dir).map((rel) => `${rel}\t${sha(readFileSync(join(dir, rel)))}\n`).join(""));

let dirs: string[] = [];
let builds: SynthBuild[] = [];
let catalog: LakeCatalog;

beforeAll(() => {
  dirs = [mkdtempSync(join(tmpdir(), "pivot-golden-")), mkdtempSync(join(tmpdir(), "pivot-golden-"))];
  builds = dirs.map((d) => buildSynth(join(d, "company"), TINY_PARAMS));
  const db = new Database(builds[0]!.lake, { readonly: true });
  try { catalog = readLakeCatalog(db)!; } finally { db.close(); }
});
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const STATEMENTS: { sql: string; from: string | null; to: string | null }[] = [
  { sql: "select * from flows where ts >= $from and ts < $to", from: "2026-10-02T00:00:00.000Z", to: "2026-10-03T00:00:00.000Z" },
  { sql: "select src_ip, dst_ip from flows where ts >= $from and ts < $to", from: "2026-10-01T00:00:00.000Z", to: "2026-10-03T00:00:00.000Z" },
  { sql: "select client_ip, query from dns where ts >= $from", from: "2026-10-02T00:00:00.000Z", to: null },
  { sql: "EXPLAIN (TYPE IO, FORMAT JSON) select host, user, sha256 from process_start where ts >= $from and ts < $to", from: "2026-10-01T00:00:00.000Z", to: "2026-10-05T00:00:00.000Z" },
  { sql: "select a.host, a.owner, v.cve from assets a join vuln_findings v on v.host = a.host where v.ts >= $from and v.ts < $to", from: "2026-10-01T00:00:00.000Z", to: "2026-10-02T00:00:00.000Z" },
];

test("two generic TINY builds give the pinned digest, lake file, root and truth", () => {
  const [a, b] = builds as [SynthBuild, SynthBuild];
  const now = {
    digest: a.digest, lake_file: sha(readFileSync(a.lake)), root: treeHash(a.root), truth: treeHash(a.truth),
    mess: sha(readFileSync(join(a.truth, "mess.json"))),
  };
  expect(b.digest).toBe(a.digest);
  expect(sha(readFileSync(b.lake))).toBe(now.lake_file);
  expect(treeHash(b.root)).toBe(now.root);
  expect(treeHash(b.truth)).toBe(now.truth);
  expect(now).toEqual({ digest: GOLDEN.digest, lake_file: GOLDEN.lake_file, root: GOLDEN.root, truth: GOLDEN.truth, mess: GOLDEN.mess });
});

test("the projected sizes of DEFAULT and TINY are pinned", () => {
  expect(projectedBytes(DEFAULT_PARAMS)).toBe(GOLDEN.projected_default);
  expect(projectedBytes(TINY_PARAMS)).toBe(GOLDEN.projected_tiny);
});

test("five statements on the TINY catalog cost what they cost on v0.5.0", () => {
  const got = STATEMENTS.map((s) => scanOf(s.sql, { from: s.from, to: s.to }, catalog, pricingOf({})));
  expect(got).toEqual(GOLDEN.scans);
});
