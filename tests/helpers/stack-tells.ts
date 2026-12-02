// SPDX-License-Identifier: Apache-2.0
// The detector of the stack hardening sweep (hardening phase 1): a pure function of a BUILT stack lake (and its truth folder, read only to label the queue items'
// storylines). Rows are labelled by matching the lake's rows against the storylines' placed rows (the build's own placement, replayed from the lake's recorded
// params), so the sweep works on whatever bytes the build wrote, default or hardened. No query over the lake may separate a storyline's rows from the background's
// except the INTENDED_SIGNALS; the classes of tell it looks for are:
//   value (literals and enumerated values, also inside the JSON cells), rule (rule ids, descriptions, titles), time (time of day, minute, second, ms, weekend, ingest lag),
//   lag (gaps between a host's consecutive rows), cadence (fixed intervals, exact repeated sizes), count (rows per actor), fanout (distinct partners per actor),
//   size (log2 of a measure), id (numbered ids: a contiguous block, out of time order), queue (an alert group's size and shape), join (cross-table relations).
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeCompany } from "../../src/synth/company";
import type { SynthParams } from "../../src/synth/params";
import { SYNTH_STORYLINES_STACK, SYNTH_STORYLINES_STACK_EFFECTS } from "../../src/synth/paths";
import { loadStorylines, placeStorylines } from "../../src/synth/storyline";
import { tablesOf, type Row } from "../../src/synth/tables";
import { INTENDED_SIGNALS } from "./stack-intended";

export const FLOOR_ROWS = 3;
export const FLOOR_SHARE = 0.01;
export const floorOk = (n: number, total: number): boolean => n >= FLOOR_ROWS || (n >= 1 && n >= FLOOR_SHARE * total);

export type Cls = "value" | "rule" | "time" | "lag" | "cadence" | "count" | "fanout" | "size" | "id" | "queue" | "join";
export interface Tell { storyline: string; cls: Cls; key: string; detail: string }
export interface Lab { r: Row; sid: string | null; cells?: Map<string, string | number> }
export interface QueueItem { item: string; first: string; last: string; entity: { type: string; value: string }; alerts: string[]; rules: string[]; disposition: string; storyline: string | null; lines: string[] }
export interface Labeled { tables: Map<string, Lab[]>; queue: QueueItem[]; storylines: string[]; placedRows: number; foundRows: number }

const VOLATILE = new Set(["id", "number", "ingested_at"]);
const sig = (r: Row): string => JSON.stringify(Object.entries(r).filter(([k]) => !VOLATILE.has(k)).sort());

/** Reads a built stack lake and labels each row with the storyline that placed it (null for the background). */
/** `only` names the tables to read (a lake too large for the whole sweep: the queue and id classes need a handful of them); every other table is left out of the labelled lake. */
export function labelLake(dir: string, only?: readonly string[]): Labeled {
  const db = new Database(join(dir, "lake.sqlite"), { readonly: true });
  try {
    const params = JSON.parse((db.query("SELECT value FROM _lake_meta WHERE key = 'params'").get() as { value: string }).value) as SynthParams;
    const company = makeCompany(params);
    // an effects build also places the effects folder's storylines (slice 25), parsed with their beats
    const effects = params.effects === true;
    const stories = loadStorylines(SYNTH_STORYLINES_STACK, "stack", false, false, false, effects);
    if (effects) stories.push(...loadStorylines(SYNTH_STORYLINES_STACK_EFFECTS, "stack", false, false, false, true));
    const placed = placeStorylines(stories, company).placed;
    const tables = new Map<string, Lab[]>();
    let want = 0, found = 0;
    for (const t of tablesOf("stack")) {
      if (only !== undefined && !only.includes(t.name)) continue;
      const lake = db.query(`SELECT * FROM "${t.name}" ORDER BY rowid`).all() as Row[];
      const labs: Lab[] = lake.map((r) => ({ r, sid: null }));
      const bag = new Map<string, Lab[]>();
      for (const l of labs) { const k = sig(l.r); const a = bag.get(k); if (a === undefined) bag.set(k, [l]); else a.push(l); }
      for (const p of placed) {
        const rows = t.derive === undefined ? (p.rows.get(t.name) ?? []) : (p.rows.get(t.derive.from) ?? []).flatMap((r, i) => t.derive!.map(r, company, i));
        for (const r of rows) {
          want++;
          const a = bag.get(sig(r));
          const l = a?.find((x) => x.sid === null);
          if (l !== undefined) { l.sid = p.storyline.id; found++; }
        }
      }
      tables.set(t.name, labs);
    }
    const queue = (JSON.parse(readFileSync(join(dir, "truth", "triage", "queue.json"), "utf8")) as { items: QueueItem[] }).items;
    return { tables, queue, storylines: placed.map((p) => p.storyline.id).sort(), placedRows: want, foundRows: found };
  } finally { db.close(); }
}

