// SPDX-License-Identifier: Apache-2.0
// The effect table (slice 25): truth-side, `<synth>/truth/effects.json`, format 1. It names, for each beat of each effects storyline, the lake rows that belong to it
// (table, rowid, ts), what stops it (a kind of action on an exact target, no later than `until`) and which harm beat a response beat is revealed by. Read only by the
// effect layer that makes the world lake and by the Judge; no stage, tool, model context, route or verify code reads it. The reader is strict: exact key sets, exact
// spellings, no coercion, no duplicate key, every cap. The workbench keeps a copy of this format and these limits (a test there holds them equal).
import { EFFECTS_LIMITS } from "./limits";

export const EFFECT_FORMAT = 1;
export const EFFECT_ACTIONS = ["isolate_host", "disable_account"] as const;
export const EFFECT_ROLES = ["harm", "collateral", "response"] as const;
export type EffectAction = (typeof EFFECT_ACTIONS)[number];
export interface EffectStop { action: EffectAction; target: { type: "host" | "account"; value: string }; until: string }
export interface EffectRow { table: string; rowid: number; ts: string }
export interface EffectBeat { id: string; storyline: string; role: (typeof EFFECT_ROLES)[number]; stops: EffectStop[]; revealed_by: string | null; rows: EffectRow[] }
export interface EffectTable { format: 1; lake_digest: string; beats: EffectBeat[] }

const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const BEAT_ID = /^b[0-9]{1,3}$/;
const STORYLINE = /^[a-z][a-z0-9-]{1,40}(?:\.v[0-9]{1,3})?$/;
const TABLE = /^[a-z][a-z0-9_]{0,62}$/;
const TARGET = /^[\x21-\x7e]{1,64}$/;
const DIGEST = /^[0-9a-f]{64}$/;
/** The instant text is a real UTC instant written with milliseconds, in the canonical spelling. */
const instant = (x: unknown): x is string => typeof x === "string" && TS.test(x) && Number.isFinite(Date.parse(x)) && new Date(Date.parse(x)).toISOString() === x;
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;

/** A mapping holds exactly `keys`: the first unknown or missing one is the sentence. */
function exact(o: Record<string, unknown>, path: string, keys: readonly string[]): string | null {
  for (const k of Object.keys(o)) if (!keys.includes(k)) return `${path} has an unknown key ${k}`;
  for (const k of keys) if (!Object.hasOwn(o, k)) return `${path} has no ${k}`;
  return null;
}

function stopProblem(x: unknown, path: string): string | null {
  if (!isObj(x)) return `${path} must be a mapping`;
  const k = exact(x, path, ["action", "target", "until"]);
  if (k !== null) return k;
  if (!(EFFECT_ACTIONS as readonly unknown[]).includes(x.action)) return `${path}.action must be ${EFFECT_ACTIONS.join(" or ")}`;
  if (!isObj(x.target)) return `${path}.target must be a mapping`;
  const t = exact(x.target, `${path}.target`, ["type", "value"]);
  if (t !== null) return t;
  if (x.target.type !== "host" && x.target.type !== "account") return `${path}.target.type must be host or account`;
  if (x.action === "isolate_host" && x.target.type !== "host") return `${path}: isolate_host takes a host target`;
  if (x.action === "disable_account" && x.target.type !== "account") return `${path}: disable_account takes an account target`;
  if (typeof x.target.value !== "string" || !TARGET.test(x.target.value)) return `${path}.target.value must be the target's name written exactly: 1 to 64 printable characters, no space`;
  if (!instant(x.until)) return `${path}.until must be a real UTC instant written YYYY-MM-DDTHH:MM:SS.mmmZ`;
  return null;
}

function rowsProblem(x: unknown, path: string): string | null {
  if (!Array.isArray(x)) return `${path} must be a list`;
  if (x.length > EFFECTS_LIMITS.rows_per_beat) return `${path} has ${x.length} rows, more than ${EFFECTS_LIMITS.rows_per_beat}`;
  let before: EffectRow | null = null;
  for (let i = 0; i < x.length; i++) {
    const r: unknown = x[i], at = `${path}.rows[${i}]`;
    if (!isObj(r)) return `${at} must be a mapping`;
    const k = exact(r, at, ["table", "rowid", "ts"]);
    if (k !== null) return k;
    if (typeof r.table !== "string" || !TABLE.test(r.table)) return `${at}.table must be a lower-case table name`;
    if (typeof r.rowid !== "number" || !Number.isSafeInteger(r.rowid) || r.rowid < 1) return `${at}.rowid must be a whole number of 1 or more`;
    if (!instant(r.ts)) return `${at}.ts must be a real UTC instant written YYYY-MM-DDTHH:MM:SS.mmmZ`;
    if (before !== null && !(before.table < r.table || (before.table === r.table && before.rowid < r.rowid))) return `${path}.rows must be sorted by table, then rowid, and unique`;
    before = r as unknown as EffectRow;
  }
  return null;
}

