// SPDX-License-Identifier: Apache-2.0
import type { Json } from "../base/canonical";
import { canonical, CanonicalError, isPlainObject } from "../base/canonical";
import { validate } from "../base/schema";
import { parseYamlBounded, YamlLimitError } from "../base/yaml";
import { CONTROL } from "../connectors/shared";
import { escapeRe } from "../guard/sqlguard";
import type { Schema } from "../base/schema";
import { EMPTY_MEANS, MARKINGS, WHERES } from "../types";
import { compartmentProblem, COMPARTMENTS, MAX_COMPARTMENTS, sortedCompartments, type Compartment } from "./compartments";
import type { Marking, Where } from "../types";
import { GRADES } from "../plan/explorer-types";
import type { Grade } from "../plan/explorer-types";
import { hasManyUnbounded, hasNestedQuantifier, MANY_UNBOUNDED } from "./observables";
import type { ObservableType } from "./observables";
import { INVENTORY_SCHEMA } from "./inventories";
import { PLAYBOOK_SCHEMA } from "./playbooks";

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManifestError";
  }
}

export interface LoadedManifest {
  kind: string; id: string; title: string; hash: string; root: string; path: string; dir: string;
  body: Record<string, Json>; text: string | null;
}
/** The kinds of defect a quality note may declare. */
export const QUALITY_KINDS = ["gap", "duplicate", "coverage", "skew", "partial"] as const;
export type QualityKind = (typeof QUALITY_KINDS)[number];
/** The units a quality note's amount may be in. */
export const QUALITY_UNITS = ["hours", "minutes"] as const;
/**
 * A source's quality note. `kind` (what defect it declares) and `amount` with `unit` (how much, a whole number) are present only when
 * the manifest states them, so a note that states none is what it was before they existed.
 */
export interface QualityNote { id: string; text: string; from: string | null; to: string | null; kind?: QualityKind; amount?: number; unit?: (typeof QUALITY_UNITS)[number] }
/** A rule that pulls one typed value out of a field's text: the first match of `pattern`, its one capture group, trimmed. */
export interface ExtractRule { id: string; type: string; pattern: string }
/**
 * A column or endpoint field: its name, the observable type it holds (if it says), and what it means (empty if unsaid). `reveals`
 * (what else its text gives away) and `extract` (rules that pull typed values out of it) are present only when the manifest states them.
 */
export interface FieldManifest {
  name: string; type: string | null; meaning: string; reveals?: string; extract?: ExtractRule[];
  /** The source's own name for what the field holds (a Synapse form such as `inet:ipv4`, a vocabulary word such as `IP`); present only when stated. */
  native?: string;
}
/** What a pivot's result column means, what it reveals, and the rules that extract typed values from it; empty when unsaid. */
export interface ColumnNotes { means: string; reveals: string; extract: ExtractRule[] }

/** Field notes' limits: reveals text, rules per field, a rule's pattern, the part of a cell a rule reads, values one rule gives. */
export const MAX_REVEALS = 300;
/** The longest title a source or a pivot may have; a title is one line. */
export const MAX_TITLE = 200;
export const MAX_EXTRACT_RULES = 8;
export const MAX_EXTRACT_PATTERN = 200;
export const MAX_EXTRACT_CELL = 4096;
export const MAX_EXTRACT_VALUES = 200;

/**
 * Compiles an extract rule's pattern as it is run: no flags (so no `g` or `y`, and no state between cells), exactly one capture
 * group, no control character, no backreference, no nested quantifier (a quantified group that holds a quantifier or an
 * alternation) and at most one unbounded repeat. A static check: the same pattern is accepted or refused on any machine. Throws an Error saying which.
 */