// ---- cells: every column, the JSON cells flattened to their leaves
const JSON_CELLS = new Set(["data_json", "unmapped_json"]);
const RENDERED = new Set(["full_log", "ocsf_json", "raw"]);
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;
const flat = (o: unknown, p: string, out: Map<string, string | number>): void => {
  if (o === null || o === undefined) return;
  if (Array.isArray(o)) { for (const x of o) flat(x, p, out); return; }
  if (typeof o === "object") { for (const [k, v] of Object.entries(o)) flat(v, p === "" ? k : `${p}.${k}`, out); return; }
  if (typeof o === "string" || typeof o === "number") out.set(p, o);
  else out.set(p, String(o));
};
export function cellsOf(table: string, l: Lab): Map<string, string | number> {
  if (l.cells !== undefined) return l.cells;
  const m = new Map<string, string | number>();
  for (const [k, v] of Object.entries(l.r)) {
    if (v === null || v === undefined || RENDERED.has(k)) continue;
    if (JSON_CELLS.has(k)) { try { flat(JSON.parse(String(v)), k, m); } catch { /* not JSON */ } continue; }
    m.set(k, v as string | number);
  }
  void table;
  l.cells = m;
  return m;
}

const ID_NAME = /(^|[._])(id|uid|pid|ppid|ses|session|guid|record_?id|eventrecordid|processid|processguid|parentprocessid|parentprocessguid|logonid|targetlogonid|subjectlogonid|logonguid|threadid|tx_id|flow_id|community_id|metadata_uid|connection_uid|finding_uid|request_id|number|event_id|sid|targetusersid|subjectusersid|providerguid)$/i;
const ACTOR_NAME = /(^|[._])(agent_name|src_endpoint_ip|dst_endpoint_ip|src_ip|dest_ip|client_ip|ip|user_name|query_hostname|file_hash_sha256|requested_by|cmdb_ci|http_request_host|host|cred_username|rule_id|image|exe|srcuser|dstuser|hashes|targetfilename|srcip|dstip|remote_ip|command|query|computer|user)$/i;
const TOKEN = /[A-Za-z][A-Za-z0-9_-]{3,}/g;

interface Col { key: string; table: string; name: string; kind: "time" | "id" | "num" | "text" }
const median = (a: number[]): number => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? 0; };
const log2b = (n: number): string => `2^${n <= 0 ? "0" : Math.floor(Math.log2(n))}`;
const countB = (n: number): string => (n <= 3 ? String(n) : n <= 6 ? "4-6" : n <= 12 ? "7-12" : n <= 25 ? "13-25" : n <= 50 ? "26-50" : n <= 100 ? "51-100" : "100+");
const isInternal = (ip: string): boolean => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(ip);

/**
 * A storyline's actor (rows per actor, partners per actor) is one of the population, though no peer shares its bucket, when it is not the largest of its peers: at
 * least one background actor has as many rows or partners (three or more peers; the storyline is then not the maximum). An actor with fewer rows or partners than its
 * peers is not conspicuous (a count cannot go below one): the one-sided test is the "the storyline's host has the most rows" an analyst sorts for. Fewer than three
 * peers: the bucket rule alone. The generator aims lower than this (between the median and the 95th percentile); the detector flags only the extreme.
 */
interface Kinded { cls: Cls; story: Map<string, Set<string>>; bg: Map<string, number>; bgTotal: number; bgRaw: number[]; loneRaw: number[]; storyRaw: Map<string, Map<string, number>> }
/** An actor the storyline lifts over the largest background-only actor by at most this factor is not separated by it (a bucket's edge). */
export const TOP_SLACK = 1.25;
class Tally {
  readonly kinds = new Map<string, Kinded>();
  /** `raw` is the actor's unbucketed count or fan-out (count and fanout classes): a storyline's actor inside the peers' central range is no tell even where its bucket has no peer. */
  add(cls: Cls, kind: string, value: string, sids: Iterable<string | null>, raw?: number, lone?: number): void {
    let k = this.kinds.get(kind);
    if (k === undefined) { k = { cls, story: new Map(), bg: new Map(), bgTotal: 0, bgRaw: [], loneRaw: [], storyRaw: new Map() }; this.kinds.set(kind, k); }
    // `lone` is the actor's count without the storyline's rows: every actor, the storyline's included, is one of the background's peers at that size
    if (raw !== undefined) k.loneRaw.push(lone ?? raw);
    const ids = [...sids].filter((x): x is string => x !== null);
    if (ids.length === 0) { k.bg.set(value, (k.bg.get(value) ?? 0) + 1); k.bgTotal++; if (raw !== undefined) k.bgRaw.push(raw); return; }
    let s = k.story.get(value);
    if (s === undefined) { s = new Set(); k.story.set(value, s); }
    for (const id of ids) {
      s.add(id);
      if (raw !== undefined) { const m = k.storyRaw.get(value) ?? new Map<string, number>(); m.set(id, Math.max(m.get(id) ?? 0, raw)); k.storyRaw.set(value, m); }
    }
  }
  tells(): Tell[] {
    const out: Tell[] = [];
    for (const [kind, k] of this.kinds) {
      const peers = [...k.bgRaw].sort((a, b) => a - b);
      const at = (q: number): number => peers[Math.floor(q * (peers.length - 1))]!;
      for (const [value, ids] of k.story) {
        // a measure in log2 buckets (a gap, a size, a span) is judged with the buckets either side of it: a gap of 60 s against background gaps of 70 s is a bucket's edge, not a separation
        const m = /^2\^(\d+)$/.exec(value);
        const n = m === null ? k.bg.get(value) ?? 0 : [-1, 0, 1].reduce((a, d) => a + (k.bg.get(`2^${Number(m[1]) + d}`) ?? 0), 0);
        if (floorOk(n, k.bgTotal)) continue;
        const key = `${kind}|${value}`;
        for (const id of ids) {
          if (INTENDED_SIGNALS.some((s) => s.storylines.includes(id) && key.startsWith(s.feature))) continue;
          const raw = k.storyRaw.get(value)?.get(id);
          if (raw !== undefined && peers.length >= 3 && raw <= peers[peers.length - 1]!) continue;
          // an actor that is already the largest (or within a quarter of it) without the storyline is where it is for its own reasons: the storyline's rows lift it over the
          // largest background-only actor by no more than a quarter, a bucket's edge (100 rows against 101) and not a separation
          if (raw !== undefined && k.loneRaw.length >= 3 && raw <= TOP_SLACK * Math.max(...k.loneRaw)) continue;
          out.push({ storyline: id, cls: k.cls, key, detail: `${n} of ${k.bgTotal} background${raw === undefined ? "" : `; ${raw} against peers ${peers.length > 0 ? `${at(0.05)}..${at(0.5)}..${at(0.95)}` : "none"}`}` });
        }
      }
    }
    return out;
  }
}

