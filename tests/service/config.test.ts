// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ConfigError, loadConfig } from "../../src/service/config";

let home: string;
let path: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "config-"));
  path = join(home, "pivot.yaml");
  writeFileSync(path, "runn:\n  enabled: true\n");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test("the defaults are loopback, port 4750, run off, no model", () => { expect(loadConfig({ env: {}, home })).toMatchObject({ server: { bind: "127.0.0.1", port: 4750, allow_lan: false, tokens: [] }, run: { enabled: false, keep_results: true, parallel: 2 }, model: null }); });
test("an unknown key is refused by name", () => { expect(() => loadConfig({ path })).toThrow("runn"); });

test("the defaults hold the repo's sample as a trusted root and keep data under XDG_DATA_HOME", () => {
  const c = loadConfig({ env: { XDG_DATA_HOME: join(home, "xdg") }, home });
  expect(c.path).toBeNull();
  expect(c.roots).toEqual([{ path: resolve(import.meta.dir, "..", "..", "sample"), trusted: true, credentials: [] }]);
  expect(c.data_dir).toBe(join(home, "xdg", "pivot"));
  expect(loadConfig({ env: {}, home }).data_dir).toBe(join(home, ".local", "share", "pivot"));
  expect(c.server.hosts).toEqual([]);
  expect(c.run.budgets).toEqual({});
});

test("PIVOT_CONFIG names the file, then ~/.config/pivot/config.yaml; an empty PIVOT_CONFIG is not set", () => {
  writeFileSync(path, "server:\n  port: 4999\n");
  expect(loadConfig({ env: { PIVOT_CONFIG: path }, home }).server.port).toBe(4999);
  mkdirSync(join(home, ".config", "pivot"), { recursive: true });
  writeFileSync(join(home, ".config", "pivot", "config.yaml"), "server:\n  port: 4888\n");
  expect(loadConfig({ env: { PIVOT_CONFIG: "" }, home }).server.port).toBe(4888);
  expect(() => loadConfig({ env: { PIVOT_CONFIG: join(home, "none.yaml") }, home })).toThrow(ConfigError);
});

test("every section is read, ~ is the home and a relative path is the file's folder", () => {
  writeFileSync(path, [
    "data_dir: ~/pivot-data",
    "roots: [{ path: ./mods, trusted: false }]",
    "secrets_file: secrets.yaml",
    "server: { bind: 0.0.0.0, port: 4751, allow_lan: true, hosts: [\"pivot.example.net:4751\"], tokens: [{ name: lab, env: PIVOT_TOKEN_LAB, run: false }] }",
    "run: { enabled: true, keep_results: false, budgets: { lookups: 10 }, parallel: 3 }",
    "model: { base_url: \"http://127.0.0.1:1234/v1\", model: m }",
  ].join("\n"));
  expect(loadConfig({ path, env: {}, home })).toEqual({
    path, data_dir: join(home, "pivot-data"), roots: [{ path: join(home, "mods"), trusted: false, credentials: [] }], secrets_file: join(home, "secrets.yaml"),
    server: { bind: "0.0.0.0", port: 4751, allow_lan: true, hosts: ["pivot.example.net:4751"], tokens: [{ name: "lab", env: "PIVOT_TOKEN_LAB", run: false }] },
    run: { enabled: true, keep_results: false, budgets: { lookups: 10 }, parallel: 3 },
    model: { base_url: "http://127.0.0.1:1234/v1", model: "m", credential: null, timeout_ms: 30000, allow_remote: false },
  });
});

test.each([
  ["run:\n  budgets: { lookups: -1 }\n", "budgets"],
  ["server:\n  tokens: [{ name: lab, env: X }]\n", "run"],
  ["model: { model: m }\n", "base_url"],
  ["run:\n  parallel: 0\n", "parallel"],
  ["- a\n- b\n", "mapping"],
])("a bad file is refused naming the setting: %j", (text, word) => {
  writeFileSync(path, text);
  expect(() => loadConfig({ path, env: {}, home })).toThrow(word);
});
