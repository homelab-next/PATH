// SPDX-License-Identifier: Apache-2.0
// A storyline's rows must not be told apart from the background by their shape: for every stack storyline, no column's value
// (its length, its characters, its number range, whether it is null) or its time's sub-second and sub-minute part separates the
// storyline's rows from the background rows of the same table. The background is the noise of every day of a TINY stack
// company; the derived tables are mapped from both sides' archive rows, as a build maps them. No lake file is written.
import { beforeAll, expect, test } from "bun:test";
import { makeCompany, type Company } from "../../../src/synth/company";
import { noiseRows } from "../../../src/synth/noise";
import { TINY_PARAMS, type SynthParams } from "../../../src/synth/params";
import { SYNTH_STORYLINES_STACK } from "../../../src/synth/paths";
import { loadStorylines, placeStorylines, type Placed } from "../../../src/synth/storyline";
import { tablesOf, timeOf, type Row, type TableSpec } from "../../../src/synth/tables";
import { WAF_URIS } from "../../../src/synth/stack/noise";

const P: SynthParams = { ...TINY_PARAMS, layout: "stack" };
/** Cells a renderer writes whole (JSON and log lines): their shape is the renderer's, held by the kinds' own tests. */
const RENDERED = new Set(["data_json", "full_log", "ocsf_json", "unmapped_json", "raw"]);
const TABLES = tablesOf("stack");

let company: Company;
let placed: Placed[];
const background = new Map<string, Row[]>();
const storyRows = new Map<string, Map<string, Row[]>>();

const derivedOf = (t: TableSpec, archive: Row[]): Row[] => archive.flatMap((r, i) => t.derive!.map(r, company, i));

beforeAll(() => {
  company = makeCompany(P);
  placed = placeStorylines(loadStorylines(SYNTH_STORYLINES_STACK, "stack"), company).placed;
  for (const t of TABLES) {
    if (t.derive !== undefined) continue;
    background.set(t.name, Array.from({ length: P.days }, (_, d) => noiseRows(t, d, company)).flat());
  }
  for (const t of TABLES) if (t.derive !== undefined) background.set(t.name, derivedOf(t, background.get(t.derive.from)!));
  for (const pl of placed) {
    const m = new Map<string, Row[]>();
    for (const [name, rows] of pl.rows) m.set(name, rows);
    for (const t of TABLES) if (t.derive !== undefined) { const d = derivedOf(t, pl.rows.get(t.derive.from) ?? []); if (d.length > 0) m.set(t.name, d); }
    storyRows.set(pl.storyline.id, m);
  }
});

const classOf = (ch: string): string => (/[0-9]/.test(ch) ? "digit" : /[a-z]/.test(ch) ? "lower" : /[A-Z]/.test(ch) ? "upper" : ch);
interface Profile { nulls: number; values: number; minLen: number; maxLen: number; chars: Set<string>; numbers: boolean; min: number; max: number }
function profile(rows: Row[], col: string): Profile {
  const p: Profile = { nulls: 0, values: 0, minLen: Infinity, maxLen: -Infinity, chars: new Set(), numbers: false, min: Infinity, max: -Infinity };
  for (const row of rows) {
    const v = row[col];
    if (v === null || v === undefined) { p.nulls++; continue; }
    p.values++;
    if (typeof v === "number") { p.numbers = true; p.min = Math.min(p.min, v); p.max = Math.max(p.max, v); continue; }
    p.minLen = Math.min(p.minLen, v.length);
    p.maxLen = Math.max(p.maxLen, v.length);
    for (const ch of v) p.chars.add(classOf(ch));
  }
  return p;
}

test("every stack storyline is placed at TINY, so each is held against the background", () => {
  expect(placed.length).toBe(11);
});