export function compileExtract(pattern: string): RegExp {
  if (CONTROL.test(pattern)) throw new Error("it holds a control character");
  let re: RegExp;
  try {
    re = new RegExp(pattern);
  } catch (err) {
    throw new Error(`it does not compile: ${(err as Error).message.split("\n")[0]}`);
  }
  const groups = new RegExp(`(?:${pattern})|`).exec("")!.length - 1;
  if (groups !== 1) throw new Error(`it must have exactly one capture group, and it has ${groups}`);
  if (hasBackreference(pattern)) throw new Error("it has a backreference (\\1 or \\k<name>), which is not allowed");
  if (hasNestedQuantifier(pattern)) throw new Error("it has a nested quantifier (a quantified group that holds a quantifier or an alternation, as in (a+)+ or (a|aa)+), which can take exponential time");
  if (hasManyUnbounded(pattern)) throw new Error(MANY_UNBOUNDED);
  return re;
}

/** True when a pattern has a backreference: `\1`-`\9` or `\k<name>`, outside a character class, not after an escaped backslash. */
function hasBackreference(pattern: string): boolean {
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "\\") {
      const n = pattern[i + 1] ?? "";
      if (!inClass && (/[1-9]/.test(n) || n === "k")) return true;
      i++;
    } else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
  }
  return false;
}

/** A field's rules from a validated list: ids differ, and each pattern compiles. `who` names the field in a refusal. */
function toRules(who: string, list: { id: string; type: string; pattern: string }[]): ExtractRule[] {
  const seen = new Set<string>();
  return list.map((r) => {
    if (seen.has(r.id)) throw new ManifestError(`${who} names rule "${r.id}" twice`);
    seen.add(r.id);
    try {
      compileExtract(r.pattern);
    } catch (err) {
      throw new ManifestError(`${who}: rule "${r.id}": pattern ${JSON.stringify(r.pattern)} refused: ${(err as Error).message}`);
    }
    return { id: r.id, type: r.type, pattern: r.pattern };
  });
}
export interface TableManifest {
  name: string; about: string; time_column: string | null; guarded: boolean; large_columns: string[]; file: string | null;
  format: "csv" | "jsonl" | null; columns: FieldManifest[];
}
export interface EndpointManifest { name: string; method: "GET" | "POST"; path: string; read: boolean; rows: string; columns: string[]; fields: FieldManifest[] }
export interface SourceManifest {
  id: string; title: string; hash: string; dir: string; root: string; connector: "sql" | "files" | "http" | "trino" | "fakeathena"; location: string;
  credential: string | null; user: string | null; tls_verify: boolean; marking: Marking; where: Where; confirmed: boolean; adhoc: boolean;
  /** Compartment labels, sorted; present only when the manifest states them (a label for a later layer to read: nothing here refuses on it). */
  compartment?: Compartment[];
  /** `per_tb` and `per_lookup` (a fakeathena source only) are present only when the manifest states them. */
  cost: { weight: number; unit: string; per_tb?: number; per_lookup?: number }; limits: { max_rows: number; timeout_ms: number };
  /** What the source is for, and the questions it helps with; empty if unsaid. */
  purpose: string; answers: string[];
  quality: string; quality_notes: QualityNote[]; tables: TableManifest[]; endpoints: EndpointManifest[];
}
/** The columns of a pivot's result that say when a value was seen: a span (`first`, `last`) or points (`at`), each with an optional count. */
export type PivotTimes = { kind: "span"; first: string; last: string; count: string | null } | { kind: "points"; at: string; count: string | null };
export interface PivotManifest {
  id: string; title: string; hash: string; from: string; to: string; source: string; query: string; needs_window: boolean;
  /** The question the lookup answers, in one line; empty if unsaid. */
  answers: string;
  weight: number | null; empty_means: "proven-negative" | "not-seen"; yields: Record<string, string>;
  /** The inventory the pivot looks the value up in, if any; its completeness decides what an empty answer means. */
  inventory: string | null;
  /** The pivot's time columns, if it declares them. */
  times: PivotTimes | null;
  /**
   * Present (and true) only for a profile pivot: an aggregate over its source's one table, from and to the type `source`, that yields
   * nothing and is never offered as a route. The registry checks its shape when it loads.
   */
  profile?: true;
  /** The evidence grade the manifest declares, when it does (explorer v2); `gradeOf` derives one otherwise. */
  evidence?: Grade;
  /**
   * Notes on the pivot's result columns, by name: its own `columns`, and what it inherits from the source column it selects by the same
   * name (the registry fills that in). Absent when no column has any.
   */
  columns?: Record<string, ColumnNotes>;
}

