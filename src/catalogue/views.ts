// SPDX-License-Identifier: Apache-2.0
import { relative } from "node:path";
import { canonical } from "../base/canonical";
import type { Json } from "../base/canonical";
import { sha256Hex } from "../base/hash";
import { VERSION } from "../version";
import { placeholders } from "../connectors/placeholders";
import { CONTROL } from "../connectors/shared";
import type { EmptyMeans, Marking, Where } from "../types";
import type { ExtractRule, FieldManifest, LoadedManifest, PivotManifest, SourceManifest } from "./manifests";
import { pivotWeight } from "./manifests";
import { reachOf } from "../plan/pivots";
import { fromText, maxLookups, whenText } from "./playbooks";
import type { Registry } from "./registry";

/** An extract rule as a planner sees it: its id, the type it gives, and the pivots that take that type (where the value leads). */
export interface ExtractView { id: string; type: string; leads: string[] }
/** A source field: what it means and reveals (empty when unsaid or withheld) and the rules that extract typed values from it. */
export interface FieldView { table: string; name: string; type: string | null; meaning: string; reveals: string; extract: ExtractView[] }
/** A pivot's result column with notes: what it means and reveals (empty when unsaid or withheld), and its extract rules. */
export interface ColumnView { name: string; means: string; reveals: string; extract: ExtractView[] }
export interface AdapterIn { pivot: string; type: string; binds: string[]; needs_window: boolean; answers: string }
export interface AdapterOut { pivot: string; column: string; type: string | null; role: "yield" | "time" | "count"; meaning: string }
export interface AdapterView {
  id: string; title: string; purpose: string; answers: string[]; text_withheld: boolean;
  access: { connector: string; where: Where; marking: Marking; confirmed: boolean; adhoc: boolean; cost: { weight: number; unit: string }; limits: { max_rows: number; timeout_ms: number }; needs_credential: boolean };
  in: AdapterIn[]; out: AdapterOut[]; fields: FieldView[]; inventories: string[]; quality: string;
}
export interface PivotView {
  id: string; title: string; answers: string; from: string; to: string; source: string; free: boolean; weight: number; unit: string; needs_window: boolean; empty_means: EmptyMeans;
  inventory: string | null; hash: string; columns: ColumnView[];
}
export interface InventoryView { id: string; title: string; holds: string; scope: string; complete: boolean; basis: string; derived: boolean }
export interface PlaybookView { id: string; title: string; about: string; inputs: { name: string; type: string }[]; steps: { id: string; pivot: string; from: string; when: string | null; max_values: number }[]; end: string[]; max_lookups: number }
export interface Catalogue { types: { id: string; title: string }[]; adapters: AdapterView[]; pivots: PivotView[]; playbooks: PlaybookView[]; inventories: InventoryView[]; problems: { path: string; error: string }[] }

/** True when the manifest's root is trusted; text from any other root is withheld, as the workbench withholds it. */
function trustedDir(registry: Registry, dir: string): boolean {
  return registry.rootOf(dir)?.trusted === true;
}
function trustedManifest(registry: Registry, kind: string, id: string): boolean {
  const m = registry.get(kind, id);
  return m !== null && trustedDir(registry, m.dir);
}

/** The names a pivot's query binds: the placeholders of its SQL, or of the path of the endpoint it names. */
function bindsOf(source: SourceManifest | null, pivot: PivotManifest): string[] {
  if (source !== null && source.connector === "http") {
    const e = source.endpoints.find((x) => x.name === pivot.query);
    return e === undefined ? [] : placeholders(e.path);
  }
  return placeholders(pivot.query);
}

/** The meaning of a result column: from the tables of the source named in the query, or from the endpoint the pivot names. */
function meaningOf(source: SourceManifest, pivot: PivotManifest, column: string): string {
  if (source.connector === "http") {
    return source.endpoints.find((e) => e.name === pivot.query)?.fields.find((f) => f.name === column)?.meaning ?? "";
  }
  const words = new Set(pivot.query.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? []);
  for (const t of source.tables) {
    if (!words.has(t.name.toLowerCase())) continue;
    const c = t.columns.find((x) => x.name === column);
    if (c !== undefined && c.meaning !== "") return c.meaning;
  }
  return "";
}

