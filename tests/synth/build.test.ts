// SPDX-License-Identifier: Apache-2.0
// Slice 15, Task 10: one call builds the lake, its root and its ground truth. Two TINY builds made once, each in a fresh
// temporary folder that the test removes. Everything in them is synthetic.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import { buildSynth, SynthRefused, type SynthBuild } from "../../src/synth/build";
import { DEFAULT_PARAMS, TINY_PARAMS } from "../../src/synth/params";
import { SYNTH_CATALOGUE, SYNTH_CATALOGUE_STACK, SYNTH_STORYLINES, SYNTH_STORYLINES_STACK } from "../../src/synth/paths";
import { TABLES, tablesOf } from "../../src/synth/tables";
import { readGroundTruth, type GroundTruth } from "../../src/synth/truth";

const STACK = { ...TINY_PARAMS, layout: "stack" as const };
const ELEVEN = ["backup-job", "crypto-miner", "firewall-beacon", "insider-exfil", "it-admin", "password-spray", "phish-chain", "smart-tv", "ssh-key", "travel-ssh", "waf-burst"];
const NINE = ["backup-job", "cloud-key", "crypto-miner", "insider-exfil", "it-admin", "password-spray", "phish-chain", "smart-tv", "vpn-travel"];

let base: string;
let a: SynthBuild;
let b: SynthBuild;
let registry: Registry;
let st: SynthBuild;
let stRegistry: Registry;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-synth-build-"));
  a = buildSynth(join(base, "a"), TINY_PARAMS);
  b = buildSynth(join(base, "b"), TINY_PARAMS);
  registry = Registry.load([{ path: a.root, trusted: true, credentials: [] }]);
  st = buildSynth(join(base, "stack"), STACK);
  stRegistry = Registry.load([{ path: st.root, trusted: true, credentials: [] }]);
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

/** Every regular file under a folder, as relative paths with `/`, sorted with `<`. */
function files(dir: string, at = ""): string[] {
  return readdirSync(join(dir, at)).flatMap((n) => {
    const rel = at === "" ? n : `${at}/${n}`;
    return statSync(join(dir, rel)).isDirectory() ? files(dir, rel) : [rel];
  }).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
}
const truthOf = (build: SynthBuild, id: string): GroundTruth => readGroundTruth(readFileSync(join(build.truth, `${id}.json`)))!;

test("buildSynth makes the lake, the root and the truth, and the root loads from a trusted root with no problems", () => {
  expect(a.dir).toBe(join(base, "a"));
  expect(a.lake).toBe(join(a.dir, "lake.sqlite"));
  expect(a.root).toBe(join(a.dir, "root"));
  expect(a.truth).toBe(join(a.dir, "truth"));
  expect(readdirSync(a.dir).sort()).toEqual(["lake.sqlite", "root", "truth"]);
  expect(a.params).toEqual(TINY_PARAMS);
  expect(a.digest).toMatch(/^[0-9a-f]{64}$/);
  const db = new Database(a.lake, { readonly: true });
  try {
    expect(db.query("SELECT value FROM _lake_meta WHERE key = 'digest'").get()).toEqual({ value: a.digest });
  } finally { db.close(); }
  expect(a.tables.map((t) => t.name)).toEqual(TABLES.map((t) => t.name));
  for (const t of a.tables) expect(t.rows).toBeGreaterThan(0);
  expect(files(a.root)).toEqual(files(SYNTH_CATALOGUE));
  expect(registry.problems).toEqual([]);
  expect(registry.sources().length).toBe(13);
  expect(a.storylines.map((s) => s.id)).toEqual(NINE);
  expect(a.storylines.filter((s) => s.malicious).length).toBe(5);
  expect(a.left_out).toEqual([]);
  expect(a.tasks.map((t) => t.storyline)).toEqual([...NINE, "source-health-1"]);
  for (const t of a.tasks) expect(t).toEqual(truthOf(a, t.storyline).task);
  for (const s of a.storylines) expect(s.case_type).toBe(truthOf(a, s.id).task.case_type);
});