const str: Schema = { type: "string" };
const name: Schema = { type: "string", minLength: 1 };
const nullableStr: Schema = { type: ["string", "null"] };
const strings: Schema = { type: "array", items: str };
const line200: Schema = { type: "string", maxLength: 200 };
const reveals: Schema = { type: "string", maxLength: MAX_REVEALS };
const extract: Schema = {
  type: "array", maxItems: MAX_EXTRACT_RULES,
  items: {
    type: "object", additionalProperties: false, required: ["id", "type", "pattern"],
    properties: { id: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$" }, type: name, pattern: { type: "string", minLength: 1, maxLength: MAX_EXTRACT_PATTERN } },
  },
};
const fieldObject: Schema = { type: "object", additionalProperties: false, required: ["name"], properties: { name, type: nullableStr, meaning: line200, native: line200, reveals, extract } };

export const SOURCE_SCHEMA: Schema = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "id", "title", "connector", "location", "marking", "where"],
  properties: {
    kind: { const: "source" },
    id: name,
    title: name,
    connector: { type: "string", enum: ["sql", "files", "http", "trino", "fakeathena"] },
    location: name,
    credential: nullableStr,
    user: nullableStr,
    tls_verify: { type: "boolean" },
    marking: { type: "string", enum: [...MARKINGS] },
    compartment: { type: "array", minItems: 1, maxItems: MAX_COMPARTMENTS, items: { type: "string", enum: [...COMPARTMENTS] } },
    where: { type: "string", enum: [...WHERES] },
    confirmed: { type: "boolean" },
    adhoc: { type: "boolean" },
    cost: {
      type: "object", additionalProperties: false, required: ["weight"],
      properties: { weight: { type: "number", minimum: 0 }, unit: name, per_tb: { type: "number", minimum: 0 }, per_lookup: { type: "number", minimum: 0 } },
    },
    limits: {
      type: "object", additionalProperties: false,
      properties: { max_rows: { type: "integer", minimum: 1 }, timeout_ms: { type: "integer", minimum: 1 } },
    },
    purpose: { type: "string", maxLength: 400 },
    answers: { type: "array", maxItems: 8, items: line200 },
    quality: str,
    quality_notes: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["id", "text"],
        properties: {
          id: name, text: str, from: nullableStr, to: nullableStr,
          kind: { type: "string", enum: [...QUALITY_KINDS] }, amount: { type: "integer", minimum: 0 }, unit: { type: "string", enum: [...QUALITY_UNITS] },
        },
      },
    },
    tables: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["name"],
        properties: {
          name,
          about: line200,
          time_column: nullableStr,
          guarded: { type: "boolean" },
          large_columns: strings,
          file: nullableStr,
          format: { type: ["string", "null"], enum: ["csv", "jsonl", null] },
          columns: {
            type: "array",
            items: fieldObject,
          },
        },
      },
    },
    endpoints: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["name", "method", "path"],
        properties: { name, method: { type: "string", enum: ["GET", "POST"] }, path: str, read: { type: "boolean" }, rows: str, columns: { type: "array", items: { anyOf: [str, fieldObject] } } },
      },
    },
  },
};

/** The STIX 2.1 cyber-observable and domain object names a type may map to (ruling R17); a custom name is `x-` and lower-case words. */
export const STIX_NAMES: readonly string[] = [
  "artifact", "autonomous-system", "directory", "domain-name", "email-addr", "email-message", "file", "ipv4-addr", "ipv6-addr", "mac-addr", "mutex",
  "network-traffic", "process", "software", "url", "user-account", "windows-registry-key", "x509-certificate",
  "attack-pattern", "campaign", "course-of-action", "grouping", "identity", "indicator", "infrastructure", "intrusion-set", "location", "malware",
  "malware-analysis", "note", "observed-data", "opinion", "report", "threat-actor", "tool", "vulnerability",
];
const STIX_CUSTOM = /^x-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const TYPES_SCHEMA: Schema = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "types"],
  properties: {
    kind: { const: "types" },
    types: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["id", "pattern"],
        properties: {
          id: name, title: name, pattern: str, recognise: { type: "boolean" },
          normalise: { type: "string", maxLength: 200 },
          stix: { type: "array", maxItems: 4, items: str },
          tags: { type: "array", maxItems: 8, items: { type: "string", pattern: "^[a-z0-9][a-z0-9:+ -]{0,39}$" } },
        },
      },
    },
  },
};

