// SPDX-License-Identifier: Apache-2.0
// Catalogue completeness: for each layout (stack, stack+org, stack+org+insider, and with the evidence overlay) a TINY build is made, and every table and column in its lake
// must be declared by the layout's catalogue (as `synth build` merges the overlay folders into the built root), with a type or an explicit
// reason for none; every type must have a pivot in and a pivot out (or a stated terminal reason); and the person-level types must lie in one
// connected component of the type graph with the stack's account, host and address, so the explorer can route across every table the
// synthetic company generates.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../../src/catalogue/registry";
import { buildSynth } from "../../src/synth/build";
import { TINY_PARAMS } from "../../src/synth/params";
import { explorerGraph } from "../../src/plan/graph";

type LayoutName = "stack" | "stack-org" | "stack-org-insider" | "stack-org-insider-evidence";
const LAYOUTS: Record<LayoutName, { org: boolean; insider: boolean; evidence?: boolean }> = {
  stack: { org: false, insider: false }, "stack-org": { org: true, insider: false }, "stack-org-insider": { org: true, insider: true },
  "stack-org-insider-evidence": { org: true, insider: true, evidence: true },
};
/** The sources each overlay adds: every column of them is typed or has a reason below. */
const OVERLAY_SOURCES: Record<LayoutName, string[]> = {
  stack: [],
  "stack-org": ["org-hr", "entitlements", "helpdesk", "org-assets"],
  "stack-org-insider": ["org-hr", "entitlements", "helpdesk", "org-assets", "badge", "file-audit", "data-inventory", "exercise-register"],
  "stack-org-insider-evidence": ["org-hr", "entitlements", "helpdesk", "org-assets", "badge", "file-audit", "data-inventory", "exercise-register", "remote-sessions", "host-artifacts", "exhibit-register"],
};
/** Columns that must carry a type, by `source.table.column`: what a lookup can be asked by or answers with. */
const MUST_BE_TYPED: Record<LayoutName, Record<string, string>> = {
  stack: {},
  "stack-org": {
    "entitlements.org_entitlements.entitlement": "entitlement", "org-hr.org_people.team": "team", "org-assets.org_unit_assets.owner_team": "team", "org-hr.org_people.unit": "unit",
    "helpdesk.helpdesk_tickets.id": "ticket", "org-hr.hr_events.ticket": "ticket",
  },
  "stack-org-insider": {
    "entitlements.org_entitlements.entitlement": "entitlement", "org-hr.org_people.team": "team", "org-assets.org_unit_assets.owner_team": "team", "org-hr.org_people.unit": "unit",
    "helpdesk.helpdesk_tickets.id": "ticket", "org-hr.hr_events.ticket": "ticket",
    "badge.badge_events.badge_id": "badge", "file-audit.file_access.share": "share", "data-inventory.data_inventory.share": "share", "data-inventory.data_inventory.owner_team": "team",
  },
  "stack-org-insider-evidence": {
    "entitlements.org_entitlements.entitlement": "entitlement", "org-hr.org_people.team": "team", "org-assets.org_unit_assets.owner_team": "team", "org-hr.org_people.unit": "unit",
    "helpdesk.helpdesk_tickets.id": "ticket", "org-hr.hr_events.ticket": "ticket",
    "badge.badge_events.badge_id": "badge", "file-audit.file_access.share": "share", "data-inventory.data_inventory.share": "share", "data-inventory.data_inventory.owner_team": "team",
    "exhibit-register.exhibits.exhibit_id": "exhibit", "exhibit-register.exhibits.host": "host", "exhibit-register.exhibits.custodian_account": "account",
    "remote-sessions.remote_sessions.src_account": "account", "remote-sessions.remote_sessions.dst_host": "host", "remote-sessions.remote_sessions.src_address": "address",
    "host-artifacts.host_artifacts.host": "host", "host-artifacts.host_artifacts.account": "account",
  },
};
/** The person-level types a layout must connect to the stack's account, host and address. */
const PERSON_TYPES: Record<LayoutName, string[]> = {
  stack: ["account", "host", "address"],
  "stack-org": ["account", "host", "address", "unit", "entitlement", "ticket", "team"],
  "stack-org-insider": ["account", "host", "address", "unit", "entitlement", "ticket", "team", "badge", "share"],
  "stack-org-insider-evidence": ["account", "host", "address", "unit", "entitlement", "ticket", "team", "badge", "share", "exhibit"],
};
/** A column with no type needs a reason; the first rule that matches `table.column` gives it. A rule that matches nothing is a mistake. */
const UNTYPED: [RegExp, string][] = [
  [/^exercise_registry\./, "ruling R8: no lookup reads the exercise register; deconfliction is decided by code, so nothing here is an observable to pivot on"],
  [/\.(?:ts|start|end|[a-z_]+_at|[a-z_]+_date)$/, "a time; it bounds a lookup's window and is not looked up"],
  [/\.(?:kind|status|condition|method|protocol|auth_result|src_class|location_class|detail|copy_no|category|state|zone|direction|action|path_class|label|dest_class|data_class|app|site|resolution|assigned_group|pii_categories)$/, "a small fixed vocabulary a person reads; nothing is looked up by it"],
  [/\.(?:name|title|text)$/, "a name or free text; free text is untrusted and a name is invented, neither is an observable"],
  [/\.(?:bytes|record_count|row_count)$/, "a count or a size, not an identifier"],
  [/^exhibits\.claimed_hash$/, "the hash a copy is claimed to have: it is checked against the host's rows, and is not an observable the catalogue looks up"],
  [/^hr_events\.id$/, "an HR event's own number, reached through its ticket"],
];
/** Types allowed to have no pivot in, or none out, with the reason. */
const TERMINAL: Record<string, { in?: string; out?: string }> = {};