test("the four declared kinds of mess are quality notes of their sources, with the times mess.json records", () => {
  const mess = JSON.parse(readFileSync(join(a.truth, "mess.json"), "utf8")) as { notes: { source: string; id: string; text: string; from: string | null; to: string | null }[]; record: { rule: string; declared: boolean; detail: Record<string, unknown> }[] };
  expect(mess.record.map((r) => r.rule).sort()).toEqual(["coverage", "dns_guest", "duplicate", "gap", "random_mac", "rename", "skew"]);
  expect(mess.notes.map((n) => n.id).sort()).toEqual(["dns-duplicates", "flows-site-coverage", "proxy-gap", "wifi-clock-skew"]);
  // mess.json keeps its notes as they were; the root's notes also say what kind of defect each declares
  const kinds: Record<string, Record<string, unknown>> = {
    "proxy-gap": { kind: "gap" }, "dns-duplicates": { kind: "duplicate" }, "flows-site-coverage": { kind: "coverage" },
    "wifi-clock-skew": { kind: "skew", amount: 7, unit: "minutes" },
  };
  for (const n of mess.notes) {
    expect(Object.keys(n)).toEqual(["source", "id", "text", "from", "to"]);
    expect(registry.source(n.source)!.quality_notes).toEqual([{ id: n.id, text: n.text, from: n.from, to: n.to, ...kinds[n.id] }]);
  }
  const gap = mess.record.find((r) => r.rule === "gap")!.detail;
  const dup = mess.record.find((r) => r.rule === "duplicate")!.detail;
  expect(registry.source("proxy")!.quality_notes[0]).toMatchObject({ from: gap.from, to: gap.to });
  expect(registry.source("dns")!.quality_notes[0]).toMatchObject({ from: dup.from, to: dup.to });
  expect(typeof gap.from).toBe("string");
  const noted = new Set(mess.notes.map((n) => n.source));
  for (const s of registry.sources()) if (!noted.has(s.id)) expect({ id: s.id, notes: s.quality_notes }).toEqual({ id: s.id, notes: [] });
  // The catalogue itself is untouched.
  expect(readFileSync(join(SYNTH_CATALOGUE, "sources", "proxy.yaml"), "utf8")).not.toContain("quality_notes");
});

