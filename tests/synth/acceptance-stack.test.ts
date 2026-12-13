// SPDX-License-Identifier: Apache-2.0
// pivot v0.6.0, Task 7: the stack layout end to end. Two TINY stack builds, each in a fresh temporary folder the test removes,
// give the same bytes; the CLI builds one with --layout stack; every storyline's start reaches the type its task wants in the
// explorer over the built root; the archive's decoder profile is never cut by its limit over a week at DEFAULT size (computed in
// memory, no lake file); and the generic golden is the file Task 0 wrote. Everything in it is synthetic.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Observables } from "../../src/catalogue/observables";
import { Registry } from "../../src/catalogue/registry";
import { explore } from "../../src/plan/explore";
import { buildSynth, type SynthBuild } from "../../src/synth/build";
import { makeCompany } from "../../src/synth/company";
import { DEFAULT_PARAMS, TINY_PARAMS, dayStart, iso } from "../../src/synth/params";
import { SYNTH_CATALOGUE_STACK } from "../../src/synth/paths";
import { stackNoise } from "../../src/synth/stack/noise";
import { tablesOf } from "../../src/synth/tables";
import { readGroundTruth } from "../../src/synth/truth";
import { cleanEnv } from "../helpers/clean-env";

const ROOT = join(import.meta.dir, "..", "..");
const STACK = { ...TINY_PARAMS, layout: "stack" as const };
/** TINY_PARAMS as the CLI's flags, so the CLI never builds a DEFAULT-size lake in a test. */
const TINY_FLAGS = Object.entries(TINY_PARAMS).flatMap(([k, v]) => [`--${k}`, String(v)]);

let base: string;
let a: SynthBuild;
let b: SynthBuild;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-acceptance-stack-"));
  a = buildSynth(join(base, "a"), STACK);
  b = buildSynth(join(base, "b"), STACK);
});
afterAll(() => { if (base !== undefined) rmSync(base, { recursive: true, force: true }); });

function files(dir: string, at = ""): string[] {
  return readdirSync(join(dir, at)).flatMap((n) => {
    const rel = at === "" ? n : `${at}/${n}`;
    return statSync(join(dir, rel)).isDirectory() ? files(dir, rel) : [rel];
  }).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
}

test("two TINY stack builds give the same lake bytes, digest, root files and truth files", () => {
  expect(b.digest).toBe(a.digest);
  expect(Buffer.from(readFileSync(b.lake)).equals(Buffer.from(readFileSync(a.lake)))).toBe(true);
  for (const [x, y] of [[a.root, b.root], [a.truth, b.truth]] as const) {
    expect(files(y)).toEqual(files(x));
    for (const f of files(x)) expect({ f, same: readFileSync(join(y, f)).equals(readFileSync(join(x, f))) }).toEqual({ f, same: true });
  }
  // the stack lake is small at TINY: at most 8 MB
  expect(statSync(a.lake).size).toBeLessThanOrEqual(8_000_000);
});

test("from each storyline's starting type, the explorer over the built root finds a route to the type its task wants", () => {
  const registry = Registry.load([{ path: a.root, trusted: true, credentials: [] }]);
  expect(registry.problems).toEqual([]);
  const observables = new Observables(registry.types());
  expect(a.storylines.length).toBe(11);
  for (const s of a.storylines) {
    const t = readGroundTruth(readFileSync(join(a.truth, `${s.id}.json`)))!;
    const start = t.task.starting[0]!.type;
    const plan = explore(registry, observables, { starts: [{ type: start }], goals: [{ kind: "type", type: t.task.want }], window: t.task.window });
    expect({ id: s.id, start, want: t.task.want, routes: plan.routes.length > 0 }).toEqual({ id: s.id, start, want: t.task.want, routes: true });
  }
});

test("bun run synth <dir> --layout stack builds the stack and prints its tables; --layout nope prints the usage and exits 2", () => {
  const out = join(base, "cli");
  const ok = Bun.spawnSync(["bun", "run", "scripts/make-synth.ts", out, ...TINY_FLAGS, "--layout", "stack"], { cwd: ROOT, env: cleanEnv(join(base, "home")), timeout: 120_000, stdout: "pipe", stderr: "pipe" });
  const text = ok.stdout.toString();
  expect({ code: ok.exitCode, err: ok.stderr.toString() }).toEqual({ code: 0, err: "" });
  expect(text).toContain("layout stack");
  for (const t of tablesOf("stack")) expect(text).toMatch(new RegExp(`^  ${t.name} +\\d+ rows`, "m"));
  expect(text).toContain(`digest ${a.digest}`);

  const bad = Bun.spawnSync(["bun", "run", "scripts/make-synth.ts", join(base, "never"), ...TINY_FLAGS, "--layout", "nope"], { cwd: ROOT, env: cleanEnv(join(base, "home")), timeout: 60_000, stdout: "pipe", stderr: "pipe" });
  expect(bad.exitCode).toBe(2);
  expect(bad.stderr.toString()).toContain("[--layout generic|stack]");
  expect(readdirSync(base).includes("never")).toBe(false);
});

