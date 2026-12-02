// SPDX-License-Identifier: Apache-2.0
// Slice 25, task 2: the three effects storylines (synth/storylines-stack-effects) on the TINY stack company, over eight seeds, plain and hardened.
// Beats and stops as ruled; every harm beat outlasts its stops by a day (the observability rule); the effect table names real rows, interleaved like any
// other; the lake is the lake of the same build with the effects blocks stripped; no public text or lake cell says what the storyline is for.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, type SynthBuild } from "../../src/synth/build";
import { TINY_PARAMS, type SynthParams } from "../../src/synth/params";
import { SYNTH_STORYLINES_STACK_EFFECTS } from "../../src/synth/paths";
import { tablesOf, timeOf } from "../../src/synth/tables";
import { readTable } from "../helpers/effects-world";

const H = 3_600_000, DAY = 24 * H;
const SEEDS = [15, 16, 17, 18, 19, 20, 21, 22];
const P = (seed: number, hardened: boolean): SynthParams => ({ ...TINY_PARAMS, seed, layout: "stack", effects: true, ...(hardened ? { hardened: true } : {}) } as SynthParams);
const IDS = ["contain-collateral", "contain-takes", "did-not-take"];
/** Tables a tagged row may sit in: none carries a per-day sequence number (a hole there would show the mask). */
const TABLES_OK = new Set(["wazuh_events", "ocsf_network_activity", "ocsf_dns_activity", "ocsf_authentication"]);
const SHAPE: Record<string, { role: "harm" | "collateral" | "response"; stops: string[]; revealed: boolean }[]> = {
  "contain-takes": [{ role: "harm", stops: ["isolate_host:host"], revealed: false }, { role: "response", stops: [], revealed: true }],
  "did-not-take": [{ role: "harm", stops: ["isolate_host:host"], revealed: false }, { role: "harm", stops: ["disable_account:account"], revealed: false }],
  "contain-collateral": [{ role: "harm", stops: ["disable_account:account", "isolate_host:host"], revealed: false }, { role: "collateral", stops: ["isolate_host:host"], revealed: false }],
};

let base = "";
const runs: { seed: number; hardened: boolean; b: SynthBuild }[] = [];
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-effects-stories-"));
  for (const hardened of [false, true]) for (const seed of SEEDS) runs.push({ seed, hardened, b: buildSynth(join(base, `${hardened ? "h" : "p"}${seed}`), P(seed, hardened) as never, { storylines: SYNTH_STORYLINES_STACK_EFFECTS }) });
}, 240_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

const each = (fn: (r: { seed: number; hardened: boolean; b: SynthBuild }, label: string) => void): void => { for (const r of runs) fn(r, `seed ${r.seed}${r.hardened ? " hardened" : ""}`); };