test("a truth file is there for each storyline placed, and none for one left out", () => {
  expect(files(a.truth)).toEqual([...NINE.map((id) => `${id}.json`), "mess.json", "source-health-1.json"].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
  for (const id of NINE) {
    const t = truthOf(a, id);
    expect(t).not.toBeNull();
    expect(t.storyline).toBe(id);
    expect(t.seed).toBe(TINY_PARAMS.seed);
  }
  // A storyline that spans more days than the period is left out and has no truth file.
  const stories = join(base, "long-stories");
  mkdirSync(stories);
  cpSync(join(SYNTH_STORYLINES, "smart-tv.yaml"), join(stories, "smart-tv.yaml"));
  const long = readFileSync(join(SYNTH_STORYLINES, "backup-job.yaml"), "utf8").replace(/^span_days: \d+$/m, "span_days: 5");
  writeFileSync(join(stories, "backup-job.yaml"), long);
  const c = buildSynth(join(base, "long"), TINY_PARAMS, { storylines: stories });
  try {
    expect(c.storylines.map((s) => s.id)).toEqual(["smart-tv"]);
    expect(c.left_out).toEqual([{ id: "backup-job", why: "it spans 5 days and the period has 4" }]);
    expect(files(c.truth)).toEqual(["mess.json", "smart-tv.json", "source-health-1.json"]);
  } finally { rmSync(c.dir, { recursive: true, force: true }); }
});

test("the build is the same twice: the lake's bytes, every root file and every truth file", () => {
  expect(b.digest).toBe(a.digest);
  expect(Buffer.from(readFileSync(b.lake)).equals(Buffer.from(readFileSync(a.lake)))).toBe(true);
  expect(files(b.root)).toEqual(files(a.root));
  for (const f of files(a.root)) expect({ f, same: readFileSync(join(b.root, f)).equals(readFileSync(join(a.root, f))) }).toEqual({ f, same: true });
  expect(files(b.truth)).toEqual(files(a.truth));
  for (const f of files(a.truth)) expect({ f, same: readFileSync(join(b.truth, f)).equals(readFileSync(join(a.truth, f))) }).toEqual({ f, same: true });
  expect({ ...b, dir: "", lake: "", root: "", truth: "" }).toEqual({ ...a, dir: "", lake: "", root: "", truth: "" });
});

test("a folder that is not empty, days of 2, and parameters over 2 GB are each refused and nothing is written", () => {
  const full = join(base, "full");
  mkdirSync(full);
  writeFileSync(join(full, "keep.txt"), "x");
  expect(() => buildSynth(full, TINY_PARAMS)).toThrow(SynthRefused);
  expect(readdirSync(full)).toEqual(["keep.txt"]);

  const two = join(base, "two");
  expect(() => buildSynth(two, { ...TINY_PARAMS, days: 2 })).toThrow(/days must be a whole number from 3 to 90, not 2/);
  expect(existsSync(two)).toBe(false);

  const big = join(base, "big");
  let err: unknown = null;
  try { buildSynth(big, { ...DEFAULT_PARAMS, hosts: 3000, days: 90, volume: 4 }); } catch (e) { err = e; }
  expect(err).toBeInstanceOf(SynthRefused);
  expect((err as Error).message).toMatch(/2000000000/);
  expect(existsSync(big)).toBe(false);

  // An empty folder that exists is built in.
  const empty = join(base, "empty");
  mkdirSync(empty);
  const e = buildSynth(empty, TINY_PARAMS, { only: ["smart-tv"] });
  expect(readdirSync(empty).sort()).toEqual(["lake.sqlite", "root", "truth"]);
  rmSync(e.dir, { recursive: true, force: true });
});

test("a build that fails part-way leaves no folder behind", () => {
  const cat = join(base, "broken-catalogue");
  cpSync(SYNTH_CATALOGUE, cat, { recursive: true });
  const groups = join(cat, "sources", "groups.yaml");
  writeFileSync(groups, readFileSync(groups, "utf8").replace(/^connector: fakeathena$/m, "connector: fakeathena\nnot_a_key: 1"));
  const out = join(base, "broken");
  expect(() => buildSynth(out, TINY_PARAMS, { catalogue: cat, only: ["smart-tv"] })).toThrow(/groups/);
  expect(existsSync(out)).toBe(false);

  // An empty folder that existed is left empty.
  mkdirSync(out);
  expect(() => buildSynth(out, TINY_PARAMS, { catalogue: cat, only: ["smart-tv"] })).toThrow(/groups/);
  expect(readdirSync(out)).toEqual([]);
  rmSync(out, { recursive: true });

  // A catalogue that holds a link is refused.
  const linked = join(base, "linked-catalogue");
  cpSync(SYNTH_CATALOGUE, linked, { recursive: true });
  symlinkSync(join(SYNTH_CATALOGUE, "types.yaml"), join(linked, "extra.yaml"));
  expect(() => buildSynth(join(base, "linked"), TINY_PARAMS, { catalogue: linked, only: ["smart-tv"] })).toThrow(/link/);
  expect(existsSync(join(base, "linked"))).toBe(false);
});

test("only builds the named storylines; an unknown id is refused", () => {
  const one = buildSynth(join(base, "only"), TINY_PARAMS, { only: ["vpn-travel", "smart-tv"] });
  try {
    expect(one.storylines.map((s) => s.id)).toEqual(["smart-tv", "vpn-travel"]);
    expect(files(one.truth)).toEqual(["mess.json", "smart-tv.json", "source-health-1.json", "vpn-travel.json"]);
  } finally { rmSync(one.dir, { recursive: true, force: true }); }
  const nope = join(base, "nope");
  expect(() => buildSynth(nope, TINY_PARAMS, { only: ["smart-tv", "no-such-story"] })).toThrow(SynthRefused);
  expect(() => buildSynth(nope, TINY_PARAMS, { only: ["no-such-story"] })).toThrow(/no-such-story/);
  expect(existsSync(nope)).toBe(false);
});

test("a storyline that leaves its rows to a drop rule is refused unless its truth names the note that declares it", () => {
  const stories = join(base, "opt-in-stories");
  mkdirSync(stories);
  writeFileSync(join(stories, "smart-tv.yaml"), readFileSync(join(SYNTH_STORYLINES, "smart-tv.yaml"), "utf8").replace(/^span_days: (\d+)$/m, "span_days: $1\nmess: [dns_guest]"));
  const out = join(base, "opt-in");
  expect(() => buildSynth(out, TINY_PARAMS, { storylines: stories })).toThrow(/smart-tv.*dns_guest.*dns-guest/);
  expect(existsSync(out)).toBe(false);
});

test("the lake holds no ground truth: no table holds a truth's summary or a claim, and the root holds no file of the truth folder", () => {
  const db = new Database(a.lake, { readonly: true });
  try {
    const texts: string[] = [];
    for (const id of NINE) {
      const t = truthOf(a, id);
      texts.push(t.summary, ...t.findings.map((f) => f.claim));
    }
    const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
    for (const name of tables) {
      const cols = (db.query(`SELECT name, type FROM pragma_table_info('${name}')`).all() as { name: string; type: string }[]).filter((c) => c.type === "TEXT").map((c) => c.name);
      for (const text of texts) {
        if (cols.length === 0) continue;
        const hit = db.query(`SELECT 1 AS x FROM "${name}" WHERE ${cols.map((c) => `instr("${c}", ?) > 0`).join(" OR ")} LIMIT 1`).get(...cols.map(() => text));
        expect({ name, text, hit }).toEqual({ name, text, hit: null });
      }
    }
  } finally { db.close(); }
  expect(relative(a.root, a.truth).startsWith("..")).toBe(true);
  const truthBytes = files(a.truth).map((f) => readFileSync(join(a.truth, f)));
  for (const f of files(a.root)) {
    const bytes = readFileSync(join(a.root, f));
    for (const t of truthBytes) expect(bytes.equals(t)).toBe(false);
    const text = bytes.toString("utf8");
    for (const id of NINE) expect({ f, id, has: text.includes(truthOf(a, id).summary) }).toEqual({ f, id, has: false });
  }
});

// ---- the stack layout (v0.6.0, Task 7) ------------------------------------------------------------------------------

test("a stack build copies the stack catalogue, places the eleven stack storylines and writes their truths and the health weeks", () => {
  expect(st.params).toEqual(STACK);
  expect(readdirSync(st.dir).sort()).toEqual(["lake.sqlite", "root", "truth"]);
  expect(st.tables.map((t) => t.name)).toEqual(tablesOf("stack").map((t) => t.name));
  for (const t of st.tables) expect({ t: t.name, rows: t.rows > 0 }).toEqual({ t: t.name, rows: true });
  expect(files(st.root)).toEqual(files(SYNTH_CATALOGUE_STACK));
  expect(stRegistry.problems).toEqual([]);
  expect(stRegistry.sources().map((x) => x.id).sort()).toEqual(["honeypot", "itsm", "ocsf", "safeline", "wazuh-agents", "wazuh-alerts", "wazuh-archive"]);
  expect(st.storylines.map((s) => s.id)).toEqual(ELEVEN);
  expect(st.left_out).toEqual([]);
  const health = files(st.truth).filter((f) => f.startsWith("source-health-")).map((f) => f.slice(0, -5));
  expect(health.length).toBeGreaterThan(0);
  // the queue's truths are in truth/triage (slice 18), beside the files v0.6.2 wrote
  const triage = files(st.truth).filter((f) => f.startsWith("triage/"));
  expect(triage).toContain("triage/queue.json");
  expect(files(st.truth).filter((f) => !f.startsWith("triage/"))).toEqual([...ELEVEN.map((id) => `${id}.json`), "mess.json", ...health.map((h) => `${h}.json`)].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
  expect(st.tasks.map((t) => t.storyline)).toEqual([...ELEVEN, ...health]);
  for (const t of st.tasks) expect(t).toEqual(truthOf(st, t.storyline).task);
  const db = new Database(st.lake, { readonly: true });
  try {
    expect(JSON.parse((db.query("SELECT value FROM _lake_meta WHERE key = 'params'").get() as { value: string }).value)).toMatchObject({ layout: "stack" });
  } finally { db.close(); }
});

test("a stack build's mess notes are appended to the stack's sources, and the stack catalogue itself is untouched", () => {
  const mess = JSON.parse(readFileSync(join(st.truth, "mess.json"), "utf8")) as { notes: { source: string; id: string }[] };
  expect(mess.notes.map((n) => `${n.source}:${n.id}`).sort()).toEqual([
    "ocsf:ocsf-sensor-gap", "ocsf:ocsf-sensor-resend-duplicates", "ocsf:ocsf-sensor-site-coverage", "wazuh-archive:sensor-gap", "wazuh-archive:sensor-resend-duplicates",
    "wazuh-archive:sensor-site-coverage", "wazuh-archive:unifi-clock-skew",
  ]);
  for (const n of mess.notes) expect(stRegistry.source(n.source)!.quality_notes.map((q) => q.id)).toContain(n.id);
  // the gap notes in the root carry the drawn window's amount, which is the health truth's gap-hours
  const health = files(st.truth).filter((f) => f.startsWith("source-health-")).map((f) => f.slice(0, -5));
  const gapHours = health.flatMap((id) => (truthOf(st, id).parts ?? []).filter((p) => p.id === "gap-hours").map((p) => (p as { truth: number }).truth));
  expect(gapHours.length).toBeGreaterThan(0);
  for (const [source, id] of [["wazuh-archive", "sensor-gap"], ["ocsf", "ocsf-sensor-gap"]] as const) {
    const q = stRegistry.source(source)!.quality_notes.find((x) => x.id === id)!;
    expect({ amount: q.amount, unit: q.unit }).toEqual({ amount: Math.round((Date.parse(q.to!) - Date.parse(q.from!)) / 3_600_000), unit: "hours" });
    expect(gapHours).toContain(q.amount!);
  }
  expect(readFileSync(join(SYNTH_CATALOGUE_STACK, "sources", "wazuh-archive.yaml"), "utf8")).not.toContain("quality_notes");
});

test("a stack build takes other storylines when opts name them, and a stack storyline's drop rule must be declared by the stack's note", () => {
  const stories = join(base, "stack-stories");
  mkdirSync(stories);
  cpSync(join(SYNTH_STORYLINES_STACK, "smart-tv.yaml"), join(stories, "smart-tv.yaml"));
  const one = buildSynth(join(base, "stack-one"), STACK, { storylines: stories });
  try { expect(one.storylines.map((s) => s.id)).toEqual(["smart-tv"]); } finally { rmSync(one.dir, { recursive: true, force: true }); }

  const optIn = join(base, "stack-opt-in");
  mkdirSync(optIn);
  writeFileSync(join(optIn, "smart-tv.yaml"), readFileSync(join(SYNTH_STORYLINES_STACK, "smart-tv.yaml"), "utf8").replace(/^span_days: (\d+)$/m, "span_days: $1\nmess: [dns_guest]"));
  const out = join(base, "stack-opt-in-out");
  expect(() => buildSynth(out, STACK, { storylines: optIn })).toThrow(/smart-tv.*dns_guest.*zeek-dns-guest/);
  expect(existsSync(out)).toBe(false);
  for (const [rule, note] of [["gap", "sensor-gap"], ["coverage", "sensor-site-coverage"]] as const) {
    writeFileSync(join(optIn, "smart-tv.yaml"), readFileSync(join(SYNTH_STORYLINES_STACK, "smart-tv.yaml"), "utf8").replace(/^span_days: (\d+)$/m, `span_days: $1\nmess: [${rule}]`));
    expect(() => buildSynth(out, STACK, { storylines: optIn })).toThrow(new RegExp(`${rule}.*${note}`));
  }
  // the generic storylines are not stack storylines: a stack build of them is refused, naming the storyline
  expect(() => buildSynth(out, STACK, { storylines: SYNTH_STORYLINES })).toThrow(SynthRefused);
  expect(existsSync(out)).toBe(false);
});