export const PIVOTS_SCHEMA: Schema = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "pivots"],
  properties: {
    kind: { const: "pivots" },
    pivots: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["id", "from", "to", "source", "query"],
        properties: {
          id: name, title: name, from: name, to: name, source: name, query: name, answers: line200,
          needs_window: { type: "boolean" },
          profile: { const: true },
          weight: { type: ["number", "null"], minimum: 0 },
          evidence: { type: "string", enum: [...GRADES] },
          empty_means: { type: "string", enum: [...EMPTY_MEANS] },
          yields: { type: "object", additionalProperties: str },
          inventory: name,
          times: { type: "object", additionalProperties: false, properties: { first: name, last: name, at: name, count: name } },
          columns: { type: "object", additionalProperties: { type: "object", additionalProperties: false, properties: { means: line200, reveals, extract } } },
        },
      },
    },
  },
};

const FRONT_MATTER = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

function parseYaml(text: string): unknown {
  try {
    return parseYamlBounded(text);
  } catch (err) {
    throw new ManifestError(err instanceof YamlLimitError ? err.message : `not valid YAML: ${(err as Error).message.split("\n")[0]}`);
  }
}

/** Reads a manifest file: YAML, or Markdown whose front matter is the manifest and whose remainder is the text. */
export function parseManifestFile(path: string, bytes: Uint8Array): { kind: string; body: Record<string, Json>; text: string | null } {
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ManifestError("not valid UTF-8 text");
  }
  let yaml = source;
  let text: string | null = null;
  if (/\.md$/i.test(path)) {
    const m = FRONT_MATTER.exec(source.replace(/^﻿/, ""));
    if (m === null) throw new ManifestError("a markdown manifest must start with YAML front matter between --- lines");
    yaml = m[1] ?? "";
    text = source.replace(/^﻿/, "").slice(m[0].length);
  }
  const parsed = parseYaml(yaml);
  if (!isPlainObject(parsed)) throw new ManifestError("must be a mapping with a kind");
  if (typeof parsed.kind !== "string" || parsed.kind === "") throw new ManifestError("missing or invalid kind");
  try {
    canonical(parsed as Json);
  } catch (err) {
    throw new ManifestError(`not plain JSON data: ${err instanceof CanonicalError ? err.message : "unsupported value"}`);
  }
  return { kind: parsed.kind, body: parsed as Record<string, Json>, text };
}

/** A schema error list as one line, naming each field. */
export function describeErrors(errors: { path: string; message: string }[]): string {
  return errors.slice(0, 3).map(e => `${e.path.replace(/^\$\.?/, "") || "manifest"}: ${e.message}`).join("; ");
}

/** Checks a whole file's body against the schema for its kind. Returns null for kinds that are not validated here. */
export function schemaFor(kind: string): Schema | null {
  return kind === "source" ? SOURCE_SCHEMA : kind === "types" ? TYPES_SCHEMA : kind === "pivots" ? PIVOTS_SCHEMA : kind === "playbook" ? PLAYBOOK_SCHEMA
    : kind === "inventory" ? INVENTORY_SCHEMA : null;
}

/** Drops object keys that were written with nothing after them, at any depth, so they take their defaults. */
export function withoutNulls(value: Json): Json {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value as Record<string, Json>).filter(([, v]) => v !== null).map(([k, v]) => [k, withoutNulls(v)]));
  }
  return value;
}

export function validateBody(kind: string, body: Record<string, Json>): Record<string, Json> {
  const schema = schemaFor(kind);
  if (schema === null) return body;
  const cleaned = withoutNulls(body) as Record<string, Json>;
  const errors = validate(schema, cleaned);
  if (errors.length > 0) throw new ManifestError(describeErrors(errors));
  return cleaned;
}