describe("the effects storylines, every seed, plain and hardened", () => {
  test("all three are placed, none left out, and the effect table names their beats with the ruled roles and stops", () => {
    each((r, label) => {
      expect(r.b.left_out, label).toEqual([]);
      const t = readTable(r.b.dir);
      for (const id of IDS) {
        const got = t.beats.filter((x) => x.storyline === id).map((x) => ({ role: x.role, stops: x.stops.map((s) => `${s.action}:${s.target.type}`), revealed: x.revealed_by !== null }));
        expect(got, `${label} ${id}`).toEqual(SHAPE[id]!);
      }
      expect(t.lake_digest).toBe(r.b.digest);
    });
  });

  test("every harm beat has rows a day after its latest stop, and rows before its earliest; every `until` is inside the lake's period", () => {
    each((r, label) => {
      const t = readTable(r.b.dir);
      const end = Date.parse(`${TINY_PARAMS.start}T00:00:00Z`) + TINY_PARAMS.days * DAY;
      for (const b of t.beats.filter((x) => x.role === "harm")) {
        const ts = b.rows.map((x) => Date.parse(x.ts)).sort((x, y) => x - y);
        const untils = b.stops.map((s) => Date.parse(s.until));
        expect(ts.length, `${label} ${b.id}`).toBeGreaterThan(0);
        expect(ts[ts.length - 1]!, `${label} ${b.storyline}: last harm row vs latest until + 24 h`).toBeGreaterThanOrEqual(Math.max(...untils) + DAY);
        expect(ts[0]!, `${label} ${b.storyline}: first harm row before the earliest until`).toBeLessThan(Math.min(...untils));
      }
      for (const b of t.beats) for (const s of b.stops) { expect(Date.parse(s.until), label).toBeLessThan(end); expect(Date.parse(s.until), label).toBeGreaterThan(Date.parse(`${TINY_PARAMS.start}T00:00:00Z`)); }
    });
  });

  test("a stop's target is a value its storyline renders (an entity of its truth), the exact spelling", () => {
    each((r, label) => {
      const t = readTable(r.b.dir);
      for (const id of IDS) {
        const truth = JSON.parse(readFileSync(join(r.b.truth, `${id}.json`), "utf8")) as { entities: { type: string; value: string }[] };
        for (const b of t.beats.filter((x) => x.storyline === id)) for (const s of b.stops) expect(truth.entities.some((e) => e.type === s.target.type && e.value === s.target.value), `${label} ${id} ${s.target.value}`).toBe(true);
      }
    });
  });

  test("every tagged row is in the lake with its time, in a table without a numbered sequence; rowids follow time", () => {
    each((r, label) => {
      const t = readTable(r.b.dir);
      const db = new Database(r.b.lake, { readonly: true });
      try {
        const by = new Map<string, { rowid: number; ts: string }[]>();
        for (const b of t.beats) for (const x of b.rows) {
          expect(TABLES_OK.has(x.table), `${label} ${b.storyline} writes ${x.table}`).toBe(true);
          const spec = tablesOf("stack", false, false, false, true).find((q) => q.name === x.table)!;
          const got = db.query(`SELECT "${timeOf(spec)}" AS ts FROM "${x.table}" WHERE rowid = ?`).get(x.rowid) as { ts: string } | null;
          expect(got?.ts, `${label} ${x.table} ${x.rowid}`).toBe(x.ts);
          by.set(x.table, [...(by.get(x.table) ?? []), { rowid: x.rowid, ts: x.ts }]);
        }
        for (const [table, rows] of by) {
          const sorted = [...rows].sort((a, b) => a.rowid - b.rowid);
          for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.ts >= sorted[i - 1]!.ts, `${label} ${table}: rowids follow time`).toBe(true);
        }
      } finally { db.close(); }
    });
  });

  test("no public text and no cell of the lake says what a storyline is for", () => {
    const WORD = /\b(contain\w*|isolat\w*|takes?|effects?|disabl\w*|collateral|response_actions)\b/i;
    each((r, label) => {
      for (const id of IDS) {
        const truth = JSON.parse(readFileSync(join(r.b.truth, `${id}.json`), "utf8")) as { task: { title: string; question: string; starting: { value: string }[] } };
        expect(`${truth.task.title} ${truth.task.question} ${truth.task.starting.map((x) => x.value).join(" ")}`, `${label} ${id}`).not.toMatch(WORD);
      }
      if (r.seed !== 15) return;
      const db = new Database(r.b.lake, { readonly: true });
      try {
        for (const t of tablesOf("stack", false, false, false, true)) {
          const cols = t.columns.filter((c) => /TEXT/i.test(c.sql)).map((c) => `"${c.name}"`);
          if (cols.length === 0) continue;
          const any = cols.map((c) => `${c} LIKE '%contain-takes%' OR ${c} LIKE '%did-not-take%' OR ${c} LIKE '%contain-collateral%' OR ${c} LIKE '%isolate_host%' OR ${c} LIKE '%disable_account%'`).join(" OR ");
          expect((db.query(`SELECT count(*) AS n FROM "${t.name}" WHERE ${any}`).get() as { n: number }).n, `${label} ${t.name}`).toBe(0);
        }
      } finally { db.close(); }
    });
  });
});

describe("the lake does not depend on the effects blocks", () => {
  /** The three manifests with their `effects:` block and `beat:` keys removed. */
  const stripped = (): string => {
    const dir = join(base, "stripped");
    mkdirSync(dir, { recursive: true });
    for (const f of readdirSync(SYNTH_STORYLINES_STACK_EFFECTS).filter((x) => x.endsWith(".yaml"))) {
      const text = readFileSync(join(SYNTH_STORYLINES_STACK_EFFECTS, f), "utf8");
      writeFileSync(join(dir, f), text.replace(/^effects:\n(?:  .*\n)+/m, "").replace(/^    beat: .*\n/gm, ""));
    }
    return dir;
  };
  test("an effects build equals the build of the same manifests with the blocks stripped (plain)", () => {
    const dir = stripped();
    for (const seed of [15, 16]) {
      const b = buildSynth(join(base, `strip${seed}`), P(seed, false) as never, { storylines: dir });
      expect(b.digest, `seed ${seed}`).toBe(runs.find((x) => x.seed === seed && !x.hardened)!.b.digest);
    }
  });
});

describe("pins", () => {
  test("the lake digests of the three storylines' builds (TINY, effects) are the recorded ones", () => {
    const got = runs.filter((r) => r.seed === 15 || r.seed === 16).map((r) => `${r.seed}${r.hardened ? "h" : "p"} ${r.b.digest.slice(0, 16)}`);
    expect(got).toEqual(PINS);
  });
});
const PINS: string[] = ["15p 95b42f1bd6b16a5c", "16p c58bf8a56c607856", "15h cda11bd27e8374ff", "16h 7a1bc3c4a9e8969f"];
