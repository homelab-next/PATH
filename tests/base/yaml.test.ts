// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { parseYamlBounded, YamlLimitError } from "../../src/base/yaml";
import { parseManifestFile, ManifestError } from "../../src/catalogue/manifests";

/** `levels` nested levels of an anchor referenced nine times: 9^levels nodes from a few hundred bytes. */
const bomb = (levels: number): string =>
  "kind: source\na0: &a0 [1, 2]\n" + Array.from({ length: levels }, (_, i) => `a${i + 1}: &a${i + 1} [${Array(9).fill(`*a${i}`).join(", ")}]`).join("\n") + "\n";

test("an alias bomb is refused at once, not walked", () => {
  const t = Date.now();
  expect(() => parseYamlBounded(bomb(12))).toThrow(YamlLimitError);
  expect(Date.now() - t).toBeLessThan(1000);
});
test("a manifest that is an alias bomb is refused quickly with a ManifestError", () => {
  const t = Date.now();
  expect(() => parseManifestFile("x.yaml", new TextEncoder().encode(bomb(9)))).toThrow(ManifestError);
  expect(Date.now() - t).toBeLessThan(1000);
});
test("a merge key that reuses a mapping is refused", () => {
  expect(() => parseYamlBounded("base: &b {x: [1]}\nd:\n  <<: *b\n")).toThrow(YamlLimitError);
});
test("an alias of a plain scalar is no multiplication and is read", () => {
  expect(parseYamlBounded("a: &s hello\nb: *s\n")).toEqual({ a: "hello", b: "hello" });
});
test("the size limit holds for plain input", () => {
  expect(() => parseYamlBounded("a: " + "x".repeat(2000), { maxBytes: 1000 })).toThrow(YamlLimitError);
});
test("the node limit holds for plain input", () => {
  expect(() => parseYamlBounded("a: [" + Array(500).fill("1").join(",") + "]", { maxNodes: 100 })).toThrow(YamlLimitError);
});
test("the depth limit holds for plain input", () => {
  expect(() => parseYamlBounded("a: " + "[".repeat(100) + "]".repeat(100))).toThrow(YamlLimitError);
});
test("ordinary YAML is read as Bun reads it", () => {
  expect(parseYamlBounded("kind: x\nlist: [1, 2, {a: b}]\n")).toEqual({ kind: "x", list: [1, 2, { a: "b" }] });
});