/** A source's or pivot's title: one line, no control character, at most MAX_TITLE characters. Throws ManifestError otherwise. */
function titleProblem(who: string, title: string): void {
  if (CONTROL.test(title)) throw new ManifestError(`${who}: title holds a control character`);
  if (title.length > MAX_TITLE) throw new ManifestError(`${who}: title is over ${MAX_TITLE} characters`);
}

/** Builds a source from a validated body, filling the defaults. */
export function toSource(body: Record<string, Json>, hash: string, dir: string, root: string): SourceManifest {
  const b = body as Record<string, any>; // validated against SOURCE_SCHEMA by the caller
  const who = `source "${b.id}"`;
  titleProblem(who, b.title);
  const clean = (text: string, what: string): string => {
    if (CONTROL.test(text)) throw new ManifestError(`${who}: ${what} holds a control character`);
    return text;
  };
  const field = (c: any, of: string): FieldManifest => {
    const f: FieldManifest = { name: c.name, type: c.type ?? null, meaning: clean(c.meaning ?? "", `meaning of ${of} "${c.name}"`) };
    if (c.native !== undefined) f.native = clean(c.native, `native of ${of} "${c.name}"`);
    if (c.reveals !== undefined) f.reveals = clean(c.reveals, `reveals of ${of} "${c.name}"`);
    if (c.extract !== undefined) f.extract = toRules(`${who}: ${of} "${c.name}"`, c.extract);
    return f;
  };
  if (b.compartment !== undefined) { const problem = compartmentProblem(b.compartment); if (problem !== null) throw new ManifestError(`${who}: ${problem}`); }
  return {
    id: b.id, title: b.title, hash, dir, root, connector: b.connector, location: b.location,
    credential: b.credential ?? null, user: b.user ?? null, tls_verify: b.tls_verify ?? true,
    marking: b.marking, where: b.where, confirmed: b.confirmed ?? true, adhoc: b.adhoc ?? false,
    ...(b.compartment === undefined ? {} : { compartment: sortedCompartments(b.compartment) }),
    cost: {
      weight: b.cost?.weight ?? 0, unit: b.cost?.unit ?? "seconds",
      ...(b.cost?.per_tb !== undefined ? { per_tb: b.cost.per_tb } : {}),
      ...(b.cost?.per_lookup !== undefined ? { per_lookup: b.cost.per_lookup } : {}),
    },
    limits: { max_rows: b.limits?.max_rows ?? 500, timeout_ms: b.limits?.timeout_ms ?? 10000 },
    purpose: clean(b.purpose ?? "", "purpose"),
    answers: (b.answers ?? []).map((a: string) => clean(a, "answers")),
    quality: b.quality ?? "",
    quality_notes: (b.quality_notes ?? []).map((n: any): QualityNote => toNote(who, n)),
    tables: (b.tables ?? []).map((t: any): TableManifest => ({
      name: t.name, about: clean(t.about ?? "", `about of table "${t.name}"`), time_column: t.time_column ?? null, guarded: t.guarded ?? false, large_columns: t.large_columns ?? [],
      file: t.file ?? null, format: t.format ?? null,
      columns: (t.columns ?? []).map((c: any) => field(c, "column")),
    })),
    endpoints: (b.endpoints ?? []).map((e: any): EndpointManifest => ({
      name: e.name, method: e.method, path: e.path, read: e.read ?? false, rows: e.rows ?? "",
      fields: (e.columns ?? []).map((c: any) => field(typeof c === "string" ? { name: c } : c, "field")),
      columns: (e.columns ?? []).map((c: any) => (typeof c === "string" ? c : c.name)),
    })),
  };
}

