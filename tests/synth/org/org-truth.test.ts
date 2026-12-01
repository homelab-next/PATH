// SPDX-License-Identifier: Apache-2.0
// Slice 22, Task 2: the org truth of a real build (routing, populations, variants) and its pure parts, written before them.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSynth, SynthRefused, type SynthBuild } from "../../../src/synth/build";
import { makeCompany } from "../../../src/synth/company";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK, SYNTH_STORYLINES_STACK_ORG } from "../../../src/synth/paths";
import { expectedEdges } from "../../../src/synth/org/routing";
import { readOrgTruth, type AccessItem, type ControlItem, type RoutingItem, type VariantItem } from "../../../src/synth/org/truth";
import { loadStorylines, placeStorylines, StorylineError } from "../../../src/synth/storyline";
import { ORG_IDS } from "../../helpers/org-ids";

const P: SynthParams = { ...TINY_PARAMS, days: 30, users: 200, hosts: 60, volume: 0.25, sites: 3, layout: "stack", org: true };
const DAY = 86_400_000;
let base = "";
let one: SynthBuild, three: SynthBuild;
const read = (b: SynthBuild, kind: string): { items: unknown[] } => readOrgTruth(readFileSync(join(b.truth, "org", `${kind}.json`))) as { items: unknown[] };
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pivot-org-truth-"));
  one = buildSynth(join(base, "one"), P);
  three = buildSynth(join(base, "three"), { ...P, variants: 3 });
}, 120_000);
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

test("expectedEdges is a pure function of disposition, route and the affected count, pinned", () => {
  const e = expectedEdges;
  expect(e("fp", "close", 1)).toEqual([]);
  expect(e("benign-tp", "close", 1)).toEqual([]);
  expect(e("fp", "detection-engineering", 1)).toEqual([{ kind: "request", to: "detection-engineering" }]);
  expect(e("benign-tp", "detection-engineering", 1)).toEqual([{ kind: "request", to: "detection-engineering" }]);
  expect(e("tp-escalate", "investigation", 1)).toEqual([{ kind: "request", to: "unit-owner" }]);
  expect(e("tp-escalate", "investigation", 3)).toEqual([{ kind: "request", to: "unit-owner" }, { kind: "child", to: "affected-entity", count: 2 }]);
  expect(e("tp-escalate", "incident-response", 1)).toEqual([{ kind: "request", to: "unit-owner" }, { kind: "spawn", to: "incident" }]);
  expect(e("tp-escalate", "incident-response", 2)).toEqual([{ kind: "request", to: "unit-owner" }, { kind: "spawn", to: "incident" }, { kind: "child", to: "affected-entity", count: 1 }]);
  expect(e("tp-escalate", "insider-inquiry", 1)).toEqual([{ kind: "request", to: "unit-owner" }, { kind: "spawn", to: "insider-inquiry" }]);
  expect(e("duplicate", "merge", 1)).toEqual([{ kind: "child", to: "canonical-case" }]);
  expect(e("needs-info", "hold", 1)).toEqual([{ kind: "request", to: "requester" }]);
  expect(() => e("fp", "investigation", 1)).toThrow("route investigation is not allowed for disposition fp");
  expect(() => e("tp-escalate", "investigation", 0)).toThrow("affected must be a whole number of 1 or more");
});