/** Each rule's id and type, and the ids of the pivots whose `from` is that type, in catalogue order. */
function extractView(registry: Registry, rules: ExtractRule[]): ExtractView[] {
  return rules.map((r) => ({ id: r.id, type: r.type, leads: registry.pivots().filter((p) => p.from === r.type).map((p) => p.id) }));
}

function fieldView(registry: Registry, table: string, f: FieldManifest, trusted: boolean): FieldView {
  return { table, name: f.name, type: f.type, meaning: trusted ? f.meaning : "", reveals: trusted ? (f.reveals ?? "") : "", extract: extractView(registry, f.extract ?? []) };
}

export function adapterView(registry: Registry, source: SourceManifest): AdapterView {
  const trusted = trustedDir(registry, source.dir);
  const own = registry.pivots().filter((p) => p.source === source.id);
  const text = (s: string): string => (trusted ? s : "");
  const inView: AdapterIn[] = [];
  const outView: AdapterOut[] = [];
  const inventories: string[] = [];
  for (const p of own) {
    const pTrusted = trustedManifest(registry, "pivot", p.id);
    inView.push({ pivot: p.id, type: p.from, binds: bindsOf(source, p), needs_window: p.needs_window, answers: pTrusted ? p.answers : "" });
    const seen = new Set<string>();
    const add = (column: string, type: string | null, role: AdapterOut["role"]): void => {
      if (seen.has(column)) return;
      seen.add(column);
      const means = pTrusted ? (p.columns?.[column]?.means ?? "") : "";
      outView.push({ pivot: p.id, column, type, role, meaning: means !== "" ? means : trusted ? meaningOf(source, p, column) : "" });
    };
    for (const [column, type] of Object.entries(p.yields)) add(column, type, "yield");
    if (p.times !== null) {
      if (p.times.kind === "span") { add(p.times.first, null, "time"); add(p.times.last, null, "time"); } else add(p.times.at, null, "time");
      if (p.times.count !== null) add(p.times.count, null, "count");
    }
    if (p.inventory !== null && !inventories.includes(p.inventory)) inventories.push(p.inventory);
  }
  const fields: FieldView[] = [
    ...source.tables.flatMap((t) => t.columns.map((c) => fieldView(registry, t.name, c, trusted))),
    ...source.endpoints.flatMap((e) => e.fields.map((c) => fieldView(registry, e.name, c, trusted))),
  ];
  return {
    id: source.id, title: trusted ? source.title : source.id, purpose: text(source.purpose), answers: trusted ? [...source.answers] : [],
    text_withheld: !trusted,
    access: {
      connector: source.connector, where: source.where, marking: source.marking, confirmed: source.confirmed, adhoc: source.adhoc,
      cost: { ...source.cost }, limits: { ...source.limits }, needs_credential: source.credential !== null,
    },
    in: inView, out: outView, fields, inventories, quality: text(source.quality),
  };
}

function pivotView(registry: Registry, p: PivotManifest): PivotView {
  const trusted = trustedManifest(registry, "pivot", p.id);
  const source = registry.source(p.source);
  const weight = source === null ? (p.weight ?? 0) : pivotWeight(p, source);
  return {
    id: p.id, title: trusted ? p.title : p.id, answers: trusted ? p.answers : "", from: p.from, to: p.to, source: p.source,
    free: weight === 0, weight, unit: source?.cost.unit ?? "seconds", needs_window: p.needs_window, empty_means: p.empty_means,
    inventory: p.inventory, hash: p.hash,
    // inherited notes come from the source, so they are shown only when the source's root is trusted too
    columns: Object.entries(p.columns ?? {}).map(([name, n]) => {
      const shown = trusted && source !== null && trustedDir(registry, source.dir);
      return { name, means: shown ? n.means : "", reveals: shown ? n.reveals : "", extract: extractView(registry, n.extract) };
    }),
  };
}

