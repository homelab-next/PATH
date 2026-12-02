// SPDX-License-Identifier: Apache-2.0
// The stack layout's storyline events. A stack storyline writes the archive by naming an event kind, the agent it
// happens on and the kind's semantic fields; the rows come from renderKind, the noise's own renderer, so a storyline row
// has the background's shape. Plain rows are written only into the tables that have no renderer (the honeypot,
// SafeLine, the WAF requests, the vulnerability scan). The derived tables are never written; a storyline's truth counts
// the rows its archive rows give them. Quiet in the stack matches a column or any leaf of a JSON cell, never a substring.
import type { Company } from "../company";
import { iso } from "../params";
import type { Rng } from "../rng";
import type { RepeatSpec } from "../storyline";
import { tablesOf, timeOf, type Row, type TableSpec } from "../tables";
import { EVENT_KINDS, kindFields, renderKind, type Fields } from "./kinds";
import { worldOf } from "./noise";

/** The tables a stack storyline writes plain rows into, in name order. */
export const STACK_PLAIN_TABLES: readonly string[] = Object.freeze(["honeypot_events", "itsm_change_request", "ocsf_vulnerability_finding", "safeline_attack_events", "waf_requests"]);
/** The table kind events write. */
export const ARCHIVE = "wazuh_events";
/** Columns only a renderer writes: a storyline never gives them by hand. */
export const RENDERED_COLUMNS: readonly string[] = Object.freeze(["data_json", "full_log", "ocsf_json"]);
/** Cells that may hold JSON, whose leaves quiet looks into. */
const JSON_COLUMNS = new Set(["data_json", "full_log", "ocsf_json", "unmapped_json", "raw"]);
/** SafeLine's epoch-second columns, filled from the event's time when a row leaves them out. */
const EPOCH_COLUMNS = new Set(["start_at", "end_at", "updated_at"]);
const USE_A_KIND = "use kind: with on: and fields:, and its rows are rendered as the background's are";

/** A stack storyline's event named by kind: `on` and `fields` hold templates until the storyline is placed. */
export interface KindEventSpec { kind: string; at: string; at_ms: number; repeat: RepeatSpec | null; on: string; fields: Record<string, string | number>; lag?: { after_ms: number; until_ms: number }; beat?: string }

interface Fail { fail(what: string): never }
type Check = (text: string, path: string) => void;

/** Why a stack storyline may not write plain rows into `table`, or null when it may. */
export function plainTableProblem(table: TableSpec, path: string): string | null {
  if (table.name === ARCHIVE) return `${path} names table ${ARCHIVE}, which is written only through event kinds: ${USE_A_KIND}`;
  if (table.derive !== undefined) return `${path} names table ${table.name}, which is derived from ${table.derive.from} and cannot be written: ${USE_A_KIND}; its derived rows follow`;
  if (!STACK_PLAIN_TABLES.includes(table.name)) return `${path} names table ${table.name}, which a stack storyline does not write (its plain-row tables are ${STACK_PLAIN_TABLES.join(", ")})`;
  return null;
}

/** Why a stack storyline's row may not give `col`, or null. */
export function renderedColumnProblem(col: string, path: string): string | null {
  return RENDERED_COLUMNS.includes(col) ? `${path}.row.${col} is a JSON or log column, which is never written by hand: ${USE_A_KIND}` : null;
}

/** Why a stack storyline may not quiet `table`, or null. */
export function quietTableProblem(table: TableSpec, path: string): string | null {
  return table.derive === undefined ? null : `${path} names table ${table.name}, which is derived from ${table.derive.from}: quiet ${table.derive.from} and its derived rows follow`;
}

/** The kind, on and fields of a kind event, checked: the kind one of EVENT_KINDS, each field one the kind takes, every template one the storyline has. */
export function parseKindEvent(c: Fail, check: Check, e: Record<string, unknown>, path: string): { kind: string; on: string; fields: Record<string, string | number> } {
  if (typeof e.kind !== "string" || !EVENT_KINDS.includes(e.kind)) c.fail(`${path} names kind ${String(e.kind)}, which is not an event kind (${EVENT_KINDS.join(", ")})`);
  const kind = e.kind;
  if (e.on === undefined) c.fail(`${path} has no on: the agent the event happens on`);
  if (typeof e.on !== "string" || e.on.trim() === "") c.fail(`${path}.on must be text that is not empty`);
  check(e.on, `${path}.on`);
  const raw = e.fields ?? {};
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) c.fail(`${path}.fields must be a mapping`);
  const takes = kindFields(kind);
  const fields: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!takes.includes(k)) c.fail(`${path}.fields has ${k}, which ${kind} does not take (${takes.length === 0 ? "no fields" : takes.join(", ")})`);
    if (typeof v === "string") check(v, `${path}.fields.${k}`);
    else if (!(typeof v === "number" && Number.isFinite(v))) c.fail(`${path}.fields.${k} must be text or a number`);
    fields[k] = v as string | number;
  }
  return { kind, on: e.on, fields };
}

/**
 * The archive rows of one kind event, rendered by renderKind with the storyline's events stream. `on` must be an agent
 * of the stack world (or, for a UniFi kind, a gateway); a renderer's refusal is the storyline's, naming the event.
 */
export function kindEventRows(fail: (what: string) => never, path: string, e: KindEventSpec, at_ms: number, render: (text: string) => string, company: Company, rng: Rng): Row[] {
  const kind = e.kind, on = render(e.on);
  const fields: Fields = {};
  for (const [f, v] of Object.entries(e.fields)) fields[f] = typeof v === "string" ? render(v) : v;
  const world = worldOf(company);
  const agent = world.agents.some((a) => a.name === on) || (kind.startsWith("unifi.") && world.gateways.some((g) => g.name === on));
  if (!agent) fail(`${path}'s on renders to ${on}, which is not an agent of the stack`);
  try {
    return renderKind(kind, at_ms, on, fields, { world, company, rng });
  } catch (e) {
    return fail(`${path}: ${(e as Error).message}`);
  }
}