test("routing: one record per queue item, its unit and team from the entity's unit-assets row, its edges from expectedEdges; an item whose entity has no unit has no unit key", () => {
  const items = read(one, "routing").items as RoutingItem[];
  const queue = JSON.parse(readFileSync(join(one.truth, "triage", "queue.json"), "utf8")) as { items: { item: string; entity: { type: string; value: string }; disposition: string }[] };
  expect(items.length).toBeGreaterThan(0);
  expect(items.map((r) => r.item)).toEqual(queue.items.map((q) => q.item));
  const db = new Database(one.lake, { readonly: true });
  try {
    let withUnit = 0, without = 0;
    for (const [i, r] of items.entries()) {
      const q = queue.items[i]!;
      const asset = q.entity.type === "host" ? db.query("SELECT unit, owner_team FROM org_unit_assets WHERE host = ? AND app IS NULL").get(q.entity.value) as { unit: string; owner_team: string } | null : null;
      if (asset === null) { without++; expect(Object.keys(r).sort()).toEqual(["edges", "item", "route"]); expect(q.entity.type === "address" || q.entity.type === "host").toBe(true); } else {
        withUnit++; expect([r.unit, r.owner_team]).toEqual([asset.unit, asset.owner_team]);
      }
      const truth = JSON.parse(readFileSync(join(one.truth, "triage", `${r.item}.json`), "utf8")) as { parts: { id: string; truth: string }[]; entities: { role: string }[] };
      expect(r.route).toBe(truth.parts.find((p) => p.id === "route")!.truth);
      expect(r.edges).toEqual(expectedEdges(q.disposition, r.route, Math.max(1, truth.entities.filter((x) => x.role === "affected").length)));
    }
    expect(withUnit).toBeGreaterThan(0);
    expect(without).toBeGreaterThan(0);
  } finally { db.close(); }
});

test("populations: the planted control failures, per week, with their population, and the access sets, as the lake's rows give them", () => {
  const items = read(one, "populations").items as (ControlItem | AccessItem)[];
  const last = Math.ceil(P.days / 7);
  const controls = items.filter((x): x is ControlItem => "control" in x && x.week === last);
  const db = new Database(one.lake, { readonly: true });
  try {
    const holders = (db.query("SELECT account FROM org_entitlements WHERE entitlement = 'mfa-exempt'").all() as { account: string }[]).map((r) => r.account).sort();
    expect(holders.length).toBeGreaterThanOrEqual(2 * 2);
    // the background holds the value too (ticket-backed, in any unit), so only the planted deviations are the truth's, and they are all in one unit
    const exempt = holders.filter((a) => controls.some((c) => c.deviating.includes(`mfa-gap|${a}`)));
    const mfa = controls.filter((c) => c.control === "mfa-gap");
    expect(mfa.map((c) => c.waivable).sort()).toEqual([false, true]);
    expect(mfa.flatMap((c) => c.deviating).map((k) => k.replace("mfa-gap|", "")).sort()).toEqual(exempt);
    for (const c of mfa) { expect(c.deviating.length).toBeGreaterThanOrEqual(2); expect(c.deviating.length).toBeLessThanOrEqual(5); }
    const unit = (db.query("SELECT unit, count(*) AS n FROM org_people WHERE account IN (" + exempt.map((a) => `'${a}'`).join(",") + ") GROUP BY unit").all() as { unit: string; n: number }[]);
    expect(unit.length).toBe(1);
    const people = (db.query("SELECT count(*) AS n FROM org_people WHERE unit = ?").get(unit[0]!.unit) as { n: number }).n;
    for (const c of mfa) expect(c.population).toBe(people);
    expect(people).toBeGreaterThanOrEqual(20);
    // the access sets of the last week: a leaver past the two days' grace that still holds a grant; a grant idle over 90 days
    const set = (name: string): string[] => ((items.find((x): x is AccessItem => "set" in x && x.set === name && x.week === last)?.keys) ?? []).sort();
    const cut = new Date(Date.parse(`${P.start}T00:00:00.000Z`) + P.days * DAY).toISOString();
    const leaverKeys = (db.query("SELECT e.account || '|' || e.entitlement AS k FROM org_entitlements e JOIN org_people p ON p.account = e.account WHERE p.status = 'left' AND p.end_date < date(?, '-2 day')").all(cut) as { k: string }[]).map((r) => r.k).sort();
    expect(leaverKeys.length).toBeGreaterThan(0);
    expect(set("leaver-not-removed")).toEqual(leaverKeys);
    const dormantKeys = (db.query("SELECT account || '|' || entitlement AS k FROM org_entitlements WHERE last_used_at < datetime(?, '-90 day') || '.000Z'").all(cut.slice(0, 19).replace("T", " ")) as { k: string }[]).map((r) => r.k);
    expect(set("dormant").length).toBeGreaterThan(0);
    for (const k of dormantKeys) expect(set("dormant")).toContain(k);
    expect(set("orphan")).toEqual([]);
  } finally { db.close(); }
  for (const x of items) expect("control" in x ? x.deviating.length : x.keys.length).toBeLessThanOrEqual(64);
});

