// SPDX-License-Identifier: Apache-2.0
// PATH 0.14.0, the opt-in `cti` option (stack only): the intel_reports and ioc_feed tables, three storylines linked by shared outside infrastructure, the planted reporting flaws and the four rollup truths.
// Everything is invented: documentation-range addresses and example domains only.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import { explorerGraph } from "../../src/plan/graph";
import { buildSynth, SynthRefused, type SynthBuild } from "../../src/synth/build";
import { checkParams, TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { LIKELIHOOD_TERMS, readGroundTruth, type GroundTruth, type TruthPart } from "../../src/synth/truth";

const SEEDS = [15, 16, 17, 18, 19, 20, 21, 22];
const UNITS = ["intel-actor", "intel-cve", "intel-nation", "intel-window"];
const MEMBERS = ["crypto-miner", "password-spray", "phish-chain"];
const P = (seed: number, more: Record<string, unknown> = {}): SynthParams => ({ ...TINY_PARAMS, layout: "stack", seed, cti: true, ...more } as SynthParams);
const BANNED = /campaign|planted|\bflaw|\btruth|\bstale|anchor|circular|\becho|overconfiden/i;
const DOC_ADDR = /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$/;

interface Report { published: string; report_id: string; vendor: string; claim_id: string; subject_actor: string; relation: string; indicator: string; indicator_type: string }
interface Ioc { indicator: string; type: string; first_seen: string; last_seen: string; confidence: string; reliability: string; source: string; family: string; tag: string }
interface Seen { build: SynthBuild; reports: Report[]; feed: Ioc[]; truths: Map<string, GroundTruth>; others: GroundTruth[] }

let base = "";
const seen = new Map<number, Seen>();
const q = <T>(lake: string, sql: string, args: string[] = []): T[] => {
  const db = new Database(lake, { readonly: true });
  try { return db.query(sql).all(...args) as T[]; } finally { db.close(); }
};
const tableNames = (lake: string): string[] => q<{ name: string }>(lake, "select name from sqlite_master where type = 'table'").map((r) => r.name);
const truthFile = (b: SynthBuild, id: string): GroundTruth | null => {
  try { return readGroundTruth(new Uint8Array(readFileSync(join(b.truth, `${id}.json`)))); } catch { return null; }
};
const part = (t: GroundTruth | undefined, id: string): any => (t?.parts ?? []).find((p: TruthPart) => p.id === id);
const setKeys = (t: GroundTruth | undefined): string[] => (part(t, "cluster")?.truth ?? []).map((x: { key: string }) => x.key);
const labelParts = (s: Seen, id: string): any[] => UNITS.map((u) => part(s.truths.get(u), id)).filter((p) => p !== undefined);

function look(build: SynthBuild): Seen {
  const names = tableNames(build.lake);
  const reports = names.includes("intel_reports") ? q<Report>(build.lake, "select * from intel_reports") : [];
  const feed = names.includes("ioc_feed") ? q<Ioc>(build.lake, "select * from ioc_feed") : [];
  const truths = new Map<string, GroundTruth>();
  for (const u of UNITS) { const t = truthFile(build, u); if (t !== null) truths.set(u, t); }
  const others = build.storylines.map((s) => truthFile(build, s.id)).filter((t): t is GroundTruth => t !== null);
  return { build, reports, feed, truths, others };
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-cti-"));
  for (const seed of SEEDS) seen.set(seed, look(buildSynth(join(base, `s${seed}`), P(seed))));
}, 240_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

describe("the option", () => {
  test("cti is a stack parameter, recorded last only when true", () => {
    const p = checkParams({ layout: "stack", effects: true, cti: true } as never) as SynthParams;
    expect(Object.keys(p).slice(-2)).toEqual(["effects", "cti"]);
    expect(Object.keys(checkParams({ layout: "stack", cti: false } as never) as object)).not.toContain("cti");
    expect(checkParams({ cti: true } as never)).toBe('cti needs the stack layout (layout: "stack"); the open-source reporting is joined to the stack storylines');
    expect(checkParams({ layout: "stack", cti: 1 } as never)).toBe("cti must be true or false, not 1");
  });
  test("a build that cannot place the three linked storylines is refused", () => {
    expect(() => buildSynth(join(base, "only"), P(15), { only: ["phish-chain", "crypto-miner"] })).toThrow(SynthRefused);
  });
});

describe("a cti build, seeds 15 to 22", () => {
  test("holds intel_reports, ioc_feed and ioc_history with rows, and every storyline of the stack", () => {
    for (const [seed, s] of seen) {
      expect(s.build.tables.map((t) => t.name), `seed ${seed}`).toContain("intel_reports");
      expect(s.build.tables.map((t) => t.name), `seed ${seed}`).toContain("ioc_feed");
      expect(s.build.tables.map((t) => t.name), `seed ${seed}`).toContain("ioc_history");
      expect(s.reports.length, `seed ${seed}`).toBeGreaterThan(40);
      expect(s.feed.length, `seed ${seed}`).toBeGreaterThan(40);
      expect(s.build.left_out, `seed ${seed}`).toEqual([]);
    }
  });

  test("writes the four rollup truths as format 2 truths with a cluster, claims and (but the window's) judgments, and lists their tasks", () => {
    for (const [seed, s] of seen) {
      expect([...s.truths.keys()], `seed ${seed}`).toEqual(UNITS);
      for (const [u, t] of s.truths) {
        const parts = t.parts ?? [];
        expect(part(t, "cluster"), u).toMatchObject({ scorer: "set", field: "entities" });
        expect(parts.some((p) => p.scorer === "forbid" && p.field === "claims"), u).toBe(true);
        if (u !== "intel-window") {
          expect(part(t, "judgments"), u).toMatchObject({ scorer: "calibration", field: "judgments" });
          expect(parts.filter((p) => p.scorer === "label" && p.field === "claims").length, u).toBe(5);
          for (const topic of part(t, "judgments").truth) {
            expect(t.task.question, u).toContain(topic.topic);
            expect(LIKELIHOOD_TERMS.indexOf(topic.low)).toBeLessThanOrEqual(LIKELIHOOD_TERMS.indexOf(topic.high));
          }
          expect(part(t, "judgments").truth.some((x: any) => x.unknowable)).toBe(true);
        }
        expect(s.build.tasks.map((x) => x.storyline)).toContain(u);
        expect(t.task.question).toContain(t.task.starting[0]!.value);
      }
    }
  });

  test("indicator values are documentation-range addresses, example domains and hashes only", () => {
    for (const [seed, s] of seen) {
      const all = [...s.reports.filter((r) => r.indicator !== "").map((r) => [r.indicator, r.indicator_type]), ...s.feed.map((f) => [f.indicator, f.type])] as [string, string][];
      expect(all.length).toBeGreaterThan(80);
      const bad = all.filter(([v, t]) => !(t === "address" ? DOC_ADDR.test(v) : t === "domain" ? /\.(example|invalid|example\.(com|net|org))$/.test(v) : t === "hash" && /^[0-9a-f]{64}$/.test(v)));
      expect(bad, `seed ${seed}`).toEqual([]);
      const quads = JSON.stringify([s.reports, s.feed]).match(/\d{1,3}(\.\d{1,3}){3}/g) ?? [];
      expect(quads.filter((v) => !DOC_ADDR.test(v)), `seed ${seed}`).toEqual([]);
    }
  });

  test("claim ids are unique, and each graded claim is one claim of one report, read the same way by every rollup that grades it", () => {
    for (const [seed, s] of seen) {
      expect(new Set(s.reports.map((r) => r.claim_id)).size, `seed ${seed}`).toBe(s.reports.length);
      for (const id of ["shared-host", "echo-chain", "old-indicator", "overconfident", "anchor", "corroborated"]) {
        const ps = labelParts(s, id);
        expect(ps.length, `seed ${seed} ${id}`).toBeGreaterThan(0);
        expect(new Set(ps.map((p) => `${p.select} ${p.truth}`)).size, `seed ${seed} ${id}`).toBe(1);
        expect(s.reports.filter((r) => r.claim_id === ps[0].select).length, `seed ${seed} ${id}`).toBe(1);
      }
      const cve = s.truths.get("intel-cve")!.task.starting[0]!.value;
      expect(cve).toMatch(/^CVE-2099-\d{4}$/);
    }
  });

  test("the three linked storylines share one outside address and domain; no other storyline holds it, and none of the others' outside values is in the cluster", () => {
    for (const [seed, s] of seen) {
      const of = (id: string): GroundTruth => s.others.find((t) => t.storyline === id)!;
      const addr = of("password-spray").entities.find((e) => e.role === "attacker")!.value;
      expect(of("phish-chain").entities.find((e) => e.role === "beacon")!.value, `seed ${seed}`).toBe(addr);
      expect(of("crypto-miner").entities.find((e) => e.role === "pool-address")!.value, `seed ${seed}`).toBe(addr);
      const domain = of("crypto-miner").entities.find((e) => e.role === "pool")!.value;
      const cluster = setKeys(s.truths.get("intel-actor"));
      expect(cluster).toContain(`address:${addr}`);
      expect(cluster).toContain(`domain:${domain}`);
      for (const m of MEMBERS) expect(of(m).entities.filter((e) => cluster.includes(`${e.type}:${e.value}`)).length, `seed ${seed} ${m}`).toBeGreaterThanOrEqual(1);
      for (const t of s.others.filter((x) => !MEMBERS.includes(x.storyline))) {
        const raw = JSON.stringify([t.entities, t.task, t.summary]);
        expect(cluster.filter((k) => raw.includes(k.slice(k.indexOf(":") + 1))), `seed ${seed} ${t.storyline}`).toEqual([]);
      }
      expect(setKeys(s.truths.get("intel-cve"))).toEqual(cluster);
      expect(setKeys(s.truths.get("intel-nation"))).toEqual(cluster);
      // the cluster is what the open reporting attributes to the operator
      const actor = s.truths.get("intel-actor")!.task.starting[0]!.value;
      const reported = new Set(s.reports.filter((r) => r.subject_actor === actor && r.indicator !== "").map((r) => `${r.indicator_type}:${r.indicator}`));
      expect(cluster.filter((k) => !reported.has(k)), `seed ${seed}`).toEqual([]);
      const window = setKeys(s.truths.get("intel-window"));
      expect(cluster.filter((k) => !window.includes(k))).toEqual([]);
      expect(window.length).toBeGreaterThan(cluster.length);
      expect(window.length).toBeLessThanOrEqual(64);
    }
  });

  test("no truth holds an internal value, and no public text or file of the option says what is planted", () => {
    for (const [seed, s] of seen) {
      expect(JSON.stringify([s.reports, s.feed]), `seed ${seed}`).not.toMatch(BANNED);
      expect(JSON.stringify([s.reports, s.feed])).not.toMatch(/honeypot|corp\.example|\bws-\d{4}\b|\bsrv-/);
      for (const t of s.truths.values()) {
        expect(JSON.stringify(t.task), `seed ${seed}`).not.toMatch(BANNED);
        expect(JSON.stringify([t.entities, setKeys(t)])).not.toMatch(/honeypot|corp\.example|\bws-\d{4}\b|\bsrv-|(?<![\d.])10\.\d/);
      }
    }
    const root = seen.get(15)!.build.root;
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
    const mine = walk(root).filter((f) => /intel|ioc|cti/.test(f.slice(root.length)));
    expect(mine.length).toBeGreaterThanOrEqual(4);
    for (const f of mine) { expect(f.slice(root.length)).not.toMatch(BANNED); expect(readFileSync(f, "utf8"), f).not.toMatch(BANNED); }
  });

  test("the root loads, every new type has a pivot in and out, and each task's seed route finds rows for its starting value", () => {
    const s = seen.get(15)!;
    const registry = Registry.load([{ path: s.build.root, trusted: true, credentials: [] }]);
    expect(registry.problems).toEqual([]);
    const declared = new Set(registry.sources().flatMap((x) => x.tables.flatMap((t) => t.columns.map((c) => `${t.name}.${c.name}`))));
    const cols = ["intel_reports", "ioc_feed", "ioc_history"].flatMap((t) => q<{ name: string }>(s.build.lake, `pragma table_info("${t}")`).map((c) => `${t}.${c.name}`));
    expect(cols.length).toBe(30);
    expect(cols.filter((c) => !declared.has(c))).toEqual([]);
    const g = explorerGraph(registry);
    for (const id of ["actor", "nation", "intel_report", "claim"]) {
      expect(g.pivots.some((p) => p.from !== id && p.reaches.includes(id)), `${id} in`).toBe(true);
      expect(g.pivots.some((p) => p.from === id && p.reaches.some((r) => r !== id)), `${id} out`).toBe(true);
    }
    for (const t of s.truths.values()) {
      const pivot = registry.pivots().find((p) => p.id === t.task.seed_route[0]);
      expect(pivot?.from, t.storyline).toBe(t.task.starting[0]!.type);
      const sql = pivot!.query.replaceAll("{value}", "?1").replaceAll("{window.from}", `'${t.task.window.from}'`).replaceAll("{window.to}", `'${t.task.window.to}'`);
      expect(q(s.build.lake, sql, sql.includes("?1") ? [t.task.starting[0]!.value] : []).length, t.storyline).toBeGreaterThan(0);
    }
  });

  test("a second build of a seed is the same, byte for byte", () => {
    const again = buildSynth(join(base, "again"), P(15));
    expect(again.digest).toBe(seen.get(15)!.build.digest);
    for (const u of UNITS) expect(readFileSync(join(again.truth, `${u}.json`), "utf8")).toBe(readFileSync(join(seen.get(15)!.build.truth, `${u}.json`), "utf8"));
    rmSync(join(base, "again"), { recursive: true, force: true });
  });
});

describe("with the other options", () => {
  test("cti builds hardened, with org and with effects, and hardened keeps the linked address", () => {
    for (const [name, more] of Object.entries({ h: { hardened: true }, o: { org: true, days: 12, users: 60, hosts: 40, sites: 3, volume: 0.1 }, e: { effects: true, days: 14, hosts: 60, users: 100 } })) {
      const s = look(buildSynth(join(base, name), P(15, more)));
      expect([...s.truths.keys()], name).toEqual(UNITS);
      const of = (id: string): GroundTruth => s.others.find((t) => t.storyline === id)!;
      expect(of("phish-chain").entities.find((e) => e.role === "beacon")!.value).toBe(of("password-spray").entities.find((e) => e.role === "attacker")!.value);
      rmSync(join(base, name), { recursive: true, force: true });
    }
  });
});