/** The storyline's plain-row tables, written by hand rather than by a renderer. */
const PLAIN = new Set(["honeypot_events", "itsm_change_request", "ocsf_vulnerability_finding", "safeline_attack_events", "waf_requests"]);
/** A change's number is pending in a source's rows until the build's numbering gives it (held in the built lake by triage.test.ts). */
const RENUMBERED: Readonly<Record<string, string>> = { itsm_change_request: "number" };
/**
 * A text column whose background values are nearly all distinct and hold no space is an identifier (a uid, a request id, a
 * hash, a time, a URI): its format is fixed by the source, so a storyline's must match. Free text (a description) is not one.
 */
const identifier = (rows: Row[], col: string): boolean => {
  const vs = rows.map((r) => r[col]).filter((v) => v !== null && v !== undefined);
  return vs.length >= 4 && new Set(vs).size >= 0.9 * vs.length && vs.every((v) => typeof v === "string" && !v.includes(" "));
};
/** A hand-written table's numbered column (SafeLine's event id): a storyline's number is one of the background's series. */
const numbered = (t: TableSpec, col: string): boolean => PLAIN.has(t.name) && /(^|_)id$/.test(col) && t.columns.find((c) => c.name === col)!.sql === "INTEGER";

test("no column's value shape separates a storyline's rows from the background rows of its table (an identifier's length, characters and series; a hand-written row's nulls)", () => {
  const tells: string[] = [];
  for (const [id, tables] of storyRows) {
    for (const [name, rows] of tables) {
      const t = TABLES.find((x) => x.name === name)!;
      const bg = background.get(name)!;
      if (bg.length === 0) { tells.push(`${id}: ${name} has no background row`); continue; }
      for (const c of t.columns) {
        if (RENDERED.has(c.name) || c.name === timeOf(t) || RENUMBERED[name] === c.name) continue;
        const b = profile(bg, c.name), s = profile(rows, c.name);
        if (PLAIN.has(name)) {
          if (s.values > 0 && b.values === 0) tells.push(`${id}: ${name}.${c.name} is set where the background is always null`);
          if (s.nulls > 0 && b.nulls === 0) tells.push(`${id}: ${name}.${c.name} is null where the background never is`);
        }
        if (s.values === 0 || b.values === 0) continue;
        if (numbered(t, c.name) && b.min < 10_000_000) {
          if (s.min < b.min || s.max > b.max) tells.push(`${id}: ${name}.${c.name} runs ${s.min}..${s.max}, outside the background's ${b.min}..${b.max}`);
          continue;
        }
        if (numbered(t, c.name)) {
          // SafeLine's event ids: a day's series (10,000,000 + day * 1000 + i) runs from i = 0 with no hole: every number below a storyline's on its
          // day is the background's or a storyline's, and its day is one the background numbers
          const seen = new Set([...bg, ...rows].map((r) => Number(r[c.name])));
          const days = new Set(bg.map((r) => Math.floor((Number(r[c.name]) - 10_000_000) / 1000)));
          for (const v of new Set(rows.map((r) => Number(r[c.name])))) {
            const day = Math.floor((v - 10_000_000) / 1000);
            const hole = Array.from({ length: v - (10_000_000 + day * 1000) }, (_, i) => 10_000_000 + day * 1000 + i).find((x) => !seen.has(x));
            if (!days.has(day) || hole !== undefined) tells.push(`${id}: ${name}.${c.name} ${v} is not the next of its day's series (${hole ?? "no such day"} is missing)`);
          }
          continue;
        }
        if (s.numbers || !identifier(bg, c.name)) continue;
        // a fixed-width identifier (a hex id, a uid, a GUID) keeps its width; a variable one only its characters
        if (b.minLen === b.maxLen && (s.minLen !== b.minLen || s.maxLen !== b.maxLen)) tells.push(`${id}: ${name}.${c.name} is ${s.minLen}..${s.maxLen} long, the background always ${b.minLen}`);
        const extra = [...s.chars].filter((ch) => !b.chars.has(ch));
        if (extra.length > 0) tells.push(`${id}: ${name}.${c.name} holds ${extra.join(" ")}, which no background value of it does`);
      }
    }
  }
  expect(tells).toEqual([]);
});