test("variants: empty with one placement a storyline; with variants 3 each placement has a neutral key, ordered by the SHA-256 of seed, storyline and variant", () => {
  expect(read(one, "variants").items).toEqual([]);
  const items = read(three, "variants").items as VariantItem[];
  expect(items.length).toBeGreaterThan(3 * 11);
  expect(items.map((v) => v.key)).toEqual(items.map((_, i) => `v-${String(i + 1).padStart(3, "0")}`));
  const hash = (v: VariantItem): string => { const m = /^(.*?)(?:\.v(\d+))?$/.exec(v.storyline)!; return createHash("sha256").update(`${P.seed}:${m[1]}:${m[2] ?? "1"}`).digest("hex"); };
  const hashes = items.map(hash);
  expect(hashes).toEqual([...hashes].sort());
  for (const v of items) { expect(typeof v.malicious).toBe("boolean"); expect(v.anchor.type.length).toBeGreaterThan(0); expect(Date.parse(v.window.from)).toBeLessThan(Date.parse(v.window.to)); }
  // the stack's eleven and the org storylines all have their variants
  const ids = new Set(items.map((v) => v.storyline.replace(/\.v\d+$/, "")));
  for (const id of [...ORG_IDS, "phish-chain", "it-admin", "insider-exfil"]) expect(ids.has(id)).toBe(true);
});

test("variant 1 of every storyline is byte for byte the placement of a build without variants; variant k writes truth/<id>.v<k>.json with its own cast", () => {
  const files = readdirSync(one.truth).filter((f) => f.endsWith(".json") && !f.startsWith("source-health") && f !== "mess.json");
  expect(files.length).toBeGreaterThanOrEqual(11 + ORG_IDS.length);
  for (const f of files) expect(readFileSync(join(three.truth, f), "utf8")).toBe(readFileSync(join(one.truth, f), "utf8"));
  const v2 = readdirSync(three.truth).filter((f) => /\.v2\.json$/.test(f));
  expect(v2.length).toBeGreaterThanOrEqual(11);
  for (const f of v2) {
    const a = JSON.parse(readFileSync(join(three.truth, f), "utf8")) as { entities: { value: string }[]; storyline: string; task: { storyline: string } };
    const b = JSON.parse(readFileSync(join(three.truth, f.replace(".v2", "")), "utf8")) as { entities: { value: string }[] };
    expect(a.storyline).toBe(f.replace(/\.json$/, ""));
    expect(a.task.storyline).toBe(a.storyline);
    const first = new Set(b.entities.map((e) => e.value));
    expect(a.entities.some((e) => !first.has(e.value))).toBe(true);
  }
  // no variant's id or key is in an analyst-visible field of the lake or a public task
  for (const t of three.tasks) { expect(t.title).not.toMatch(/\.v\d|v-\d{3}/); expect(t.question).not.toMatch(/\.v\d|v-\d{3}/); }
});

test("the placements are capped at 128: 32 storylines of 4 variants place, 33 are refused with the sentence", () => {
  const company = makeCompany(P);
  const stories = loadStorylines(SYNTH_STORYLINES_STACK, "stack");
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...stories[i % stories.length]!, id: `x-${String(i).padStart(2, "0")}` }));
  const at = placeStorylines(many(32), makeCompany({ ...P, variants: 4 }));
  expect(at.placed.length + at.left_out.length).toBe(128);
  expect(() => placeStorylines(many(33), makeCompany({ ...P, variants: 4 }))).toThrow(StorylineError);
  expect(() => placeStorylines(many(33), makeCompany({ ...P, variants: 4 }))).toThrow("33 storylines placed 4 times each make 132 placements, over the limit of 128; take fewer variants or storylines");
  void company; void SynthRefused; void SYNTH_STORYLINES_STACK_ORG;
});
