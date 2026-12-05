// SPDX-License-Identifier: Apache-2.0
// Profile pivots (aggregate-only queries over one source's table, from the observable type `source`, never a route) and structured
// quality notes (a note may say what kind of defect it declares, and by how much).
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonical } from "../../src/base/canonical";
import type { Json } from "../../src/base/canonical";
import { sha256Hex } from "../../src/base/hash";
import { Observables } from "../../src/catalogue/observables";
import { QUALITY_KINDS } from "../../src/catalogue/manifests";
import { Registry } from "../../src/catalogue/registry";
import type { RootConfig } from "../../src/catalogue/roots";
import { bindPivot } from "../../src/plan/pivots";
import { DEFAULT_SEARCH, enumerate, planRoutes } from "../../src/plan/search";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function root(files: Record<string, string>): RootConfig {
  const dir = mkdtempSync(join(tmpdir(), "pivot-profile-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    const p = join(dir, name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
  return { path: dir, trusted: true, credentials: [] };
}

const TYPES = `kind: types
types:
  - { id: address, title: Address, pattern: '(?:\\d{1,3}\\.){3}\\d{1,3}' }
  - { id: source, title: Source, pattern: '[a-z][a-z0-9_-]{1,40}', recognise: false }
`;
const LOGS = `kind: source
id: logs
title: Logs
connector: sql
location: lake.sqlite
marking: "TLP:GREEN"
where: machine
tables:
  - name: events
    time_column: ts
    guarded: true
    columns:
      - { name: ts, type: null }
      - { name: ip, type: address }
`;
const INV = `kind: source
id: inv
title: Inventory
connector: sql
location: lake.sqlite
marking: "TLP:GREEN"
where: machine
tables:
  - name: hosts
    columns:
      - { name: ip, type: address }
      - { name: site, type: null }
`;
const ROUTE = `  - id: address_to_events
    title: Events of an address
    from: address
    to: address
    source: logs
    query: "select ts, ip from events where ts >= {window.from} and ts < {window.to} and ip = {value} limit 50"
    needs_window: true
    yields: { ip: address }
`;
const HOURLY = `  - id: logs_profile_hourly
    title: Rows per hour
    profile: true
    from: source
    to: source
    source: logs
    query: "select substr(ts, 1, 13) as hour, count(*) as row_count from events where ts >= {window.from} and ts < {window.to} group by hour order by hour limit 500"
    needs_window: true
`;
const SITES = `  - id: inv_sites
    title: Hosts per site
    profile: true
    from: source
    to: source
    source: inv
    query: "select site, count(*) as n from hosts group by site order by site"
`;
const files = (pivots: string): Record<string, string> =>
  ({ "types.yaml": TYPES, "sources/logs.yaml": LOGS, "sources/inv.yaml": INV, "pivots.yaml": `kind: pivots\npivots:\n${pivots}` });
const load = (pivots: string): Registry => Registry.load([root(files(pivots))]);
const errors = (r: Registry): string[] => r.problems.map((p) => p.error);

test("a profile pivot loads with profile: true, from source to source, and needs no {value} nor yields", () => {
  const r = load(ROUTE + HOURLY + SITES);
  expect(errors(r)).toEqual([]);
  expect(r.pivot("logs_profile_hourly")).toMatchObject({ profile: true, from: "source", to: "source", needs_window: true, yields: {} });
  expect(r.pivot("inv_sites")).toMatchObject({ profile: true, needs_window: false });
  // a pivot that does not say profile has no profile key at all
  expect(Object.hasOwn(r.pivot("address_to_events")!, "profile")).toBe(false);
});

test("a profile pivot that names another source's table is refused with its sentence", () => {
  const bad = HOURLY.replace("from events where", "from hosts where");
  expect(errors(load(bad))).toEqual([`pivot "logs_profile_hourly": a profile pivot reads only its own source's table, and it names hosts, a table of source inv`]);
  const both = SITES.replace("from hosts group", "from hosts, events group");
  expect(errors(load(both))).toEqual([`pivot "inv_sites": a profile pivot reads only its own source's table, and it names events, a table of source logs`]);
});

test("a profile pivot that names none of its source's tables is refused", () => {
  const none = SITES.replace("from hosts group", "from elsewhere group");
  expect(errors(load(none))).toEqual([`pivot "inv_sites": a profile pivot names exactly one table of its source inv, and it names none`]);
});

test("a profile pivot without group by is refused", () => {
  const flat = HOURLY.replace(" group by hour", "");
  expect(errors(load(flat))).toEqual([`pivot "logs_profile_hourly": a profile pivot aggregates, so its query needs a group by`]);
});

test("a profile pivot on a table with a time column must need the window", () => {
  const open = HOURLY.replace("    needs_window: true\n", "");
  expect(errors(load(open))).toEqual([`pivot "logs_profile_hourly": a profile pivot on table events, which has a time column, needs needs_window: true`]);
});

test("a profile pivot from or to another type is refused", () => {
  const fromHost = HOURLY.replace("from: source", "from: address");
  expect(errors(load(fromHost))).toEqual([`pivot "logs_profile_hourly": a profile pivot goes from source to source`]);
  const toAddress = HOURLY.replace("to: source", "to: address");
  expect(errors(load(toAddress))).toEqual([`pivot "logs_profile_hourly": a profile pivot goes from source to source`]);
});

test("a profile pivot yields nothing and names no inventory", () => {
  const yields = `${HOURLY}    yields: { hour: source }\n`;
  expect(errors(load(yields))).toEqual([`pivot "logs_profile_hourly": a profile pivot yields nothing`]);
});

test("profile: false is not a way of saying it; the key is true or absent", () => {
  const r = load(ROUTE.replace("    needs_window: true\n", "    needs_window: true\n    profile: false\n"));
  expect(r.pivot("address_to_events")).toBeNull();
  expect(errors(r).length).toBe(1);
  expect(errors(r)[0]).toContain("profile");
});

test("a profile pivot binds nothing when its query has no {value}", () => {
  const r = load(ROUTE + HOURLY);
  const obs = new Observables(r.types());
  expect(bindPivot(r.pivot("logs_profile_hourly")!, "logs", obs)).toEqual({ text: r.pivot("logs_profile_hourly")!.query, bound: {} });
  // an ordinary pivot binds its value as before
  expect(bindPivot(r.pivot("address_to_events")!, "192.0.2.1", obs).bound).toEqual({ value: "192.0.2.1" });
});

test("a type with recognise: false is never recognised, but still matches its own values", () => {
  const r = load(ROUTE + HOURLY);
  const obs = new Observables(r.types());
  expect(obs.recognise("logs")).toBeNull();
  expect(obs.matches("source", "logs")).toBe(true);
  expect(obs.recognise("192.0.2.1")).toBe("address");
  expect(obs.columnTypes(["site"], {}, [["hq"], ["branch"]])).toEqual([null]);
});

test("a profile pivot is never offered as a route", () => {
  const r = load(ROUTE + HOURLY + SITES);
  const obs = new Observables(r.types());
  const W = { from: "2026-01-01T00:00:00.000Z", to: "2026-01-02T00:00:00.000Z" };
  const plan = planRoutes(r, obs, { starts: [{ type: "source", value: "logs" }], goals: [{ kind: "type", type: "source" }], window: W });
  expect(plan.goals[0]!.routes).toEqual([]);
  expect(plan.goals[0]!.reason).toBe("no pivot finds a source");
  const routes = enumerate(r, ["source", "address"], [{ kind: "type", type: "source" }, { kind: "type", type: "address" }], DEFAULT_SEARCH).routes;
  expect(routes.get("type:source")).toEqual([]);
  expect(routes.get("type:address")!.flatMap((x) => x.hops.map((h) => h.pivot))).toEqual(["address_to_events"]);
});

// ---------- structured quality notes ----------
const noted = (note: string): string => `${INV}quality_notes:\n  - ${note}\n`;
const loadNote = (note: string): Registry => Registry.load([root({ ...files(ROUTE), "sources/inv.yaml": noted(note) })]);

test("a quality note may state its kind, amount and unit, and keeps no key it does not state", () => {
  expect(QUALITY_KINDS).toEqual(["gap", "duplicate", "coverage", "skew", "partial"]);
  const r = loadNote(`{ id: skew, text: "Clocks run fast.", from: null, to: null, kind: skew, amount: 7, unit: minutes }`);
  expect(errors(r)).toEqual([]);
  expect(r.source("inv")!.quality_notes).toEqual([{ id: "skew", text: "Clocks run fast.", from: null, to: null, kind: "skew", amount: 7, unit: "minutes" }]);
  const plain = loadNote(`{ id: gap, text: "A gap.", from: "2026-01-01T00:00:00Z", to: "2026-01-01T06:00:00Z" }`);
  expect(plain.source("inv")!.quality_notes).toEqual([{ id: "gap", text: "A gap.", from: "2026-01-01T00:00:00Z", to: "2026-01-01T06:00:00Z" }]);
  const kindOnly = loadNote(`{ id: gap, text: "A gap.", kind: gap }`);
  expect(kindOnly.source("inv")!.quality_notes).toEqual([{ id: "gap", text: "A gap.", from: null, to: null, kind: "gap" }]);
});

test("a quality note with an unknown kind or unit is refused", () => {
  const r = loadNote(`{ id: n, text: "x", kind: nope }`);
  expect(r.source("inv")).toBeNull();
  expect(errors(r).join(" ")).toContain("kind");
  const u = loadNote(`{ id: n, text: "x", kind: skew, amount: 7, unit: seconds }`);
  expect(u.source("inv")).toBeNull();
  expect(errors(u).join(" ")).toContain("unit");
});

test("an amount and a unit go together, and need a kind; an amount is a whole number", () => {
  expect(errors(loadNote(`{ id: n, text: "x", kind: skew, amount: 7 }`))).toEqual([`source "inv": quality note "n": an amount and a unit go together`]);
  expect(errors(loadNote(`{ id: n, text: "x", kind: skew, unit: minutes }`))).toEqual([`source "inv": quality note "n": an amount and a unit go together`]);
  expect(errors(loadNote(`{ id: n, text: "x", amount: 7, unit: minutes }`))).toEqual([`source "inv": quality note "n": an amount needs a kind`]);
  expect(loadNote(`{ id: n, text: "x", kind: skew, amount: 7.5, unit: minutes }`).source("inv")).toBeNull();
});

// ---------- old manifests load as before ----------
/** The registry as fields: every source, pivot and type, without the folders a load records. */
function fingerprint(r: Registry, withHash: boolean): string {
  const strip = (o: object): Record<string, Json> => {
    const { dir: _d, root: _r, ...rest } = o as Record<string, Json>;
    if (!withHash) delete rest.hash;
    return rest;
  };
  return sha256Hex(canonical({ sources: r.sources().map(strip), pivots: r.pivots().map(strip), types: r.types() as unknown as Json, problems: r.problems.length } as Json));
}

// the pin moved at 0.17.0, when a pivot's hash became its own item's
test("pivot's sample catalogue loads to the same hashes and fields it did at v0.3.2", () => {
  const r = Registry.load([{ path: join(import.meta.dir, "..", "..", "sample"), trusted: true, credentials: [] }]);
  expect(fingerprint(r, true)).toBe("b81e2dc8415d13596d05207ae53e2bebf2be62879c1fbc092abb07a3ae5b3dc6");
});

test("the synthetic catalogue, less its profile pivots and the source type, loads to the same fields it did at v0.3.2", () => {
  const r = Registry.load([{ path: join(import.meta.dir, "..", "..", "synth", "catalogue"), trusted: true, credentials: [] }]);
  expect(r.problems).toEqual([]);
  const profiles = r.pivots().filter((p) => p.profile === true);
  expect(profiles.length).toBe(13);
  const old = {
    sources: () => r.sources(),
    pivots: () => r.pivots().filter((p) => p.profile !== true),
    types: () => r.types().filter((t) => t.id !== "source"),
    problems: r.problems,
  } as unknown as Registry;
  // the files changed, so their hashes did; the fields of everything that was there did not
  expect(fingerprint(old, false)).toBe("b72c7ed7fd9fa1cbd9e823826a93312438a05598c1f9c14b463930c45bfa4265");
});