const tsOf = (v: unknown): number | null => (typeof v === "string" && ISO.test(v) ? Date.parse(v) : null);
const winTs = (v: unknown): number | null => (typeof v === "string" && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?$/.test(v) ? Date.parse(`${v.replace(" ", "T")}Z`) : typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+\+0000$/.test(v) ? Date.parse(v.replace("+0000", "Z")) : null);

/** Sorted-times index: has(key, from, to) tells whether a time of `key` lies in [from, to]. */
class TimeIndex {
  private m = new Map<string, number[]>();
  add(key: string, t: number): void { const a = this.m.get(key); if (a === undefined) this.m.set(key, [t]); else a.push(t); }
  seal(): this { for (const a of this.m.values()) a.sort((x, y) => x - y); return this; }
  has(key: string, from: number, to: number): boolean {
    const a = this.m.get(key);
    if (a === undefined) return false;
    let lo = 0, hi = a.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid]! < from) lo = mid + 1; else hi = mid; }
    return lo < a.length && a[lo]! <= to;
  }
}

export interface SweepOptions { only?: Cls[] }

/** The whole sweep over a labelled lake: every tell of every storyline, minus the INTENDED_SIGNALS. */
export function sweep(L: Labeled, opts: SweepOptions = {}): Tell[] {
  const want = (c: Cls): boolean => opts.only === undefined || opts.only.includes(c);
  const T = new Tally();
  const extra: Tell[] = [];
  const cols = new Map<string, Col>();

  // ---- column classification from the background's rows
  for (const [table, labs] of L.tables) {
    const bgRows = labs.filter((l) => l.sid === null);
    const names = new Set<string>();
    for (const l of labs) for (const k of cellsOf(table, l).keys()) names.add(k);
    for (const name of names) {
      const vals: (string | number)[] = [];
      for (const l of bgRows) { const v = cellsOf(table, l).get(name); if (v !== undefined) vals.push(v); }
      const probe = vals.length > 0 ? vals : labs.map((l) => cellsOf(table, l).get(name)).filter((v): v is string | number => v !== undefined);
      const sample = probe[0];
      const isTime = probe.length > 0 && probe.slice(0, 20).every((v) => tsOf(v) !== null || winTs(v) !== null);
      const kind: Col["kind"] = isTime ? "time" : ID_NAME.test(name) ? "id" : probe.slice(0, 50).every((v) => typeof v === "number" || /^-?\d+(\.\d+)?$/.test(String(v))) ? "num" : "text";
      void sample;
      cols.set(`${table}.${name}`, { key: `${table}.${name}`, table, name, kind });
    }
  }

  // ---- value / rule / size / nullness over every column
  for (const [table, labs] of L.tables) {
    const bgN = labs.filter((l) => l.sid === null).length;
    const byCol = new Map<string, { l: Lab; v: string | number }[]>();
    for (const l of labs) for (const [name, v] of cellsOf(table, l)) {
      let a = byCol.get(name);
      if (a === undefined) { a = []; byCol.set(name, a); }
      a.push({ l, v });
    }
    for (const [name, cells] of byCol) {
      const c = cols.get(`${table}.${name}`)!;
      const colKey = `${table}.${name}`;
      // nullness: a column a storyline leaves empty (or fills) where the background does not
      if (!JSON_CELLS.has(name) && c.kind !== "id" && want("value")) {
        const has = new Set(cells.map((x) => x.l));
        for (const l of labs) T.add("value", `null:${colKey}`, has.has(l) ? "set" : "null", [l.sid]);
      }
      if (c.kind === "id" || c.kind === "time") continue;
      const bg = cells.filter((x) => x.l.sid === null);
      const distinct = new Set(bg.map((x) => String(x.v)));
      const highCard = bg.length >= 30 && distinct.size > 0.8 * bg.length;
      const isRule = /(^|\.)(rule_id|rule_description|finding_title|finding_desc|rule_level|alert_signature|attack_type|risk_level|nvt_name|ruleName)$/i.test(name);
      const cls: Cls = isRule ? "rule" : "value";
      // a number whose background values are nearly all distinct is a measure (a size, an epoch second, an ephemeral port), however few background rows there are
      if (c.kind === "num" && (distinct.size > 60 || (bg.length >= 8 && distinct.size > 0.8 * bg.length))) {
        if (!want("size")) continue;
        for (const { l, v } of cells) T.add("size", `size:${colKey}`, log2b(Number(v)), [l.sid]);
        continue;
      }
      if (c.kind === "text" && highCard) {
        // identifier-like text: a storyline's repeated literal, and the words it uses, must be the background's
        if (!want(cls)) continue;
        const tokens = new Map<string, number>();
        for (const { l, v } of bg) for (const t of new Set(String(v).match(TOKEN) ?? [])) tokens.set(t, (tokens.get(t) ?? 0) + 1);
        const seen = new Map<string, Set<string>>();
        for (const { l, v } of cells) if (l.sid !== null) for (const t of new Set(String(v).match(TOKEN) ?? [])) { if (/^[0-9a-f]{12,}$/i.test(t)) continue; (seen.get(t) ?? seen.set(t, new Set()).get(t)!).add(l.sid); }
        for (const [t, ids] of seen) T.add(cls, `token:${colKey}`, t, [...ids]);
        for (const [t, n] of tokens) { for (let i = 0; i < n; i++) T.add(cls, `token:${colKey}`, t, []); }
        continue;
      }
      if (!want(cls)) continue;
      for (const { l, v } of cells) T.add(cls, `value:${colKey}`, String(v), [l.sid]);
    }
    void bgN;
  }

  // ---- time: parts of a time, ingest lag
  if (want("time")) for (const [table, labs] of L.tables) {
    const timeCols = [...cols.values()].filter((c) => c.table === table && c.kind === "time");
    for (const c of timeCols) for (const l of labs) {
      const raw = cellsOf(table, l).get(c.name);
      if (raw === undefined) continue;
      const ms = tsOf(raw) ?? winTs(raw);
      if (ms === null) continue;
      const d = new Date(ms), kind = `time:${c.key}`;
      T.add("time", kind, `tod3=${Math.floor(d.getUTCHours() / 3)}`, [l.sid]);
      T.add("time", kind, `weekend=${d.getUTCDay() === 0 || d.getUTCDay() === 6}`, [l.sid]);
      T.add("time", kind, `min0=${d.getUTCMinutes() === 0}`, [l.sid]);
      T.add("time", kind, `sec0=${d.getUTCSeconds() === 0}`, [l.sid]);
      T.add("time", kind, `min15=${Math.floor(d.getUTCMinutes() / 15)}`, [l.sid]);
      T.add("time", kind, `sec15=${Math.floor(d.getUTCSeconds() / 15)}`, [l.sid]);
      T.add("time", kind, `ms0=${d.getUTCMilliseconds() === 0}`, [l.sid]);
      T.add("time", kind, `ms100=${Math.floor(d.getUTCMilliseconds() / 100)}`, [l.sid]);
    }
    const ing = timeCols.find((c) => c.name === "ingested_at");
    const main = timeCols.find((c) => c.name !== "ingested_at" && !/start|end|_time$/.test(c.name) && c.name !== "time" ? true : c.name === "time" || c.name === "event_time" || c.name === "event_timestamp");
    if (ing !== undefined && main !== undefined) for (const l of labs) {
      const a = tsOf(l.r[main.name]), b = tsOf(l.r[ing.name]);
      if (a !== null && b !== null) T.add("time", `time:ingest-lag:${table}`, log2b((b - a) / 1000), [l.sid]);
    }
  }

  // ---- actor columns: count, fan-out, lag, cadence
  const actorCols = (table: string): Col[] => [...cols.values()].filter((c) => c.table === table && c.kind !== "time" && c.kind !== "id" && ACTOR_NAME.test(c.name)).slice(0, 8);
  const mainTime = (table: string): string | null => {
    const c = tablesOf("stack").find((t) => t.name === table)?.time;
    return c === undefined ? null : c;
  };
  for (const [table, labs] of L.tables) {
    const ac = actorCols(table);
    const tcol = mainTime(table);
    for (const a of ac) {
      const groups = new Map<string, Lab[]>();
      for (const l of labs) { const v = cellsOf(table, l).get(a.name); if (v !== undefined) { const k = String(v); const g = groups.get(k); if (g === undefined) groups.set(k, [l]); else g.push(l); } }
      // a column with fewer actors than a floor-sized peer set (a resolver, the WAF, the honeypot, one sensor) is a service endpoint, not a population: its count and fan-out are not judged
      const population = groups.size > FLOOR_ROWS;
      // an actor the storyline does not move out of its bucket (a value the background writes by the hundred, a sudo target such as root, a gateway) is the background's own: it would be where it is without the storyline
      const lone = (g: Lab[]): Lab[] => g.filter((l) => l.sid === null);
      if (want("count") && population) for (const g of groups.values()) T.add("count", `count:${a.key}`, countB(g.length), countB(g.length) === countB(lone(g).length) ? [] : g.map((l) => l.sid), g.length, lone(g).length);
      if (want("fanout") && population) for (const b of ac) {
        if (b === a) continue;
        // judged among the actors that write the partner column at all (a column only one host's rows have is that host's, not an attribute of the population)
        const wrote = [...groups.values()].map((g) => ({ g, partners: new Set(g.flatMap((l) => { const v = cellsOf(table, l).get(b.name); return v === undefined ? [] : [String(v)]; })) })).filter((x) => x.partners.size > 0);
        if (wrote.length <= FLOOR_ROWS) continue;
        for (const { g, partners } of wrote) {
          const without = new Set(lone(g).flatMap((l) => { const v = cellsOf(table, l).get(b.name); return v === undefined ? [] : [String(v)]; }));
          T.add("fanout", `fanout:${a.key}->${b.name}`, countB(partners.size), countB(partners.size) === countB(without.size) ? [] : g.map((l) => l.sid), partners.size, without.size);
        }
      }
      if (tcol === null || !(want("lag") || want("cadence"))) continue;
      // lag and cadence per actor: the gaps between its consecutive rows
      for (const [k, g] of groups) {
        if (g.length < 2) continue;
        const rows = g.map((l) => ({ t: tsOf(l.r[tcol]) ?? 0, sid: l.sid })).sort((x, y) => x.t - y.t);
        const gaps = rows.slice(1).map((r, i) => ({ gap: r.t - rows[i]!.t, sids: [r.sid, rows[i]!.sid] }));
        if (want("lag")) for (const x of gaps) if (x.sids[0] === x.sids[1]) T.add("lag", `lag:${a.key}`, log2b(x.gap / 1000), [x.sids[0]!]);
        if (want("cadence")) {
          // a run of at least three gaps (within 1% or 2 s of each other) inside one storyline's rows of the actor, or inside the background's
          let run = 0;
          const hits = new Set<string | null>();
          for (let i = 1; i < gaps.length; i++) {
            const g0 = gaps[i - 1]!, g1 = gaps[i]!;
            const same = g0.sids[0] === g1.sids[0] && g0.sids[1] === g1.sids[1] && g0.sids[0] === g0.sids[1];
            if (same && g0.gap > 0 && Math.abs(g1.gap - g0.gap) <= Math.max(2000, 0.01 * g0.gap)) { run++; if (run >= 2) hits.add(g0.sids[0]!); } else run = 0;
          }
          for (const h of hits) T.add("cadence", `cadence:regular-run|${a.key}`, "yes", [h]);
          void k;
        }
      }
    }
    // exact repeated sizes: one numeric value a storyline writes three or more times in a high-cardinality numeric column
    if (want("cadence")) for (const c of [...cols.values()].filter((x) => x.table === table && x.kind === "num")) {
      const bgV = new Map<string, number>(), stV = new Map<string, Map<string, number>>();
      let bgDistinct = new Set<string>();
      for (const l of labs) {
        const v = cellsOf(table, l).get(c.name);
        if (v === undefined) continue;
        if (l.sid === null) { bgV.set(String(v), (bgV.get(String(v)) ?? 0) + 1); bgDistinct.add(String(v)); }
      }
      if (bgDistinct.size <= 60) continue;
      for (const l of labs) {
        const v = cellsOf(table, l).get(c.name);
        if (v === undefined || l.sid === null || Number(v) === 0) continue;
        const m = stV.get(l.sid) ?? new Map<string, number>(); m.set(String(v), (m.get(String(v)) ?? 0) + 1); stV.set(l.sid, m);
      }
      for (const [sid, m] of stV) for (const [v, n] of m) if (n >= 3 && (bgV.get(v) ?? 0) < FLOOR_ROWS) extra.push({ storyline: sid, cls: "cadence", key: `cadence:exact-size|${c.key}=${v}`, detail: `${n} storyline rows, ${bgV.get(v) ?? 0} background` });
    }
  }

  // ---- ids: numbered ids over background and storyline rows
  if (want("id")) {
    // an alert's id is its own second and its place in the day (`secs.index`): ordered by the whole id, not the index alone (the index starts over every day)
    const seqOf = (table: string, v: unknown): number | null => {
      const s = String(v);
      if (table === "wazuh_alerts") { const n = Number(s); return Number.isFinite(n) ? n : null; }
      const m = /(\d+)$/.exec(s);
      return m === null ? null : Number(m[1]);
    };
    const idCols: [string, string, string][] = [["wazuh_alerts", "id", "timestamp"], ["safeline_attack_events", "id", "event_time"], ["waf_requests", "event_id", "event_time"], ["itsm_change_request", "number", "opened_at"]];
    for (const [table, col, tcol] of idCols) {
      const labs = (L.tables.get(table) ?? []).map((l) => ({ l, id: seqOf(table, l.r[col]), t: tsOf(l.r[tcol]) ?? 0 })).filter((x) => x.id !== null) as { l: Lab; id: number; t: number }[];
      // waf rows share an event id: one id a request group, so judge the distinct ids
      const byId = new Map<number, { sids: Set<string | null>; t: number }>();
      for (const x of labs) { const e = byId.get(x.id) ?? { sids: new Set<string | null>(), t: x.t }; e.sids.add(x.l.sid); e.t = Math.min(e.t, x.t); byId.set(x.id, e); }
      const ids = [...byId].map(([id, e]) => ({ id, t: e.t, sid: [...e.sids].find((s) => s !== null) ?? null })).sort((a, b) => a.id - b.id);
      // (1) contiguity: a storyline whose ids sit next to each other in the sequence. An id that is its row's time (an alert's) sits next to its neighbours in time by construction: not judged
      if (table !== "wazuh_alerts") {
        const per = new Map<string, { n: number; adj: number }>();
        ids.forEach((x, i) => { if (x.sid === null) return; const p = per.get(x.sid) ?? { n: 0, adj: 0 }; p.n++; if (ids[i - 1]?.sid === x.sid || ids[i + 1]?.sid === x.sid) p.adj++; per.set(x.sid, p); });
        for (const [sid, p] of per) if (p.n >= 3 && p.adj / p.n >= 0.8) extra.push({ storyline: sid, cls: "id", key: `id:contiguous-block|${table}.${col}`, detail: `${p.adj} of ${p.n} ids next to each other` });
      }
      // (2) time order: an id lies between the ids of the rows around it in time. Every row is judged the same way, the background's too, by the BACKGROUND rows before and after it
      // (never itself): a numbering that is not in time order within a day (SafeLine's, by the order the day's events were drawn) is out of order for the background as well
      const bg = ids.filter((x) => x.sid === null).sort((a, b) => a.t - b.t);
      if (bg.length >= 10) {
        const between = (x: { id: number; t: number; sid: string | null }): boolean => {
          let lo = 0; while (lo < bg.length && bg[lo]!.t < x.t) lo++;
          let hi = lo;
          if (x.sid === null) while (hi < bg.length && bg[hi]!.id === x.id) hi++;
          const a = bg[lo - 1], b = bg[hi];
          if (a === undefined || b === undefined) return true;
          return x.id >= Math.min(a.id, b.id) && x.id <= Math.max(a.id, b.id);
        };
        for (const x of ids) T.add("id", `id:in-time-order|${table}.${col}`, String(between(x)), [x.sid]);
      }
    }
  }

  // ---- queue items: what an analyst can compute from the lake (the alerts, the entity, the rules, the times, a covering change). An item's disposition, storyline and
  // lines are the TRUTH's (the answer and the generator's provenance, never public): they are not features of the item and are not compared (a storyline's item is the
  // one that escalates, by the answers staying the same, R4; its `lines` are empty by construction).
  if (want("queue")) {
    const windows = new Map<string, [number, number][]>();
    for (const l of L.tables.get("itsm_change_request") ?? []) if (l.r.approval === "approved") { const k = String(l.r.cmdb_ci); const w = windows.get(k) ?? []; w.push([tsOf(l.r.start_date) ?? 0, tsOf(l.r.end_date) ?? 0]); windows.set(k, w); }
    const items = new Map<string, number>();
    for (const it of L.queue) items.set(`${it.entity.type}:${it.entity.value}`, (items.get(`${it.entity.type}:${it.entity.value}`) ?? 0) + 1);
    for (const it of L.queue) {
      const sid = it.storyline === null ? null : it.storyline;
      const span = (Date.parse(it.last) - Date.parse(it.first)) / 1000;
      T.add("queue", "queue:alerts", countB(it.alerts.length), [sid]);
      T.add("queue", "queue:span", log2b(span), [sid]);
      T.add("queue", "queue:rules", String(it.rules.length), [sid]);
      T.add("queue", "queue:entity", it.entity.type, [sid]);
      for (const r of it.rules) T.add("queue", "queue:rule", r, [sid]);
      const d = new Date(it.first);
      T.add("queue", "queue:tod3", String(Math.floor(d.getUTCHours() / 3)), [sid]);
      const at = d.getTime();
      T.add("queue", "queue:covered", String(it.entity.type === "host" && (windows.get(it.entity.value) ?? []).some(([a, b]) => at >= a && at <= b)), [sid]);
      // an entity's items: a storyline's host with many more items than the others is a tell (its share is judged as a count)
      T.add("queue", "queue:entity-items", countB(items.get(`${it.entity.type}:${it.entity.value}`)!), [sid]);
    }
  }

  // ---- joins
  if (want("join")) joinTells(L, T);

  return [...T.tells(), ...extra].sort((a, b) => (a.storyline + a.cls + a.key < b.storyline + b.cls + b.key ? -1 : 1));
}

