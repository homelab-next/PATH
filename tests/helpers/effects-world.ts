// SPDX-License-Identifier: Apache-2.0
// What an analyst of an effects setup sees (slice 25), for the tests of PATH's effects storylines: the effect rule of the plan (rulings R1) applied to a built lake
// and its effect table, as the workbench's effect layer applies it (a world lake). A test helper only: it is the rule written out, so the tells sweep can judge the
// lake an analyst queries (no action taken; an action taken) and not only the generator's worst-case lake.
//   A beat with stops is STOPPED from T by the first action, in order, whose kind and exact target equal a stop's and whose instant is not after that stop's `until`.
//   Rows of a stopped harm or collateral beat with ts after T are absent. A response beat's rows show when the beat it names is stopped, those with ts after T only.
import { Database } from "bun:sqlite";
import { cpSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readEffectTable, type EffectTable } from "../../src/synth/effects/table";

export interface Act { kind: "isolate_host" | "disable_account"; target: string; at: string }

export function readTable(dir: string): EffectTable {
  const t = readEffectTable(readFileSync(join(dir, "truth", "effects.json")));
  if (typeof t === "string") throw new Error(t);
  return t;
}

/** The instant each beat is stopped from, by id (null for a beat no action stops). */
export function stoppedAt(table: EffectTable, acts: readonly Act[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const b of table.beats) {
    let at: string | null = null;
    if (b.role !== "response") {
      for (const a of acts) {
        if (b.stops.some((s) => s.action === a.kind && s.target.value === a.target && a.at <= s.until)) { at = a.at; break; }
      }
    }
    out.set(b.id, at);
  }
  return out;
}

/** The world lake of `acts`: a copy of the built lake (and its truth) in `out`, the masked rows deleted by rowid, the unrevealed response rows deleted. */
export function worldOf(src: string, out: string, acts: readonly Act[]): string {
  const table = readTable(src);
  mkdirSync(out, { recursive: true });
  copyFileSync(join(src, "lake.sqlite"), join(out, "lake.sqlite"));
  cpSync(join(src, "truth"), join(out, "truth"), { recursive: true });
  const stopped = stoppedAt(table, acts);
  const db = new Database(join(out, "lake.sqlite"));
  try {
    db.transaction(() => {
      for (const b of table.beats) {
        const reveal = b.revealed_by === null ? null : stopped.get(b.revealed_by) ?? null;
        const T = b.role === "response" ? reveal : stopped.get(b.id) ?? null;
        for (const r of b.rows) {
          const gone = b.role === "response" ? T === null || !(r.ts > T) : T !== null && r.ts > T;
          if (gone) db.run(`DELETE FROM "${r.table}" WHERE rowid = ?`, [r.rowid]);
        }
      }
    })();
  } finally { db.close(); }
  return out;
}
