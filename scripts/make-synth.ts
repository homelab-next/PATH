// SPDX-License-Identifier: Apache-2.0
// Builds a synthetic company: bun run synth <dir> [--seed N] [--start YYYY-MM-DD] [--days N] [--users N] [--hosts N] [--sites N]
// [--volume X] [--scale N] [--layout generic|stack] [--org] [--insider] [--evidence] [--hardened] [--effects] [--cti] [--variants 2..4] [--only id,id]. Writes nowhere but <dir>. Everything it makes is synthetic.
import { resolve } from "node:path";
import { buildSynth, SynthRefused } from "../src/synth/build";
import { LAYOUTS, layoutOf, type Layout, type SynthParams } from "../src/synth/params";

const USAGE = "usage: bun run synth <dir> [--seed N] [--start YYYY-MM-DD] [--days N] [--users N] [--hosts N] [--sites N] [--volume X] [--scale N] [--layout generic|stack] [--org] [--insider] [--evidence] [--hardened] [--effects] [--cti] [--variants 2..4] [--only id,id]";
const NUMBERS = ["seed", "days", "users", "hosts", "sites", "volume", "scale"] as const;

type Parsed = { dir: string; params: Partial<Omit<SynthParams, "layout" | "org" | "variants" | "insider" | "evidence" | "hardened" | "effects" | "cti">> & { layout?: Layout; org?: boolean; variants?: number; insider?: boolean; evidence?: boolean; hardened?: boolean; effects?: boolean; cti?: boolean }; only: string[] | undefined };

function parse(argv: string[]): Parsed | null {
  let dir: string | null = null;
  const params: Parsed["params"] = {};
  let only: string[] | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) {
      if (dir !== null) return null;
      dir = a;
      continue;
    }
    const key = a.slice(2);
    if (key === "org") { params.org = true; continue; }
    if (key === "insider") { params.insider = true; continue; }
    if (key === "evidence") { params.evidence = true; continue; }
    if (key === "hardened") { params.hardened = true; continue; }
    if (key === "effects") { params.effects = true; continue; }
    if (key === "cti") { params.cti = true; continue; }
    const v = argv[i + 1];
    if (key === "help" || v === undefined || v.startsWith("--")) return null;
    i++;
    if (key === "variants") {
      if (!/^\d+$/.test(v)) return null;
      params.variants = Number(v);
    } else if ((NUMBERS as readonly string[]).includes(key)) {
      if (!/^-?\d+(?:\.\d+)?$/.test(v)) return null;
      (params as Record<string, number>)[key] = Number(v);
    } else if (key === "start") params.start = v;
    else if (key === "layout") {
      if (!(LAYOUTS as readonly string[]).includes(v)) return null;
      params.layout = v as Layout;
    } else if (key === "only") only = v.split(",").filter((x) => x !== "");
    else return null;
  }
  return dir === null ? null : { dir, params, only };
}

const mb = (n: number): string => `${(n / 1_000_000).toFixed(1)} MB`;

function main(argv: string[]): number {
  const got = parse(argv);
  if (got === null) { console.error(USAGE); return 2; }
  try {
    const b = buildSynth(resolve(got.dir), got.params, got.only === undefined ? {} : { only: got.only });
    const lines = [
      `built a synthetic company (${layoutOf(b.params) === "stack" ? "layout stack, " : ""}seed ${b.params.seed}, ${b.params.days} days from ${b.params.start})`,
      `lake  ${b.lake}`, `root  ${b.root}`, `truth ${b.truth}`, "tables:",
      ...b.tables.map((t) => `  ${t.name.padEnd(Math.max(16, ...b.tables.map((x) => x.name.length)))} ${t.rows} rows, ${mb(t.bytes)} simulated`),
      "storylines placed:",
      ...(b.storylines.length === 0 ? ["  none"] : b.storylines.map((s) => `  ${s.id} (${s.malicious ? "malicious" : "benign"}, ${s.case_type})`)),
      b.left_out.length === 0 ? "left out: none" : `left out:\n${b.left_out.map((x) => `  ${x.id}: ${x.why}`).join("\n")}`,
      `digest ${b.digest}`,
    ];
    console.log(lines.join("\n"));
    return 0;
  } catch (e) {
    if (e instanceof SynthRefused) { console.error(e.message); return 1; }
    throw e;
  }
}

if (import.meta.main) process.exit(main(Bun.argv.slice(2)));