/** The first thing wrong with a parsed effect table, as a sentence, or null when it is exactly a format-1 table within every cap. */
export function effectTableProblem(x: unknown): string | null {
  if (!isObj(x)) return "the effect table must be an object";
  if (x.format !== EFFECT_FORMAT) return `the effect table's format must be ${EFFECT_FORMAT}`;
  const k = exact(x, "the effect table", ["format", "lake_digest", "beats"]);
  if (k !== null) return k;
  if (typeof x.lake_digest !== "string" || !DIGEST.test(x.lake_digest)) return "the effect table's lake_digest must be 64 lower-case hex digits";
  if (!Array.isArray(x.beats)) return "the effect table's beats must be a list";
  const byId = new Map<string, Record<string, unknown>>();
  const perStory = new Map<string, number>();
  for (let i = 0; i < x.beats.length; i++) {
    const b: unknown = x.beats[i], at = `beats[${i}]`;
    if (!isObj(b)) return `${at} must be a mapping`;
    const bk = exact(b, at, ["id", "storyline", "role", "stops", "revealed_by", "rows"]);
    if (bk !== null) return bk;
    if (typeof b.id !== "string" || !BEAT_ID.test(b.id)) return `${at}.id must be b and one to three digits`;
    if (byId.has(b.id)) return `two beats have the id ${b.id}`;
    byId.set(b.id, b);
    if (typeof b.storyline !== "string" || !STORYLINE.test(b.storyline)) return `${at}.storyline must be a storyline's id`;
    perStory.set(b.storyline, (perStory.get(b.storyline) ?? 0) + 1);
    if (!(EFFECT_ROLES as readonly unknown[]).includes(b.role)) return `${at}.role must be ${EFFECT_ROLES.slice(0, 2).join(", ")} or ${EFFECT_ROLES[2]}`;
    if (!Array.isArray(b.stops)) return `${at}.stops must be a list`;
    if (b.stops.length > EFFECTS_LIMITS.stops_per_beat) return `${at} has more than ${EFFECTS_LIMITS.stops_per_beat} stops (${b.stops.length})`;
    if (b.role === "response" && b.stops.length > 0) return `${at}: a response beat has no stops`;
    if (b.role !== "response" && b.stops.length === 0) return `${at}: a ${String(b.role)} beat needs at least one stop`;
    for (let j = 0; j < b.stops.length; j++) { const s = stopProblem(b.stops[j], `${at}.stops[${j}]`); if (s !== null) return s; }
    const r = rowsProblem(b.rows, at);
    if (r !== null) return r;
  }
  for (const [s, n] of perStory) if (n > EFFECTS_LIMITS.beats_per_storyline) return `storyline ${s} has ${n} beats, more than ${EFFECTS_LIMITS.beats_per_storyline}`;
  if (perStory.size > EFFECTS_LIMITS.storylines) return `the effect table names ${perStory.size} storylines, more than ${EFFECTS_LIMITS.storylines}`;
  for (let i = 0; i < x.beats.length; i++) {
    const b = x.beats[i] as Record<string, unknown>, at = `beats[${i}]`;
    if (b.role !== "response") { if (b.revealed_by !== null) return `${at}: only a response beat has revealed_by`; continue; }
    if (b.revealed_by === null) return `${at}: a response beat names the harm beat that reveals it`;
    if (typeof b.revealed_by !== "string") return `${at}.revealed_by must be a beat id or null`;
    const named = byId.get(b.revealed_by);
    if (named === undefined) return `${at}.revealed_by names ${b.revealed_by}, which is not a beat`;
    if (named.role !== "harm" || named.storyline !== b.storyline) return `${at}.revealed_by names ${b.revealed_by}, which is not a harm beat of storyline ${String(b.storyline)}`;
  }
  return null;
}

/** The first key written twice in one mapping of JSON text that already parses, or null. */
function duplicateKey(text: string): string | null {
  const stack: (Set<string> | null)[] = [];
  let last = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const top = stack[stack.length - 1];
      if (top !== undefined && top !== null && (last === "{" || last === ",")) {
        const key = JSON.parse(text.slice(i, j + 1)) as string;
        if (top.has(key)) return key;
        top.add(key);
      }
      i = j; last = "v";
    } else if (c === "{") { stack.push(new Set()); last = "{"; }
    else if (c === "[") { stack.push(null); last = "["; }
    else if (c === "}" || c === "]") { stack.pop(); last = "v"; }
    else if (c === "," || c === ":") last = c;
    else if (c !== " " && c !== "\n" && c !== "\r" && c !== "\t") last = "v";
  }
  return null;
}

/** The effect table in `bytes` (UTF-8 JSON text, no byte-order mark), or the sentence that says what is wrong. */
export function readEffectTable(bytes: Uint8Array): EffectTable | string {
  if (bytes.length > EFFECTS_LIMITS.file_bytes) return `the effect table is ${bytes.length} bytes, more than ${EFFECTS_LIMITS.file_bytes}`;
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return "the effect table is not JSON text (not UTF-8)"; }
  let value: unknown;
  try { value = JSON.parse(text); } catch { return "the effect table is not JSON text"; }
  const dup = duplicateKey(text);
  if (dup !== null) return `the effect table has a duplicate key ${dup}`;
  const problem = effectTableProblem(value);
  return problem === null ? (value as EffectTable) : problem;
}

/** The canonical bytes of a table: two-space JSON, keys in the order of the interfaces, a final newline. Throws if the table is not one the reader accepts. */
export function writeEffectTable(t: EffectTable): Uint8Array {
  const ordered: EffectTable = {
    format: 1, lake_digest: t.lake_digest,
    beats: t.beats.map((b) => ({
      id: b.id, storyline: b.storyline, role: b.role,
      stops: b.stops.map((s) => ({ action: s.action, target: { type: s.target.type, value: s.target.value }, until: s.until })),
      revealed_by: b.revealed_by, rows: b.rows.map((r) => ({ table: r.table, rowid: r.rowid, ts: r.ts })),
    })),
  };
  const bytes = new TextEncoder().encode(`${JSON.stringify(ordered, null, 2)}\n`);
  const back = readEffectTable(bytes);
  if (typeof back === "string") throw new Error(back);
  return bytes;
}
