// SPDX-License-Identifier: Apache-2.0
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeSampleData } from "../../scripts/make-sample-data";
import { cleanEnv } from "../helpers/clean-env";
import { copySample } from "../helpers/sample-root";

const REPO = join(import.meta.dir, "../..");
let dir: string;

/** A home whose config points at a copy of the sample in this test's folder, with run on or off. */
function makeHome(name: string, run: boolean, extra = ""): string {
  const home = join(dir, name);
  const sample = join(home, "sample");
  copySample(sample);
  makeSampleData(join(sample, "data"));
  mkdirSync(join(home, ".config", "pivot"), { recursive: true });
  writeFileSync(
    join(home, ".config", "pivot", "config.yaml"),
    `data_dir: ${join(home, "data")}\nroots:\n  - path: ${sample}\n    trusted: true\nrun:\n  enabled: ${run}\n${extra}`,
  );
  return home;
}

function pivot(home: string, ...args: string[]): { code: number; out: string; err: string } {
  const r = Bun.spawnSync(["bun", "run", "src/cli/pivot.ts", ...args], { cwd: REPO, env: cleanEnv(home), stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode ?? -1, out: r.stdout.toString(), err: r.stderr.toString() };
}

beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "cli-")); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

test("catalogue prints the sample's catalogue", () => {
  const home = makeHome("catalogue", false);
  const r = pivot(home, "catalogue");
  expect(r.code).toBe(0);
  const out = JSON.parse(r.out);
  expect(out.adapters).toHaveLength(6);
  const check = pivot(home, "check");
  expect(check.code).toBe(0);
  expect(JSON.parse(check.out)).toMatchObject({ ok: true, problems: [], warnings: [] });
});
test("routes takes many starts and goals", () => {
  const r = pivot(makeHome("routes", false), "routes", "--start", "address=192.0.2.10", "--goal", "account", "--goal", "inventory:assets");
  expect(r.code).toBe(0);
  const out = JSON.parse(r.out);
  expect(out.goals).toHaveLength(2);
  expect(out.goals.map((g: { key: string }) => g.key)).toEqual(["type:account", "inventory:assets"]);
  for (const g of out.goals) expect(g.routes.length).toBeGreaterThan(0);
});
test("render exits 1 with the reasons on a wrong value", () => {
  const home = makeHome("render", false);
  const bad = pivot(home, "render", "--pivot", "address_to_asset", "--value", "not-an-address");
  expect(bad.code).toBe(1);
  expect(bad.err).toContain("the value given is not one");
  const good = pivot(home, "render", "--pivot", "address_to_asset", "--value", "192.0.2.10");
  expect(good.code).toBe(0);
  expect(JSON.parse(good.out)).toMatchObject({ ok: true, pivot: "address_to_asset" });
});
test("run is refused with exit 2 unless run.enabled", () => {
  const home = makeHome("off", false);
  for (const args of [["run", "--pivot", "address_to_asset", "--value", "192.0.2.10", "--why", "t"], ["follow", "--start", "address=192.0.2.10", "--goal", "account", "--why", "t"]]) {
    const r = pivot(home, ...args);
    expect(r.code).toBe(2);
    expect(r.err).toContain("run is not enabled");
  }
});
test("with run enabled, run then verify: one line, exit 0", () => {
  const home = makeHome("on", true);
  const r = pivot(home, "run", "--pivot", "address_to_asset", "--value", "192.0.2.10", "--why", "is it ours");
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out)).toMatchObject({ ok: true, status: "done" });
  const v = pivot(home, "verify");
  expect(v.code).toBe(0);
  expect(v.out.trim()).toMatch(/^3 entries, chain intact, head [0-9a-f]{12}$/);
  const f = pivot(home, "follow", "--start", "address=192.0.2.10", "--goal", "inventory:assets", "--why", "triage");
  expect(f.code).toBe(0);
  expect(JSON.parse(f.out).goals[0]).toMatchObject({ key: "inventory:assets", outcome: "answered" });
  expect(pivot(home, "verify").code).toBe(0);
});
test("verify exits 1 on a log edited behind its back", () => {
  const home = makeHome("edited", true);
  expect(pivot(home, "run", "--pivot", "address_to_asset", "--value", "192.0.2.10", "--why", "t").code).toBe(0);
  const db = new Database(join(home, "data", "run-log.sqlite"));
  db.run("DROP TRIGGER entries_no_update");
  db.run("UPDATE entries SET payload = replace(payload, '192.0.2.10', '192.0.2.11') WHERE type = 'query.issued'");
  db.close();
  const v = pivot(home, "verify");
  expect(v.code).toBe(1);
  expect(v.out).not.toContain("chain intact");
  expect(v.out).toContain("entry 2");
});
test("an unknown command or option is exit 2 with usage", () => {
  const home = makeHome("usage", false);
  for (const args of [["frobnicate"], [], ["catalogue", "--nope"], ["render", "--pivot"], ["routes", "--start", "noequals"], ["goals"]]) {
    const r = pivot(home, ...args);
    expect(r.code).toBe(2);
    expect(r.err).toContain("usage:");
  }
});
test("a command reads its configuration from the given HOME", () => {
  const home = makeHome("badkey", false);
  writeFileSync(join(home, ".config", "pivot", "config.yaml"), "bogus_key: 1\n");
  const r = pivot(home, "catalogue");
  expect(r.code).toBe(2);
  expect(r.err).toContain("bogus_key");
});

test("the bin can be executed: a shebang for bun, then the SPDX line, and the file is executable", () => {
  const file = join(REPO, "src", "cli", "pivot.ts");
  const lines = readFileSync(file, "utf8").split("\n");
  expect(lines[0]).toBe("#!/usr/bin/env bun");
  expect(lines[1]).toBe("// SPDX-License-Identifier: Apache-2.0");
  expect(statSync(file).mode & 0o111).not.toBe(0);
  const mode = Bun.spawnSync(["git", "ls-files", "-s", "src/cli/pivot.ts"], { cwd: REPO, stdout: "pipe" }).stdout.toString();
  if (mode !== "") expect(mode).toStartWith("100755");
});