/** A validated quality note with its defaults; the kind, amount and unit only when stated. An amount and a unit go together, under a kind. */
function toNote(who: string, n: any): QualityNote {
  const note: QualityNote = { id: n.id, text: n.text, from: n.from ?? null, to: n.to ?? null };
  if ((n.amount === undefined) !== (n.unit === undefined)) throw new ManifestError(`${who}: quality note "${n.id}": an amount and a unit go together`);
  if (n.amount !== undefined && n.kind === undefined) throw new ManifestError(`${who}: quality note "${n.id}": an amount needs a kind`);
  if (n.kind !== undefined) note.kind = n.kind;
  if (n.amount !== undefined) {
    note.amount = n.amount;
    note.unit = n.unit;
  }
  return note;
}

/** What a query by this pivot weighs: the pivot's own weight if it sets one, else its source's. Zero is free. */
export function pivotWeight(pivot: Pick<PivotManifest, "weight">, source: Pick<SourceManifest, "cost">): number {
  return pivot.weight ?? source.cost.weight;
}

export function toType(item: Record<string, Json>): ObservableType {
  const t: ObservableType = { id: item.id as string, title: (item.title as string | undefined) ?? (item.id as string), pattern: item.pattern as string };
  if (item.recognise === false) t.recognise = false;
  if (item.normalise !== undefined) {
    if (CONTROL.test(item.normalise as string)) throw new ManifestError(`type "${t.id}": normalise holds a control character`);
    t.normalise = item.normalise as string;
  }
  if (item.stix !== undefined) {
    for (const x of item.stix as string[]) {
      if (!STIX_NAMES.includes(x) && !STIX_CUSTOM.test(x)) throw new ManifestError(`type "${t.id}": stix "${x}" is not a STIX 2.1 object type or an x- custom type`);
    }
    t.stix = [...(item.stix as string[])];
  }
  if (item.tags !== undefined) t.tags = [...(item.tags as string[])];
  return t;
}

/**
 * Builds a pivot from a validated item. An unstated empty_means reads not-seen here; for a pivot that names an inventory the registry
 * then decides it from the inventory (the item, which the registry keeps, still shows whether it was stated).
 */
export function toPivot(item: Record<string, Json>, hash: string): PivotManifest {
  const i = item as Record<string, any>;
  if (i.title !== undefined) titleProblem(`pivot "${i.id}"`, i.title);
  return {
    id: i.id, title: i.title ?? i.id, hash, from: i.from, to: i.to, source: i.source, query: i.query,
    answers: pivotAnswers(i.id, i.answers),
    needs_window: i.needs_window ?? false, weight: i.weight ?? null, empty_means: i.empty_means ?? "not-seen", yields: i.yields ?? {},
    inventory: i.inventory ?? null, times: toTimes(i.id, i.times),
    ...(i.evidence === undefined ? {} : { evidence: i.evidence as Grade }),
    ...(i.profile === true ? { profile: true as const } : {}),
    ...(i.columns === undefined || Object.keys(i.columns).length === 0 ? {} : { columns: ownNotes(i.id, i.columns) }),
  };
}

/** A pivot's own column notes, each filled with empty defaults. Throws ManifestError for a control character or a bad rule. */
function ownNotes(id: string, columns: Record<string, any>): Record<string, ColumnNotes> {
  const out: Record<string, ColumnNotes> = {};
  for (const [column, n] of Object.entries(columns)) {
    if (CONTROL.test(column)) throw new ManifestError(`pivot "${id}": a column name holds a control character`);
    for (const k of ["means", "reveals"] as const) {
      if (n[k] !== undefined && CONTROL.test(n[k])) throw new ManifestError(`pivot "${id}": ${k} of column "${column}" holds a control character`);
    }
    out[column] = { means: n.means ?? "", reveals: n.reveals ?? "", extract: n.extract === undefined ? [] : toRules(`pivot "${id}": column "${column}"`, n.extract) };
  }
  return out;
}

/** The source fields a pivot's result can hold: the endpoint's for an http source, else the columns of the tables its query names. */
function fieldsRead(source: SourceManifest, pivot: Pick<PivotManifest, "query">): FieldManifest[] {
  if (source.connector === "http") return source.endpoints.find((e) => e.name === pivot.query)?.fields ?? [];
  const words = new Set(pivot.query.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? []);
  return source.tables.filter((t) => words.has(t.name.toLowerCase())).flatMap((t) => t.columns);
}