let base: string;
const built = {} as Record<LayoutName, { root: string; lake: string }>;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "path-coverage-"));
  for (const [name, o] of Object.entries(LAYOUTS)) {
    const b = buildSynth(join(base, name), { ...TINY_PARAMS, layout: "stack", ...(o.org ? { org: true } : {}), ...(o.insider ? { insider: true } : {}), ...(o.evidence ? { evidence: true } : {}) });
    built[name as LayoutName] = { root: b.root, lake: b.lake };
  }
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

const registryOf = (l: LayoutName): Registry => Registry.load([{ path: built[l].root, trusted: true, credentials: [] }]);
const INTERNAL = /^_lake_/;

/** `table.column` rows of the lake, and the source.table.column declarations of the catalogue. */
function lakeColumns(l: LayoutName): { table: string; column: string }[] {
  const db = new Database(built[l].lake, { readonly: true });
  try {
    const tables = (db.query("select name from sqlite_master where type = 'table' order by name").all() as { name: string }[]).map((t) => t.name).filter((t) => !INTERNAL.test(t));
    return tables.flatMap((table) => (db.query(`pragma table_info("${table}")`).all() as { name: string }[]).map((c) => ({ table, column: c.name })));
  } finally { db.close(); }
}

/** The connected components of the types (the `source` type of the profile pivots left out), joined by the pivots' from and reached types. */
function components(l: LayoutName): string[][] {
  const g = explorerGraph(registryOf(l));
  const parent = new Map<string, string>(g.types.filter((t) => t.id !== "source").map((t) => [t.id, t.id]));
  const find = (x: string): string => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; return r; };
  for (const p of g.pivots) for (const t of p.reaches) if (parent.has(p.from) && parent.has(t)) parent.set(find(t), find(p.from));
  const groups = new Map<string, string[]>();
  for (const t of parent.keys()) groups.set(find(t), [...(groups.get(find(t)) ?? []), t]);
  return [...groups.values()].map((x) => x.sort()).sort((a, b) => b.length - a.length || (a[0]! < b[0]! ? -1 : 1));
}

for (const l of Object.keys(LAYOUTS) as LayoutName[]) {
  test(`${l}: every table and column in the lake is declared by a source of the catalogue`, () => {
    const registry = registryOf(l);
    expect(registry.problems).toEqual([]);
    const declared = new Set(registry.sources().flatMap((s) => s.tables.flatMap((t) => t.columns.map((c) => `${t.name}.${c.name}`))));
    const missing = lakeColumns(l).map((c) => `${c.table}.${c.column}`).filter((k) => !declared.has(k));
    expect(missing).toEqual([]);
  });

  test(`${l}: the columns that name a person-level thing carry their type, and every other overlay column is typed or has a stated reason`, () => {
    const registry = registryOf(l);
    const cols = registry.sources().flatMap((s) => s.tables.map((t) => ({ s, t })).flatMap(({ s, t }) => t.columns.map((c) => ({ key: `${s.id}.${t.name}.${c.name}`, source: s.id, tc: `${t.name}.${c.name}`, type: c.type }))));
    const byKey = new Map(cols.map((c) => [c.key, c]));
    const wrong: string[] = [];
    for (const [key, type] of Object.entries(MUST_BE_TYPED[l])) if (byKey.get(key)?.type !== type) wrong.push(`${key}: want ${type}, has ${byKey.get(key)?.type ?? "no column"}`);
    expect(wrong).toEqual([]);
    const lacking = cols.filter((c) => OVERLAY_SOURCES[l].includes(c.source) && c.type === null && !UNTYPED.some(([re]) => re.test(c.tc))).map((c) => c.key);
    expect(lacking).toEqual([]);
  });

  test(`${l}: every type has a pivot in and a pivot out, or a stated terminal reason`, () => {
    const g = explorerGraph(registryOf(l));
    const trouble: string[] = [];
    for (const t of g.types) {
      if (t.id === "source") continue;
      const into = g.pivots.some((p) => p.from !== t.id && p.reaches.includes(t.id));
      const out = g.pivots.some((p) => p.from === t.id && p.reaches.some((r) => r !== t.id));
      if (!into && TERMINAL[t.id]?.in === undefined) trouble.push(`${t.id}: no pivot in`);
      if (!out && TERMINAL[t.id]?.out === undefined) trouble.push(`${t.id}: no pivot out`);
    }
    expect(trouble).toEqual([]);
  });

  test(`${l}: the person-level types are declared and lie in one component with account, host and address`, () => {
    const comps = components(l);
    const ids = new Set(comps.flat());
    expect(PERSON_TYPES[l].filter((t) => !ids.has(t))).toEqual([]);
    const home = comps.find((c) => c.includes("account"))!;
    expect(PERSON_TYPES[l].filter((t) => !home.includes(t))).toEqual([]);
    // the report: a layout's components are its main one and, at most, types nothing connects
    expect(comps.slice(1).flat().filter((t) => !(TERMINAL[t] !== undefined))).toEqual([]);
  });
}

test("every untyped-column rule is used by some overlay column of the largest layout (evidence included)", () => {
  const registry = registryOf("stack-org-insider-evidence");
  const keys = registry.sources().filter((s) => OVERLAY_SOURCES["stack-org-insider-evidence"].includes(s.id)).flatMap((s) => s.tables.flatMap((t) => t.columns.filter((c) => c.type === null).map((c) => `${t.name}.${c.name}`)));
  expect(UNTYPED.filter(([re]) => !keys.some((k) => re.test(k))).map(([re]) => String(re))).toEqual([]);
});