export function catalogueOf(registry: Registry): Catalogue {
  const types = registry.types().map((t) => ({ id: t.id, title: t.title }));
  return {
    types,
    adapters: registry.sources().map((s) => adapterView(registry, s)),
    pivots: registry.pivots().map((p) => pivotView(registry, p)),
    playbooks: registry.playbooks().map((b) => {
      const trusted = trustedManifest(registry, "playbook", b.id);
      return {
        id: b.id, title: trusted ? b.title : b.id, about: trusted ? b.about : "", inputs: b.inputs.map((i) => ({ ...i })),
        steps: b.steps.map((s) => ({
          id: s.id, pivot: s.pivot, from: fromText(s),
          when: whenText(s), max_values: s.max_values,
        })),
        end: [...b.end], max_lookups: maxLookups(b),
      };
    }),
    inventories: registry.inventories().map((i) => {
      const trusted = trustedManifest(registry, "inventory", i.id);
      return { id: i.id, title: trusted ? i.title : i.id, holds: i.holds, scope: trusted ? i.scope : "", complete: i.complete, basis: trusted ? i.basis : "", derived: i.derived };
    }),
    problems: registry.problems.map((p) => ({ path: relative(p.root, p.path) || p.path, error: p.error })),
  };
}

export type SnapshotKind = "inventory" | "pivot" | "playbook";
/** One item of a snapshot: what a task can name. `id` is unique within a snapshot. */
export interface SnapshotItem { id: string; kind: SnapshotKind; title: string; sections: []; status: null; sha256: string; action_effect: "read-only" }
export interface Snapshot { schema: "library-catalogue/1"; library: "path"; version: string; items: SnapshotItem[]; vocab: { types: string[]; reach: Record<string, string[]> }; content_sha256: string; taken?: string }

const isDate = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const SNAPSHOT_KINDS: readonly string[] = ["inventory", "pivot", "playbook"];
const nameable = (registry: Registry): LoadedManifest[] => registry.manifests().filter((m) => SNAPSHOT_KINDS.includes(m.kind));

/** The ids that two of an inventory, a pivot and a playbook hold, sorted. A reference could not tell them apart, so a snapshot has neither. */
export function clashingIds(registry: Registry): string[] {
  const ids = nameable(registry).map((m) => m.id);
  return [...new Set(ids.filter((id, n) => ids.indexOf(id) !== n))].sort(byCode);
}

/** For each type a pivot starts from, every type one or more lookups reach; sorted. A type is in its own list only when a cycle returns to it. */
function reachBetween(pivots: PivotManifest[]): Record<string, string[]> {
  const hops = new Map<string, Set<string>>();
  for (const p of pivots) {
    const next = hops.get(p.from) ?? new Set<string>();
    for (const t of reachOf(p)) next.add(t);
    hops.set(p.from, next);
  }
  return Object.fromEntries([...hops.keys()].sort(byCode).map((type) => {
    const reached = new Set(hops.get(type));
    // a Set's loop also visits what is added during it
    for (const t of reached) for (const n of hops.get(t) ?? []) reached.add(n);
    return [type, [...reached].sort(byCode)];
  }));
}

/**
 * The loaded catalogue as a library-catalogue/1 document: the inventories, pivots and playbooks, each with its id, kind, title and hash,
 * sorted by id, the type ids, and which types the pivots reach from each; nothing of where it is. A playbook or inventory has its file's hash; a pivot the hash of its own item.
 * PATH has no sections and no trust status. An untrusted root's item is titled by its id. An id in clashingIds is left out. The same
 * manifests give the same bytes. `taken` is a date the caller gives (YYYY-MM-DD), outside the content hash; a bad one throws a RangeError.
 */
export function catalogueSnapshot(registry: Registry, taken?: string): Snapshot {
  if (taken !== undefined && !isDate(taken)) throw new RangeError("a date is YYYY-MM-DD");
  const clashing = new Set(clashingIds(registry));
  const items: SnapshotItem[] = nameable(registry).filter((m) => !clashing.has(m.id)).map((m) => ({
    id: m.id,
    kind: m.kind as SnapshotKind,
    title: trustedDir(registry, m.dir) ? m.title.replace(new RegExp(CONTROL, "g"), " ") : m.id,
    sections: [] as [],
    status: null,
    // a pivot's manifest entry carries its file's hash; its body is the item
    sha256: m.kind === "pivot" ? sha256Hex(canonical(m.body)) : m.hash,
    action_effect: "read-only" as const,
  })).sort((a, b) => byCode(a.id, b.id));
  const vocab = { types: registry.types().map((t) => t.id).sort(byCode), reach: reachBetween(registry.pivots()) };
  const doc = { schema: "library-catalogue/1" as const, library: "path" as const, version: VERSION, items, vocab };
  return { ...doc, content_sha256: sha256Hex(canonical(doc as unknown as Json)), ...(taken === undefined ? {} : { taken }) };
}
