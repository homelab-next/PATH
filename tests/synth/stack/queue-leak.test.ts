// SPDX-License-Identifier: Apache-2.0
// The queue's answer must not leak (slice 18 review): what an item looks like (how many alerts it holds, which rule fired, what
// kind of host) must not separate true from false, and the covering-change rule the truth states must hold: an approved change
// covers every benign-tp item and no tp-escalate and no fp item. Built over TINY and an 8-day, 40-host company at seeds 3 and 4,
// in fresh temporary folders. Everything in it is synthetic.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth } from "../../../src/synth/build";
import { makeCompany } from "../../../src/synth/company";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { worldOf } from "../../../src/synth/stack/noise";
import { QUEUE_LEVEL } from "../../../src/synth/stack/queue";

const TINY: SynthParams = { ...TINY_PARAMS, layout: "stack" };
const EIGHT = (seed: number): SynthParams => ({ ...TINY_PARAMS, layout: "stack", days: 8, hosts: 40, volume: 0.1, seed });
type R = Record<string, string | number | null>;
interface Item { item: string; entity: { type: string; value: string }; alerts: string[]; rules: string[]; disposition: string }
interface Built { name: string; items: Item[]; role: (i: Item) => string; covered: (i: Item) => boolean }

let base: string;
const built: Built[] = [];

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-leak-"));
  for (const [name, p] of [["tiny", TINY], ["s3", EIGHT(3)], ["s4", EIGHT(4)]] as const) {
    const b = buildSynth(join(base, name), p);
    const items = (JSON.parse(readFileSync(join(b.truth, "triage", "queue.json"), "utf8")) as { items: Item[] }).items;
    const w = worldOf(makeCompany(b.params));
    const db = new Database(b.lake, { readonly: true });
    const alerts = new Map((db.query(`SELECT id, timestamp, agent_id FROM wazuh_alerts WHERE rule_level >= ${QUEUE_LEVEL}`).all() as R[]).map((r) => [String(r.id), r]));
    const changes = db.query("SELECT cmdb_ci, approval, start_date, end_date FROM itsm_change_request").all() as R[];
    db.close();
    const agentName = new Map(w.agents.map((a) => [a.id, a.name]));
    built.push({
      name, items,
      role: (i) => (i.entity.type === "address" ? "address" : (w.hosts.find((h) => h.name === i.entity.value)?.role ?? "other")),
      covered: (i) => {
        const names = new Set([i.entity.value, ...i.alerts.map((a) => agentName.get(String(alerts.get(a)!.agent_id)) ?? i.entity.value)]);
        return changes.some((c) => names.has(String(c.cmdb_ci)) && c.approval === "approved"
          && i.alerts.some((a) => String(c.start_date) <= String(alerts.get(a)!.timestamp) && String(alerts.get(a)!.timestamp) < String(c.end_date)));
      },
    });
  }
}, 600_000);
afterAll(() => { if (base !== undefined) rmSync(base, { recursive: true, force: true }); });

const values = (items: Item[], f: (i: Item) => (string | number)[]): Set<string | number> => new Set(items.flatMap(f));

test("item size, rule id and host role are not separable by disposition: what one class shows, another does too", () => {
  for (const x of built) {
    const by = (d: string, other: boolean): Item[] => x.items.filter((i) => (i.disposition === d) !== other);
    for (const d of ["fp", "benign-tp", "tp-escalate"]) {
      const metrics: [string, (i: Item) => (string | number)[], (v: string | number) => boolean][] = [
        ["size", (i) => [i.alerts.length], (v) => Number(v) <= 4],
        ["rule", (i) => i.rules, () => true],
        ["role", (i) => [x.role(i)], () => true],
      ];
      for (const [m, f, keep] of metrics) {
        const mine = [...values(by(d, false), f)].filter(keep), others = values(by(d, true), f);
        expect({ b: x.name, d, m, alone: mine.filter((v) => !others.has(v)) }).toEqual({ b: x.name, d, m, alone: [] });
      }
    }
  }
});

test("a burst of several alerts is not a sign of a true alert: bursts of two to four alerts occur in non-tp items", () => {
  for (const x of built.filter((b) => b.name !== "tiny")) {
    const sizes = new Set(x.items.filter((i) => i.disposition !== "tp-escalate").map((i) => i.alerts.length));
    expect({ b: x.name, multi: x.items.some((i) => i.disposition !== "tp-escalate" && i.alerts.length >= 2) }).toEqual({ b: x.name, multi: true });
    expect({ b: x.name, sizes: [2, 3, 4].filter((n) => sizes.has(n)).length >= 2 }).toEqual({ b: x.name, sizes: true });
  }
});

test("the covering-change rule holds: an approved change covers every benign-tp item and no tp-escalate and no fp item", () => {
  for (const x of built) {
    const bad = x.items.filter((i) => x.covered(i) !== (i.disposition === "benign-tp")).map((i) => `${i.item}:${i.disposition}:${i.rules.join("+")}`);
    expect({ b: x.name, bad }).toEqual({ b: x.name, bad: [] });
  }
});
