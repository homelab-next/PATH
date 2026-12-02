// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const SRC = join(import.meta.dir, "../../src");

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? filesUnder(join(dir, n)) : n.endsWith(".ts") ? [join(dir, n)] : []));
}
/** The modules a file loads at run time: type-only imports are erased and not counted. */
const importsOf = (text: string): string[] => [...text.matchAll(/(?:^|\n)\s*(?:import|export)\s(?!type[\s{*])[^"';]*?from\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)].map((m) => (m[1] ?? m[2] ?? m[3])!);

test("the package's entry points resolve and the main one exports the planning surface", async () => {
  const m = (await import("pivot")) as Record<string, unknown>;
  for (const name of ["Registry", "planRoutes", "renderPivot", "followRoutes", "runLogged", "verifyLog", "proposeGoals", "startService", "assertReadOnly", "checkGuardedShape"]) expect(typeof m[name]).toBe("function");
  for (const name of ["Observables", "ConnectorPool", "Secrets", "RunLog", "ResultStore", "catalogueOf", "loadConfig", "chatModel", "bindPivot", "yielded", "PivotError", "prepare", "emptyMeans", "readingOf", "observe", "readTime", "extractObservables", "compileExtract", "followRoute", "enumerate", "routeProof", "cheapestSeeker", "checkWindow", "checkBound", "overlaps", "rowsHash", "makeConnector"]) expect(m[name]).toBeDefined();
  expect(m.VERSION).toBe("0.11.1");
  expect(m.PIVOT_TRUSTED_ONLY).toEqual(["playbook", "inventory"]);
  expect(m.DEFAULT_LIMITS).toBeDefined();
  expect(m.DEFAULT_SEARCH).toBeDefined();
  expect(m.SEEKERS).toBeDefined();
  expect(m.MARKINGS).toBeDefined();
  const web = (await import("pivot/web")) as Record<string, unknown>;
  expect(Object.keys(web).length).toBeGreaterThan(0);
  const deep = (await import("pivot/guard/sqlguard")) as Record<string, unknown>;
  expect(typeof deep.assertReadOnly).toBe("function");
});

test("pivot/web imports nothing from node: or bun:", () => {
  const seen = new Set<string>();
  const queue = [join(SRC, "web", "index.ts")];
  const bad: string[] = [];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of importsOf(readFileSync(file, "utf8"))) {
      if (/^(node|bun):/.test(spec) || spec === "bun") bad.push(`${file}: ${spec}`);
      else if (spec.startsWith(".")) {
        const base = resolve(dirname(file), spec);
        const next = [`${base}.ts`, join(base, "index.ts")].find((p) => existsSync(p) && statSync(p).isFile());
        if (next === undefined) bad.push(`${file}: ${spec} does not resolve`);
        else queue.push(next);
      }
    }
  }
  expect(bad).toEqual([]);
  expect(seen.size).toBeGreaterThan(1);
});

test("nothing under src/catalogue, src/guard, src/plan or src/goals imports src/run or src/service", () => {
  const hits: string[] = [];
  for (const area of ["catalogue", "guard", "plan", "goals"]) {
    for (const file of filesUnder(join(SRC, area))) {
      for (const spec of importsOf(readFileSync(file, "utf8"))) {
        if (!spec.startsWith(".")) continue;
        const target = resolve(dirname(file), spec);
        if (target === join(SRC, "index") || target.startsWith(join(SRC, "run")) || target.startsWith(join(SRC, "service"))) hits.push(`${file}: ${spec}`);
      }
    }
  }
  expect(hits).toEqual([]);
});

test("no source file imports the library entry point, which re-exports them", () => {
  const hits = filesUnder(SRC).filter((f) => f !== join(SRC, "index.ts") && importsOf(readFileSync(f, "utf8")).some((s) => s.startsWith(".") && resolve(dirname(f), s) === join(SRC, "index")));
  expect(hits).toEqual([]);
});

test("the package exports the synth surface, and nothing under src/synth or the connector imports the run code or the service", async () => {
  const m = (await import("pivot")) as Record<string, unknown>;
  for (const name of ["buildSynth", "SynthRefused", "checkParams", "readGroundTruth"]) expect(typeof m[name]).toBe("function");
  expect(m.VERSION).toBe("0.11.1");
  expect((await import("../../package.json")).version).toBe("0.11.1");
  expect(m.DEFAULT_PARAMS).toEqual({ seed: 15, start: "2026-10-01", days: 30, users: 200, hosts: 300, sites: 3, volume: 1, scale: 50000 });
  expect(m.TINY_PARAMS).toEqual({ seed: 15, start: "2026-10-01", days: 4, users: 12, hosts: 16, sites: 2, volume: 0.05, scale: 50000 });
  expect(m.LIKELIHOOD_TERMS).toEqual(["almost no chance", "very unlikely", "unlikely", "roughly even chance", "likely", "very likely", "almost certain"]);
  expect(m.SYNTH_CATALOGUE).toBe(join(SRC, "..", "synth", "catalogue"));
  expect(m.SYNTH_STORYLINES).toBe(join(SRC, "..", "synth", "storylines"));
  const hits: string[] = [];
  const files = [...filesUnder(join(SRC, "synth")), ...readdirSync(join(SRC, "connectors")).filter((n) => /^fakeathena.*\.ts$/.test(n)).map((n) => join(SRC, "connectors", n))];
  expect(files.length).toBeGreaterThan(10);
  for (const file of files) {
    for (const spec of importsOf(readFileSync(file, "utf8"))) {
      if (!spec.startsWith(".")) continue;
      const target = resolve(dirname(file), spec);
      if (target === join(SRC, "index") || target.startsWith(join(SRC, "run")) || target.startsWith(join(SRC, "service"))) hits.push(`${file}: ${spec}`);
    }
  }
  expect(hits).toEqual([]);
});
