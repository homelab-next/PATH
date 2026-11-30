// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { DEFAULT_VIEW, SESSION_KEY, loadView, saveView } from "../../src/web/session";

const memory = (): Storage & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); }, clear: () => data.clear(), key: () => null, length: 0 } as never;
};

test("the key and the defaults", () => {
  expect(SESSION_KEY).toBe("path-explorer-view/1");
  expect(DEFAULT_VIEW).toEqual({ view: "all", depth: 1, kinds: { types: true, columns: true, sources: false }, pathShows: "found", field: false });
  expect(loadView(null)).toEqual(DEFAULT_VIEW);
});

test("a storage whose getItem throws gives the defaults, and a setItem that throws is swallowed", () => {
  const bad = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } } as unknown as Storage;
  expect(loadView(bad)).toEqual(DEFAULT_VIEW);
  expect(() => saveView(bad, DEFAULT_VIEW)).not.toThrow();
});

test("a bad stored value gives the defaults", () => {
  for (const raw of ['{"view":"bogus"}', "not json", '{"view":"layers","depth":-3}', '{"view":"all","depth":1,"kinds":{"types":1},"pathShows":"found","field":false}', "null", "[]"]) {
    const st = memory(); st.setItem(SESSION_KEY, raw);
    expect(loadView(st)).toEqual(DEFAULT_VIEW);
  }
});

test("a round trip keeps the values", () => {
  const st = memory();
  const v = { view: "layers" as const, depth: 3, kinds: { types: true, columns: false, sources: true }, pathShows: "plan" as const, field: true };
  saveView(st, v);
  expect(loadView(st)).toEqual(v);
  expect(st.data.size).toBe(1);
});