/** The share of rows whose time ends in .000Z, and whose seconds are :00, against the background's, a table at a time. */
test("a storyline's times carry milliseconds and seconds as the background's do: the share on a whole second or a whole minute is the background's", () => {
  const tells: string[] = [];
  const pooled = new Map<string, Row[]>();
  for (const tables of storyRows.values()) for (const [name, rows] of tables) pooled.set(name, [...(pooled.get(name) ?? []), ...rows]);
  for (const [name, rows] of pooled) {
    const t = TABLES.find((x) => x.name === name)!;
    const time = timeOf(t);
    const bg = background.get(name)!;
    const share = (xs: Row[], f: (s: string) => boolean): number => xs.filter((r) => f(String(r[time]))).length / xs.length;
    const checks: [string, (s: string) => boolean][] = [["a whole second", (s) => s.endsWith(".000Z")], ["a whole minute", (s) => s.slice(17, 23) === "00.000"], ["second :00", (s) => s.slice(17, 19) === "00"]];
    for (const [what, f] of checks) {
      const b = share(bg, f), s = share(rows, f);
      const slack = 0.05 + 3 * Math.sqrt((b * (1 - b)) / rows.length) + 1 / rows.length;
      if (Math.abs(s - b) > slack) tells.push(`${name}: ${(s * 100).toFixed(1)}% of ${rows.length} storyline rows on ${what}, the background ${(b * 100).toFixed(1)}%`);
    }
  }
  expect(tells).toEqual([]);
});

test("waf-burst's SafeLine event and its requests are shaped as the background's: an id of the day's series, 32-hex request ids, an end at its last request, varied URIs", () => {
  const rows = storyRows.get("waf-burst")!;
  const [event] = rows.get("safeline_attack_events")!;
  const requests = rows.get("waf_requests")!.filter((r) => r.event_id === event!.id);
  expect(requests.length).toBe(143);
  const day = Math.floor((Date.parse(String(event!.event_time)) - Date.parse(`${P.start}T00:00:00.000Z`)) / 86_400_000);
  const id = Number(event!.id);
  // the noise numbers a day's attack events 10,000,000 + day * 1000 + i
  expect(Math.floor((id - 10_000_000) / 1000)).toBe(day);
  const noiseIds = new Set(background.get("safeline_attack_events")!.map((r) => r.id));
  expect(noiseIds.has(id)).toBe(false);
  for (const r of requests) expect(String(r.request_id)).toMatch(/^[0-9a-f]{32}$/);
  expect(new Set(requests.map((r) => r.request_id)).size).toBe(requests.length);
  const last = Math.max(...requests.map((r) => Date.parse(String(r.event_time))));
  const first = Math.min(...requests.map((r) => Date.parse(String(r.event_time))));
  expect(Number(event!.start_at)).toBeLessThanOrEqual(Math.floor(first / 1000));
  expect(Number(event!.end_at)).toBe(Math.floor(last / 1000));
  expect(Number(event!.updated_at)).toBeGreaterThan(Number(event!.end_at));
  // the background closes an event 1 to 60 seconds after its end
  expect(Number(event!.updated_at) - Number(event!.end_at)).toBeLessThanOrEqual(60);
  // URIs: each is a path of the background's with a number, never a run 0, 1, 2, …
  const prefix = (u: string): string => u.replace(/\d+$/, "");
  // the background's paths (TINY's few requests do not show them all), and every one the background did write is among them
  const bgPrefixes = new Set(WAF_URIS);
  for (const r of background.get("waf_requests")!) expect(bgPrefixes.has(prefix(String(r.uri)))).toBe(true);
  for (const r of requests) expect({ uri: r.uri, known: bgPrefixes.has(prefix(String(r.uri))) }).toEqual({ uri: r.uri, known: true });
  const numbers = requests.filter((r) => r.action === "deny").map((r) => Number(/(\d+)$/.exec(String(r.uri))?.[1] ?? -1));
  const steps = numbers.slice(1).filter((n, i) => n === numbers[i]! + 1).length;
  expect(steps).toBeLessThan(numbers.length / 10);
});
