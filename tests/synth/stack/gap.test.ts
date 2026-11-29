// SPDX-License-Identifier: Apache-2.0
// The stack gap is truly empty: its six hours are drawn away from every storyline's sensor rows, so the declared window holds no
// Zeek or Suricata row from any sensor (an empty window would otherwise point at the answer, and the `sensor-gap` note and the
// source-health claim would be false), and every storyline keeps all of its rows. Seeds 1 to 60 at TINY; no lake file is written.
import { expect, test } from "bun:test";
import { makeCompany } from "../../../src/synth/company";
import { makeMess } from "../../../src/synth/mess";
import { noiseRows } from "../../../src/synth/noise";
import { dayStart, TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK } from "../../../src/synth/paths";
import { loadStorylines, placeStorylines } from "../../../src/synth/storyline";
import { tablesOf, type Row } from "../../../src/synth/tables";
import { stackWorld } from "../../../src/synth/stack/world";
import { makeStackMess } from "../../../src/synth/stack/mess";

const SENSOR_DECODERS = new Set(["zeek-conn", "zeek-dns", "json"]);
const ARCHIVE = tablesOf("stack").find((t) => t.name === "wazuh_events")!;
const stories = loadStorylines(SYNTH_STORYLINES_STACK, "stack");

test("over seeds 1 to 60 at TINY, the gap's window holds no sensor row, and no storyline loses a row to it", () => {
  const bad: string[] = [];
  for (let seed = 1; seed <= 60; seed++) {
    const p: SynthParams = { ...TINY_PARAMS, seed, layout: "stack" };
    const company = makeCompany(p);
    const sensors = new Set(stackWorld(company).sensors.map((s) => s.name));
    const isSensor = (row: Row): boolean => sensors.has(String(row.agent_name)) && SENSOR_DECODERS.has(String(row.decoder_name));
    const r = placeStorylines(stories, company);
    const mess = makeMess(company, { keep: r.keep, hosts: r.hosts, held: r.held });
    const gap = mess.notes.find((n) => n.id === "sensor-gap")!;
    const from = gap.from!, to = gap.to!;
    const day = Math.floor((Date.parse(from) - dayStart(p, 0)) / 86_400_000);
    const transform = mess.transforms.find((t) => t.name === "mess:gap")!;
    const ownRows = r.placed.flatMap((pl) => (pl.rows.get("wazuh_events") ?? []).map((row) => ({ id: pl.storyline.id, row })));
    const ofDay = ownRows.filter((x) => String(x.row.event_timestamp).slice(0, 10) === from.slice(0, 10)).map((x) => x.row);
    const after = transform.apply(ARCHIVE, day, [...noiseRows(ARCHIVE, day, company), ...ofDay], company);
    const inside = after.filter((row) => isSensor(row) && String(row.event_timestamp) >= from && String(row.event_timestamp) < to);
    for (const row of inside) {
      const who = ownRows.find((x) => x.row === row)?.id ?? "the background";
      bad.push(`seed ${seed}: a ${String(row.decoder_name)} row of ${who} at ${String(row.event_timestamp)} inside the gap ${from} to ${to}`);
    }
    const kept = new Set(after);
    for (const row of ofDay) if (!kept.has(row)) bad.push(`seed ${seed}: the gap took a row of ${ownRows.find((x) => x.row === row)!.id}`);
  }
  expect(bad).toEqual([]);
});

test("a gap that no window can keep clear is refused, not drawn over a storyline's rows", () => {
  const p: SynthParams = { ...TINY_PARAMS, layout: "stack" };
  const company = makeCompany(p);
  const sensor = stackWorld(company).sensors[0]!.name;
  // a sensor row every ten minutes of every day: no six hours of any day are clear
  const held: Row[] = [];
  for (let d = 0; d < p.days; d++) for (let m = 0; m < 24 * 60; m += 10) held.push({ agent_name: sensor, decoder_name: "zeek-conn", event_timestamp: new Date(dayStart(p, d) + m * 60_000).toISOString() });
  expect(() => makeStackMess(company, { held: new Map([["gap", held]]) })).toThrow(/gap/);
});
