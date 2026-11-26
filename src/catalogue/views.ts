// SPDX-License-Identifier: Apache-2.0
import { relative } from "node:path";
import { placeholders } from "../connectors/placeholders";
import type { EmptyMeans, Marking, Where } from "../types";
import type { PivotManifest, SourceManifest } from "./manifests";
import { pivotWeight } from "./manifests";
import { fromText, maxLookups, whenText } from "./playbooks";
import type { Registry } from "./registry";

export interface FieldView { table: string; name: string; type: string | null; meaning: string }
export interface AdapterIn { pivot: string; type: string; binds: string[]; needs_window: boolean; answers: string }
export interface AdapterOut { pivot: string; column: string; type: string | null; role: "yield" | "time" | "count"; meaning: string }
export interface AdapterView {
  id: string; title: string; purpose: string; answers: string[]; text_withheld: boolean;
  access: { connector: string; where: Where; marking: Marking; confirmed: boolean; adhoc: boolean; cost: { weight: number; unit: string }; limits: { max_rows: number; timeout_ms: number }; needs_credential: boolean };
  in: AdapterIn[]; out: AdapterOut[]; fields: FieldView[]; inventories: string[]; quality: string;
}
export interface PivotView { id: string; title: string; answers: string; from: string; to: string; source: string; free: boolean; weight: number; unit: string; needs_window: boolean; empty_means: EmptyMeans; inventory: string | null; hash: string }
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
      outView.push({ pivot: p.id, column, type, role, meaning: trusted ? meaningOf(source, p, column) : "" });
    };
    for (const [column, type] of Object.entries(p.yields)) add(column, type, "yield");
    if (p.times !== null) {
      if (p.times.kind === "span") { add(p.times.first, null, "time"); add(p.times.last, null, "time"); } else add(p.times.at, null, "time");
      if (p.times.count !== null) add(p.times.count, null, "count");
    }
    if (p.inventory !== null && !inventories.includes(p.inventory)) inventories.push(p.inventory);
  }
  const fields: FieldView[] = [
    ...source.tables.flatMap((t) => t.columns.map((c) => ({ table: t.name, name: c.name, type: c.type, meaning: text(c.meaning) }))),
    ...source.endpoints.flatMap((e) => e.fields.map((c) => ({ table: e.name, name: c.name, type: c.type, meaning: text(c.meaning) }))),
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