test("ruling C7: the archive's decoder profile over seven days at DEFAULT size returns fewer rows than its limit, every row counted", () => {
  const registry = Registry.load([{ path: SYNTH_CATALOGUE_STACK, trusted: true, credentials: [] }]);
  const pivot = registry.pivot("wazuh_events_decoder_hourly")!;
  const limit = Number(/limit (\d+)\s*$/.exec(pivot.query)![1]);
  const company = makeCompany({ ...DEFAULT_PARAMS, layout: "stack" });
  const archive = tablesOf("stack").find((t) => t.name === "wazuh_events")!;
  const db = new Database(":memory:");
  try {
    db.run("CREATE TABLE wazuh_events (event_timestamp TEXT, decoder_name TEXT)");
    const ins = db.prepare("INSERT INTO wazuh_events VALUES (?, ?)");
    let n = 0;
    const pairs = new Set<string>();
    db.transaction(() => {
      for (let d = 0; d < 7; d++) {
        for (const r of stackNoise(archive, d, company)) {
          ins.run(r.event_timestamp as string, r.decoder_name as string);
          pairs.add(`${String(r.event_timestamp).slice(0, 13)}|${r.decoder_name}`);
          n++;
        }
      }
    })();
    // one row an hour and decoder would be cut by the limit
    expect(pairs.size).toBeGreaterThan(limit);
    const from = iso(dayStart(DEFAULT_PARAMS, 0)), to = iso(dayStart(DEFAULT_PARAMS, 7));
    const sql = pivot.query.replaceAll("{window.from}", "?1").replaceAll("{window.to}", "?2");
    const rows = db.query(sql).all(from, to) as Record<string, number | string>[];
    expect(rows.length).toBeLessThan(limit);
    expect(rows.reduce((s, r) => s + Number(r.row_count), 0)).toBe(n);
    for (const r of rows) {
      const parts = Object.entries(r).filter(([k]) => k !== "hour" && k !== "row_count").reduce((s, [, v]) => s + Number(v), 0);
      expect({ hour: r.hour, parts }).toEqual({ hour: r.hour, parts: Number(r.row_count) });
      expect({ hour: r.hour, other: r.other_decoders }).toEqual({ hour: r.hour, other: 0 });
    }
  } finally { db.close(); }
});

test("the version is 0.18.1, the library exports the layouts, the stack's folders and the queue, and the generic golden is the file Task 0 wrote", async () => {
  const pivot = await import("../../src/index");
  expect(pivot.VERSION).toBe("0.18.1");
  expect(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version).toBe("0.18.1");
  expect(pivot.LAYOUTS).toEqual(["generic", "stack"]);
  expect([pivot.QUEUE_LEVEL, pivot.GROUP_HOURS, pivot.ITEM_ALERTS_MAX, pivot.QUEUE_ITEMS_MAX]).toEqual([8, 2, 16, 1000]);
  expect([typeof pivot.groupQueue, typeof pivot.itemTask, typeof pivot.queueEntity]).toEqual(["function", "function", "function"]);
  expect(pivot.layoutOf(TINY_PARAMS)).toBe("generic");
  expect(pivot.layoutOf(STACK)).toBe("stack");
  expect(pivot.SYNTH_CATALOGUE_STACK).toBe(join(ROOT, "synth", "catalogue-stack"));
  expect(pivot.SYNTH_STORYLINES_STACK).toBe(join(ROOT, "synth", "storylines-stack"));
  const golden = new Bun.CryptoHasher("sha256").update(readFileSync(join(ROOT, "tests", "synth", "generic-golden.test.ts"))).digest("hex");
  expect(golden).toBe(GOLDEN_SHA256);
});

/** sha256 of tests/synth/generic-golden.test.ts as Task 0 committed it (d6a5e6b), which no later task edits. */
const GOLDEN_SHA256 = "252a3d84f8ddece0f0ba56d8527368ca91bba116b4bc5b8878a80281883282d4";

/** The worked chains (docs/synthetic-company.md, moved from the README) over the stack catalogue: each hop a pivot whose from type the hop before yields. */
const CHAINS: string[][] = [
  ["address_to_unifi_client", "mac_to_agent"],
  ["host_to_processes", "hash_to_processes"],
  ["host_to_processes", "process_guid_to_network", "address_conns_in", "community_id_to_flows"],
  ["signature_to_alerts", "address_to_dns_queries", "domain_to_dns_clients", "address_to_agent"],
  ["host_to_logons", "account_to_linux_commands", "host_to_linux_commands"],
  ["address_to_waf_events", "waf_event_to_requests", "url_to_web_requests", "address_blocked_from"],
];

test("the worked chains in docs/synthetic-company.md are pivots of the stack catalogue, each hop's type yielded by the hop before, in the order the page gives", () => {
  const registry = Registry.load([{ path: SYNTH_CATALOGUE_STACK, trusted: true, credentials: [] }]);
  const readme = readFileSync(join(ROOT, "docs", "synthetic-company.md"), "utf8");
  for (const chain of CHAINS) {
    const line = readme.split("\n").find((l) => chain.every((id) => l.includes(`\`${id}\``)));
    expect({ chain, inReadme: line !== undefined }).toEqual({ chain, inReadme: true });
    expect(chain.map((id) => line!.indexOf(`\`${id}\``))).toEqual(chain.map((id) => line!.indexOf(`\`${id}\``)).sort((x, y) => x - y));
    for (let i = 0; i < chain.length; i++) {
      const p = registry.pivot(chain[i]!)!;
      expect({ id: chain[i], known: p !== undefined }).toEqual({ id: chain[i], known: true });
      if (i === 0) continue;
      const before = registry.pivot(chain[i - 1]!)!;
      const types = new Set([before.to, ...Object.values(before.yields ?? {})]);
      expect({ hop: `${chain[i - 1]} -> ${chain[i]}`, yields: types.has(p.from) }).toEqual({ hop: `${chain[i - 1]} -> ${chain[i]}`, yields: true });
    }
  }
  // ruling C4 and C1: the archive is named, and the explorer's numbers on the stack catalogue are stated
  expect(readme).toContain("The archive table is `wazuh_events`.");
  expect(readme).toContain("every single-goal plan between two distinct types completes at five hops");
  expect(readme).toContain("5 of the 272 single-goal plans stop at the 100,000-step cap");
});