/** The honeypot's columns every background row holds, from the stack world: the trap's host and the edge address it listens on. */
const HONEYPOT_DEFAULTS = (company: Company): Record<string, string> => { const w = worldOf(company); return { honeypot_host: w.dmz.honeypot.name, dest_ip: w.edge[1]! }; };

/**
 * A plain stack row's columns it leaves out: `ingested_at` a moment after the event, SafeLine's epoch seconds the event's,
 * the honeypot's host and listening address as the background's, every other null (as the background leaves them).
 */
export function fillStackRow(table: TableSpec, row: Row, ms: number, rng: Rng, company: Company): void {
  const defaults = table.name === "honeypot_events" ? HONEYPOT_DEFAULTS(company) : {};
  for (const c of table.columns) {
    if (Object.hasOwn(row, c.name)) continue;
    if (Object.hasOwn(defaults, c.name)) row[c.name] = defaults[c.name]!;
    else if (c.name === "ingested_at") row[c.name] = iso(ms + rng.int(1000, 30000));
    else if (EPOCH_COLUMNS.has(c.name) && c.sql === "INTEGER") row[c.name] = Math.floor(ms / 1000);
    else row[c.name] = null;
  }
}

/** The rows a storyline's archive rows give each derived table of the stack, by the tables' own maps: how many, the first and the last time. */
export function derivedReach(archive: Row[], company: Company): Map<string, { rows: number; first: number; last: number }> {
  const out = new Map<string, { rows: number; first: number; last: number }>();
  for (const t of tablesOf("stack")) {
    if (t.derive?.from !== ARCHIVE) continue;
    const ms = archive.flatMap((r, i) => t.derive!.map(r, company, i)).map((x) => Date.parse(String(x[timeOf(t)])));
    if (ms.length > 0) out.set(t.name, { rows: ms.length, first: Math.min(...ms), last: Math.max(...ms) });
  }
  return out;
}

/** Whether any of an event's templates uses `{{event.<field>}}`, so the field is drawn only for the events that use it. */
export function usesEventField(texts: unknown[], field: string): boolean {
  const re = new RegExp(`\\{\\{\\s*event\\.${field}\\s*\\}\\}`);
  return texts.some((v) => typeof v === "string" && re.test(v));
}

const STACK_ADDRESS = ["agent_ip", "src_endpoint_ip", "ip", "client_ip", "src_ip"];
function internal(row: Row, company: Company): { site: string; net: number; guest: number } | null {
  for (const k of STACK_ADDRESS) {
    const v = row[k];
    if (typeof v !== "string") continue;
    const parts = v.split(".", 4).map(Number);
    if (parts.length === 4 && parts[0] === 10) {
      const s = company.sites[parts[1]! - 1];
      if (s !== undefined) return { site: s.id, net: parts[2]!, guest: s.guest_net };
    }
  }
  return null;
}
/** The site of a stack row's subject, from the first internal address among its address columns. */
export function stackSiteOf(row: Row, company: Company): string {
  return internal(row, company)?.site ?? "";
}
/** The network of a stack row's subject, guest or corp, by the same address. */
export function stackNetworkOf(row: Row, company: Company): string {
  const i = internal(row, company);
  return i === null ? "" : i.net >= i.guest ? "guest" : "corp";
}

function leafIs(x: unknown, value: string): boolean {
  if (x === null || x === undefined) return false;
  if (typeof x === "object") return Object.values(x as Record<string, unknown>).some((v) => leafIs(v, value));
  return String(x) === value;
}
/** Every value a stack row holds: its cells, and the leaves of its JSON cells. */
export function stackLeaves(row: Row): Set<string> {
  const out = new Set<string>();
  const walk = (x: unknown): void => {
    if (x === null || x === undefined) return;
    if (typeof x === "object") { for (const v of Object.values(x as Record<string, unknown>)) walk(v); return; }
    out.add(String(x));
  };
  for (const [k, v] of Object.entries(row)) {
    if (v === null || v === undefined) continue;
    out.add(String(v));
    if (typeof v !== "string" || !JSON_COLUMNS.has(k)) continue;
    const t = v.trimStart();
    if (!(t.startsWith("{") || t.startsWith("["))) continue;
    try { walk(JSON.parse(v)); } catch { /* not JSON: the cell itself is its value */ }
  }
  return out;
}

/** Whether a stack row names `value`: a column equal to it, or a leaf of a JSON cell equal to it. Never a substring. */
export function stackMentions(row: Row, value: string): boolean {
  for (const [k, v] of Object.entries(row)) {
    if (v === value) return true;
    if (typeof v !== "string" || !JSON_COLUMNS.has(k)) continue;
    const t = v.trimStart();
    if (!(t.startsWith("{") || t.startsWith("["))) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(v); } catch { continue; }
    if (leafIs(parsed, value)) return true;
  }
  return false;
}

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** A Sysmon-style GUID, upper case. */
export const drawGuid = (r: Rng): string => `{${r.hex(8)}-${r.hex(4)}-${r.hex(4)}-${r.hex(4)}-${r.hex(12)}}`.toUpperCase();
/** A Zeek-style uid: C and 17 base62 characters. */
export const drawZeekUid = (r: Rng): string => "C" + Array.from({ length: 17 }, () => BASE62[r.int(0, 61)]).join("");