/**
 * True when a query selects the column under its own name: in its select list (the text before the first `from`, or the whole query
 * when there is none) the name appears outside a function's parentheses and is not renamed (`src as peer` gives peer, not src), and
 * nothing else is renamed to it (`address as message` gives a column called message that is not the source's message). A heuristic
 * over text, not a parser. An http endpoint's fields always are.
 */
export function selectsByName(source: SourceManifest, query: string, column: string): boolean {
  if (source.connector === "http") return true;
  const list = /^\s*select\s+([\s\S]*?)\s+from\s/i.exec(query)?.[1] ?? query;
  const esc = escapeRe(column);
  const same = (name: string): boolean => name.replace(/"/g, "").split(".").pop()!.toLowerCase() === column.toLowerCase();
  for (const m of list.matchAll(new RegExp(`([^\\s,(]+)\\s+as\\s+"?${esc}"?(?![\\w])`, "gi"))) if (!same(m[1]!)) return false;
  for (const m of list.matchAll(new RegExp(`(?<![\\w(])${esc}"?(?![\\w(]|\\s*\\))(?:\\s+as\\s+("?[\\w]+"?))?`, "gi"))) {
    if (m[1] === undefined || same(m[1])) return true;
  }
  return false;
}

/**
 * A pivot's column notes once inherited: for each source field it selects by the same name, the field's meaning, reveals and rules;
 * then each note the pivot states for a column (in `stated`, the pivot's own `columns` as written) replaces the inherited one.
 * Returns undefined when no column has any note.
 */
export function inheritNotes(pivot: PivotManifest, source: SourceManifest, stated: Record<string, Record<string, Json>> | undefined): Record<string, ColumnNotes> | undefined {
  const out: Record<string, ColumnNotes> = {};
  for (const f of fieldsRead(source, pivot)) {
    if (Object.hasOwn(out, f.name) || !selectsByName(source, pivot.query, f.name)) continue;
    if (f.meaning === "" && (f.reveals ?? "") === "" && (f.extract ?? []).length === 0) continue;
    out[f.name] = { means: f.meaning, reveals: f.reveals ?? "", extract: [...(f.extract ?? [])] };
  }
  for (const [column, own] of Object.entries(pivot.columns ?? {})) {
    const said = stated?.[column] ?? {};
    const base = out[column] ?? { means: "", reveals: "", extract: [] };
    out[column] = {
      means: said.means !== undefined ? own.means : base.means,
      reveals: said.reveals !== undefined ? own.reveals : base.reveals,
      extract: said.extract !== undefined ? own.extract : base.extract,
    };
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/** Every extract rule a source states, with the field it is on. */
export function sourceRules(source: SourceManifest): { field: string; rule: ExtractRule }[] {
  return [...source.tables.flatMap((t) => t.columns), ...source.endpoints.flatMap((e) => e.fields)].flatMap((f) => (f.extract ?? []).map((rule) => ({ field: f.name, rule })));
}

function pivotAnswers(id: string, text: string | undefined): string {
  if (text === undefined) return "";
  if (CONTROL.test(text)) throw new ManifestError(`pivot "${id}": answers holds a control character`);
  return text;
}

/** A pivot's times declaration: first and last together, or at alone; count optional. Throws ManifestError for any other shape. */
function toTimes(id: string, t: Record<string, string> | undefined): PivotTimes | null {
  if (t === undefined) return null;
  const count = t.count ?? null;
  if (t.at !== undefined && t.first === undefined && t.last === undefined) return { kind: "points", at: t.at, count };
  if (t.at === undefined && t.first !== undefined && t.last !== undefined) return { kind: "span", first: t.first, last: t.last, count };
  throw new ManifestError(`pivot "${id}": times needs first and last together, or at alone`);
}

/** The columns a times declaration names, in declaration order. */
export function timesColumns(t: PivotTimes): string[] {
  const named = t.kind === "span" ? [t.first, t.last] : [t.at];
  return t.count === null ? named : [...named, t.count];
}
