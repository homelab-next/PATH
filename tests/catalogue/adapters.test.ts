// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Hex } from "../../src/base/hash";
import { Registry } from "../../src/catalogue/registry";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "adapters-"));
  mkdirSync(join(dir, "sources"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const HEAD = `kind: source\nid: assets\ntitle: Asset list\nconnector: files\nlocation: ../data\nmarking: "TLP:GREEN"\nwhere: machine\n`;
const TABLE = (cols: string, extra = "") => `${extra}tables:\n  - name: assets\n    file: assets.csv\n    format: csv\n    columns: ${cols}\n`;
const PLAIN = TABLE("[{ name: asset, type: asset }, { name: address, type: address }]");
function load(text: string, file = "sources/assets.yaml"): { registry: Registry; path: string } {
  const path = join(dir, file);
  writeFileSync(path, text);
  writeFileSync(join(dir, "types.yaml"), "kind: types\ntypes:\n  - { id: asset, pattern: '^[a-z]+$' }\n  - { id: address, pattern: '^[0-9.]+$' }\n  - { id: verdict, pattern: '^[a-z]+$' }\n");
  return { registry: Registry.load([{ path: dir, trusted: true, credentials: [] }]), path };
}

test("a source with none of the new fields loads as before, with empty text", () => {
  const { registry } = load(HEAD + PLAIN);
  const src = registry.source("assets")!;
  expect(registry.problems).toEqual([]);
  expect(src).toMatchObject({ purpose: "", answers: [] });
  expect(src.tables[0]!.about).toBe("");
  expect(src.tables[0]!.columns[0]).toEqual({ name: "asset", type: "asset", meaning: "" });
});

test("purpose, answers, about and meaning load", () => {
  const { registry } = load(HEAD + "purpose: Says whether a host or address is one the organisation owns.\nanswers:\n  - is this address one of ours\n  - which asset holds this address\n"
    + "tables:\n  - name: assets\n    about: One row per internal host.\n    file: assets.csv\n    format: csv\n    columns:\n      - { name: asset, type: asset, meaning: The host's registered name. }\n      - { name: address, type: address, meaning: The address it was issued. }\n");
  const src = registry.source("assets")!;
  expect(registry.problems).toEqual([]);
  expect(src.purpose).toBe("Says whether a host or address is one the organisation owns.");
  expect(src.answers).toEqual(["is this address one of ours", "which asset holds this address"]);
  expect(src.tables[0]!.about).toBe("One row per internal host.");
  expect(src.tables[0]!.columns[1]!.meaning).toBe("The address it was issued.");
});

test("a purpose over 400 characters is a problem naming the field", () => {
  const { registry } = load(HEAD + `purpose: ${"x".repeat(401)}\n` + PLAIN);
  expect(registry.source("assets")).toBeNull();
  expect(registry.problems[0]!.error).toContain("purpose");
});

test("more than 8 answers is a problem", () => {
  const { registry } = load(HEAD + "answers: [a, b, c, d, e, f, g, h, i]\n" + PLAIN);
  expect(registry.source("assets")).toBeNull();
  expect(registry.problems[0]!.error).toContain("answers");
});

test("a control character in a meaning is refused", () => {
  const { registry } = load(HEAD + TABLE('[{ name: asset, type: asset, meaning: "bad\\x01text" }]'));
  expect(registry.source("assets")).toBeNull();
  expect(registry.problems[0]!.error).toBe('source "assets": meaning of column "asset" holds a control character');
});

test("a control character in a purpose is refused", () => {
  const { registry } = load(HEAD + 'purpose: "bad\\x07text"\n' + PLAIN);
  expect(registry.problems[0]!.error).toBe('source "assets": purpose holds a control character');
});

test("endpoint columns may be names or fields", () => {
  const { registry } = load(`kind: source\nid: feed\ntitle: Feed\nconnector: http\nlocation: http://127.0.0.1:4801\nmarking: "TLP:GREEN"\nwhere: machine\n`
    + "endpoints:\n  - name: lookup\n    method: GET\n    path: /v1/{value}\n    rows: results\n    columns:\n      - address\n      - { name: verdict, type: verdict, meaning: What the feed said. }\n", "sources/feed.yaml");
  const e = registry.source("feed")!.endpoints[0]!;
  expect(registry.problems).toEqual([]);
  expect(e.columns).toEqual(["address", "verdict"]);
  expect(e.fields[0]).toEqual({ name: "address", type: null, meaning: "" });
  expect(e.fields[1]).toEqual({ name: "verdict", type: "verdict", meaning: "What the feed said." });
});

test("a pivot's answers loads; absent is empty", () => {
  const { registry } = load(HEAD + PLAIN);
  writeFileSync(join(dir, "pivots.yaml"), "kind: pivots\npivots:\n"
    + "  - { id: p, from: address, to: asset, source: assets, query: \"select asset from assets where address = {value}\", yields: { asset: asset }, answers: which asset holds this address }\n"
    + "  - { id: q, from: address, to: asset, source: assets, query: \"select asset from assets where address = {value}\", yields: { asset: asset } }\n");
  const again = Registry.load([{ path: dir, trusted: true, credentials: [] }]);
  expect(again.problems).toEqual([]);
  expect(again.pivot("p")!.answers).toBe("which asset holds this address");
  expect(again.pivot("q")!.answers).toBe("");
  expect(registry.problems).toEqual([]);
});

test("the manifest hash is still the hash of the file's bytes", () => {
  const { registry, path } = load(HEAD + "purpose: x\n" + PLAIN);
  expect(registry.source("assets")!.hash).toBe(sha256Hex(readFileSync(path)));
});