// ---- cross-table relations. Each: a left row, a partner within a window; tallied by the left row's label (true / false).
export const JOINS = [
  "dns->conn", "conn->dns", "exec->conn", "conn->exec", "exec->change", "change->exec", "alert->change", "authfail->success", "success<-authfail",
  "honeypot->safeline", "safeline->honeypot", "safeline->waf", "waf->safeline", "safeline->http", "vuln->file", "file->exec", "login->exec", "alert->conn",
] as const;
function joinTells(L: Labeled, T: Tally): void {
  const rows = (t: string): Lab[] => L.tables.get(t) ?? [];
  const MIN = 60_000;
  const ev = rows("wazuh_events");
  const exec = ev.filter((l) => {
    const c = cellsOf("wazuh_events", l);
    return c.has("data_json.audit.execve.a0") || (c.get("data_json.win.system.eventID") === "1");
  });
  const execIdx = new TimeIndex(); for (const l of exec) execIdx.add(String(l.r.agent_ip), tsOf(l.r.event_timestamp) ?? 0); execIdx.seal();
  const execByName = new TimeIndex(); for (const l of exec) execByName.add(String(l.r.agent_name), tsOf(l.r.event_timestamp) ?? 0); execByName.seal();
  const conn = rows("ocsf_network_activity");
  const connIdx = new TimeIndex(); for (const l of conn) connIdx.add(String(l.r.src_endpoint_ip), tsOf(l.r.time) ?? 0); connIdx.seal();
  const dns = rows("ocsf_dns_activity");
  const dnsIdx = new TimeIndex(); for (const l of dns) dnsIdx.add(String(l.r.src_endpoint_ip), tsOf(l.r.time) ?? 0); dnsIdx.seal();
  const chg = rows("itsm_change_request");
  // change windows by host
  const windows = new Map<string, [number, number][]>();
  for (const l of chg) { const k = String(l.r.cmdb_ci); const w = windows.get(k) ?? []; w.push([tsOf(l.r.start_date) ?? 0, tsOf(l.r.end_date) ?? 0]); windows.set(k, w); }
  const covered = (host: string, t: number): boolean => (windows.get(host) ?? []).some(([a, b]) => t >= a && t <= b);
  const add = (name: string, l: Lab, v: boolean): void => T.add("join", `join:${name}`, String(v), [l.sid]);
  for (const l of dns) { const t = tsOf(l.r.time) ?? 0; add("dns->conn", l, connIdx.has(String(l.r.src_endpoint_ip), t, t + 2 * MIN)); }
  for (const l of conn) { const d = String(l.r.dst_endpoint_ip); if (isInternal(d)) continue; const t = tsOf(l.r.time) ?? 0; add("conn->dns", l, dnsIdx.has(String(l.r.src_endpoint_ip), t - 2 * MIN, t)); add("conn->exec", l, execIdx.has(String(l.r.src_endpoint_ip), t - 5 * MIN, t)); }
  for (const l of exec) {
    const t = tsOf(l.r.event_timestamp) ?? 0;
    add("exec->conn", l, connIdx.has(String(l.r.agent_ip), t, t + 5 * MIN));
    add("exec->change", l, covered(String(l.r.agent_name), t));
  }
  for (const l of chg) { const a = tsOf(l.r.start_date) ?? 0, b = tsOf(l.r.end_date) ?? 0; add("change->exec", l, execByName.has(String(l.r.cmdb_ci), a, b)); }
  for (const l of rows("wazuh_alerts")) if (Number(l.r.rule_level) >= 8) { const t = tsOf(l.r.timestamp) ?? 0; add("alert->change", l, covered(String(l.r.agent_name), t)); add("alert->conn", l, connIdx.has(String(l.r.agent_ip), t, t + MIN)); }
  const auth = rows("ocsf_authentication");
  const okIdx = new TimeIndex(), failIdx = new TimeIndex();
  for (const l of auth) (l.r.status === "Success" ? okIdx : failIdx).add(`${l.r.src_endpoint_ip}|${l.r.agent_name}`, tsOf(l.r.time) ?? 0);
  okIdx.seal(); failIdx.seal();
  for (const l of auth) {
    const t = tsOf(l.r.time) ?? 0, k = `${l.r.src_endpoint_ip}|${l.r.agent_name}`;
    if (l.r.status !== "Success") add("authfail->success", l, okIdx.has(k, t, t + 10 * MIN));
    else { add("success<-authfail", l, failIdx.has(k, t - 10 * MIN, t)); add("login->exec", l, execIdx.has(String(l.r.agent_ip), t, t + 5 * MIN)); }
  }
  const sl = rows("safeline_attack_events"), hp = rows("honeypot_events"), waf = rows("waf_requests"), http = rows("ocsf_http_activity");
  const slIdx = new TimeIndex(); for (const l of sl) slIdx.add(String(l.r.ip), tsOf(l.r.event_time) ?? 0); slIdx.seal();
  const hpIdx = new TimeIndex(); for (const l of hp) hpIdx.add(String(l.r.src_ip), tsOf(l.r.event_time) ?? 0); hpIdx.seal();
  const httpIdx = new TimeIndex(); for (const l of http) httpIdx.add(String(l.r.src_endpoint_ip), tsOf(l.r.time) ?? 0); httpIdx.seal();
  const wafEvents = new Set(waf.map((l) => String(l.r.event_id))), slIds = new Set(sl.map((l) => String(l.r.id)));
  for (const l of hp) { const t = tsOf(l.r.event_time) ?? 0; add("honeypot->safeline", l, slIdx.has(String(l.r.src_ip), t - 10 * MIN, t + 10 * MIN)); }
  for (const l of sl) { const t = tsOf(l.r.event_time) ?? 0; add("safeline->honeypot", l, hpIdx.has(String(l.r.ip), t - 10 * MIN, t + 10 * MIN)); add("safeline->waf", l, wafEvents.has(String(l.r.id))); add("safeline->http", l, httpIdx.has(String(l.r.ip), t, t + 30 * MIN)); }
  for (const l of waf) add("waf->safeline", l, slIds.has(String(l.r.event_id)));
  const vulnHosts = rows("ocsf_vulnerability_finding");
  const fileIdx = new TimeIndex(); for (const l of rows("ocsf_file_activity")) fileIdx.add(String(l.r.agent_name), tsOf(l.r.time) ?? 0); fileIdx.seal();
  for (const l of vulnHosts) { const t = tsOf(l.r.time) ?? 0; add("vuln->file", l, fileIdx.has(String(l.r.resource_name), t, t + 2 * 86_400_000)); }
  for (const l of rows("ocsf_file_activity")) { const t = tsOf(l.r.time) ?? 0; add("file->exec", l, execByName.has(String(l.r.agent_name), t, t + 5 * MIN)); }
}

