// SPDX-License-Identifier: Apache-2.0
// Slice 22, Task 1: an org build end to end: the lake, the catalogue overlay (modelled, AMBER), the root that loads, the org truth files, determinism and the refusals.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../../../src/catalogue/registry";
import { cleanEnv } from "../../helpers/clean-env";
import { buildSynth, SynthRefused, type SynthBuild } from "../../../src/synth/build";
import { readLakeCatalog } from "../../../src/synth/format";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_CATALOGUE_STACK } from "../../../src/synth/paths";
import { readOrgTruth } from "../../../src/synth/org/truth";
import { ORG_TABLES } from "../../../src/synth/org/tables";

const ORG: SynthParams = { ...TINY_PARAMS, layout: "stack", org: true };
const sha = (b: Uint8Array | string): string => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const by = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
function files(dir: string, at = ""): string[] {
  return readdirSync(join(dir, at)).sort(by).flatMap((n) => {
    const rel = at === "" ? n : `${at}/${n}`;
    return statSync(join(dir, rel)).isDirectory() ? files(dir, rel) : [rel];
  });
}
const tree = (dir: string): string => sha(files(dir).map((rel) => `${rel}\t${sha(readFileSync(join(dir, rel)))}\n`).join(""));

let base = "";
let a: SynthBuild, b: SynthBuild;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-org-build-"));
  a = buildSynth(join(base, "a"), ORG);
  b = buildSynth(join(base, "b"), ORG);
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

test("an org build is deterministic: lake digest, root and truth bytes", () => {
  expect(a.digest).toBe(b.digest);
  expect(tree(a.root)).toBe(tree(b.root));
  expect(tree(a.truth)).toBe(tree(b.truth));
});

test("the lake holds the five org tables beside the stack's, and records org in its params", () => {
  const db = new Database(a.lake, { readonly: true });
  try {
    const cat = readLakeCatalog(db)!;
    expect(cat.params).toEqual({ ...ORG });
    const names = cat.tables.map((t) => t.name);
    for (const t of ORG_TABLES) {
      expect(names).toContain(t.name);
      expect(Number((db.query(`SELECT count(*) AS n FROM "${t.name}"`).get() as { n: number }).n)).toBeGreaterThan(0);
    }
    expect(names.length).toBe(15 + 5);
  } finally { db.close(); }
  expect(a.tables.map((t) => t.name)).toContain("helpdesk_tickets");
});

test("a build with variants records them", () => {
  const roomy = { ...ORG, days: 12, users: 60, hosts: 40, sites: 3, volume: 0.1 };
  const v = buildSynth(join(base, "v"), { ...roomy, variants: 3 });
  expect(v.params).toEqual({ ...roomy, variants: 3 });
  const db = new Database(v.lake, { readonly: true });
  try { expect(readLakeCatalog(db)!.params).toEqual({ ...roomy, variants: 3 }); } finally { db.close(); }
});

test("truth/org holds routing, populations and variants, each read back: the first two with items, variants empty without variants", () => {
  const dir = join(a.truth, "org");
  expect(readdirSync(dir).sort()).toEqual(["populations.json", "routing.json", "variants.json"]);
  for (const kind of ["routing", "populations", "variants"] as const) {
    const t = readOrgTruth(readFileSync(join(dir, `${kind}.json`)))!;
    expect(t.kind).toBe(kind);
    expect(t.items.length > 0).toBe(kind !== "variants");
  }
  // the stack's own truth files are where they were
  expect(existsSync(join(a.truth, "mess.json"))).toBe(true);
});

test("the root: the stack catalogue's files unchanged, four sources added, MODELLED and invented, AMBER for the people-bearing three, and it loads", () => {
  const stack = files(SYNTH_CATALOGUE_STACK);
  for (const f of stack) {
    // the mess appends its notes to some sources and inventories; the pivots, types and playbooks are copied as they are
    if (/^(pivots|types)(-queue)?\.yaml$/.test(f) || /^playbooks\//.test(f)) expect(sha(readFileSync(join(a.root, f)))).toBe(sha(readFileSync(join(SYNTH_CATALOGUE_STACK, f))));
  }
  const reg = Registry.load([{ path: a.root, trusted: true, credentials: [] }]);
  expect(reg.problems).toEqual([]);
  expect(reg.sources().length).toBe(7 + 4);
  const src = (id: string) => reg.sources().find((s) => s.id === id)!;
  for (const id of ["org-hr", "helpdesk", "entitlements"]) expect(src(id).marking).toBe("TLP:AMBER");
  expect(src("org-assets").marking).toBe("TLP:GREEN");
  for (const id of ["org-hr", "helpdesk", "entitlements", "org-assets"]) {
    expect(src(id).purpose).toMatch(/modelled/i);
    expect(src(id).purpose).toMatch(/invented/i);
    expect(src(id).quality).toMatch(/modelled/i);
  }
  expect(src("helpdesk").quality).toMatch(/untrusted/i);
  expect(reg.types().map((t) => t.id)).toContain("ticket");
  for (const id of ["account_to_hr_events", "account_to_tickets", "host_to_tickets", "account_to_entitlements", "host_to_unit"]) expect(reg.pivots().map((p) => p.id)).toContain(id);
});

test("every table and column the org catalogue names exists in the lake, and every table of the lake is named by a source", () => {
  const db = new Database(a.lake, { readonly: true });
  try {
    const reg = Registry.load([{ path: a.root, trusted: true, credentials: [] }]);
    const named = new Set<string>();
    for (const s of reg.sources()) {
      for (const t of s.tables ?? []) {
        named.add(t.name);
        const cols = (db.query(`PRAGMA table_info("${t.name}")`).all() as { name: string }[]).map((c) => c.name);
        expect(cols.length).toBeGreaterThan(0);
        for (const c of t.columns ?? []) expect(cols).toContain(c.name);
      }
    }
    for (const t of ORG_TABLES) expect(named.has(t.name)).toBe(true);
  } finally { db.close(); }
});

test("an org build refused for the parameters writes nothing: the ticket cap, and org with the generic layout", () => {
  const dir = join(base, "big");
  expect(() => buildSynth(dir, { ...TINY_PARAMS, users: 2000, days: 90, volume: 4, layout: "stack", org: true } as never)).toThrow(SynthRefused);
  expect(existsSync(dir)).toBe(false);
  expect(() => buildSynth(join(base, "gen"), { ...TINY_PARAMS, org: true } as never)).toThrow('org needs the stack layout');
  expect(existsSync(join(base, "gen"))).toBe(false);
});

test("the script builds an org company with --org and --variants, and refuses variants without org", () => {
  const flags = ["--seed", "15", "--days", "12", "--users", "60", "--hosts", "40", "--sites", "3", "--volume", "0.1", "--layout", "stack"];
  const run = (out: string, ...more: string[]) => Bun.spawnSync(["bun", "run", "scripts/make-synth.ts", out, ...flags, ...more], { cwd: join(import.meta.dir, "../../.."), env: cleanEnv(join(base, "home")), stdout: "pipe", stderr: "pipe", timeout: 100_000 });
  const ok = run(join(base, "cli-org"), "--org", "--variants", "2");
  expect(ok.exitCode).toBe(0);
  expect(existsSync(join(base, "cli-org", "truth", "org", "routing.json"))).toBe(true);
  const bad = run(join(base, "cli-bad"), "--variants", "2");
  expect(bad.exitCode).toBe(1);
  expect(new TextDecoder().decode(bad.stderr)).toContain("variants needs org");
  expect(existsSync(join(base, "cli-bad"))).toBe(false);
});