/**
 * The classes that are statistics of a sample, not structure: a count, a fan-out, a time bucket, a lag, a cadence, a size, a queue item's shape. On any one seed a
 * storyline's actor, hour or gap can land in a bucket the background happens to leave with two rows where the floor wants three (a draw, not a tell). A value, a
 * rule, an id or a join is structure: a literal the background never writes, an id out of the sequence, a relation only the storyline has.
 */
export const STATISTICAL: readonly Cls[] = ["count", "fanout", "time", "lag", "cadence", "size", "queue"];

/**
 * The tolerance over several seeds. A structural tell (value, rule, id, join) counts on any seed. A statistical tell counts only when the same tell (storyline,
 * class, key) is present on at least `minSeeds` of the seeds: a draw that lands in a thin bucket on one seed does not land in the same one on the next, while a
 * generator that writes a shape the background does not shows it on most seeds. (`minSeeds` 2: with k seeds a chance tell must repeat; a tell that is chance on
 * every seed with probability p has a chance p^2 of being counted.) Returns the counted tells, each with the seeds it was seen on.
 */
export function persistent(perSeed: readonly { seed: number; tells: readonly Tell[] }[], minSeeds = 2): (Tell & { seeds: number[] })[] {
  const by = new Map<string, Tell & { seeds: number[] }>();
  for (const { seed, tells } of perSeed) for (const t of tells) {
    const k = `${t.storyline}|${t.cls}|${t.key}`;
    const e = by.get(k);
    if (e === undefined) by.set(k, { ...t, seeds: [seed] }); else if (!e.seeds.includes(seed)) e.seeds.push(seed);
  }
  return [...by.values()].filter((t) => !STATISTICAL.includes(t.cls) || t.seeds.length >= minSeeds).sort((a, b) => (a.storyline + a.cls + a.key < b.storyline + b.cls + b.key ? -1 : 1));
}

/** The sweep's tells grouped by storyline and class, as one line each: the red list. */
export function redList(tells: Tell[]): string {
  const by = new Map<string, Map<Cls, Tell[]>>();
  for (const t of tells) { const m = by.get(t.storyline) ?? new Map<Cls, Tell[]>(); const a = m.get(t.cls) ?? []; a.push(t); m.set(t.cls, a); by.set(t.storyline, m); }
  return [...by].sort(([a], [b]) => (a < b ? -1 : 1)).map(([s, m]) => `${s}: ${[...m].sort(([a], [b]) => (a < b ? -1 : 1)).map(([c, a]) => `${c} ${a.length}`).join(", ")}`).join("\n");
}
void median;
